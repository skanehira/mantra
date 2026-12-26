#!/usr/bin/env node
// 実アプリを Playwright で操作し、動作確認の証跡を png か webm に撮る。
// 使い方と終了コードは capture-evidence.sh にある。撮影の基準と確認は
// guidelines/core/verification.md「証跡の媒体」と references/evidence.md にある。
const fs = require("node:fs");
const {
  captureScreenshot,
  mainDisplayResolution,
  recordFlow,
} = require("../../../scripts/flow-capture.cjs");

function parseArgs(argv) {
  const positional = [];
  const options = { width: null, height: null, hold: null, selector: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--width") options.width = Number(argv[(i += 1)]);
    else if (argv[i] === "--height") options.height = Number(argv[(i += 1)]);
    else if (argv[i] === "--hold") options.hold = Number(argv[(i += 1)]);
    else if (argv[i] === "--selector") options.selector = argv[(i += 1)];
    else positional.push(argv[i]);
  }
  return { positional, options };
}

const { positional, options } = parseArgs(process.argv.slice(2));
const [url, stepsFile, out] = positional;
if (
  !url ||
  !stepsFile ||
  !out ||
  (options.width !== null && !(options.width > 0)) ||
  (options.height !== null && !(options.height > 0)) ||
  (options.hold !== null && !(options.hold > 0))
) {
  console.error(
    "usage: capture-evidence.cjs <URL> <steps.json> <出力 png|webm> [--width N] [--height N] [--hold ms] [--selector <CSS>]",
  );
  process.exit(2);
}
if (fs.existsSync(out)) {
  console.error(`output already exists: ${out}`);
  process.exit(2);
}

const display = mainDisplayResolution();
const width = options.width ?? display.width;
const height = options.height ?? Math.round((width * display.height) / display.width);

async function main() {
  const flow = JSON.parse(fs.readFileSync(stepsFile, "utf8"));
  if (!flow || !Array.isArray(flow.steps) || flow.steps.length === 0)
    throw new Error(`${stepsFile} has no steps`);
  if (flow.expect === undefined) throw new Error(`${stepsFile} has no expect`);
  const open = async (page) => {
    await page.goto(url, { waitUntil: "load" });
  };
  if (/\.webm$/i.test(out)) {
    const framesDir = out.replace(/\.webm$/i, ".frames");
    if (fs.existsSync(framesDir)) {
      console.error(`output already exists: ${framesDir}`);
      process.exit(2);
    }
    const result = await recordFlow({
      open,
      steps: flow.steps,
      expect: flow.expect,
      width,
      height,
      hold: options.hold ?? undefined,
      out,
      framesDir,
    });
    console.log(result.file);
    for (const frame of result.frames) console.log(frame);
    return;
  }
  const file = await captureScreenshot({
    open,
    steps: flow.steps,
    expect: flow.expect,
    out,
    width,
    height,
    selector: options.selector ?? undefined,
  });
  console.log(file);
}

main().catch((error) => {
  console.error(String(error).split("\n")[0]);
  process.exit(1);
});
