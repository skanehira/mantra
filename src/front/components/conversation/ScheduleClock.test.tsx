import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import type { ScheduleTaskSummary } from "../../../shared/schedule/task";
import type { InboxCard } from "../../../shared/inbox/schema";
import { ConversationScheduleClock, ScheduleClock } from "./ScheduleClock";
import { cardItem } from "../board/inbox-board";
import { fullMotion } from "../working-line";

const TZ = "Asia/Tokyo";
const NOW = Date.parse("2026-12-27T17:30:00+09:00");

const task = (id: string, overrides: Partial<ScheduleTaskSummary> = {}): ScheduleTaskSummary => ({
  id,
  title: `タスク ${id}`,
  frequency: "毎日 09:00",
  nextRunAt: Date.parse("2026-12-28T09:00:00+09:00"),
  ...overrides,
});

describe("PC の会話の見出しの時計", () => {
  it("結び付いた有効なタスクが無ければ何も出さない", () => {
    const { container } = render(
      <ScheduleClock tasks={[]} timeZone={TZ} now={() => NOW} openUrl={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("1 件なら押すとそのタスクの詳細を開く", () => {
    const openUrl = vi.fn();
    render(
      <ScheduleClock
        tasks={[task("t1", { title: "デプロイの確認" })]}
        timeZone={TZ}
        now={() => NOW}
        openUrl={openUrl}
      />,
    );
    const button = screen.getByRole("button", { name: "定期タスク 1 件" });
    fireEvent.click(button);
    expect(openUrl).toHaveBeenCalledWith("/schedule/t1");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("2 件以上なら一覧のポップオーバーを開き、選ぶと詳細を開き、Esc と外を押すと閉じてフォーカスを戻す", () => {
    const openUrl = vi.fn();
    render(
      <ScheduleClock
        tasks={[
          task("late", { title: "遅いタスク", nextRunAt: Date.parse("2026-12-28T12:00:00+09:00") }),
          task("early", {
            title: "早いタスク",
            frequency: "15 分ごと",
            nextRunAt: Date.parse("2026-12-27T18:00:00+09:00"),
          }),
        ]}
        timeZone={TZ}
        now={() => NOW}
        openUrl={openUrl}
      />,
    );
    const button = screen.getByRole("button", { name: "定期タスク 2 件" });
    fireEvent.click(button);
    const menu = screen.getByRole("menu", { name: "定期タスク" });
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    expect(items.map((item) => item.querySelector("span")?.textContent)).toEqual([
      "早いタスク",
      "遅いタスク",
    ]);
    expect(items[0]!.textContent).toBe("早いタスク15 分ごと · 次 12/27 18:00");
    expect(items[1]!.textContent).toBe("遅いタスク毎日 09:00 · 次 12/28 12:00");
    fireEvent.click(items[0]!);
    expect(openUrl).toHaveBeenCalledWith("/schedule/early");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it("会話の状態の scheduleTasks を読み、変わると時計を更新する", () => {
    let current = { data: { scheduleTasks: [] as ScheduleTaskSummary[] } };
    const listeners = new Set<() => void>();
    const session = {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      snapshot: () => current,
    };
    render(
      <ConversationScheduleClock
        session={session}
        timeZone={() => TZ}
        now={() => NOW}
        openUrl={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    act(() => {
      current = { data: { scheduleTasks: [task("t1")] } };
      listeners.forEach((listener) => listener());
    });
    expect(screen.getByRole("button", { name: "定期タスク 1 件" })).toBeInTheDocument();
  });
});

describe("一覧のカードの時計の印", () => {
  const card = (overrides: Partial<InboxCard> = {}): InboxCard => ({
    key: "conversation:c1",
    id: "c1",
    project: { id: "p", name: "shop-api" },
    title: "予約の変更画面を作る",
    sign: "instruction",
    section: "instruction",
    reason: "turn_ended",
    status: "返事を待っています",
    statusDetail: "",
    notice: "",
    stage: null,
    pullRequests: null,
    unread: false,
    lastActivityAt: NOW - 60_000,
    closedAt: null,
    designCompletedAt: null,
    doneAt: null,
    stageLabel: null,
    stageChangedAt: null,
    workDurationMs: null,
    workTime: null,
    threadAnswers: 0,
    activity: null,
    progress: null,
    tree: null,
    merge: null,
    prMerge: null,
    scheduleTasks: [
      task("early", { title: "デプロイの確認" }),
      task("late", { title: "見張りの PR チェック", frequency: "15 分ごと" }),
    ],
    scheduleTaskCount: 3,
    ...overrides,
  });
  const env = {
    now: NOW,
    showProject: false,
    runnerConnected: true,
    colorOf: () => "",
    motion: fullMotion,
    schedule: () => () => {},
    timeZone: () => TZ,
  };

  it("閉じていない会話に結び付いた有効なタスクがあれば印を出し、乗せるかフォーカスすると最大 2 件の吹き出しを出す", () => {
    const item = cardItem(card(), "reply", env);
    render(<>{item.content(false)}</>);
    const mark = screen.getByRole("img", { name: "定期タスク 3 件" });
    expect(mark).toBeInTheDocument();
    fireEvent.mouseEnter(mark);
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.textContent).toContain("デプロイの確認");
    expect(tooltip.textContent).toContain("毎日 09:00 · 次 12/28 09:00");
    expect(tooltip.textContent).toContain("見張りの PR チェック");
    expect(tooltip.textContent).toContain("ほか 1 件");
    expect(tooltip.querySelector("span.block.truncate.text-ink")?.textContent).toBe(
      "デプロイの確認",
    );
    expect(tooltip.querySelector("span.block.truncate.text-muted")?.textContent).toBe(
      "毎日 09:00 · 次 12/28 09:00",
    );
    fireEvent.mouseLeave(mark);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    fireEvent.focus(mark);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.blur(mark);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("吹き出しの次に実行する時刻は渡された now で年を判定する", () => {
    const item = cardItem(card(), "reply", {
      ...env,
      now: Date.parse("2027-01-01T00:00:00+09:00"),
    });
    render(<>{item.content(false)}</>);
    fireEvent.mouseEnter(screen.getByRole("img", { name: "定期タスク 3 件" }));
    expect(screen.getByRole("tooltip").textContent).toContain("毎日 09:00 · 次 2026/12/28 09:00");
  });

  it("完了の列でも閉じていない会話に結び付いた有効なタスクがあれば印を出す", () => {
    const item = cardItem(card({ closedAt: null }), "done", env);
    render(<>{item.content(false)}</>);
    expect(screen.getByRole("img", { name: "定期タスク 3 件" })).toBeInTheDocument();
  });

  it("閉じた会話と結び付いたタスクが無い会話には印を出さない", () => {
    const closed = cardItem(card({ closedAt: NOW }), "done", env);
    const first = render(<>{closed.content(false)}</>);
    expect(screen.queryByRole("img", { name: /定期タスク/ })).not.toBeInTheDocument();
    first.unmount();
    const none = cardItem(card({ scheduleTasks: [], scheduleTaskCount: 0 }), "reply", env);
    render(<>{none.content(false)}</>);
    expect(screen.queryByRole("img", { name: /定期タスク/ })).not.toBeInTheDocument();
  });
});
