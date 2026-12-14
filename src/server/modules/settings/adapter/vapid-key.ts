import { createECDH } from "node:crypto";
import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function ensureVapidKey(dataDirectory: string): void {
  const path = join(dataDirectory, "vapid.json");
  if (lstatSync(path, { throwIfNoEntry: false })) return;
  const keys = createECDH("prime256v1");
  keys.generateKeys();
  const scalar = keys.getPrivateKey();
  const privateKey = Buffer.alloc(32);
  scalar.copy(privateKey, privateKey.length - scalar.length);
  try {
    writeFileSync(
      path,
      JSON.stringify({
        publicKey: keys.getPublicKey().toString("base64url"),
        privateKey: privateKey.toString("base64url"),
      }),
      { flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
}
