import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";
import { BufferController } from "./controller";
import { Layout } from "./Layout";

describe("ステータス行の並び", () => {
  it("モードの札、つながらないことの表示、ステータスラインの文字列の順に並べる", () => {
    const controller = new BufferController();
    controller.update({ mode: "TERMINAL" });
    render(
      <Layout
        controller={controller}
        main={<div>ターミナル</div>}
        disconnected
        statusText="7d:78% →12/6 16:00"
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("TERMINALつながりません7d:78% →12/6 16:00");
  });

  it("（US-083）一覧とプロジェクトのボードでカードをマークしているあいだ、モードの札の右にマークの件数と移動先のカラムを出す", () => {
    const controller = new BufferController();
    controller.setBoardMarks("w1", { count: 2, targetLabel: "ペンディング" });
    render(
      <Layout controller={controller} main={<div>一覧</div>} statusText="7d:78% →12/6 16:00" />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "NORMALマーク 2 件 → ペンディング7d:78% →12/6 16:00",
    );
  });

  it("（US-083）移動先がマークしたカラムと同じときは件数だけを出し、マークが無いときは出さない", () => {
    const controller = new BufferController();
    controller.setBoardMarks("w1", { count: 1, targetLabel: null });
    render(<Layout controller={controller} main={<div>一覧</div>} />);
    expect(screen.getByRole("status").textContent).toBe("NORMALマーク 1 件");
    act(() => controller.setBoardMarks("w1", null));
    expect(screen.getByRole("status").textContent).toBe("NORMAL");
  });

  it("（US-100）リサイズモードのあいだはモードの札が RESIZE (地は accent) になり、終わると前のモードに戻る", () => {
    const controller = new BufferController();
    render(<Layout controller={controller} main={<div>一覧</div>} />);
    const badge = () => screen.getByRole("status").firstElementChild!;
    const shown = () => ({
      text: badge().textContent,
      accent: badge().classList.contains("bg-accent"),
    });
    expect(shown()).toEqual({ text: "NORMAL", accent: false });
    act(() => controller.update({ resize: "split" }));
    const resizing = shown();
    act(() => controller.update({ resize: null }));
    expect({ resizing, after: shown() }).toEqual({
      resizing: { text: "RESIZE", accent: true },
      after: { text: "NORMAL", accent: false },
    });
  });

  it("（US-083）ほかの分割ウィンドウを操作しているときは、そのボードのマークを出さない", async () => {
    const controller = new BufferController();
    controller.setBoardMarks("w1", { count: 2, targetLabel: "ペンディング" });
    await controller.openInNewSplit("vertical", "/b", "none");
    render(<Layout controller={controller} main={<div>一覧</div>} />);
    expect(screen.getByRole("status").textContent).toBe("NORMAL");
    act(() => {
      void controller.focusSplit("w1");
    });
    expect(screen.getByRole("status").textContent).toBe("NORMALマーク 2 件 → ペンディング");
  });
});
