#!/usr/bin/env node
// UI_SKETCH.html の 1 画面をヘッドレスの Chromium で開き、png か webm に撮る。
// png は `#screen=<id>` の画面を撮る。webm は `window.SKETCH_FLOWS` の流れを撮る
// (references/sketch-capture.md「スケッチの口」「動画で見せる」)。
// 画面は `#screen=<id>` で開き、スケッチが描いた画面の ID を `data-sketch-screen` に出す取り決めに頼る。
// ボタンを押して状態を作る方式にしないのは、スケッチのボタンには処理が無いことが多く、
// 押しても状態が変わらないまま撮れてしまうため。
//
// `--highlight <key>` を渡すと、`data-sketch-change="<key>:<説明>"` の要素に枠と説明のラベルを重ねる。
// png は撮る前に、webm は流れの最後の保持中に重ねる。
// 枠はスケッチの CSS ではなく撮影のときだけ重ねる。スケッチに枠を描くと、次の設計 PR の変更前の画像にも
// 前の変更の枠が写るため。key で絞るのも同じ理由で、残った前の印には枠を付けない。
//
// 出力先に既にファイルがあるときは撮らずに終了する。会話に出した画像と同じパスに上書きすると、
// ブラウザが前の画像をキャッシュしてリロードするまで古い画像を出し続けるため (references/sketch-capture.md)。
const fs = require("node:fs");
const { chromium } = require("playwright");
const {
  DEFAULT_HOLD,
  DEFAULT_STEP_WAIT,
  mainDisplayResolution,
  recordFlow,
} = require("../../../scripts/flow-capture.cjs");

function parseArgs(argv) {
  const positional = [];
  const options = { width: null, height: null, highlight: null, hold: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--width") options.width = Number(argv[(i += 1)]);
    else if (argv[i] === "--height") options.height = Number(argv[(i += 1)]);
    else if (argv[i] === "--highlight") options.highlight = argv[(i += 1)];
    else if (argv[i] === "--hold") options.hold = Number(argv[(i += 1)]);
    else positional.push(argv[i]);
  }
  return { positional, options };
}

const { positional, options } = parseArgs(process.argv.slice(2));
const [html, id, out] = positional;
if (
  !html ||
  !id ||
  !out ||
  (options.width !== null && !(options.width > 0)) ||
  (options.height !== null && !(options.height > 0)) ||
  (options.hold !== null && !(options.hold > 0)) ||
  options.highlight === undefined
) {
  console.error(
    "usage: capture-sketch.cjs <UI_SKETCH.html の絶対パス> <画面 ID またはフロー ID> <出力 png|webm> [--width N] [--height N] [--highlight <key>] [--hold ms]",
  );
  process.exit(2);
}
if (fs.existsSync(out)) {
  console.error(`output already exists: ${out}`);
  process.exit(2);
}

/** 印の付いた要素に枠とラベルを重ね、重ねた数を返す (ブラウザの中で動く)。 */
function drawHighlights({ screen, key, anyScreen }) {
  const prefix = `${key}:`;
  const roots = anyScreen
    ? [...document.querySelectorAll("[data-sketch-screen]")]
    : [document.querySelector(`[data-sketch-screen="${screen}"]`)].filter(Boolean);
  // モーダルの背景の下に隠れた要素 (中心に別の要素が重なっているもの) には枠を付けない。
  // 付けると、見えていない要素の枠がモーダルの上に浮いて写る。
  // elementFromPoint は表示領域の外では null を返すので、測る前にその要素まで動かす。
  const visibleOnTop = (el) => {
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && (el === hit || el.contains(hit));
  };
  const targets = roots
    .flatMap((root) => [...root.querySelectorAll("[data-sketch-change]")])
    .filter((el) => el.getAttribute("data-sketch-change").startsWith(prefix) && visibleOnTop(el));
  const color = "#e11d48";
  for (const el of targets) {
    const label = el.getAttribute("data-sketch-change").slice(prefix.length);
    const r = el.getBoundingClientRect();
    const box = document.createElement("div");
    Object.assign(box.style, {
      position: "absolute",
      left: `${r.left + scrollX - 4}px`,
      top: `${r.top + scrollY - 4}px`,
      width: `${r.width + 8}px`,
      height: `${r.height + 8}px`,
      border: `3px solid ${color}`,
      borderRadius: "6px",
      pointerEvents: "none",
      zIndex: "2147483647",
      boxSizing: "border-box",
    });
    document.body.appendChild(box);
    if (label === "") continue;
    const tag = document.createElement("div");
    tag.textContent = label;
    Object.assign(tag.style, {
      position: "absolute",
      background: color,
      color: "#fff",
      font: "bold 12px/1.4 sans-serif",
      padding: "2px 6px",
      borderRadius: "4px",
      whiteSpace: "nowrap",
      pointerEvents: "none",
      zIndex: "2147483647",
    });
    document.body.appendChild(tag);
    // ラベルは枠の上辺にまたがせて右端に寄せる。枠の真上に置くと、左上にあることの多い見出しや
    // 項目名に重なって読めなくなるため。画面の上端からはみ出すときだけ枠の下辺に置く。
    const straddle = r.top - 4 - tag.offsetHeight / 2;
    // 測る前にスクロールしているので、画面の位置もここで測り直す (表示領域の座標で比べるため)
    const root = el.closest("[data-sketch-screen]") ?? document.body;
    const rootTop = root.getBoundingClientRect().top;
    const top = straddle >= rootTop ? straddle : r.bottom + 4 - tag.offsetHeight / 2;
    tag.style.top = `${top + scrollY}px`;
    tag.style.left = `${r.right + scrollX + 4 - tag.offsetWidth - 8}px`;
  }
  return targets.length;
}

async function shootScreen(width) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = [];
    const pageError = new Promise((resolve) => page.once("pageerror", () => resolve("error")));
    page.on("pageerror", (error) => errors.push(String(error).split("\n")[0]));
    await page.goto(`file://${html}#screen=${encodeURIComponent(id)}`);
    // 描いた画面の ID で待つ。知らない ID をスケッチが既定の画面に落としても、ここで時間切れになる。
    const target = page.locator(`[data-sketch-screen="${id}"]`);
    const wait = target.waitFor({ state: "visible", timeout: 30000 });
    const outcome = await Promise.race([
      wait.then(
        () => "visible",
        (error) => ({ error }),
      ),
      pageError,
    ]);
    if (errors.length > 0) {
      console.error(`page error: ${errors.join(" / ")}`);
      process.exitCode = 1;
      return;
    }
    if (outcome !== "visible") throw outcome.error;
    await page.evaluate(() => (document.fonts ? document.fonts.ready : null));
    if (errors.length > 0) {
      console.error(`page error: ${errors.join(" / ")}`);
      process.exitCode = 1;
      return;
    }
    if (options.highlight !== null) {
      const count = await page.evaluate(drawHighlights, { screen: id, key: options.highlight });
      // 印の付け忘れや key の打ち間違いで、枠の無い画像を「枠つき」として出さない
      if (count === 0) {
        console.error(`no element with data-sketch-change="${options.highlight}:..." in ${id}`);
        process.exitCode = 1;
        return;
      }
    }
    await target.screenshot({ path: out });
    console.log(out);
  } finally {
    await browser.close();
  }
}

async function readSketch() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    const pageError = new Promise((resolve) => page.once("pageerror", () => resolve("error")));
    page.on("pageerror", (error) => errors.push(String(error).split("\n")[0]));
    await page.goto(`file://${html}`);
    const handle = await Promise.race([
      page.waitForFunction(() => window.SKETCH_FLOWS, null, { timeout: 30000 }).catch(() => null),
      pageError,
    ]);
    if (errors.length > 0) throw new Error(`page error: ${errors.join(" / ")}`);
    if (!handle || handle === "error") throw new Error(`no window.SKETCH_FLOWS in ${html}`);
    return await handle.evaluate(() => ({
      flows: window.SKETCH_FLOWS,
      screens: Array.isArray(window.SKETCH_SCREENS) ? window.SKETCH_SCREENS : [],
    }));
  } finally {
    await browser.close();
  }
}

async function recordSketchFlow() {
  const framesDir = out.replace(/\.webm$/i, ".frames");
  if (fs.existsSync(framesDir)) {
    console.error(`output already exists: ${framesDir}`);
    process.exit(2);
  }
  const { flows, screens } = await readSketch();
  const flow = flows[id];
  if (!flow) throw new Error(`no flow "${id}" in window.SKETCH_FLOWS`);
  if (typeof flow.screen !== "string" || flow.screen === "")
    throw new Error(`flow "${id}" has no screen`);
  if (flow.expect === undefined) throw new Error(`flow "${id}" has no expect`);
  if (!Array.isArray(flow.steps) || flow.steps.length === 0)
    throw new Error(`flow "${id}" has no steps`);
  const screen = screens.find((item) => (typeof item === "string" ? item : item.id) === flow.screen);
  const screenWidth = screen && typeof screen === "object" ? screen.width : null;
  const phone = typeof screenWidth === "number" && screenWidth <= 500;
  const display = mainDisplayResolution();
  const width = options.width ?? flow.width ?? (phone ? screenWidth : display.width);
  const height =
    options.height ??
    flow.height ??
    (phone ? 780 : Math.round((width * display.height) / display.width));
  const result = await recordFlow({
    open: async (page) => {
      await page.goto(`file://${html}#screen=${encodeURIComponent(flow.screen)}`);
      await page
        .locator(`[data-sketch-screen="${flow.screen}"]`)
        .first()
        .waitFor({ state: "visible", timeout: 30000 });
      await page.evaluate(() => (document.fonts ? document.fonts.ready : null));
    },
    steps: flow.steps,
    expect: flow.expect,
    width,
    height,
    hold: options.hold ?? DEFAULT_HOLD,
    stepWait: DEFAULT_STEP_WAIT,
    highlight:
      options.highlight === null
        ? null
        : async (page) => {
            const count = await page.evaluate(drawHighlights, {
              screen: flow.screen,
              key: options.highlight,
              anyScreen: true,
            });
            if (count === 0)
              throw new Error(
                `no element with data-sketch-change="${options.highlight}:..." in ${flow.screen}`,
              );
            return count;
          },
    out,
    framesDir,
  });
  console.log(result.file);
  for (const frame of result.frames) console.log(frame);
}

(async () => {
  if (/\.webm$/i.test(out)) {
    await recordSketchFlow();
    return;
  }
  await shootScreen(options.width ?? 1280);
})().catch((error) => {
  console.error(String(error).split("\n")[0]);
  process.exit(1);
});
