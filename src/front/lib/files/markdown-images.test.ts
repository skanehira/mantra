import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { fireEvent } from "@testing-library/react";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { imageResized } from "../../buffer/image-item";
import { markdownPreview, webLinkSource } from "./markdown-decorations";
import { findImages, imagesAtCursor, imagesAtElement, type ImageBase } from "./markdown-images";

const fileView: ImageBase = { conversation: "c1", file: "docs/guide/README.md" };
const conversation: ImageBase = { conversation: "c1" };
const local = (path: string) => `/api/local-images?path=${encodeURIComponent(path)}`;
const inside = (path: string) =>
  `/api/conversations/c1/files/image?path=${encodeURIComponent(path)}`;

describe("Markdown の画像の場所の解き方", () => {
  it.each([
    {
      name: "https の URL",
      base: null,
      location: "https://example.com/a.png",
      url: "https://example.com/a.png",
    },
    {
      name: "http の URL",
      base: null,
      location: "http://example.com/a.png",
      url: "http://example.com/a.png",
    },
    {
      name: "URL の %20 は書いたまま",
      base: null,
      location: "https://example.com/a%20b.png",
      url: "https://example.com/a%20b.png",
    },
    {
      name: "絶対パス (ファイルの表示でも根からは解かない)",
      base: fileView,
      location: "/Users/me/.cache/shot.png",
      url: local("/Users/me/.cache/shot.png"),
    },
    {
      name: "作業ディレクトリの外のファイルの表示の相対パス (ファイルのフォルダから解いた絶対パス)",
      base: { conversation: "c1", file: "/Users/me/memo/a.markdown" },
      location: "../shots/b.png",
      url: local("/Users/me/shots/b.png"),
    },
    {
      name: "会話に属さない表示の絶対パス",
      base: null,
      location: "/Users/me/shot.png",
      url: local("/Users/me/shot.png"),
    },
    {
      name: "~/ のパス",
      base: null,
      location: "~/.cache/shot.png",
      url: local("~/.cache/shot.png"),
    },
    {
      name: "ローカルのパスの %20 は 1 回だけ戻す",
      base: null,
      location: "/tmp/a%2520b%20c.png",
      url: local("/tmp/a%20b c.png"),
    },
    {
      name: "戻せない書き方はそのまま",
      base: null,
      location: "/tmp/100%.png",
      url: local("/tmp/100%.png"),
    },
    {
      name: "ファイルの表示の相対パス",
      base: fileView,
      location: "images/a.png",
      url: inside("docs/guide/images/a.png"),
    },
    {
      name: "ファイルの表示の ./ のパス",
      base: fileView,
      location: "./a.png",
      url: inside("docs/guide/a.png"),
    },
    {
      name: "ファイルの表示の ../ のパス",
      base: fileView,
      location: "../a.png",
      url: inside("docs/a.png"),
    },
    {
      name: "会話に属する表示の相対パス",
      base: conversation,
      location: "docs/images/flow.png",
      url: inside("docs/images/flow.png"),
    },
    {
      name: "会話に属する表示の ./ のパス",
      base: conversation,
      location: "./shot.png",
      url: inside("shot.png"),
    },
    { name: "会話に属さない表示の相対パス", base: null, location: "a.png", url: null },
    { name: "空の場所", base: conversation, location: "", url: null },
    { name: "data: の場所", base: conversation, location: "data:image/png;base64,AAAA", url: null },
    { name: "file: の場所", base: conversation, location: "file:///tmp/a.png", url: null },
  ])("$name を読む先", ({ base, location, url }) => {
    expect(findImages(`前 ![図](${location}) 後`, base)).toEqual([
      { alt: "図", url, from: 2, to: 8 + location.length, cell: false },
    ]);
  });

  it("参照の形の画像は読み込まない", () => {
    expect(findImages("![図][id]\n\n[id]: a.png", conversation)).toEqual([
      { alt: "図", url: null, from: 0, to: 8, cell: false },
    ]);
  });

  it("代替テキストに URL があっても、画像の場所が空か参照形式なら読み込まない", () => {
    const alt = "https://example.com/caption";
    const first = `![${alt}]()`;
    const second = `![${alt}][ref]`;
    const text = `${first} ${second}`;
    expect(findImages(text, conversation)).toEqual([
      { alt, url: null, from: 0, to: first.length, cell: false },
      { alt, url: null, from: first.length + 1, to: text.length, cell: false },
    ]);
  });

  it("1 行の画像は書いた順に並び、表のセルの中の画像も見つける", () => {
    const source =
      "![a](https://e/a.png)![b](https://e/b.png)\n\n| x |\n| - |\n| ![c](https://e/c.png) |";

    expect(findImages(source, null).map(({ alt, cell }) => ({ alt, cell }))).toEqual([
      { alt: "a", cell: false },
      { alt: "b", cell: false },
      { alt: "c", cell: true },
    ]);
  });
});

describe("プレビューの Markdown の画像", () => {
  const views: EditorView[] = [];
  afterEach(() => views.splice(0).forEach((view) => view.destroy()));
  const open = (doc: string, extensions: Extension[] = []) => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc, extensions: [markdownPreview, ...extensions] }),
    });
    views.push(view);
    return view;
  };
  const sources = (view: EditorView) =>
    Array.from(view.contentDOM.querySelectorAll("img[src]"), (image) => image.getAttribute("src"));

  it("表で代替テキストの URL と画像の場所を区別し、同じ画像をクリックとカーソルから拡大できる", () => {
    const alt = "http://[::1]:5180/caption";
    const url = "https://images.example.com/chart.png";
    const view = open(`前\n\n| 図 |\n|---|\n| https://example.com/a。![${alt}](<${url}> "題") |`, [
      webLinkSource.of(() => []),
    ]);
    const image = view.contentDOM.querySelector("img[src]")!;
    expect(sources(view)).toEqual([url]);
    expect(imagesAtElement(view, image)).toEqual({ urls: [url], index: 0 });
    view.dispatch({ selection: EditorSelection.single(view.state.doc.line(5).from) });
    expect(imagesAtCursor(view)).toEqual({ urls: [url], index: 0 });
  });

  it("表のセルの画像を読み込めたら、列を測り直した後で、画像の大きさが変わったことを知らせる", () => {
    const cellWidth = () =>
      /--cell-width: *([\d.]+)em/.exec(
        view.contentDOM.querySelector(".cm-file-table-cell")?.getAttribute("style") ?? "",
      )?.[1];
    const widthsWhenResized: (string | undefined)[] = [];
    const resized = vi.fn(() => widthsWhenResized.push(cellWidth()));
    const view = open("前置き\n\n| 表 |\n| --- |\n| ![セル](/tmp/resized-cell.png) |", [
      imageResized.of(resized),
    ]);
    const before = cellWidth();
    const image = view.contentDOM.querySelector<HTMLImageElement>(".cm-md-cell-image img")!;
    Object.defineProperty(image, "naturalWidth", { value: 1024 });
    Object.defineProperty(image, "naturalHeight", { value: 512 });

    fireEvent.load(image);

    expect(resized.mock.calls).toEqual([[view]]);
    expect(widthsWhenResized).toEqual([cellWidth()]);
    expect(widthsWhenResized[0]).not.toBe(before);
  });

  it("読み込めなかった画像は、開いたままの画面で描き直しても読み込み直さず、開き直すと読み込む", () => {
    const doc =
      "![行](/tmp/gone-row.png)\n次の行\n\n| 表 |\n| --- |\n| ![セル](/tmp/gone-cell.png) |";
    const row = `/api/local-images?path=${encodeURIComponent("/tmp/gone-row.png")}`;
    const cell = `/api/local-images?path=${encodeURIComponent("/tmp/gone-cell.png")}`;
    const added = "https://example.com/added.png";
    const view = open(doc);
    const shown = sources(view);
    for (const image of view.contentDOM.querySelectorAll("img")) fireEvent.error(image);

    const moveTo = (line: number) =>
      view.dispatch({ selection: EditorSelection.single(view.state.doc.line(line).from) });
    moveTo(6);
    moveTo(2);
    view.dispatch({ changes: { from: view.state.doc.line(1).to, insert: ` ![足](${added})` } });

    expect(shown).toEqual([row, cell]);
    expect({
      sources: sources(view),
      row: view.contentDOM.querySelector(".cm-md-image")?.textContent,
      cell: view.contentDOM.querySelector(".cm-md-cell-image")?.textContent,
    }).toEqual({ sources: [added], row: "行", cell: "セル" });
    expect(sources(open(doc))).toEqual([row, cell]);
  });
});

describe("HTML の img の表示", () => {
  const views: EditorView[] = [];
  afterEach(() => views.splice(0).forEach((view) => view.destroy()));
  const open = (doc: string) => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc, extensions: [markdownPreview] }),
    });
    views.push(view);
    return view;
  };

  it("（US-077）HTML の img も場所の規則で読み込み、html を渡さないときは拾わない", () => {
    const source =
      '前 <img src="/tmp/a.png" alt="図" width="120" height="bad"> 後\n\n| x |\n| --- |\n| <img src="https://e/b.png" alt="表"> |';
    const firstFrom = source.indexOf("<img");
    const firstTo = source.indexOf(">", firstFrom) + 1;
    const secondFrom = source.indexOf("<img", firstTo);
    const secondTo = source.indexOf(">", secondFrom) + 1;

    expect(findImages(source, conversation)).toEqual([]);
    expect(findImages(source, conversation, undefined, true)).toEqual([
      {
        alt: "図",
        url: local("/tmp/a.png"),
        from: firstFrom,
        to: firstTo,
        cell: false,
        width: 120,
      },
      {
        alt: "表",
        url: "https://e/b.png",
        from: secondFrom,
        to: secondTo,
        cell: true,
      },
    ]);
  });

  it("（US-077）HTML の img を画像として出し、幅の上限を大きさの上限にし、読み込めないときは alt を文字として出す", () => {
    const view = open(
      '前 <img src="https://e/a.png" alt="図" width="120" height="80"> 後\n\n前 <img src="https://e/gone.png" alt="無"> 後',
    );
    const images = [...view.contentDOM.querySelectorAll<HTMLImageElement>(".cm-md-image img")];

    expect(
      images.map((image) => [
        image.getAttribute("src"),
        image.getAttribute("alt"),
        image.style.maxWidth,
        image.style.maxHeight,
        image.style.border,
      ]),
    ).toEqual([
      ["https://e/a.png", "図", "min(100%, 120px)", "80px", ""],
      ["https://e/gone.png", "無", "", "", ""],
    ]);
    fireEvent.error(images[1]);
    expect(view.contentDOM.querySelectorAll(".cm-md-image img")).toHaveLength(1);
    expect(view.state.doc.line(3).text).toBe('前 <img src="https://e/gone.png" alt="無"> 後');
    expect(view.contentDOM.querySelectorAll(".cm-line")[2].textContent).toBe("前 無 後");
    expect(view.contentDOM.textContent).not.toContain("画像が見つかりません");
  });

  it("（US-077）単独の行の HTML の img も画像として拾い、画像の記法の位置に出す", () => {
    const source = '<img src="https://e/a.png" alt="図">';
    expect(findImages(source, conversation, undefined, true)).toEqual([
      {
        alt: "図",
        url: "https://e/a.png",
        from: 0,
        to: source.length,
        cell: false,
      },
    ]);
    const view = open(source);
    const image = view.contentDOM.querySelector<HTMLImageElement>(".cm-md-image img")!;

    expect([image.getAttribute("src"), image.getAttribute("alt")]).toEqual([
      "https://e/a.png",
      "図",
    ]);
    expect(imagesAtElement(view, image)).toEqual({ urls: ["https://e/a.png"], index: 0 });
  });

  it("（US-077）複数行にまたがる HTML の img は改行を置き換えずに画像を出し、読み込めないときは alt を出す", () => {
    const view = open('前 <img\nsrc="https://e/a.png"\nalt="図"> 後');
    const image = view.contentDOM.querySelector<HTMLImageElement>(".cm-md-image img")!;

    expect([image.getAttribute("src"), image.getAttribute("alt")]).toEqual([
      "https://e/a.png",
      "図",
    ]);
    view.dispatch({ selection: EditorSelection.single(view.state.doc.line(1).from) });
    expect(imagesAtCursor(view)).toEqual({ urls: ["https://e/a.png"], index: 0 });
    fireEvent.error(image);
    expect(view.contentDOM.textContent).toBe("前 図 後");
  });

  it("（US-077）画像を 1 回クリックすると、画像の記法の位置にカーソルを置く", () => {
    const view = open("前 ![図](https://e/a.png) 後");
    const image = view.contentDOM.querySelector<HTMLElement>(".cm-md-image")!;

    fireEvent.click(image);

    expect(view.state.selection.main.head).toBe(view.state.doc.line(1).from + 2);
  });
});
