import type { ScreenContent } from "../App";
import type { BufferController } from "../buffer/controller";
import { UsagePage, usageTitle } from "../pages/usage";
import type { Route } from "./routes";
import type { createProjectUsageApi } from "./project-usage-api";

type Api = ReturnType<typeof createProjectUsageApi>;
const clock = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function registerUsageCommand(controller: BufferController): () => void {
  return controller.commands.register({
    name: "usage",
    label: usageTitle,
    run: () => controller.navigate("/usage"),
  });
}

export function loadProjectUsageScreen(
  route: Route,
  api: Api,
  formatObserved: (at: number) => string,
): Promise<ScreenContent> | undefined {
  if (route.kind === "usage")
    return api.usage().then<ScreenContent, ScreenContent>(
      (usage) => ({
        kind: "ready",
        title: usageTitle,
        fullWindow: true,
        content: (
          <UsagePage
            usage={usage}
            formatObserved={formatObserved}
            formatClock={(at) => clock.format(at)}
          />
        ),
      }),
      (error: unknown) => ({
        kind: "error",
        error: {
          code: "network_error",
          message: error instanceof Error ? error.message : "利用量を読み込めませんでした。",
        },
      }),
    );
  return undefined;
}
