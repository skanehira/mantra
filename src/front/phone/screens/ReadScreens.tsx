import { useCallback, useState } from "react";
import useSWR from "swr";
import type { FileContentResponse, FilesResponse } from "../../../shared/files";
import type { ProgressResponse } from "../../../shared/progress/schema";
import { rawLinkLines } from "../Markdown";
import { isMarkdown, sizeLabel } from "../../lib/files/display";
import { buildFileTree, visibleFileTree } from "../../lib/files/tree";
import {
  changesTaskWorkTime,
  percent,
  recapEmpty,
  reportTime,
  taskElapsed,
  taskRows,
  taskStates,
} from "../../lib/timeline-lines";
import type { WorkEvent } from "../../../shared/activity/work-time";
import type { ServerMessage } from "../../../shared/ws";
import {
  useElapsedClock,
  useLifecycleData,
  type LifecycleClock,
  type LifecycleFeed,
} from "../../components/lifecycle/use-lifecycle";
import type { ProgressApi } from "../../lib/conversation/work-monitor";
import { Loading, notFoundMessage, RefreshNotice, ScreenMessage, TopBar } from "../parts";
import { quoteLineAttribute, type QuoteLines } from "../quote";
import type { FileScope, PhoneNavigation } from "../routes";
import { SelectionBar, StockPromptSheet, usePhoneStock, type PhoneStockContext } from "../stock";
import { taskTones } from "./ListScreens";
import { useScreenData } from "./use-screen-data";

export type PhoneFilesApi = {
  list(this: void, id: string): Promise<FilesResponse>;
  content(this: void, id: string, path: string): Promise<FileContentResponse>;
};
const reason = (error: unknown) =>
  error instanceof Error ? error.message : "読み込めませんでした";

export function UnavailableScreen({ navigation }: { navigation: PhoneNavigation }) {
  return (
    <>
      <TopBar title="開けない画面" onBack={navigation.back} />
      <ScreenMessage
        message="この画面はスマホでは開けません。PC で開いてください"
        navigation={navigation}
      />
    </>
  );
}

function timelineRows(data: ProgressResponse["timeline"]) {
  const tree =
    data?.trees.find((item) => item.id === data.defaultTreeId) ?? data?.trees.at(-1) ?? null;
  return data && tree ? taskRows(data, tree.id) : [];
}

export const noTimelineFeed: LifecycleFeed = () => () => {};
export const timelineChanged = (message: ServerMessage) =>
  (message.type === "event" &&
    (message.payload.type === "agent_changed" ||
      message.payload.type === "api_provider_changed")) ||
  (message.type === "changed" && message.payload.parts?.includes("timeline") === true);

type Recap = NonNullable<ProgressResponse["timeline"]>["recap"];

function RecapSection({ recap, working, now }: { recap: Recap; working: boolean; now: number }) {
  const label = (text: string) => <div className="text-[12px] font-bold text-muted">{text}</div>;
  return (
    <section
      aria-label="概要"
      className="border-b border-line px-4 py-2 text-[15px] leading-6 break-words"
    >
      <div className="flex items-baseline justify-between">
        <h2 className="text-[13px] font-bold text-muted">概要</h2>
        {recap ? (
          <span className="text-[11px] text-muted">
            {reportTime(recap.at, new Date(now))} にまとめた
          </span>
        ) : null}
      </div>
      {recap ? (
        <>
          <div className="mt-1.5">
            {label("目的")}
            <p>{recap.purpose}</p>
          </div>
          <div className="mt-1.5">
            {label("現状")}
            <p className="font-medium">
              {working ? <span className="font-bold text-doing">(作業中) </span> : null}
              {recap.status}
            </p>
          </div>
          {(
            [
              ["決定事項", recap.decisions],
              ["確認待ち", recap.pending],
              ["次の作業", recap.next],
            ] as const
          ).map(([name, items]) => (
            <div key={name} className="mt-1.5">
              {label(name)}
              {items.length ? (
                items.map((item, index) => (
                  <p key={index} className="flex gap-2">
                    <span aria-hidden="true" className="text-muted">
                      •
                    </span>
                    <span>{item}</span>
                  </p>
                ))
              ) : (
                <p className="text-muted">ありません</p>
              )}
            </div>
          ))}
        </>
      ) : (
        <p className="text-[13px] text-muted">{recapEmpty}</p>
      )}
    </section>
  );
}

export function TimelineScreen({
  target,
  progress,
  subscribe = noTimelineFeed,
  clock,
  working,
  runnerConnected = true,
  events,
  navigation,
}: {
  target: { kind: "conversation"; id: string };
  progress: ProgressApi | undefined;
  subscribe?: LifecycleFeed;
  clock: LifecycleClock;
  working: boolean;
  runnerConnected?: boolean;
  events?: () => readonly WorkEvent[];
  navigation: PhoneNavigation;
}) {
  const now = useElapsedClock(clock);
  const accepts = useCallback(
    (message: ServerMessage) =>
      timelineChanged(message) ||
      (message.type === "event" &&
        changesTaskWorkTime(events?.() ?? [], {
          seq: message.payload.seq,
          type: message.payload.type,
          payload: message.payload.payload,
          createdAt: message.payload.created_at,
        })),
    [events],
  );
  const { data, error } = useLifecycleData(
    progress ? ["phone-timeline", target.id] : null,
    () => progress!(target),
    subscribe,
    `conversation:${target.id}`,
    accepts,
  );
  if (error) return <ScreenMessage message={reason(error)} navigation={navigation} />;
  if (!data) return <Loading title="タイムライン" onBack={navigation.back} />;
  const rows = timelineRows(data.timeline);
  return (
    <>
      <TopBar title="タイムライン" onBack={navigation.back} />
      <main className="flex-1 overflow-y-auto">
        {data.readError ? <p className="p-4 text-[13px] text-wait">{data.readError}</p> : null}
        <RecapSection recap={data.timeline?.recap ?? null} working={working} now={now} />
        <h2 className="border-b border-line px-4 pt-3 pb-1 text-[13px] font-bold text-muted">
          計画
        </h2>
        {rows.length === 0 ? (
          <p className="p-4 text-[13px] text-muted">
            タスクの木はまだありません。AI が計画を立てると、ここに出ます。
          </p>
        ) : (
          <ul aria-label="タスクの木">
            {rows.map(({ task, depth }) => {
              const state = taskStates[task.status];
              const tone = taskTones[task.status];
              const elapsed = taskElapsed(task, now, runnerConnected);
              return (
                <li
                  key={task.id}
                  className="flex min-h-11 items-start gap-2 border-b border-line py-2 pr-4"
                  style={{ paddingLeft: 16 + depth * 16 }}
                >
                  <span className={`text-[14px] leading-5 ${tone}`}>{state.mark}</span>
                  <div className="min-w-0 flex-1">
                    <div className="line-clamp-2 text-[14px] leading-5 break-words">
                      {task.title.split(/\r?\n/, 1)[0]}
                    </div>
                    <div className="mt-0.5 flex items-center gap-3 text-[12px] leading-4">
                      <span className={`font-bold ${tone}`}>{state.label}</span>
                      <span className="font-mono text-muted">{percent(task.completed)}</span>
                      {elapsed === "—" ? null : <span className="text-muted">時間 {elapsed}</span>}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </>
  );
}

const scopeUrl = ({ collection, id }: FileScope, view: string) =>
  `/${collection}/${encodeURIComponent(id)}/${view}`;

export function FilesScreen({
  scope,
  query,
  files,
  navigation,
}: {
  scope: FileScope;
  query: string;
  files: PhoneFilesApi;
  navigation: PhoneNavigation;
}) {
  const { data, error } = useSWR(["phone-files", scope.collection, scope.id], () =>
    files.list(scope.id),
  );
  const term = query.trim().toLowerCase();
  const paths = (data?.files ?? []).filter((path) =>
    (path.split("/").at(-1) ?? path).toLowerCase().includes(term),
  );
  const tree = buildFileTree(paths);
  const rows = visibleFileTree(
    tree,
    new Set(
      paths.flatMap((path) =>
        path
          .split("/")
          .slice(0, -1)
          .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
      ),
    ),
  );
  return (
    <>
      <TopBar title="ファイル" onBack={navigation.back} />
      <div className="shrink-0 border-b border-line bg-surface p-2">
        <input
          data-1p-ignore=""
          type="search"
          aria-label="ファイルの名前"
          defaultValue={query}
          className="h-11 w-full rounded border border-line px-3 text-base"
          onChange={(event) =>
            navigation.replace(
              `${scopeUrl(scope, "files")}${event.target.value ? `?${new URLSearchParams({ q: event.target.value })}` : ""}`,
            )
          }
        />
      </div>
      <main className="flex-1 overflow-y-auto font-mono text-[13px]">
        {error ? <p className="p-4 text-wait">{reason(error)}</p> : null}
        {!data && !error ? (
          <p role="status" className="p-4 text-muted">
            読み込んでいます
          </p>
        ) : null}
        {rows.map((row) =>
          row.folder ? (
            <p
              key={row.path}
              className="flex min-h-11 items-center border-b border-line text-muted"
              style={{ paddingLeft: 16 + row.depth * 16 }}
            >
              {row.name}/
            </p>
          ) : (
            <a
              key={row.path}
              href={`${scopeUrl(scope, "file")}?${new URLSearchParams({ path: row.path })}`}
              className="flex min-h-11 items-center border-b border-line text-ink no-underline active:bg-sel"
              style={{ paddingLeft: 16 + row.depth * 16 }}
              onClick={(event) => {
                event.preventDefault();
                navigation.open(event.currentTarget.getAttribute("href")!);
              }}
            >
              {row.name}
            </a>
          ),
        )}
        {data?.truncated ? (
          <p className="p-4 text-muted">ファイルが多いため、一部だけを出しています</p>
        ) : null}
      </main>
    </>
  );
}

type FileScreenProps = {
  scope: FileScope;
  path: string;
  line: number | null;
  files: PhoneFilesApi;
  services: PhoneStockContext;
  notify: (text: string) => void;
  navigation: PhoneNavigation;
};

export function FileScreen(props: FileScreenProps) {
  const { files, scope, path, navigation } = props;
  const [opened, setOpened] = useState(false);
  const { data, error, failure, invalidPath, mutate } = useScreenData(
    ["phone-file", scope.collection, scope.id, path],
    () => files.content(scope.id, path),
  );
  if (data && !opened) setOpened(true);
  if (!data && (error || failure))
    return (
      <ScreenMessage
        message={opened && invalidPath ? notFoundMessage : (failure ?? reason(error))}
        navigation={navigation}
        onReload={() => void mutate()}
      />
    );
  const name = path.split("/").at(-1) ?? path;
  if (!data) return <Loading title={name} onBack={navigation.back} />;
  return (
    <>
      {error ? <RefreshNotice /> : null}
      <FileView {...props} data={data} name={name} />
    </>
  );
}

function FileView({
  scope,
  path,
  line,
  services,
  notify,
  navigation,
  data,
  name,
}: FileScreenProps & { data: FileContentResponse; name: string }) {
  const conversation = scope.collection === "conversations" ? scope.id : null;
  const { session, host, tracker, failure } = usePhoneStock(
    conversation,
    services,
    notify,
    navigation,
  );
  const [scrolled, setScrolled] = useState(false);
  const texts = data.kind === "text" ? data.content.split(/\r\n?|\n/) : [];
  const linked = isMarkdown(path) ? rawLinkLines(texts, "file") : null;
  const lines: QuoteLines = {
    source: { kind: "file", path, positions: texts.map((_, index) => ({ line: index + 1 })) },
    texts,
    mode: "char",
  };
  return (
    <>
      <TopBar title={name} onBack={navigation.back} />
      <main className="flex-1 overflow-auto" onClick={tracker.clearOnTap}>
        {data.kind !== "text" ? (
          <p className="p-4 text-[13px]">
            {data.kind === "binary"
              ? `文字として読めないため表示できません (大きさ ${sizeLabel(data.size)})`
              : `表示できません (大きさ ${sizeLabel(data.size)}、上限 1 MB)`}
          </p>
        ) : (
          <div ref={tracker.area(() => lines)} className="w-max min-w-full font-mono text-[13px]">
            {texts.map((text, index) => (
              <div
                key={index}
                data-line-number={index + 1}
                className="flex"
                ref={
                  line === index + 1 && !scrolled
                    ? (element) => {
                        element?.scrollIntoView?.({ block: "start" });
                        setScrolled(true);
                      }
                    : undefined
                }
              >
                <span className="w-12 shrink-0 pr-2 text-right text-muted select-none">
                  {index + 1}
                </span>
                <div className="whitespace-pre" {...{ [quoteLineAttribute]: index }}>
                  {linked?.[index] ?? <span data-col={0}>{text}</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
      <SelectionBar
        tracker={tracker}
        onCompose={session ? (kind, quote) => session.compose(kind, path, quote) : null}
      />
      {failure}
      <StockPromptSheet host={host} onStocked={tracker.clear} />
    </>
  );
}
