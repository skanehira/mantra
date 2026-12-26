import { EditorView } from "@codemirror/view";

export function editorViewOf(element: Element): EditorView | null {
  const editor = element.closest(".cm-editor") ?? element;
  return EditorView.findFromDOM(editor as HTMLElement);
}

export function editorValue(element: Element): string {
  const view = editorViewOf(element);
  if (view) return view.state.doc.toString();
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".cm-ime-preedit, .cm-placeholder").forEach((node) => node.remove());
  return clone.textContent ?? "";
}

export function setEditorValue(element: Element, value: string): void {
  const view = editorViewOf(element);
  if (!view) throw new Error("編集部品が見つかりません");
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: value },
    selection: { anchor: value.length },
  });
}

export function setEditorSelection(element: Element, anchor: number, head = anchor): void {
  const view = editorViewOf(element);
  if (!view) throw new Error("編集部品が見つかりません");
  view.dispatch({ selection: { anchor, head } });
}
