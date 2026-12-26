import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { App } from "../App";
import { Buffer, type BufferHandle } from "./Buffer";
import { BufferController } from "./controller";
import { Frame } from "./Frame";
import { Layout } from "./Layout";
import type { KeymapEntry } from "./keymap/registry";
import type { LineInfo } from "./line";
import { diagramImageUrl, mermaidRenderer } from "../lib/files/markdown-mermaid";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const urls = ["/images/a.png", "/images/b.png", "/images/c.png"];

async function mount(
  images: string[],
  index: number,
  entries: KeymapEntry[] = [],
  kind: "image" | "diagram" = "image",
  descriptions?: (string | undefined)[],
) {
  const controller = new BufferController({
    keymap: {
      load: async () => ({ version: 1, entries }),
      subscribe: () => () => {},
      save: async () => {},
    },
  });
  let rightHandle: BufferHandle | undefined;
  const lines: LineInfo[] = [
    { kind: "text", text: "本文", seq: 1, seqLine: 0 },
    {
      kind: "tool",
      text: "画像の行",
      seq: 1,
      open: () => controller.openImageModal(images, index, kind, descriptions),
    },
    { kind: "text", text: "末尾", seq: 2, seqLine: 0 },
  ];
  render(
    <App
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "主" }]} onReady={() => {}} />}
      right={<Buffer side="right" lines={lines} onReady={(handle) => (rightHandle = handle)} />}
    />,
  );
  const right = EditorView.findFromDOM(
    screen.getByRole("region", { name: "関連情報" }).querySelector<HTMLElement>(".cm-editor")!,
  )!;
  act(() => {
    controller.focus("right");
    controller.place("right", 1, 0);
  });
  await act(async () => {
    fireEvent.keyDown(right.contentDOM, { key: "Enter" });
  });
  const press = (key: string, extra = {}) =>
    act(() => {
      fireEvent.keyDown(right.contentDOM, { key, ...extra });
    });
  const shown = () => {
    const dialog = screen.getByRole("dialog");
    return {
      name: dialog.getAttribute("aria-label"),
      src: within(dialog).queryByRole("img")?.getAttribute("src") ?? null,
    };
  };
  return {
    controller,
    press,
    shown,
    right: () => rightHandle!,
    content: right.contentDOM,
  };
}

it("画像 3 枚の 2 枚目で開くと Ctrl+l / Ctrl+h で替わって端で止まり、H / L では替わらず、j・Space・:・変換中のキーでは何も起きず、Command を伴うキーはブラウザに渡る", async () => {
  const { controller, press, shown } = await mount(urls, 1);
  const opened = { ...shown(), hint: hint() };
  press("L");
  const upperL = shown();
  press("H");
  const upperH = shown();
  press("l", { ctrlKey: true });
  const next = shown();
  press("l", { ctrlKey: true });
  const last = shown();
  press("h", { ctrlKey: true });
  press("h", { ctrlKey: true });
  press("h", { ctrlKey: true });
  const first = shown();
  press("j");
  press(" ");
  press(":");
  press("q", { isComposing: true });
  let passed = false;
  act(() => {
    passed = fireEvent.keyDown(document.activeElement!, { key: "r", metaKey: true });
  });
  expect({
    opened,
    upperL,
    upperH,
    next,
    last,
    first,
    after: shown(),
    command: controller.snapshot().command,
    prefix: controller.snapshot().prefix,
    cursor: controller.windowPosition("right")?.line,
    passed,
  }).toEqual({
    opened: {
      name: "画像 2 / 3",
      src: urls[1],
      hint: "Ctrl+h 前の画像　Ctrl+l 次の画像　Esc 閉じる",
    },
    upperL: { name: "画像 2 / 3", src: urls[1] },
    upperH: { name: "画像 2 / 3", src: urls[1] },
    next: { name: "画像 3 / 3", src: urls[2] },
    last: { name: "画像 3 / 3", src: urls[2] },
    first: { name: "画像 1 / 3", src: urls[0] },
    after: { name: "画像 1 / 3", src: urls[0] },
    command: null,
    prefix: "",
    cursor: 1,
    passed: true,
  });
});

it("前後の画像のキーを自分で変えていても変えたキーと新しい既定の Ctrl+h / Ctrl+l の両方が当たり、H / L の解除は新しい既定を外さない", async () => {
  const { press, shown } = await mount(urls, 2, [
    { context: "image-modal", keys: "p", to: { action: "image.prev" } },
    { context: "image-modal", keys: "H", to: null },
  ]);
  press("p");
  const saved = shown();
  press("l", { ctrlKey: true });
  const next = shown();
  press("h", { ctrlKey: true });
  const previous = shown();
  press("p");
  const savedAgain = shown();
  press("H");
  const upperH = shown();
  expect({ saved, next, previous, savedAgain, upperH }).toEqual({
    saved: { name: "画像 2 / 3", src: urls[1] },
    next: { name: "画像 3 / 3", src: urls[2] },
    previous: { name: "画像 2 / 3", src: urls[1] },
    savedAgain: { name: "画像 1 / 3", src: urls[0] },
    upperH: { name: "画像 1 / 3", src: urls[0] },
  });
});

it("画像のモーダルの前後のキーに保存した別の割り当てがあるときは、新しい既定の Ctrl+h / Ctrl+l より保存した割り当てが優先される", async () => {
  const { press, shown } = await mount(urls, 1, [
    { context: "image-modal", keys: "<C-l>", to: { action: "image.left" } },
    { context: "image-modal", keys: "<C-h>", to: { action: "image.right" } },
  ]);
  press("l", { ctrlKey: true });
  const next = shown();
  press("h", { ctrlKey: true });
  const previous = shown();
  expect({ next, previous }).toEqual({
    next: { name: "画像 2 / 3", src: urls[1] },
    previous: { name: "画像 2 / 3", src: urls[1] },
  });
});

it.each([
  { name: "Esc", close: (f: Fixture) => f.press("Escape") },
  { name: "Ctrl+[", close: (f: Fixture) => f.press("[", { ctrlKey: true }) },
  { name: "q", close: (f: Fixture) => f.press("q") },
  {
    name: "地を押すこと",
    close: () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("img"));
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("dialog"));
    },
  },
])(
  "$name で閉じると、開く前のウィンドウの Enter を押した行に戻り、メッセージは残る",
  async ({ close }) => {
    const fixture = await mount(urls, 1);
    act(() => {
      fixture.controller.notify("保存できません", "error");
      fixture.controller.place("right", 2, 0);
    });
    close(fixture);
    expect({
      dialog: screen.queryByRole("dialog"),
      active: fixture.controller.snapshot().active,
      cursor: fixture.controller.windowPosition("right")?.line,
      error: screen.getByRole("alert", { name: "メッセージ" }).textContent,
    }).toEqual({ dialog: null, active: "right", cursor: 1, error: "! 保存できません" });
  },
);
type Fixture = Awaited<ReturnType<typeof mount>>;
const hint = () => within(screen.getByRole("dialog")).getByText(/閉じる$/).textContent;

it("画像 1 枚で開くとヒントは Esc 閉じるだけで、読み込めない画像では見つからないと出す", async () => {
  const { shown } = await mount(["/images/missing.png"], 0);
  const dialog = screen.getByRole("dialog");
  const loading = dialog.textContent;
  fireEvent.error(within(dialog).getByRole("img"));
  expect({
    name: shown().name,
    loading,
    hint: hint(),
    missing: within(dialog).getByText("画像が見つかりません", { exact: true }).textContent,
  }).toEqual({
    name: "画像 1 / 1",
    loading: "画像 1 / 1Esc 閉じる読み込み中",
    hint: "Esc 閉じる",
    missing: "画像が見つかりません",
  });
});

it("動画の URL はモーダルで操作付きの video を自動で繰り返し再生し、読み込めないときも説明文を出す", async () => {
  const videoUrl = "/api/local-images?path=%2Ftmp%2Fmodal-spin.webm";
  const { press, shown } = await mount([videoUrl, "/images/b.png"], 0, [], "image", [
    "回る印",
    "次の画面",
  ]);
  const dialog = screen.getByRole("dialog");
  const video = dialog.querySelector("video")!;
  const opened = {
    name: shown().name,
    video: {
      src: video.getAttribute("src"),
      controls: video.controls,
      autoplay: video.autoplay,
      loop: video.loop,
      muted: video.muted,
      playsInline: video.playsInline,
      preload: video.getAttribute("preload"),
      hidden: video.classList.contains("invisible"),
    },
    img: dialog.querySelector("img"),
    loading: within(dialog).queryByText("読み込み中")?.textContent ?? null,
    description: within(dialog).getByText("回る印", { exact: true }).textContent,
  };
  fireEvent.loadedMetadata(video);
  const loaded = {
    hidden: video.classList.contains("invisible"),
    loading: within(dialog).queryByText("読み込み中")?.textContent ?? null,
  };
  fireEvent.error(video);
  const missing = {
    text: within(dialog).getByText("画像が見つかりません", { exact: true }).textContent,
    description: within(dialog).getByText("回る印", { exact: true }).textContent,
  };
  press("l", { ctrlKey: true });
  const next = {
    video: dialog.querySelector("video"),
    src: dialog.querySelector("img")?.getAttribute("src"),
    description: within(dialog).getByText("次の画面", { exact: true }).textContent,
  };

  expect({ opened, loaded, missing, next }).toEqual({
    opened: {
      name: "画像 1 / 2",
      video: {
        src: videoUrl,
        controls: true,
        autoplay: true,
        loop: true,
        muted: true,
        playsInline: true,
        preload: "metadata",
        hidden: true,
      },
      img: null,
      loading: "読み込み中",
      description: "回る印",
    },
    loaded: { hidden: false, loading: null },
    missing: { text: "画像が見つかりません", description: "回る印" },
    next: { video: null, src: "/images/b.png", description: "次の画面" },
  });
});

it("画面の URL が変わると閉じる", async () => {
  const { controller, shown } = await mount(urls, 1);
  const before = shown().name;
  await act(async () => {
    await controller.navigate("/conversations/c2");
  });
  expect({ before, after: screen.queryByRole("dialog") }).toEqual({
    before: "画像 2 / 3",
    after: null,
  });
});

it("Esc を割り当て直して q より後ろに並んでも、閉じるキーのヒントは Esc を出す", async () => {
  await mount(["/images/a.png"], 0, [
    { keys: "<Esc>", context: "image-modal", to: null },
    { keys: "<Esc>", context: "image-modal", to: { action: "image.close" } },
  ]);
  expect(hint()).toBe("Esc 閉じる");
});

it("入力欄の画像の段から開いたあいだに入力欄が閉じると、閉じたあとは主のウィンドウへ戻る", async () => {
  const { controller } = await mount(urls, 1);
  act(() => {
    controller.closeImageModal();
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      pastedImages: [{ id: "a", url: urls[0] }],
      submit() {},
      close() {},
    });
  });
  await act(async () => {
    await controller.run("win.down");
    await controller.run("prompt.image.open");
  });
  const opened = screen.getByRole("dialog").getAttribute("aria-label");
  act(() => controller.closePrompt());
  act(() => {
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  });
  expect({
    opened,
    dialog: screen.queryByRole("dialog"),
    active: controller.snapshot().active,
  }).toEqual({
    opened: "画像 1 / 1",
    dialog: null,
    active: "main",
  });
});

it("開いているあいだに上に行が増えても、閉じると Enter を押した行に戻る", async () => {
  const { controller, press, right } = await mount(urls, 1);
  await act(async () => {
    right().replace(0, 0, [{ kind: "text", text: "増えた行", seq: 0, seqLine: 0 }]);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  press("Escape");
  const position = controller.windowPosition("right")!;
  expect(controller.windowLines("right")[position.line].text).toBe("画像の行");
});

it("確認を出しているあいだは、画像の行をダブルクリックしてもモーダルは開かない", async () => {
  const { controller, press, content } = await mount(urls, 1);
  press("Escape");
  act(() => {
    controller.confirm("消しますか?", controller.context(), () => {});
  });
  await act(async () => {
    fireEvent.dblClick(content);
  });
  expect({
    dialog: screen.queryByRole("dialog"),
    confirmation: screen.getByLabelText("操作の確認").textContent,
  }).toEqual({ dialog: null, confirmation: "消しますか? (y / n)" });
});

it("（US-077）URL の画像はリファラーを送らずに読み、ローカルの画像は既定のまま読む", async () => {
  const local = `/api/local-images?path=${encodeURIComponent("/tmp/a.png")}`;
  const { press } = await mount(["https://example.test/a.png", local], 0);
  const policy = () =>
    within(screen.getByRole("dialog")).getByRole("img").getAttribute("referrerpolicy");
  const first = policy();
  press("l", { ctrlKey: true });

  expect([first, policy()]).toEqual(["no-referrer", null]);
});

it("（US-077）説明文を渡した画像では画像の下に説明文を出し、Ctrl+h / Ctrl+l で画像を替えると説明文も替わり、説明文の無い画像では出さない", async () => {
  const { press, shown } = await mount(urls, 0, [], "image", [
    "変更前の画面",
    undefined,
    "変更後の画面",
  ]);
  const dialog = screen.getByRole("dialog");
  const image = within(dialog).getByRole("img");
  const description = within(dialog).getByText("変更前の画面", { exact: true });
  const opened = {
    name: shown().name,
    text: dialog.textContent,
    below: (image.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  };
  press("l", { ctrlKey: true });
  const middle = { name: shown().name, text: dialog.textContent };
  press("l", { ctrlKey: true });
  const last = { name: shown().name, text: dialog.textContent };
  press("h", { ctrlKey: true });
  press("h", { ctrlKey: true });
  const back = { name: shown().name, text: dialog.textContent };

  expect({ opened, middle, last, back }).toEqual({
    opened: {
      name: "画像 1 / 3",
      text: "画像 1 / 3Ctrl+h 前の画像　Ctrl+l 次の画像　Esc 閉じる読み込み中変更前の画面",
      below: true,
    },
    middle: {
      name: "画像 2 / 3",
      text: "画像 2 / 3Ctrl+h 前の画像　Ctrl+l 次の画像　Esc 閉じる読み込み中",
    },
    last: {
      name: "画像 3 / 3",
      text: "画像 3 / 3Ctrl+h 前の画像　Ctrl+l 次の画像　Esc 閉じる読み込み中変更後の画面",
    },
    back: {
      name: "画像 1 / 3",
      text: "画像 1 / 3Ctrl+h 前の画像　Ctrl+l 次の画像　Esc 閉じる読み込み中変更前の画面",
    },
  });
});

it("（US-077）画像を読み込めないときも説明文を出す", async () => {
  await mount(["/images/missing.png"], 0, [], "image", ["見つからない画面"]);
  const dialog = screen.getByRole("dialog");
  fireEvent.error(within(dialog).getByRole("img"));

  expect({
    text: dialog.textContent,
    description: within(dialog).getByText("見つからない画面", { exact: true }).textContent,
  }).toEqual({
    text: "画像 1 / 1Esc 閉じる画像が見つかりません見つからない画面",
    description: "見つからない画面",
  });
});

it("（US-077）説明文が長くて収まらないときは、j / k で動かし、案内に「j / k 動かす」が増え、画像を替えるとスクロールの位置が先頭に戻る", async () => {
  areaOf(1000, 600);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(400);
  const { press } = await mount(urls.slice(0, 2), 0, [], "image", [
    "とても長い説明文",
    "別の長い説明文",
  ]);
  const dialog = screen.getByRole("dialog");
  const first = () => within(dialog).getByText("とても長い説明文", { exact: true });
  const opened = { hint: hint(), maxHeight: first().style.maxHeight };
  press("j");
  const down = first().scrollTop;
  press("k");
  const up = first().scrollTop;
  press("l");
  const horizontal = { left: first().scrollLeft, top: first().scrollTop };
  press("j");
  press("l", { ctrlKey: true });
  const second = within(dialog).getByText("別の長い説明文", { exact: true });
  const next = { hint: hint(), scrollTop: second.scrollTop, maxHeight: second.style.maxHeight };
  press("j");
  const nextDown = second.scrollTop;

  expect({ opened, down, up, horizontal, next, nextDown }).toEqual({
    opened: {
      hint: "Ctrl+h 前の画像　Ctrl+l 次の画像　j / k 動かす　Esc 閉じる",
      maxHeight: "180px",
    },
    down: 64,
    up: 0,
    horizontal: { left: 0, top: 0 },
    next: {
      hint: "Ctrl+h 前の画像　Ctrl+l 次の画像　j / k 動かす　Esc 閉じる",
      scrollTop: 0,
      maxHeight: "180px",
    },
    nextDown: 64,
  });
});

const diagrams = ["data:image/svg+xml,a", "data:image/svg+xml,b"];

function areaOf(width: number, height: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
}

function loadDiagram(width: number, height: number) {
  const image = within(screen.getByRole("dialog")).getByRole("img");
  Object.defineProperty(image, "naturalWidth", { value: width });
  Object.defineProperty(image, "naturalHeight", { value: height });
  act(() => {
    fireEvent.load(image);
  });
  return within(screen.getByRole("dialog")).getByRole("img");
}

it("Mermaid の図 2 つの並びで画像のモーダルを開くと「図 1 / 2」が出て、キーの案内は「Ctrl+h 前の図」「Ctrl+l 次の図」「Esc 閉じる」になり、図は ground の地の上に出る", async () => {
  areaOf(1000, 600);
  const { shown } = await mount(diagrams, 0, [], "diagram");
  const loading = screen.getByRole("dialog").textContent;
  const image = loadDiagram(200, 100);

  expect({
    loading,
    shown: shown(),
    hint: hint(),
    size: [image.style.width, image.style.height],
    ground: image.classList.contains("bg-ground"),
  }).toEqual({
    loading: "図 1 / 2Ctrl+h 前の図　Ctrl+l 次の図　Esc 閉じる",
    shown: { name: "図 1 / 2", src: diagrams[0] },
    hint: "Ctrl+h 前の図　Ctrl+l 次の図　Esc 閉じる",
    size: ["1000px", "500px"],
    ground: true,
  });
});

it("出す範囲に収まらない図をモーダルで開くと、図の上端が元の大きさで出て、j / l で下と右へ動き、Ctrl+l で次の図に替えると最初の位置に戻る", async () => {
  areaOf(1000, 600);
  const { press, shown } = await mount(diagrams, 0, [], "diagram");
  const image = loadDiagram(200, 1000);
  const scroller = image.parentElement!;
  const opened = {
    hint: hint(),
    image: [image.style.width, image.style.height],
    scroller: [scroller.style.width, scroller.style.height, scroller.scrollTop],
    ground: scroller.classList.contains("bg-ground"),
  };
  press("j");
  press("l");
  const moved = [scroller.scrollTop, scroller.scrollLeft];
  press("l", { ctrlKey: true });
  const next = loadDiagram(200, 1000).parentElement!;

  expect({ opened, moved, next: [shown().name, next.scrollTop, next.scrollLeft] }).toEqual({
    opened: {
      hint: "Ctrl+h 前の図　Ctrl+l 次の図　j / k / h / l 動かす　Esc 閉じる",
      image: ["200px", "1000px"],
      scroller: ["1000px", "600px", 0],
      ground: true,
    },
    moved: [64, 64],
    next: ["図 2 / 2", 0, 0],
  });
});

it("図を画像として読み込めなければ、図の場所に「図を出せませんでした」を出す", async () => {
  await mount(diagrams.slice(0, 1), 0, [], "diagram");
  const dialog = screen.getByRole("dialog");
  act(() => {
    fireEvent.error(within(dialog).getByRole("img"));
  });

  expect({ text: dialog.textContent, hint: hint() }).toEqual({
    text: "図 1 / 1Esc 閉じる図を出せませんでした",
    hint: "Esc 閉じる",
  });
});

const svgOf: Record<string, string> = {
  "graph TD\nA-->B": '<svg width="100%" viewBox="0 0 200 100"><text>A</text></svg>',
  "graph TB": '<svg width="100%" viewBox="0 0 200 1000"><text>TB</text></svg>',
  "graph LR": '<svg width="100%" viewBox="0 0 300 100"><text>LR</text></svg>',
};

async function mountDiagrams() {
  const controller = new BufferController();
  const md = (text: string, seq: number): LineInfo => ({ kind: "text", text, seq, markdown: true });
  const lines: LineInfo[] = [
    ...["```mermaid", "graph TD", "A-->B", "```", "間の文"].map((text) => md(text, 1)),
    ...["```mermaid", "graph TB", "```", "```mermaid", "graph ??", "```"].map((text) =>
      md(text, 1),
    ),
    ...["```mermaid", "graph LR", "```"].map((text) => md(text, 2)),
  ];
  render(
    <App
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "主" }]} onReady={() => {}} />}
      right={
        <Buffer
          side="right"
          lines={lines}
          onReady={() => {}}
          display={mermaidRenderer.of(async (code) => {
            const svg = svgOf[code];
            if (svg === undefined) throw new Error("Parse error");
            return svg;
          })}
        />
      }
    />,
  );
  const view = EditorView.findFromDOM(
    screen.getByRole("region", { name: "関連情報" }).querySelector<HTMLElement>(".cm-editor")!,
  )!;
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const enterAt = async (line: number) => {
    act(() => {
      controller.focus("right");
      controller.place("right", line, 0);
    });
    await act(async () => {
      fireEvent.keyDown(view.contentDOM, { key: "Enter" });
    });
  };
  const press = (key: string, extra = {}) =>
    act(() => {
      fireEvent.keyDown(view.contentDOM, { key, ...extra });
    });
  return { controller, view, enterAt, press };
}

it("（US-077）Mermaid のブロックの行で Enter を押すと、その図が画面に重ねたモーダルに大きく出て、画面に収まらない図はスクロールして読め、Ctrl+h / Ctrl+l で同じ発言かファイルのほかの図に替わる", async () => {
  const { controller, enterAt, press } = await mountDiagrams();
  const urls = [diagramImageUrl(svgOf["graph TD\nA-->B"]), diagramImageUrl(svgOf["graph TB"])];

  await enterAt(5);
  const entered = controller.snapshot().imageModal;
  areaOf(1000, 600);
  const scroller = loadDiagram(200, 1000).parentElement!;
  press("j");
  const scrolled = scroller.scrollTop;
  press("h", { ctrlKey: true });
  const previous = screen.getByRole("dialog").getAttribute("aria-label");
  press("l", { ctrlKey: true });

  expect({
    entered,
    scrolled,
    previous,
    next: screen.getByRole("dialog").getAttribute("aria-label"),
  }).toEqual({
    entered: { urls, index: 1, kind: "diagram" },
    scrolled: 64,
    previous: "図 1 / 2",
    next: "図 2 / 2",
  });
});

it("図を 1 回クリックすると閉じのフェンスの行へカーソルが移り、その行の Enter でも図のダブルクリックでも、その図からモーダルに出す。描けなかった図の行の Enter ではモーダルを開かない", async () => {
  const { controller, view, enterAt, press } = await mountDiagrams();
  const urls = [diagramImageUrl(svgOf["graph TD\nA-->B"]), diagramImageUrl(svgOf["graph TB"])];
  await enterAt(9);
  const failedLine = controller.snapshot().imageModal;
  const diagram = (index: number) => view.contentDOM.querySelectorAll(".cm-mermaid")[index];

  act(() => {
    fireEvent.click(diagram(1));
  });
  const clicked = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
  press("Enter");
  const entered = controller.snapshot().imageModal;
  act(() => controller.closeImageModal());
  act(() => {
    fireEvent.doubleClick(diagram(0).querySelector("svg")!);
  });

  expect({ failedLine, clicked, entered, opened: controller.snapshot().imageModal }).toEqual({
    failedLine: null,
    clicked: 7,
    entered: { urls, index: 1, kind: "diagram" },
    opened: { urls, index: 0, kind: "diagram" },
  });
});

it("画像を閉じるキーをすべて外しても Esc の案内と操作は残る", async () => {
  const { press, controller } = await mount([urls[0]], 0, [
    { context: "image-modal", keys: "<Esc>", to: null },
    { context: "image-modal", keys: "q", to: null },
  ]);
  expect(hint()).toBe("Esc 閉じる");
  press("Escape");
  expect(controller.snapshot().imageModal).toBeNull();
});

it("画像表示の xx の途中で背景を押すと、元のウィンドウの xx は最初の一打から受け取る", async () => {
  const { controller, press } = await mount(urls, 1, [
    { context: "image-modal", keys: "xx", to: { action: "image.next" } },
    { context: "normal", keys: "xx", to: { action: "tree.toggle" } },
  ]);
  const initial = controller.snapshot().treeOpen;
  press("x");
  expect(controller.snapshot().prefix).toBe("x");
  fireEvent.click(screen.getByRole("dialog"));
  press("x");
  expect(controller.snapshot().treeOpen).toBe(initial);
  press("x");
  expect(controller.snapshot().treeOpen).toBe(!initial);
});

it("添付画像で移動の途中に本文へ戻ると、入力欄の同じ移動キーの続きにはならない", async () => {
  const { controller } = await mount(urls, 1, [
    { context: "prompt-images", keys: "xx", to: { action: "prompt.image.next" } },
    { context: "prompt", keys: "xx", to: { action: "win.up" } },
  ]);
  act(() => {
    controller.closeImageModal();
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      pastedImages: [{ id: "a", url: urls[0] }],
      submit() {},
      close() {},
    });
  });
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  press("Escape");
  await act(() => controller.run("win.down"));
  press("x");
  expect(controller.snapshot().prefix).toBe("x");
  act(() => controller.focus("prompt"));
  press("x");
  expect(controller.snapshot().active).toBe("prompt");
  press("x");
  expect(controller.snapshot().active).toBe("main");
});

it("添付画像から本文へ戻る割り当てをすべて解除しても常設の Esc を案内する", async () => {
  const { controller } = await mount(urls, 1, [
    { context: "prompt-images", keys: "<C-w>k", to: null },
    { context: "prompt-images", keys: "<Esc>", to: null },
  ]);
  act(() => {
    controller.closeImageModal();
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      pastedImages: [{ id: "a", url: urls[0] }],
      submit() {},
      close() {},
    });
  });
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await act(() => controller.run("win.down"));
  expect(screen.getByText(/^h l 選ぶ/).textContent).toBe(
    "h l 選ぶ　d 外す　Enter 開く　Esc 本文へ",
  );
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.getByRole("textbox", { name: "指示" })).toHaveFocus();
});

it("分割ウィンドウの入力欄の画像の段で Ctrl+w H を押すと、その分割ウィンドウが左端へ移り、画像の段とフォーカスが残る", async () => {
  const controller = new BufferController({
    url: "/conversations/c1",
    navigate: vi.fn(),
  });
  await controller.openInNewSplit("horizontal", "/conversations/c2", "none");
  controller.focusSplit("w1");
  render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) => (
        <Frame title={`画面 ${id}`} side="main">
          <Buffer side="main" lines={[{ kind: "text", text: id }]} onReady={() => {}} />
        </Frame>
      )}
    />,
  );
  act(() =>
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      pastedImages: [{ id: "a", url: urls[0] }],
      submit: vi.fn(),
      close: vi.fn(),
    }),
  );
  const prompt = EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" })!)!;
  act(() => {
    fireEvent.keyDown(prompt.contentDOM, { key: "Escape" });
  });
  await act(async () => {
    await controller.run("win.down");
  });
  const imageRow = screen.getByRole("listbox", { name: "貼った画像" });
  expect(imageRow).toHaveFocus();
  act(() => {
    fireEvent.keyDown(imageRow, { key: "w", ctrlKey: true });
    fireEvent.keyDown(imageRow, { key: "H" });
  });
  expect({
    ids: controller.splitWindows.ids(),
    active: controller.snapshot().active,
    mode: controller.snapshot().mode,
    image: controller.snapshot().promptImage,
    focused: document.activeElement === imageRow,
  }).toEqual({
    ids: ["w1", "w2"],
    active: "prompt",
    mode: "IMAGE",
    image: "a",
    focused: true,
  });
});

it("画像表示、添付画像と入力欄の移動は未知の打鍵で中断し、Shift だけでは続けられる", async () => {
  const { controller, press } = await mount(urls, 0, [
    { context: "image-modal", keys: "xx", to: { action: "image.next" } },
    { context: "prompt-images", keys: "xx", to: { action: "prompt.image.prev" } },
    { context: "prompt", keys: "xx", to: { action: "win.up" } },
  ]);
  const type = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  for (const key of ["x", "PageDown", "x"]) press(key);
  expect(controller.snapshot().imageModal?.index).toBe(0);
  press("Shift");
  press("x");
  expect(controller.snapshot().imageModal?.index).toBe(1);
  act(() => {
    controller.closeImageModal();
    controller.openPrompt({
      label: "指示",
      target: "会話",
      verb: "送る",
      pastedImages: urls.map((url, id) => ({ id: String(id), url })),
      submit() {},
      close() {},
    });
  });
  type("Escape");
  await act(() => controller.run("win.down"));
  for (const key of ["x", "PageDown", "x"]) type(key);
  expect(controller.snapshot().promptImage).toBe("2");
  type("Shift");
  type("x");
  expect(controller.snapshot().promptImage).toBe("1");
  type("Escape");
  for (const key of ["x", "PageDown", "x"]) type(key);
  expect(controller.snapshot().active).toBe("prompt");
  type("Shift");
  type("x");
  expect(controller.snapshot().active).toBe("main");
});
