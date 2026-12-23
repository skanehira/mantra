import {
  fireworksDefaultModel,
  fireworksDefaultModelLabel,
  type ModelInfo,
} from "../../../../shared/agent";
import { fireworksEnvironment } from "../../../../shared/env";

export class Fireworks {
  private deps: { apiKey(): string | null };

  constructor(deps: { apiKey(): string | null }) {
    this.deps = deps;
  }

  hasKey(): boolean {
    const key = this.deps.apiKey();
    return typeof key === "string" && key.trim() !== "";
  }

  apiKey(): string | null {
    return this.hasKey() ? this.deps.apiKey() : null;
  }

  models(): ModelInfo[] {
    if (!this.hasKey()) return [];
    return [
      {
        id: fireworksDefaultModel,
        displayName: fireworksDefaultModelLabel,
        isDefault: true,
        apiProvider: "fireworks",
      },
    ];
  }

  environment(
    env: Readonly<Record<string, string | undefined>>,
    model: string,
  ): Record<string, string | undefined> | null {
    const key = this.apiKey();
    return key === null ? null : fireworksEnvironment(env, key, model);
  }
}
