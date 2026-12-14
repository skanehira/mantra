import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createTempHome, removeTempHome } from "../../../../shared/db/test-helpers";
import { ensureVapidKey } from "./vapid-key";

it("vapid.json が無ければ持ち主だけが読める鍵を作り、あれば作り直さない", () => {
  const home = createTempHome();
  const path = join(home, "vapid.json");
  try {
    ensureVapidKey(home);
    const first = readFileSync(path, "utf8");
    ensureVapidKey(home);

    const keys = JSON.parse(first) as { publicKey: string; privateKey: string };
    expect({
      publicKey: Buffer.from(keys.publicKey, "base64url").length,
      privateKey: Buffer.from(keys.privateKey, "base64url").length,
      mode: statSync(path).mode & 0o777,
      kept: readFileSync(path, "utf8") === first,
    }).toEqual({ publicKey: 65, privateKey: 32, mode: 0o600, kept: true });
  } finally {
    removeTempHome(home);
  }
});
