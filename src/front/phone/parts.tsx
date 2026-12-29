import {
  Fragment,
  useId,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: シートを開いているあいだ Esc を画面全体で受ける
import { useEffect } from "react";
import { NfIcon, type NfIconName } from "../components/NfIcon";
import { highlightParts } from "../lib/conversation/search-picker";
import type { PhoneNavigation, PhoneSheet, PhoneTab } from "./routes";
import { tabUrls } from "./routes";

const clip = "min-w-0 truncate whitespace-nowrap";
const highlightStyle: CSSProperties = {
  backgroundColor: "color-mix(in srgb, var(--color-accent) 25%, transparent)",
};

export function HighlightedText({ text, terms }: { text: string; terms: readonly string[] }) {
  return (
    <>
      {highlightParts(text, terms).map((part, index) =>
        part.match ? (
          <mark key={index} className="text-inherit" style={highlightStyle}>
            {part.text}
          </mark>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

export function TopBar({
  title,
  sub,
  onBack,
  actions,
}: {
  title: string;
  sub?: string;
  onBack?: () => void;
  actions?: ReactNode;
}) {
  return (
    <header className="flex min-h-11 shrink-0 items-center gap-1 border-b border-line bg-surface px-1">
      {onBack ? (
        <button
          type="button"
          className="button-content h-11 min-w-11 px-2 text-accent"
          onClick={onBack}
        >
          戻る
        </button>
      ) : (
        <span className="w-2" />
      )}
      <h1 className="min-w-0 flex-1">
        <span className={`${clip} block text-[15px] leading-5 font-bold`}>{title}</span>
        {sub ? (
          <span className={`${clip} block text-[12px] leading-4 text-muted`}>{sub}</span>
        ) : null}
      </h1>
      {actions}
    </header>
  );
}

export function LinkRow({
  url,
  sheet,
  navigation,
  first,
  second,
  unread = false,
  scheduleMark,
  action,
}: {
  url: string;
  sheet?: PhoneSheet | null;
  navigation: Pick<PhoneNavigation, "open">;
  first: { title: ReactNode; aside?: string };
  second: ReactNode;
  unread?: boolean;
  scheduleMark?: ReactNode;
  action?: ReactNode;
}) {
  const open = (event: MouseEvent) => {
    event.preventDefault();
    navigation.open(url, sheet ?? undefined);
  };
  return (
    <div className="flex items-start gap-2 border-b border-line bg-surface pr-2">
      <a
        href={url}
        onClick={open}
        className="block min-h-11 flex-1 px-4 py-2 text-ink no-underline active:bg-sel"
      >
        <span className="flex items-baseline gap-2">
          {unread ? <span className="shrink-0 text-[10px] text-accent">●</span> : null}
          <span className={`${clip} flex-1 text-[15px] ${unread ? "font-bold" : ""}`}>
            {first.title}
          </span>
          {scheduleMark ?? null}
          {first.aside ? (
            <span className="shrink-0 text-xs text-muted tabular-nums">{first.aside}</span>
          ) : null}
        </span>
        <span className="mt-0.5 flex items-baseline gap-2 text-[13px]">{second}</span>
      </a>
      {action ? <div className="shrink-0 self-center">{action}</div> : null}
    </div>
  );
}

export function RowStatus({ text, tone }: { text: string; tone?: "wait" | "muted" }) {
  return (
    <span className={`${clip} flex-1 ${tone === "wait" ? "text-wait" : "text-muted"}`}>{text}</span>
  );
}

export function RowProject({ name }: { name: string }) {
  return <span className="shrink-0 text-xs text-muted">{name}</span>;
}

export function WorkLink({
  url,
  sheet,
  navigation,
  title,
  sign,
  unread,
  updated,
  updatePrefix,
  project,
  answers,
  secondary,
  secondaryTone,
  withProgress,
  scheduleMark,
  children,
}: {
  url: string;
  sheet: PhoneSheet | null;
  navigation: Pick<PhoneNavigation, "open">;
  title: string;
  sign: { mark: string; tone: string } | null;
  unread: boolean;
  updated: string | null;
  updatePrefix: boolean;
  project: string | null;
  answers: number;
  secondary: string | null;
  secondaryTone?: "wait";
  withProgress: boolean;
  scheduleMark?: ReactNode;
  children: ReactNode;
}) {
  return (
    <a
      href={url}
      onClick={(event) => {
        event.preventDefault();
        navigation.open(url, sheet ?? undefined);
      }}
      className={`phone-work-link min-h-11 pt-2 pr-4 pl-5 text-ink no-underline active:bg-sel ${withProgress ? "" : "pb-2.5"}`}
    >
      <span className="phone-title-line relative flex items-baseline gap-2">
        {unread ? (
          <span
            className="phone-unread absolute -left-3.5 top-[7.5px] h-[7px] w-[7px] rounded-full bg-accent"
            role="img"
            aria-label="未読"
          />
        ) : null}
        <span className="phone-subject-line flex min-w-0 flex-1 items-baseline gap-2">
          {sign ? (
            <span
              className={`phone-sign shrink-0 text-[15px] leading-[22px] font-bold ${sign.tone}`}
              aria-hidden="true"
            >
              {sign.mark}
            </span>
          ) : null}
          <span
            className={`phone-subject min-w-0 flex-1 truncate text-[15px] leading-[22px] ${unread ? "font-bold" : ""}`}
          >
            {title}
          </span>
        </span>
        {scheduleMark ?? null}
        {updated !== null ? (
          <span className="phone-updated shrink-0 text-xs text-muted">
            {updatePrefix ? <span className="phone-updated-prefix">更新 </span> : null}
            {updated}
          </span>
        ) : null}
      </span>
      {answers > 0 ? (
        <span className="phone-answers block text-xs text-muted">スレッドの回答 {answers} 件</span>
      ) : null}
      <span className="phone-status-line mt-[3px] flex items-baseline gap-2 text-sm leading-5">
        <span className="phone-status line-clamp-2 min-w-0 flex-1 wrap-anywhere">{children}</span>
        {project ? (
          <span className="phone-project max-w-[28%] truncate text-xs text-muted">{project}</span>
        ) : null}
      </span>
      {secondary !== null ? (
        <span
          className={`phone-secondary block truncate text-[12px] leading-[18px] ${secondaryTone === "wait" ? "text-wait" : "text-muted"}`}
        >
          {secondary}
        </span>
      ) : null}
    </a>
  );
}

const icons = {
  decision: ["text-wait", "warning"],
  working: ["text-doing", "loading"],
  waiting: ["text-muted", "git_pull_request"],
  done: ["text-done", "check"],
} as const satisfies Record<string, readonly [string, NfIconName]>;

export function Section({
  title,
  empty,
  children,
  icon,
  sub,
  count,
  open,
  onToggle,
  more,
}: {
  title: string;
  empty?: string;
  children?: ReactNode;
  icon?: keyof typeof icons;
  sub?: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  more?: { count: number; onPress: () => void };
}) {
  const contentId = useId();
  if (count === 0) {
    if (!empty) return null;
    return (
      <section aria-label={title}>
        <p role="note" className="border-b border-line bg-surface px-4 py-3 text-[13px] text-muted">
          {empty}
        </p>
      </section>
    );
  }
  const label = `${title} ${count} 件${sub ? `、${sub}` : ""}`;
  return (
    <section aria-label={title} className="bg-surface">
      <h2 className="sticky top-0 z-[1] bg-ground shadow-[inset_0_-1px_0_var(--line)]">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={contentId}
          aria-label={label}
          className="flex min-h-11 w-full items-center gap-2 px-4 text-left text-sm font-bold"
          onClick={onToggle}
        >
          {icon ? (
            <span
              className={`grid h-[17px] w-[17px] flex-none place-items-center ${icons[icon][0]}`}
            >
              <NfIcon name={icons[icon][1]} size={17} />
            </span>
          ) : null}
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="leading-none">{title}</span>
            <span className="text-[13px] leading-none font-medium text-muted">{count}</span>
            {sub ? (
              <span className="text-[12px] leading-none font-medium text-muted">{sub}</span>
            ) : null}
          </span>
          <span className="shrink-0 text-muted">
            <NfIcon name={open ? "chevron_down" : "chevron_right"} size={12} />
          </span>
        </button>
      </h2>
      <div id={contentId} hidden={!open}>
        {open ? (
          <>
            {children}
            {more && more.count > 0 ? (
              <button
                type="button"
                className="block min-h-11 w-full border-b border-line bg-surface px-4 text-left text-[13px] font-bold text-accent"
                onClick={more.onPress}
              >
                ほか {more.count} 件を表示する
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

export function Sheet({
  title,
  onClose,
  closeLabel = "閉じる",
  showClose = true,
  action,
  fitInput,
  details,
  describedBy,
  children,
}: {
  title: string;
  onClose: () => void;
  closeLabel?: string;
  showClose?: boolean;
  action?: ReactNode;
  fitInput?: boolean;
  details?: ReactNode;
  describedBy?: string;
  children: ReactNode;
}) {
  const descriptionId = useId();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  return (
    <div
      className={`phone-sheet fixed inset-x-0 z-20 flex flex-col justify-end bg-ink/30 ${fitInput ? "top-[var(--phone-top,0px)] h-[var(--phone-height,100%)] [container:prompt/size]" : "inset-y-0"}`}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label={title}
        aria-describedby={describedBy ? descriptionId : undefined}
        className={`${fitInput ? "phone-stock-sheet flex max-h-full flex-col compact-prompt:pb-0" : "max-h-[80%]"} overflow-y-auto rounded-t-xl bg-surface pb-4`}
        onClick={(event) => event.stopPropagation()}
      >
        {describedBy ? (
          <p id={descriptionId} className="sr-only">
            {describedBy}
          </p>
        ) : null}
        <div className={fitInput ? "min-h-0 overflow-y-auto" : "contents"}>
          <div className="flex shrink-0 items-center border-b border-line px-4">
            <h2 className="flex-1 py-3 text-[15px] font-bold">{title}</h2>
            {action}
            {showClose ? (
              <button
                type="button"
                className="button-content h-11 min-w-11 text-accent"
                onClick={onClose}
              >
                {closeLabel}
              </button>
            ) : null}
          </div>
          {details}
        </div>
        {children}
      </div>
    </div>
  );
}

export function SheetButton({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className="block min-h-11 w-full border-b border-line px-4 text-left text-[15px] active:bg-sel disabled:opacity-50"
      onClick={onPress}
    >
      {label}
    </button>
  );
}

export function TabBar({
  current,
  navigation,
  urgent,
}: {
  current: PhoneTab;
  navigation: Pick<PhoneNavigation, "replace">;
  urgent: number;
}) {
  const tabs: [PhoneTab, string][] = [
    ["inbox", "一覧"],
    ["projects", "プロジェクト"],
    ["search", "検索"],
    ["improvements", "改善案"],
    ["schedule", "定期タスク"],
  ];
  return (
    <nav aria-label="タブ" className="grid shrink-0 grid-cols-5 border-t border-line bg-surface">
      {tabs.map(([tab, label]) => (
        <button
          key={tab}
          type="button"
          aria-current={tab === current ? "page" : undefined}
          className={`button-content h-12 min-w-0 gap-1 text-[clamp(10px,3.2vw,12px)] whitespace-nowrap ${tab === current ? "font-bold text-accent" : "text-muted"}`}
          onClick={() => navigation.replace(tabUrls[tab])}
        >
          {label}
          {tab === "inbox" && urgent > 0 ? (
            <span
              aria-label={`要対応 ${urgent} 件`}
              className="min-w-5 rounded-full bg-wait px-1.5 text-[11px] leading-4 font-bold text-surface"
            >
              {urgent}
            </span>
          ) : null}
        </button>
      ))}
    </nav>
  );
}

export const notFoundMessage = "開いた対象が見つかりません。一覧から選び直してください";

export function RefreshNotice() {
  return (
    <p
      role="status"
      className="phone-refresh sticky top-0 z-[1] order-first shrink-0 overflow-y-auto bg-surface px-1 text-center text-xs text-wait"
    >
      再読み込みに失敗しました。前の内容を表示しています
    </p>
  );
}

export function ScreenMessage({
  message,
  navigation,
  onReload,
}: {
  message: string;
  navigation: Pick<PhoneNavigation, "replace">;
  onReload?: () => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-start gap-3 p-6">
      <p className="text-[15px]">{message}</p>
      <div className="flex gap-2">
        <button
          type="button"
          className="button-content h-11 rounded border border-line bg-surface px-4 text-accent"
          onClick={() => navigation.replace("/")}
        >
          一覧へ戻る
        </button>
        {onReload ? (
          <button
            type="button"
            className="button-content h-11 rounded border border-line bg-surface px-4 text-accent"
            onClick={onReload}
          >
            再読み込み
          </button>
        ) : null}
      </div>
    </div>
  );
}

export type Flash = {
  show(this: void, text: string): void;
  snapshot(this: void): string | null;
  subscribe(this: void, listener: () => void): () => void;
};

export function createFlash(
  schedule: (callback: () => void, ms: number) => () => void,
  ms = 3000,
): Flash {
  let text: string | null = null;
  let cancel: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  return {
    show: (value) => {
      cancel?.();
      text = value;
      cancel = schedule(() => {
        text = null;
        cancel = null;
        emit();
      }, ms);
      emit();
    },
    snapshot: () => text,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type PhoneNotices = { banner: ReactNode; flash: ReactNode };

export function withNotices(notices: PhoneNotices, content: ReactNode) {
  return (
    <>
      {notices.banner}
      {content}
      {notices.flash}
    </>
  );
}

export function FlashLine({
  flash,
  className = "",
}: {
  flash: Pick<Flash, "snapshot" | "subscribe">;
  className?: string;
}) {
  const text = useSyncExternalStore(flash.subscribe, flash.snapshot);
  return text ? (
    <p
      role="alert"
      className={`relative z-[11] shrink-0 bg-ink px-4 py-2 text-[13px] text-surface ${className}`}
    >
      {text}
    </p>
  ) : null;
}

export function Footer({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 gap-2 border-t border-line bg-surface p-2">{children}</div>;
}

export const primaryButton =
  "button-content h-12 flex-1 rounded bg-accent px-3 text-[15px] font-bold text-surface disabled:opacity-50";
export const secondaryButton =
  "button-content h-12 flex-1 rounded border border-line bg-surface px-3 text-[15px] font-bold disabled:opacity-50";

export function Loading({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <>
      <TopBar title={title} onBack={onBack} />
      <p role="status" className="flex-1 p-4 text-[13px] text-muted">
        読み込んでいます
      </p>
    </>
  );
}
