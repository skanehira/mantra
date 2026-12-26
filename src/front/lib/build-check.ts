import { meResponseSchema } from "../../shared/api";

export function createBuildCheck({ show }: { show: () => void }) {
  let first: string | undefined;
  let notified = false;

  async function observe(response: Response, signal?: AbortSignal): Promise<void> {
    if (!response.ok) return;
    try {
      const result = meResponseSchema.safeParse(await response.clone().json());
      if (!result.success || signal?.aborted) return;
      const next = result.data.build;
      if (first === undefined) {
        first = next;
        return;
      }
      if (notified || next === first) return;
      notified = true;
      show();
    } catch {
      return;
    }
  }

  return {
    observe,
    watchChunks(target: Pick<EventTarget, "addEventListener" | "removeEventListener">): () => void {
      const report = () => show();
      target.addEventListener("vite:preloadError", report);
      return () => target.removeEventListener("vite:preloadError", report);
    },
  };
}
