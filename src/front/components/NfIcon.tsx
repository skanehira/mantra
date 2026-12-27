const glyphs = {
  comment: "\uEA6B",
  git_pull_request: "\uEA64",
  search: "\uEA6D",
  lightbulb_sparkle: "\uEC1F",
  graph: "\uEB03",
  settings_gear: "\uEB51",
  question: "\uEB32",
  dashboard: "\uEACD",
  layers: "\uEBD2",
  chevron_down: "\uEAB4",
  chevron_up: "\uEAB7",
  chevron_right: "\uEAB6",
  arrow_right: "\uEA9C",
  trash: "\uEA81",
  loading: "\uEB19",
  check: "\uEAB2",
  close: "\uEA76",
  debug_stop: "\uEAD7",
  warning: "\uEA6C",
  tools: "\uEB6D",
  clock: "\uEA82",
} as const;

export type NfIconName = keyof typeof glyphs;

export function NfIcon({ name, size }: { name: NfIconName; size: number }) {
  return (
    <span aria-hidden="true" className="nf" style={{ fontSize: size }}>
      {glyphs[name]}
    </span>
  );
}
