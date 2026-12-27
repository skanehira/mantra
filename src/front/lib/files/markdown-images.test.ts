import { afterEach, describe, expect, it } from "vite-plus/test";
import { fireEvent } from "@testing-library/react";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { imageResized, isExternalVideoUrl, isLocalVideoUrl } from "../../buffer/image-item";
import { markdownPreview, webLinkSource } from "./markdown-decorations";
import {
  findImages,
  imageDescription,
  imagesAtCursor,
  imagesAtElement,
  loadedSize,
  type ImageBase,
} from "./markdown-images";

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

describe("動画の URL の判定", () => {
  it.each([
    "/api/local-images?path=%2Ftmp%2Fspin.webm",
    "/api/local-images?path=%2Ftmp%2FSPIN.MP4",
    "/api/conversations/c1/files/image?path=docs%2Fspin.webm",
    "/api/projects/p1/files/image?path=docs%2Fclip.mp4",
  ])("%s は再生できる動画と判定する", (url) => {
    expect(isLocalVideoUrl(url)).toBe(true);
    expect(isExternalVideoUrl(url)).toBe(false);
  });

  it.each(["https://example.com/spin.webm", "http://example.com/path/clip.MP4?x=1"])(
    "%s は外部の動画と判定する",
    (url) => {
      expect(isLocalVideoUrl(url)).toBe(false);
      expect(isExternalVideoUrl(url)).toBe(true);
    },
  );

  it.each([
    "/api/local-images?path=%2Ftmp%2Fa.png",
    "/api/conversations/c1/files/image?path=docs%2Fspin.webm.png",
    "/api/conversations/c1/images/abc",
    "/api/local-images",
    "https://example.com/a.png",
    "https://example.com/spin.webm/",
    "/images/spin.webm",
    "data:video/webm;base64,AAAA",
  ])("%s はどちらの動画とも判定しない", (url) => {
    expect(isLocalVideoUrl(url)).toBe(false);
    expect(isExternalVideoUrl(url)).toBe(false);
  });
});

describe("画像の説明文", () => {
  it("代わりの文の前後の空白を除き、連続する空白を 1 つの半角空白にまとめる", () => {
    expect(imageDescription("  変更後 \t の\n画面  ")).toBe("変更後 の 画面");
  });

  it("代わりの文が空白だけか空なら説明文にしない", () => {
    expect([imageDescription(""), imageDescription(" \t\n ")]).toEqual([undefined, undefined]);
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

  it("入れ子のリストと引用の中の画像の並びは、項目の文の頭にそろえる", () => {
    const view = open(
      [
        "![外の画像](/tmp/outside.png)",
        "",
        "- 親",
        "  - [リンク](https://example.com/) と ![入れ子の画像](/tmp/nested.png)",
        "    - ![深い画像](/tmp/deep.png)",
        "",
        "> ![引用の画像](/tmp/quote.png)",
      ].join("\n"),
    );
    const rows = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-md-images")];
    expect(rows.map((row) => row.style.paddingLeft)).toEqual([
      "",
      "calc(var(--line-pad, 0px) + 4 * var(--md-body-size, 1em))",
      "calc(var(--line-pad, 0px) + 6 * var(--md-body-size, 1em))",
      "calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em))",
    ]);
  });

  it("タスクのリストの項目の画像の並びは、チェックボックスの右にそろえる", () => {
    const view = open(
      [
        "- [ ] 未 ![タスクの画像](/tmp/task.png)",
        "  - [x] 済 ![入れ子のタスクの画像](/tmp/nested-task.png)",
      ].join("\n"),
    );
    const rows = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-md-images")];
    expect(rows.map((row) => row.style.paddingLeft)).toEqual([
      "calc(var(--line-pad, 0px) + 0.8 * var(--md-body-size, 1em) + 13px)",
      "calc(var(--line-pad, 0px) + 2.8 * var(--md-body-size, 1em) + 13px)",
    ]);
  });

  it("表で代替テキストの URL と画像の場所を区別し、同じ画像をクリックとカーソルから拡大できる", () => {
    const alt = "http://[::1]:5180/caption";
    const url = "https://images.example.com/chart.png";
    const view = open(`前\n\n| 図 |\n|---|\n| https://example.com/a。![${alt}](<${url}> "題") |`, [
      webLinkSource.of(() => []),
    ]);
    const image = view.contentDOM.querySelector("img[src]")!;
    expect(sources(view)).toEqual([url]);
    expect(imagesAtElement(view, image)).toEqual({
      urls: [url],
      index: 0,
      descriptions: [alt],
    });
    view.dispatch({ selection: EditorSelection.single(view.state.doc.line(5).from) });
    expect(imagesAtCursor(view)).toEqual({ urls: [url], index: 0, descriptions: [alt] });
  });

  it("表のセルの画像を読み込む前に測り、読み込めたら列を測り直した後で知らせる", () => {
    const steps: { at: string; view: boolean; width: string | undefined }[] = [];
    let view!: EditorView;
    const cellWidth = () =>
      /--cell-width: *([\d.]+)em/.exec(
        view.contentDOM.querySelector(".cm-file-table-cell")?.getAttribute("style") ?? "",
      )?.[1];
    view = open("前置き\n\n| 表 |\n| --- |\n| ![セル](/tmp/resized-cell.png) |", [
      imageResized.of((target) => {
        steps.push({ at: "before", view: target === view, width: cellWidth() });
        return () => steps.push({ at: "after", view: target === view, width: cellWidth() });
      }),
    ]);
    const before = cellWidth();
    const image = view.contentDOM.querySelector<HTMLImageElement>(".cm-md-cell-image img")!;
    Object.defineProperty(image, "naturalWidth", { value: 1024 });
    Object.defineProperty(image, "naturalHeight", { value: 512 });

    fireEvent.load(image);

    const after = cellWidth();
    expect(after).not.toBe(before);
    expect(steps).toEqual([
      { at: "before", view: true, width: before },
      { at: "after", view: true, width: after },
    ]);
  });

  it("動画の URL は行の下の枠で video を自動で繰り返し再生し、画像は img で出す", () => {
    const view = open("![動画](/tmp/row-spin.webm) ![画像](/tmp/row-a.png)");
    const row = view.contentDOM.querySelector(".cm-md-images")!;
    const video = row.querySelector("video")!;
    const image = row.querySelector("img")!;

    expect({
      video: {
        src: video.getAttribute("src"),
        autoplay: video.autoplay,
        loop: video.loop,
        muted: video.muted,
        playsInline: video.playsInline,
        controls: video.controls,
        loading: video.closest(".cm-image-frame")?.classList.contains("cm-image-loading"),
      },
      image: { src: image.getAttribute("src"), alt: image.alt },
    }).toEqual({
      video: {
        src: local("/tmp/row-spin.webm"),
        autoplay: true,
        loop: true,
        muted: true,
        playsInline: true,
        controls: false,
        loading: true,
      },
      image: { src: local("/tmp/row-a.png"), alt: "画像" },
    });
  });

  it("動画を読み込めたら大きさを記録して測り直し、読み込めなければ枠に「画像が見つかりません」を出す", () => {
    let captures = 0;
    let finishes = 0;
    const view = open("![動画](/tmp/loaded-spin.webm) ![壊れた動画](/tmp/gone-spin.webm)", [
      imageResized.of(() => {
        captures += 1;
        return () => {
          finishes += 1;
        };
      }),
    ]);
    const videos = [...view.contentDOM.querySelectorAll<HTMLVideoElement>(".cm-md-images video")];
    Object.defineProperty(videos[0], "videoWidth", { value: 640 });
    Object.defineProperty(videos[0], "videoHeight", { value: 360 });
    fireEvent.loadedMetadata(videos[0]);
    const loaded = {
      size: loadedSize(local("/tmp/loaded-spin.webm")),
      loading: videos[0].closest(".cm-image-frame")?.classList.contains("cm-image-loading"),
      resized: [captures, finishes],
    };
    const failedFrame = videos[1].closest(".cm-image-frame");
    fireEvent.error(videos[1]);

    expect({
      loaded,
      failed: failedFrame?.textContent,
      afterError: [captures, finishes],
    }).toEqual({
      loaded: { size: { width: 640, height: 360 }, loading: false, resized: [1, 1] },
      failed: "画像が見つかりません",
      afterError: [2, 2],
    });
  });

  it("表のセルの動画は video で出し、loadedmetadata で videoWidth と videoHeight から列を測り直す", () => {
    const widthsWhenResized: (string | undefined)[] = [];
    const captures: boolean[] = [];
    let view!: EditorView;
    const cellWidth = () =>
      /--cell-width: *([\d.]+)em/.exec(
        view.contentDOM.querySelector(".cm-file-table-cell")?.getAttribute("style") ?? "",
      )?.[1];
    view = open("前置き\n\n| 表 |\n| --- |\n| ![セル動画](/tmp/cell-spin.webm) |", [
      imageResized.of((target) => {
        captures.push(target === view);
        return () => widthsWhenResized.push(cellWidth());
      }),
    ]);
    const before = cellWidth();
    const video = view.contentDOM.querySelector<HTMLVideoElement>(".cm-md-cell-image video")!;
    const attributes = {
      autoplay: video.autoplay,
      loop: video.loop,
      muted: video.muted,
      playsInline: video.playsInline,
      controls: video.controls,
    };
    Object.defineProperty(video, "videoWidth", { value: 1024 });
    Object.defineProperty(video, "videoHeight", { value: 512 });
    fireEvent.loadedMetadata(video);

    expect({
      attributes,
      img: view.contentDOM.querySelector(".cm-md-cell-image img"),
      captures,
      finished: widthsWhenResized.length,
      changed: widthsWhenResized[0] !== before,
    }).toEqual({
      attributes: { autoplay: true, loop: true, muted: true, playsInline: true, controls: false },
      img: null,
      captures: [true],
      finished: 1,
      changed: true,
    });
  });

  it("表のセルの動画を読み込めなければ、セルに「[画像: セル]」の文字を残す", () => {
    const view = open("| 表 |\n| --- |\n| ![セル](/tmp/gone-cell-spin.webm) |");
    const cell = view.contentDOM.querySelector(".cm-md-cell-image")!;
    const video = cell.querySelector("video")!;
    fireEvent.error(video);

    expect({ text: cell.textContent, video: cell.querySelector("video") }).toEqual({
      text: "[画像: セル]",
      video: null,
    });
  });

  it("外部の動画の URL は読み込まず、行の枠と表のセルに再生できないことを出し、モーダルに並べない", () => {
    const view = open(
      "![外の動画](https://example.com/spin.webm) ![画像](/tmp/row-b.png)\n\n" +
        "| 表 |\n| --- |\n| ![外のセル動画](https://example.com/cell.mp4) |",
    );
    const row = view.contentDOM.querySelector(".cm-md-images")!;
    const cell = view.contentDOM.querySelector(".cm-md-cell-image")!;

    expect({
      frames: [...row.querySelectorAll(".cm-image-frame")].map((frame) => frame.textContent),
      videos: [...view.contentDOM.querySelectorAll("video")].map((video) =>
        video.getAttribute("src"),
      ),
      images: sources(view),
      cell: cell.textContent,
      cellVideo: cell.querySelector("video"),
      modal: imagesAtCursor(view),
    }).toEqual({
      frames: ["外部の動画は再生できません", ""],
      videos: [],
      images: [local("/tmp/row-b.png")],
      cell: "[画像: 外のセル動画]",
      cellVideo: null,
      modal: { urls: [local("/tmp/row-b.png")], index: 0, descriptions: ["画像"] },
    });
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
      row: view.contentDOM.querySelector(".cm-md-images")?.textContent,
      cell: view.contentDOM.querySelector(".cm-md-cell-image")?.textContent,
    }).toEqual({ sources: [added], row: "画像が見つかりません", cell: "[画像: セル]" });
    expect(sources(open(doc))).toEqual([row, cell]);
  });
});
