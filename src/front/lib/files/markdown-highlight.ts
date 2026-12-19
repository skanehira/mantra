export type HighlightSpan = { from: number; to: number; className: string };

type Rule = { pattern: string; className: string };

function keywords(words: readonly string[], className = "pl-k"): Rule {
  return { pattern: `\\b(?:${words.join("|")})\\b`, className };
}

const JS_KEYWORDS = [
  "const",
  "let",
  "var",
  "function",
  "return",
  "if",
  "else",
  "for",
  "while",
  "do",
  "class",
  "interface",
  "type",
  "import",
  "export",
  "from",
  "as",
  "new",
  "async",
  "await",
  "throw",
  "try",
  "catch",
  "finally",
  "switch",
  "case",
  "default",
  "break",
  "continue",
  "extends",
  "implements",
  "public",
  "private",
  "protected",
  "readonly",
  "enum",
  "typeof",
  "instanceof",
  "in",
  "of",
  "yield",
  "static",
  "void",
  "delete",
  "this",
  "super",
];

const GO_KEYWORDS = [
  "package",
  "import",
  "func",
  "var",
  "const",
  "type",
  "struct",
  "interface",
  "map",
  "chan",
  "go",
  "defer",
  "range",
  "select",
  "switch",
  "case",
  "default",
  "return",
  "if",
  "else",
  "for",
  "break",
  "continue",
  "fallthrough",
  "goto",
];

const RUST_KEYWORDS = [
  "fn",
  "let",
  "mut",
  "pub",
  "use",
  "mod",
  "struct",
  "enum",
  "impl",
  "trait",
  "for",
  "while",
  "loop",
  "if",
  "else",
  "match",
  "return",
  "self",
  "Self",
  "crate",
  "super",
  "where",
  "const",
  "static",
  "async",
  "await",
  "move",
  "ref",
  "type",
  "unsafe",
  "extern",
  "in",
  "as",
];

const PYTHON_KEYWORDS = [
  "def",
  "class",
  "return",
  "if",
  "elif",
  "else",
  "for",
  "while",
  "import",
  "from",
  "as",
  "with",
  "try",
  "except",
  "finally",
  "raise",
  "pass",
  "break",
  "continue",
  "lambda",
  "yield",
  "async",
  "await",
  "and",
  "or",
  "not",
  "in",
  "is",
  "global",
  "nonlocal",
  "assert",
  "del",
  "match",
  "case",
];

const SHELL_KEYWORDS = [
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "for",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "function",
  "export",
  "local",
  "readonly",
  "return",
  "exit",
  "set",
  "unset",
  "true",
  "false",
];

const SQL_KEYWORDS = [
  "SELECT",
  "FROM",
  "WHERE",
  "INSERT",
  "INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE",
  "CREATE",
  "TABLE",
  "ALTER",
  "DROP",
  "INDEX",
  "JOIN",
  "LEFT",
  "RIGHT",
  "INNER",
  "OUTER",
  "ON",
  "AS",
  "AND",
  "OR",
  "NOT",
  "NULL",
  "IS",
  "IN",
  "ORDER",
  "BY",
  "GROUP",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "UNION",
  "ALL",
  "DISTINCT",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "PRIMARY",
  "KEY",
  "FOREIGN",
  "REFERENCES",
  "CONSTRAINT",
  "DEFAULT",
  "UNIQUE",
  "CHECK",
  "ASC",
  "DESC",
];

const CONSTANTS = ["true", "false", "null", "undefined", "True", "False", "None", "nil"];

const JS_RULES: Rule[] = [
  { pattern: "//[^\\n]*", className: "pl-c" },
  { pattern: "/\\*[\\s\\S]*?\\*/", className: "pl-c" },
  {
    pattern:
      "`(?:\\\\[\\s\\S]|[^`\\\\])*`|\"(?:\\\\[\\s\\S]|[^\"\\\\\\n])*\"|'(?:\\\\[\\s\\S]|[^'\\\\\\n])*'",
    className: "pl-s",
  },
  { pattern: "\\b(?:0[xX][0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b", className: "pl-c1" },
  keywords(JS_KEYWORDS),
  keywords(CONSTANTS, "pl-c1"),
  { pattern: "\\b[A-Za-z_$][\\w$]*(?=\\s*\\()", className: "pl-en" },
];

const GO_RULES: Rule[] = [
  { pattern: "//[^\\n]*", className: "pl-c" },
  { pattern: "/\\*[\\s\\S]*?\\*/", className: "pl-c" },
  {
    pattern: "`(?:[^`])*`|\"(?:\\\\[\\s\\S]|[^\"\\\\\\n])*\"|'(?:\\\\[\\s\\S]|[^'\\\\\\n])*'",
    className: "pl-s",
  },
  { pattern: "\\b(?:0[xX][0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b", className: "pl-c1" },
  keywords(GO_KEYWORDS),
  keywords(["true", "false", "nil", "iota"], "pl-c1"),
  { pattern: "\\b[A-Za-z_]\\w*(?=\\s*\\()", className: "pl-en" },
];

const RUST_RULES: Rule[] = [
  { pattern: "//[^\\n]*", className: "pl-c" },
  { pattern: "/\\*[\\s\\S]*?\\*/", className: "pl-c" },
  {
    pattern: "\"(?:\\\\[\\s\\S]|[^\"\\\\])*\"|'(?:\\\\[\\s\\S]|[^'\\\\])'",
    className: "pl-s",
  },
  { pattern: "\\b(?:0[xX][0-9a-fA-F_]+|\\d[\\d_]*(?:\\.\\d+)?)\\b", className: "pl-c1" },
  keywords(RUST_KEYWORDS),
  keywords(["true", "false"], "pl-c1"),
  { pattern: "\\b[A-Za-z_]\\w*!", className: "pl-k" },
  { pattern: "\\b[A-Za-z_]\\w*(?=\\s*\\()", className: "pl-en" },
];

const PYTHON_RULES: Rule[] = [
  { pattern: "#[^\\n]*", className: "pl-c" },
  {
    pattern:
      "\"\"\"[\\s\\S]*?\"\"\"|'''[\\s\\S]*?'''|\"(?:\\\\[\\s\\S]|[^\"\\\\\\n])*\"|'(?:\\\\[\\s\\S]|[^'\\\\\\n])*'",
    className: "pl-s",
  },
  { pattern: "\\b(?:0[xX][0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b", className: "pl-c1" },
  keywords(PYTHON_KEYWORDS),
  keywords(CONSTANTS, "pl-c1"),
  { pattern: "@[A-Za-z_][\\w.]*", className: "pl-en" },
  { pattern: "\\b[A-Za-z_]\\w*(?=\\s*\\()", className: "pl-en" },
];

const SHELL_RULES: Rule[] = [
  { pattern: "#[^\\n]*", className: "pl-c" },
  {
    pattern: "\"(?:\\\\[\\s\\S]|[^\"\\\\])*\"|'[^']*'",
    className: "pl-s",
  },
  { pattern: "\\$\\{?[A-Za-z_][\\w]*\\}?|\\$[0-9@*#?$!-]", className: "pl-v" },
  { pattern: "\\b\\d+\\b", className: "pl-c1" },
  keywords(SHELL_KEYWORDS),
  { pattern: "(?<![\\w-])--?[A-Za-z][\\w-]*", className: "pl-v" },
  { pattern: "\\b[A-Za-z_][\\w-]*(?=\\s)", className: "pl-smi" },
];

const JSON_RULES: Rule[] = [
  { pattern: '"(?:\\\\[\\s\\S]|[^"\\\\])*"', className: "pl-s" },
  { pattern: "-?\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b", className: "pl-c1" },
  keywords(["true", "false", "null"], "pl-c1"),
];

const YAML_RULES: Rule[] = [
  { pattern: "#[^\\n]*", className: "pl-c" },
  { pattern: "^(?:---|\\.\\.\\.)$", className: "pl-mh" },
  { pattern: "^[ \\t-]*[A-Za-z_][\\w.-]*(?=\\s*:)", className: "pl-smi" },
  { pattern: "\"(?:\\\\[\\s\\S]|[^\"\\\\])*\"|'[^']*'", className: "pl-s" },
  { pattern: "\\b(?:true|false|null|yes|no)\\b", className: "pl-c1" },
  { pattern: "\\b\\d+(?:\\.\\d+)?\\b", className: "pl-c1" },
];

const CSS_RULES: Rule[] = [
  { pattern: "/\\*[\\s\\S]*?\\*/", className: "pl-c" },
  { pattern: "@[A-Za-z-]+", className: "pl-k" },
  { pattern: "\"(?:\\\\[\\s\\S]|[^\"\\\\\\n])*\"|'[^'\\n]*'", className: "pl-s" },
  { pattern: "#[0-9a-fA-F]{3,8}\\b", className: "pl-c1" },
  { pattern: "[A-Za-z-]+(?=\\s*:)", className: "pl-smi" },
  { pattern: "\\b\\d+(?:\\.\\d+)?(?:px|em|rem|%|vh|vw|s|ms|deg)?\\b", className: "pl-c1" },
];

const HTML_RULES: Rule[] = [
  { pattern: "<!--[\\s\\S]*?-->", className: "pl-c" },
  { pattern: "</?[A-Za-z][\\w:-]*", className: "pl-ent" },
  { pattern: "\"[^\"]*\"|'[^']*'", className: "pl-s" },
  { pattern: "[A-Za-z_:][\\w:.-]*(?=\\s*=)", className: "pl-smi" },
  { pattern: "&[A-Za-z]+;|&#\\d+;", className: "pl-c1" },
];

const SQL_RULES: Rule[] = [
  { pattern: "--[^\\n]*", className: "pl-c" },
  { pattern: "/\\*[\\s\\S]*?\\*/", className: "pl-c" },
  { pattern: "'(?:''|[^'])*'", className: "pl-s" },
  { pattern: "\\b\\d+(?:\\.\\d+)?\\b", className: "pl-c1" },
  { pattern: `\\b(?:${SQL_KEYWORDS.join("|")})\\b`, className: "pl-k" },
  { pattern: "\\b[A-Za-z_]\\w*(?=\\s*\\()", className: "pl-en" },
];

const RUBY_RULES: Rule[] = [
  { pattern: "#[^\\n]*", className: "pl-c" },
  {
    pattern: "\"(?:\\\\[\\s\\S]|[^\"\\\\\\n])*\"|'(?:\\\\[\\s\\S]|[^'\\\\\\n])*'",
    className: "pl-s",
  },
  { pattern: "\\b\\d+(?:\\.\\d+)?\\b", className: "pl-c1" },
  keywords([
    "def",
    "end",
    "class",
    "module",
    "if",
    "elsif",
    "else",
    "unless",
    "do",
    "return",
    "yield",
    "require",
    "include",
    "attr_reader",
    "true",
    "false",
    "nil",
    "self",
    "when",
    "case",
    "while",
  ]),
  { pattern: "\\b[A-Za-z_]\\w*(?=\\s*\\()", className: "pl-en" },
];

function rulesFor(language: string): Rule[] | null {
  const normalized = language.toLowerCase();
  if (["ts", "tsx", "typescript", "js", "jsx", "javascript", "mjs", "cjs"].includes(normalized))
    return JS_RULES;
  if (normalized === "go" || normalized === "golang") return GO_RULES;
  if (normalized === "rs" || normalized === "rust") return RUST_RULES;
  if (normalized === "py" || normalized === "python") return PYTHON_RULES;
  if (["sh", "bash", "zsh", "shell"].includes(normalized)) return SHELL_RULES;
  if (normalized === "json") return JSON_RULES;
  if (normalized === "yaml" || normalized === "yml") return YAML_RULES;
  if (["css", "scss", "less"].includes(normalized)) return CSS_RULES;
  if (["html", "xml", "svg", "vue"].includes(normalized)) return HTML_RULES;
  if (normalized === "sql") return SQL_RULES;
  if (normalized === "rb" || normalized === "ruby") return RUBY_RULES;
  return null;
}

function tokenize(code: string, rules: readonly Rule[]): HighlightSpan[] {
  const combined = rules.map((rule, index) => `(?<g${index}>${rule.pattern})`).join("|");
  const regex = new RegExp(combined, "gm");
  const spans: HighlightSpan[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(code)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    const groups = match.groups ?? {};
    for (let index = 0; index < rules.length; index++) {
      if (groups[`g${index}`] !== undefined) {
        spans.push({
          from: match.index,
          to: match.index + match[0].length,
          className: rules[index].className,
        });
        break;
      }
    }
  }
  return spans;
}

function diffLines(code: string): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  let offset = 0;
  for (const line of code.split("\n")) {
    const end = offset + line.length;
    if (/^(?:diff --git|index |@@|\+\+\+|---)/.test(line))
      spans.push({ from: offset, to: end, className: "pl-mh" });
    else if (line.startsWith("+")) spans.push({ from: offset, to: end, className: "pl-mi1" });
    else if (line.startsWith("-")) spans.push({ from: offset, to: end, className: "pl-md" });
    offset = end + 1;
  }
  return spans;
}

function markdownLines(code: string): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  let offset = 0;
  for (const line of code.split("\n")) {
    const end = offset + line.length;
    if (/^ {0,3}#{1,6}\s/.test(line)) spans.push({ from: offset, to: end, className: "pl-mh" });
    else if (/^ {0,3}[-*+]\s|^\s*\d+\.\s/.test(line))
      spans.push({ from: offset, to: end, className: "pl-ml" });
    offset = end + 1;
  }
  return spans;
}

export function highlightCode(code: string, language: string | null | undefined): HighlightSpan[] {
  if (!language) return [];
  const normalized = language.toLowerCase();
  if (normalized === "diff" || normalized === "patch") return diffLines(code);
  if (normalized === "md" || normalized === "markdown") return markdownLines(code);
  const rules = rulesFor(normalized);
  if (!rules) return [];
  return tokenize(code, rules);
}
