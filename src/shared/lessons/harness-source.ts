export type HarnessSource = {
  readonly root: string;
  hasSkill(name: string): boolean;
  hasSkills(): boolean;
  readTableOfContents(): string | null;
};
