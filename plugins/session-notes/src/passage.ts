import type { PluginSelection, PluginSidePanelContext } from "learnharness-plugin-api";

export type RevealPassage = NonNullable<PluginSidePanelContext["revealPassage"]>;
type Passage = Parameters<RevealPassage>[0];
type Selection = Pick<PluginSelection, "sessionId" | "source" | "text" | "markdown" | "selector">;

// Keep the quote independent of later edits, in the same revision as the note.
// Escape hyphens as well so selected text can never close the HTML comment.
export function passageMarkdown(selection: Selection): string {
  const { sessionId, source, selector, text, markdown } = selection;
  const passage: Passage = { sessionId, messageId: source.messageId, text, ...selector };
  const encoded = encodeURIComponent(JSON.stringify(passage)).replaceAll("-", "%2D");
  return (markdown ?? text) + "\n\n<!-- lh-passage:v1:" + encoded + " -->\n";
}

export function readPassage(source: string): Passage | null {
  const match = /^<!-- lh-passage:v1:([^\s<>]+) -->$/.exec(source);
  if (!match) return null;
  try {
    const value = JSON.parse(decodeURIComponent(match[1]!));
    if (!value || typeof value !== "object") return null;
    const { sessionId, messageId, text, start, end, prefix, suffix } = value;
    if (![sessionId, messageId, text, prefix, suffix].every(field => typeof field === "string")
      || !sessionId || !messageId || !text.trim() || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < 0 || end <= start) return null;
    return { sessionId, messageId, text, start, end, prefix, suffix };
  } catch { return null; }
}
