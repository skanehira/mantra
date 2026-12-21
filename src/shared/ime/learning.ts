export const learningFileNames = [
  "last-record1_default.utf8",
  "last-record2_default.utf8",
  "private_words_default",
] as const;
export type LearningFileName = (typeof learningFileNames)[number];
