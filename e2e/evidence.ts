import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";

const evidenceDir = process.env.E2E_EVIDENCE_DIR;
let step = 0;

export async function capture(page: Page, state: string): Promise<void> {
  if (!evidenceDir) return;
  step += 1;
  mkdirSync(evidenceDir, { recursive: true });
  const slug =
    state
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "screen";
  const stamp = String(step).padStart(2, "0");
  let file = join(evidenceDir, `${stamp}-${slug}.png`);
  for (let suffix = 2; existsSync(file); suffix += 1)
    file = join(evidenceDir, `${stamp}-${slug}-${suffix}.png`);
  await page.screenshot({ path: file, fullPage: false });
  appendFileSync(
    join(evidenceDir, "screens.ndjson"),
    `${JSON.stringify({ step, state, file, width: page.viewportSize()?.width ?? 0 })}\n`,
  );
}
