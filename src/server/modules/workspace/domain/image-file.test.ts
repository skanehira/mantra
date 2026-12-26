import { describe, expect, it } from "vite-plus/test";
import { imageExtensionError, imageSizeError, imageType } from "./image-file";

const bytes = (...parts: (number[] | string)[]) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? Array.from(part, (char) => char.charCodeAt(0)) : part,
    ),
  );

describe("画像のファイルの判定", () => {
  it.each([
    {
      name: "PNG",
      head: bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      type: "image/png",
    },
    { name: "JPEG", head: bytes([0xff, 0xd8, 0xff, 0xe0]), type: "image/jpeg" },
    { name: "GIF87a", head: bytes("GIF87a", [1]), type: "image/gif" },
    { name: "GIF89a", head: bytes("GIF89a", [1]), type: "image/gif" },
    { name: "WebP", head: bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "), type: "image/webp" },
    { name: "WebM", head: bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42]), type: "video/webm" },
    {
      name: "MP4",
      head: bytes([0, 0, 0, 0x20], "ftypisom", [0, 0, 2, 0]),
      type: "video/mp4",
    },
  ])("先頭のバイト列が $name なら、その形式に決まる", ({ head, type }) => {
    expect(imageType(head)).toBe(type);
  });

  it.each([
    { name: "文字", head: bytes("hello, png") },
    {
      name: "PNG の印が 1 バイト欠けたもの",
      head: bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a]),
    },
    { name: "RIFF でも WEBP でないもの", head: bytes("RIFF", [1, 2, 3, 4], "WAVE") },
    { name: "EBML の印が 1 バイト欠けたもの", head: bytes([0x1a, 0x45, 0xdf, 0x00, 0x01]) },
    { name: "ftyp が 5 バイト目から始まらないもの", head: bytes("ftypisom") },
  ])("先頭のバイト列が $name なら、画像の形式に決まらない", ({ head }) => {
    expect(imageType(head)).toBeNull();
  });

  it.each([
    "a.png",
    "a.jpg",
    "a.jpeg",
    "a.gif",
    "a.webp",
    "a.webm",
    "a.mp4",
    "/x/SHOT.PNG",
    "/x/CLIP.WEBM",
    "/x/CLIP.MP4",
  ])("拡張子が画像か動画の %s は通す", (path) => {
    expect(imageExtensionError(path)).toBeNull();
  });

  it.each(["a.svg", "a.mov", "png", "/x/a.png.txt"])(
    "拡張子が画像でも動画でもない %s は拒む",
    (path) => {
      expect(imageExtensionError(path)).toEqual({
        code: "invalid_input",
        message: `画像のファイルではありません: ${path}`,
      });
    },
  );

  it("20,971,520 バイトちょうどは通し、1 バイト超えれば拒む", () => {
    expect(imageSizeError("a.png", 20_971_520)).toBeNull();
    expect(imageSizeError("a.png", 20_971_521)).toEqual({
      code: "invalid_input",
      message: "画像が大きすぎます (上限 20 MB): a.png",
    });
  });
});
