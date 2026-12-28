import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { allowsClientAddress, allowsRequestAuthority } from "./network-access";

const octet = fc.integer({ min: 0, max: 255 });

test.prop([fc.integer({ min: 64, max: 127 }), octet, octet])(
  "Tailscale IPv4 の範囲全体を通す",
  (second, third, fourth) => {
    const address = ["100", second, third, fourth].join(".");
    expect(allowsClientAddress(address)).toBe(true);
    expect(allowsClientAddress("::ffff:" + address)).toBe(true);
  },
);

test.prop([octet, octet, octet])(
  "プライベート IPv4 10.0.0.0/8 の範囲全体を通す",
  (second, third, fourth) => {
    const address = ["10", second, third, fourth].join(".");
    expect(allowsClientAddress(address)).toBe(true);
    expect(allowsClientAddress("::ffff:" + address)).toBe(true);
  },
);

test.prop([fc.integer({ min: 16, max: 31 }), octet, octet])(
  "プライベート IPv4 172.16.0.0/12 の範囲全体を通す",
  (second, third, fourth) => {
    const address = ["172", second, third, fourth].join(".");
    expect(allowsClientAddress(address)).toBe(true);
    expect(allowsClientAddress("::ffff:" + address)).toBe(true);
  },
);

test.prop([octet, octet])("プライベート IPv4 192.168.0.0/16 の範囲全体を通す", (third, fourth) => {
  const address = ["192", "168", third, fourth].join(".");
  expect(allowsClientAddress(address)).toBe(true);
  expect(allowsClientAddress("::ffff:" + address)).toBe(true);
});

it.each([
  "10.0.0.0",
  "10.255.255.255",
  "172.16.0.0",
  "172.31.255.255",
  "192.168.0.0",
  "192.168.255.255",
  "100.64.0.0",
  "100.127.255.255",
])("接続範囲の境界 %s と ::ffff: 付きの形を通す", (address) => {
  expect(allowsClientAddress(address)).toBe(true);
  expect(allowsClientAddress("::ffff:" + address)).toBe(true);
});

it.each(["127.0.0.1", "::1"])("ループバックの %s を通す", (address) => {
  expect(allowsClientAddress(address)).toBe(true);
});

it.each([
  "9.255.255.255",
  "11.0.0.0",
  "172.15.255.255",
  "172.32.0.0",
  "192.167.255.255",
  "192.169.0.0",
  "100.63.255.255",
  "100.128.0.0",
  "8.8.8.8",
  "::2",
  "invalid",
  undefined,
])("接続範囲に含まれない %s を拒否する", (address) => {
  expect(allowsClientAddress(address)).toBe(false);
});

const names = new Set(["macstudio", "macstudio.local", "macstudio.tailnet.ts.net"]);

it.each(["localhost:5173", "127.0.0.1:5173", "[::1]:5173", "macstudio:5173"])(
  "端末の名前とリテラル IP で指定した %s は開ける",
  (authority) => {
    expect(allowsRequestAuthority(authority, names)).toBe(true);
  },
);

it.each(["other.example.invalid:5173", "macstudio.other.invalid", "other@macstudio", undefined])(
  "端末と関係ないホスト %s は開けない",
  (authority) => {
    expect(allowsRequestAuthority(authority, names)).toBe(false);
  },
);
