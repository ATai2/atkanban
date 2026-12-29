import { Editor, Notice, Plugin } from "obsidian";

export default class MyNoteToolsPlugin extends Plugin {
  onload(): void {
    this.addCommand({
      id: "wrap-selection-in-callout",
      name: "Wrap selection in callout",
      editorCallback: (editor: Editor) => {
        const selection = editor.getSelection();
        if (!selection) {
          new Notice("Select some text first.");
          return;
        }
        const wrapped = `> [!note]\n> ${selection.replace(/\n/g, "\n> ")}`;
        editor.replaceSelection(wrapped);
      },
    });
  }
}
