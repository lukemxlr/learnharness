import type { PluginSelection, PluginUi } from "learnharness-plugin-api";
import { fromMarkdown } from "mdast-util-from-markdown";
import { options } from "./markdown.ts";
import { appendParagraph, type DocumentState, type NoteDocument } from "./documents.ts";
import { passageMarkdown, readPassage } from "./passage.ts";

type Section = { start: number; end: number; text: string };

// Use Markdown offsets so a heading inside a code block never splits a section.
export function sections(text: string): Section[] {
  const result: Section[] = [];
  let heading: Section | undefined;
  for (const node of fromMarkdown(text, options).children) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    if (node.type === "html" && readPassage(node.value)) {
      const last = result.at(-1);
      if (last) last.end = end;
      heading = undefined;
      continue;
    }
    if (heading && node.type !== "heading") {
      heading.end = end;
      heading.text = text.slice(heading.start, end);
    } else {
      const section = { start, end, text: text.slice(start, end) };
      result.push(section);
      heading = node.type === "heading" ? section : undefined;
    }
  }
  return result;
}

export function revise(current: string, original: string, part: Section | undefined, proposal: string) {
  if (current !== original) throw new Error("Notes changed. Reopen the comparison.");
  if (!part) return appendParagraph(original, proposal);
  const after = original.slice(part.end);
  const body = proposal.endsWith("\n") && /^(?:\r\n|\n|\r)/.test(after) ? proposal.slice(0, -1) : proposal;
  return original.slice(0, part.start) + body + after;
}

export function reviewAnswer(ui: PluginUi, note: NoteDocument, selection: PluginSelection, answer: string) {
  const title = "Review in Notes";
  const dialog = ui.openDialog({ title, content(container, signal) {
    const doc = container.ownerDocument;
    const body = doc.createElement("div");
    body.className = "lh-session-notes-recovery";
    const heading = doc.createElement("h2"); heading.textContent = title;
    const target = doc.createElement("select");
    target.style.maxWidth = "100%";
    target.setAttribute("aria-label", "Note section");
    const option = (text: string) => {
      const item = doc.createElement("option"); item.textContent = text; target.append(item);
    };
    option("New section");
    const field = (label: string, text: string) => {
      const element = doc.createElement("textarea");
      element.readOnly = true; element.value = text; element.rows = 5;
      element.setAttribute("aria-label", label);
      return element;
    };
    const mine = field("My version", "");
    const theirs = field("Tutor suggestion", answer);
    const status = doc.createElement("p"); status.setAttribute("role", "status");
    body.append(heading, target, "My version", mine, "Tutor suggestion", theirs, status);
    container.append(body);
    let original: string | null = null;
    let parts: Section[] = [];
    let current: DocumentState;
    let accepted = false;
    let failure: string | null = null;
    const render = (state: DocumentState) => {
      const stale = state.text !== original;
      status.textContent = state.error?.message ?? failure ?? (accepted ? "Saving…" : stale ? "Notes changed. Reopen the comparison."
        : original === null ? "Loading…" : "Only this section will change. A lesson link will be included.");
      apply.update({ disabled: accepted || !!state.error || state.reloading || original === null || stale });
    };
    target.onchange = () => { mine.value = parts[target.selectedIndex - 1]?.text ?? ""; };
    const apply = ui.mountButton(body, { label: "Accept suggestion", disabled: true, async onClick() {
      if (accepted || signal.aborted || current.error || current.reloading || original === null || current.text !== original) return;
      const proposal = passageMarkdown({ ...selection, markdown: answer });
      const next = revise(current.text, original, parts[target.selectedIndex - 1], proposal);
      accepted = true;
      failure = null;
      render(current);
      try {
        await note.replace(original, next);
        if (!signal.aborted) dialog.dispose();
      } catch (error) {
        accepted = false;
        if (!signal.aborted) {
          failure = current.text !== original
            ? "Notes changed. Reopen the comparison."
            : current.error
              ? "Could not save. Open Notes to recover your draft."
              : `Could not save: ${error instanceof Error ? error.message : String(error)}`;
          render(current);
        }
      }
    } }, { signal });
    ui.mountButton(body, { label: "Dismiss", variant: "outline", onClick: () => dialog.dispose() }, { signal });
    const off = note.observe(state => {
      current = state;
      if (original === null && state.text !== null) {
        original = state.text;
        parts = sections(original);
        parts.forEach((part, i) => option((i + 1) + ". " + part.text.slice(0, 64)));
      }
      render(state);
    }, { flushOnClose: false });
    return () => { off(); body.remove(); };
  } }, { signal: selection.signal });
}
