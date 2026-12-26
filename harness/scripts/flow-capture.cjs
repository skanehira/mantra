// 操作の流れを Playwright で撮る共通の処理。使い方と終了コードは呼び出し側のスクリプトにある。
// 撮影の基準と確認は guidelines/core/verification.md「証跡の媒体」にある。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_SECONDS = 10;
const DEFAULT_STEP_WAIT = 400;
const DEFAULT_HOLD = 1200;
const DEFAULT_EXPECT_TIMEOUT = 5000;

function defaultExpectTimeout() {
  const value = Number(process.env.CAPTURE_EXPECT_TIMEOUT_MS);
  return value > 0 ? value : DEFAULT_EXPECT_TIMEOUT;
}

function mainDisplayResolution() {
  try {
    if (process.platform === "darwin") {
      const out = execFileSync("system_profiler", ["SPDisplaysDataType"], {
        encoding: "utf8",
        timeout: 8000,
      });
      const lines = out.split(/\r?\n/);
      const main = lines.findIndex((line) => /Main Display:\s*Yes/.test(line));
      if (main >= 0) {
        const indent = lines[main].search(/\S/);
        let block = lines[main];
        for (
          let i = main - 1;
          i >= 0 && lines[i].trim() !== "" && lines[i].search(/\S/) >= indent;
          i -= 1
        )
          block = `${lines[i]}\n${block}`;
        for (
          let i = main + 1;
          i < lines.length && lines[i].trim() !== "" && lines[i].search(/\S/) >= indent;
          i += 1
        )
          block += `\n${lines[i]}`;
        const match =
          block.match(/UI Looks like:\s*(\d+)\s*x\s*(\d+)/) ||
          block.match(/Resolution:\s*(\d+)\s*x\s*(\d+)/);
        if (match) return { width: Number(match[1]), height: Number(match[2]) };
      }
    }
  } catch {}
  return { width: 1280, height: 800 };
}

function installOverlay() {
  const color = "#e11d48";
  const keyNames = {
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    ArrowDown: "↓",
    Escape: "Esc",
    " ": "Space",
    Backspace: "Backspace",
    Delete: "Del",
    Tab: "Tab",
    Enter: "Enter",
  };
  const keyLabel = (event) => {
    const key = keyNames[event.key] ?? event.key;
    const mods = [];
    if (event.ctrlKey) mods.push("Ctrl");
    if (event.metaKey) mods.push("Cmd");
    if (event.altKey) mods.push("Alt");
    if (event.shiftKey) mods.push("Shift");
    return [...mods, key].join("+");
  };
  window.addEventListener(
    "pointerdown",
    (event) => {
      const ring = document.createElement("div");
      Object.assign(ring.style, {
        position: "fixed",
        left: `${event.clientX - 14}px`,
        top: `${event.clientY - 14}px`,
        width: "28px",
        height: "28px",
        border: `3px solid ${color}`,
        borderRadius: "50%",
        pointerEvents: "none",
        zIndex: "2147483647",
        boxSizing: "border-box",
      });
      document.body.appendChild(ring);
      ring
        .animate(
          [
            { transform: "scale(.4)", opacity: 1 },
            { transform: "scale(1.6)", opacity: 0 },
          ],
          { duration: 450, easing: "ease-out" },
        )
        .addEventListener("finish", () => ring.remove());
    },
    true,
  );
  let badge = null;
  let badgeTimer = 0;
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.repeat) return;
      if (!badge) {
        badge = document.createElement("div");
        Object.assign(badge.style, {
          position: "fixed",
          right: "16px",
          bottom: "16px",
          background: color,
          color: "#fff",
          font: "bold 14px/1.4 sans-serif",
          padding: "4px 10px",
          borderRadius: "6px",
          pointerEvents: "none",
          zIndex: "2147483647",
        });
        document.body.appendChild(badge);
      }
      badge.textContent = keyLabel(event);
      badge.style.display = "block";
      clearTimeout(badgeTimer);
      badgeTimer = setTimeout(() => {
        badge.style.display = "none";
      }, 900);
    },
    true,
  );
}

function attachErrorListeners(page, errors) {
  let signal;
  const errorSignal = new Promise((resolve) => {
    signal = resolve;
  });
  const record = (message) => {
    errors.push(message);
    signal();
  };
  page.on("pageerror", (error) => record(String(error).split("\n")[0]));
  page.on("console", (message) => {
    if (message.type() === "error") record(message.text().split("\n")[0]);
  });
  return errorSignal;
}

async function waitOrError(task, errorSignal, errors) {
  const outcome = await Promise.race([
    task.then(
      (value) => ({ kind: "done", value }),
      (error) => ({ kind: "error", error }),
    ),
    errorSignal.then(() => ({ kind: "signal" })),
  ]);
  if (outcome.kind === "signal" || errors.length > 0)
    throw new Error(`page error: ${errors.join(" / ")}`);
  if (outcome.kind === "error") throw outcome.error;
  return outcome.value;
}

async function waitForExpect(page, expect, timeout) {
  if (typeof expect === "string") {
    await page.getByText(expect, { exact: false }).first().waitFor({ state: "visible", timeout });
    return;
  }
  if (expect && typeof expect === "object") {
    if (typeof expect.text === "string") {
      await page
        .getByText(expect.text, { exact: false })
        .first()
        .waitFor({ state: "visible", timeout });
      return;
    }
    if (typeof expect.selector === "string") {
      await page.locator(expect.selector).first().waitFor({ state: "visible", timeout });
      return;
    }
  }
  throw new Error("expect must be a string, { text }, or { selector }");
}

async function runSteps(page, steps, startedAt, stepWait) {
  const times = [];
  for (const [index, step] of steps.entries()) {
    if (step === null || typeof step !== "object")
      throw new Error(`step ${index + 1} is not an object`);
    const action = ["click", "fill", "type", "press", "hover", "drag", "goto"].find(
      (name) => step[name] !== undefined,
    );
    if (!action) {
      if (typeof step.wait === "number") {
        await page.waitForTimeout(step.wait);
        times.push({ label: `step${index + 1}`, t: (Date.now() - startedAt) / 1000 });
        continue;
      }
      throw new Error(`unknown step ${index + 1}: ${JSON.stringify(step)}`);
    }
    if (action === "click") await page.locator(step.click).first().click();
    else if (action === "fill") await page.locator(step.fill).first().fill(step.text ?? "");
    else if (action === "type") await page.keyboard.type(step.type);
    else if (action === "press") await page.keyboard.press(step.press);
    else if (action === "hover") await page.locator(step.hover).first().hover();
    else if (action === "drag") {
      const from = page.locator(step.drag.from).first();
      const to = page.locator(step.drag.to).first();
      await from.dragTo(to);
    } else if (action === "goto") await page.goto(step.goto, { waitUntil: "load" });
    await page.waitForTimeout(typeof step.wait === "number" ? step.wait : stepWait);
    times.push({ label: `step${index + 1}`, t: (Date.now() - startedAt) / 1000 });
  }
  return times;
}

async function extractFrames(browser, videoFile, framesDir, width, height, stepTimes) {
  const helper = path.join(path.dirname(videoFile), "frame.html");
  fs.writeFileSync(
    helper,
    '<!DOCTYPE html><html><body style="margin:0;background:#000"><video muted style="display:block"></video></body></html>',
  );
  const page = await browser.newPage({ viewport: { width, height } });
  try {
    await page.goto(`file://${helper}`);
    const meta = await page.evaluate(async (src) => {
      const video = document.querySelector("video");
      video.src = src;
      await new Promise((resolve, reject) => {
        video.onloadedmetadata = resolve;
        video.onerror = () => reject(new Error("video error"));
      });
      return {
        duration: video.duration,
        width: video.videoWidth,
        height: video.videoHeight,
      };
    }, `file://${videoFile}`);
    if (!Number.isFinite(meta.duration) || meta.duration <= 0)
      throw new Error("video metadata is invalid");
    const candidates = [
      { label: "start", t: 0.15 },
      ...stepTimes.map(({ label, t }) => ({ label, t })),
      { label: "end", t: Math.max(0, meta.duration - 0.15) },
    ];
    const times = [];
    for (const candidate of candidates) {
      const t = Math.min(Math.max(candidate.t, 0), Math.max(0, meta.duration - 0.05));
      if (times.some((existing) => Math.abs(existing.t - t) < 0.08)) continue;
      times.push({ label: candidate.label, t });
    }
    fs.mkdirSync(framesDir, { recursive: true });
    const frames = [];
    for (const [index, { label, t }] of times.entries()) {
      await page.evaluate(async (time) => {
        const video = document.querySelector("video");
        if (Math.abs(video.currentTime - time) < 0.001) return;
        video.currentTime = time;
        await new Promise((resolve) => {
          video.onseeked = resolve;
        });
      }, t);
      const file = path.join(
        framesDir,
        `${String(index + 1).padStart(2, "0")}-${label}.png`,
      );
      await page.locator("video").screenshot({ path: file });
      frames.push(file);
    }
    return { frames, width: meta.width, height: meta.height, duration: meta.duration };
  } finally {
    await page.close();
  }
}

async function recordFlow(options) {
  const {
    open,
    steps = [],
    expect,
    width,
    height,
    hold = DEFAULT_HOLD,
    highlight,
    out,
    framesDir,
    stepWait = DEFAULT_STEP_WAIT,
    expectTimeout = defaultExpectTimeout(),
  } = options;
  if (fs.existsSync(out)) throw new Error(`output already exists: ${out}`);
  if (fs.existsSync(framesDir)) throw new Error(`output already exists: ${framesDir}`);
  let dir;
  let browser;
  let context;
  try {
    browser = await chromium.launch();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "flow-capture-"));
    context = await browser.newContext({
      viewport: { width, height },
      recordVideo: { dir, size: { width, height } },
    });
    const page = await context.newPage();
    const errors = [];
    const startedAt = Date.now();
    const errorSignal = attachErrorListeners(page, errors);
    const { stepTimes } = await waitOrError(
      (async () => {
        await open(page);
        await page.evaluate(installOverlay);
        await page.waitForTimeout(300);
        const stepTimes = await runSteps(page, steps, startedAt, stepWait);
        if (expect !== undefined) await waitForExpect(page, expect, expectTimeout);
        if (highlight) {
          const count = await highlight(page);
          if (count === 0) throw new Error("highlight target not found");
        }
        await page.waitForTimeout(hold);
        return { stepTimes };
      })(),
      errorSignal,
      errors,
    );
    const elapsed = (Date.now() - startedAt) / 1000;
    if (errors.length > 0) throw new Error(`page error: ${errors.join(" / ")}`);
    if (elapsed > MAX_SECONDS)
      throw new Error(`flow is too long: ${elapsed.toFixed(1)} s (max ${MAX_SECONDS} s)`);
    const video = page.video();
    await context.close();
    context = null;
    const src = await video.path();
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(src, out);
    const size = fs.statSync(out).size;
    if (size > MAX_BYTES) {
      fs.rmSync(out, { force: true });
      throw new Error(`output is too large: ${size} bytes (max ${MAX_BYTES} bytes)`);
    }
    const result = await extractFrames(browser, src, framesDir, width, height, stepTimes);
    return { file: out, ...result };
  } catch (error) {
    if (context) await context.close().catch(() => {});
    throw error;
  } finally {
    if (browser) await browser.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function captureScreenshot(options) {
  const {
    open,
    steps = [],
    expect,
    out,
    width,
    height,
    selector,
    stepWait = DEFAULT_STEP_WAIT,
    expectTimeout = defaultExpectTimeout(),
  } = options;
  if (fs.existsSync(out)) throw new Error(`output already exists: ${out}`);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    const startedAt = Date.now();
    const errorSignal = attachErrorListeners(page, errors);
    await waitOrError(
      (async () => {
        await open(page);
        await runSteps(page, steps, startedAt, stepWait);
        if (expect !== undefined) await waitForExpect(page, expect, expectTimeout);
      })(),
      errorSignal,
      errors,
    );
    if (errors.length > 0) throw new Error(`page error: ${errors.join(" / ")}`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (selector) await page.locator(selector).first().screenshot({ path: out });
    else await page.screenshot({ path: out, fullPage: false });
    return out;
  } finally {
    await browser.close();
  }
}

module.exports = {
  DEFAULT_HOLD,
  DEFAULT_STEP_WAIT,
  MAX_BYTES,
  MAX_SECONDS,
  captureScreenshot,
  mainDisplayResolution,
  recordFlow,
};
