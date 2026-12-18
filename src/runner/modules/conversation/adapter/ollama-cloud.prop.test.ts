import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { monthlyUsage } from "./ollama-cloud";

test.prop([fc.integer({ min: 1, max: 1000000 }), fc.nat(), fc.nat()])(
  "同じ月枠で残高が増えると使用率は上がらず、残高の減少分を十進数で計算する",
  (total, a, b) => {
    const percent = (balance: number) =>
      monthlyUsage(
        {
          included: {
            allowance_usd: total / 100,
            balance_usd: balance / 100,
            period: { from: "2026-12-01T00:00:00Z", until: "2027-01-01T00:00:00Z" },
          },
        },
        Date.UTC(2026, 11, 1),
      )!.percent;
    const x = a % (total + 1);
    const y = b % (total + 1);
    expect(percent(Math.min(x, y))).toBeGreaterThanOrEqual(percent(Math.max(x, y)));
    expect(percent(x)).toBeCloseTo(((total - x) * 100) / total, 10);
  },
);
