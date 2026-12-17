import type { ProjectSettings } from "../../../shared/api/project";
import type { FieldValue } from "../../buffer/line";
import { fieldProjectId } from "./project-setting-values";

type Pending = {
  value: FieldValue;
  scope?: string;
  result: Promise<ProjectSettings | void>;
};

export class SettingsSaves {
  private readonly pending = new Map<string, Pending>();
  private readonly inherited = new Set<string>();
  private readonly drafts = new Map<string, string>();
  private held?: Map<string, Pending>;

  hold() {
    this.held = new Map(this.pending);
    return () => {
      this.held = undefined;
    };
  }

  clear = () => {
    this.held = undefined;
    this.pending.clear();
    this.drafts.clear();
    this.inherited.clear();
  };

  take(projectIds: readonly string[]) {
    const next = new SettingsSaves();
    const keep = (name: string) => {
      const owner = fieldProjectId(name);
      return !owner || projectIds.includes(owner);
    };
    for (const [name, draft] of this.drafts) if (keep(name)) next.drafts.set(name, draft);
    for (const [name, save] of this.held ?? this.pending) {
      if (!keep(name)) continue;
      next.pending.set(name, save);
      next.inherited.add(name);
    }
    this.clear();
    return next;
  }

  draft(name: string) {
    const text = this.drafts.get(name);
    if (text !== undefined) return { text, failed: !this.pending.has(name) };
  }

  discardDraft(name: string) {
    this.drafts.delete(name);
  }

  savingModel(id: string) {
    return (
      this.pending.has(`project.${id}.apiProvider`) ||
      this.pending.has(`project.${id}.model`) ||
      this.pending.has(`project.${id}.agent`)
    );
  }

  async write(
    name: string,
    value: FieldValue,
    scope: string | undefined,
    send: () => Promise<ProjectSettings | void>,
    draft?: string,
  ) {
    if (this.pending.has(name)) return;
    if (draft !== undefined) this.drafts.set(name, draft);
    const save = { value, scope, result: send() };
    this.pending.set(name, save);
    this.held?.set(name, save);
    try {
      await save.result;
      if (this.pending.get(name) === save) this.discardDraft(name);
    } finally {
      if (this.pending.get(name) === save) this.pending.delete(name);
    }
  }

  resume(name: string, apply?: (saved: ProjectSettings) => Promise<void>, conflict?: () => void) {
    const save = this.pending.get(name);
    if (!save || !this.inherited.delete(name)) return;
    const current = () => this.pending.get(name) === save;
    const result = save.result
      .then(
        async (saved) => {
          if (saved && current()) await apply?.(saved);
          if (current()) this.discardDraft(name);
        },
        (error: unknown) => {
          if (current()) conflict?.();
          throw error;
        },
      )
      .finally(() => {
        if (current()) this.pending.delete(name);
      });
    return { value: save.value, scope: save.scope, result };
  }
}
