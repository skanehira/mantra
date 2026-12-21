import { expect, it } from "vite-plus/test";
import { Fireworks } from "./fireworks";

it("FIREWORKS_API_KEY が空白だけのときは、キーが無いとみなす", () => {
  const fireworks = new Fireworks({ apiKey: () => "   " });
  expect(fireworks.hasKey()).toBe(false);
  expect(fireworks.apiKey()).toBeNull();
});
