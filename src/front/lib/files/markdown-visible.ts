import { Text } from "@codemirror/state";
import { parseHtmlTag, tagTokens } from "./markdown-html";
import { markdown } from "./markdown-syntax";

const blank = /^[ \t]*(?:>[ \t]*)*$/;

function hrTag(raw: string): boolean {
  const tag = parseHtmlTag(raw);
  return tag !== null && tag.name === "hr" && !tag.closing;
}

export function linesWithVisibleText(lines: readonly string[]): boolean[] {
  const visible = lines.map((line) => !blank.test(line));
  if (!visible.some(Boolean)) return visible;
  const doc = Text.of(lines);
  const hide = (position: number) => {
    const index = doc.lineAt(position).number - 1;
    if (index >= 0 && index < visible.length) visible[index] = false;
  };
  markdown.parse(lines.join("\n")).iterate({
    enter(node) {
      if (node.name === "FencedCode") {
        for (const mark of node.node.getChildren("CodeMark")) hide(mark.from);
        return false;
      }
      if (node.name === "CodeBlock") return false;
      if (node.name === "HorizontalRule") {
        hide(node.from);
        return false;
      }
      if (node.name.startsWith("SetextHeading")) {
        const mark = node.node.getChild("HeaderMark");
        if (mark) hide(mark.from);
        return undefined;
      }
      if (node.name === "Table") {
        for (const delimiter of node.node.getChildren("TableDelimiter")) hide(delimiter.from);
        return undefined;
      }
      if (node.name === "HTMLBlock") {
        const raw = doc.sliceString(node.from, node.to);
        for (const range of tagTokens(raw))
          if (hrTag(raw.slice(range.from, range.to))) hide(node.from + range.from);
        return false;
      }
      if (node.name === "HTMLTag" && hrTag(doc.sliceString(node.from, node.to))) {
        hide(node.from);
        return false;
      }
      return undefined;
    },
  });
  return visible;
}
