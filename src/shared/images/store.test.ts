import sharp from "sharp";
import { expect, it } from "vite-plus/test";
import { createTempHome, openMigratedDatabase, removeTempHome } from "../db/test-helpers";
import { deleteConversationImages, hashImageBytes, readImageBlob, saveImage } from "./store";

async function fixture() {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  database.sqlite
    .prepare("INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c1','p','chat','/')")
    .run();
  database.sqlite
    .prepare("INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c2','p','chat','/')")
    .run();
  return {
    database,
    close() {
      database.close();
      removeTempHome(home);
    },
  };
}

async function validPng() {
  return sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 200, g: 100, b: 50 } },
  })
    .png()
    .toBuffer();
}

it("PNG は画素を変えない WebP に変換して保存し、同じ中身は 1 つの塊にまとめる", async () => {
  const f = await fixture();
  try {
    const png = await validPng();
    const webp = await sharp(png).webp({ lossless: true, effort: 4 }).toBuffer();
    const first = await saveImage(f.database.sqlite, "c1", "img1", "image/png", png, 1000);
    const second = await saveImage(f.database.sqlite, "c2", "img2", "image/png", png, 2000);
    expect(first).toEqual({ mediaType: "image/webp", bytes: webp.length });
    expect(second).toEqual(first);
    expect(readImageBlob(f.database.sqlite, "c1", "img1")).toEqual({
      mediaType: "image/webp",
      data: webp,
    });
    expect(readImageBlob(f.database.sqlite, "c2", "img2")).toEqual({
      mediaType: "image/webp",
      data: webp,
    });
    expect(readImageBlob(f.database.sqlite, "c1", "img2")).toBeNull();
    expect(f.database.sqlite.prepare("SELECT hash, bytes FROM image_blobs").all()).toEqual([
      { hash: hashImageBytes(webp), bytes: webp.length },
    ]);
  } finally {
    f.close();
  }
});

it("PNG 以外はそのまま保存し、PNG として読めない入力は元のまま残す", async () => {
  const f = await fixture();
  try {
    const gif = Buffer.from("GIF89a");
    expect(await saveImage(f.database.sqlite, "c1", "g", "image/gif", gif, 1000)).toEqual({
      mediaType: "image/gif",
      bytes: gif.length,
    });
    expect(readImageBlob(f.database.sqlite, "c1", "g")).toEqual({
      mediaType: "image/gif",
      data: gif,
    });
    const broken = Buffer.from("not a png");
    expect(await saveImage(f.database.sqlite, "c1", "b", "image/png", broken, 1000)).toEqual({
      mediaType: "image/png",
      bytes: broken.length,
    });
    expect(readImageBlob(f.database.sqlite, "c1", "b")?.data).toEqual(broken);
  } finally {
    f.close();
  }
});

it("同じ会話の同じ画像 ID は保存せず、会話を消すと参照の無い塊も消す", async () => {
  const f = await fixture();
  try {
    const gif = Buffer.from("GIF89a");
    await saveImage(f.database.sqlite, "c1", "same", "image/gif", gif, 1000);
    await expect(
      saveImage(f.database.sqlite, "c1", "same", "image/gif", gif, 2000),
    ).rejects.toThrow();
    await saveImage(f.database.sqlite, "c2", "same", "image/gif", gif, 2000);

    deleteConversationImages(f.database.sqlite, "c1");
    expect(readImageBlob(f.database.sqlite, "c1", "same")).toBeNull();
    expect(readImageBlob(f.database.sqlite, "c2", "same")?.data).toEqual(gif);
    expect(f.database.sqlite.prepare("SELECT count(*) AS n FROM image_blobs").get()).toEqual({
      n: 1,
    });

    deleteConversationImages(f.database.sqlite, "c2");
    expect(f.database.sqlite.prepare("SELECT count(*) AS n FROM image_blobs").get()).toEqual({
      n: 0,
    });
  } finally {
    f.close();
  }
});
