import type { PluginSubmissionOccurrence } from "learnharness-plugin-api";

// Read only the small acknowledgment vocabulary; do not instantiate arbitrary
// recursively immutable custom payload/solution types while inspecting identity.
type History = readonly unknown[];
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
export function occurrenceKey(occurrence: PluginSubmissionOccurrence): string {
  return JSON.stringify([occurrence.messageId, occurrence.contentIndex, occurrence.toolCallId, occurrence.toolName]);
}
/** Observe pose ACKNOWLEDGMENTS only, never infer active input, shuffle options,
 * read solutions, or interpret conclude/dismissal/model prose. Custom identities
 * come from host-persisted details.pluginProblem, not arbitrary custom tool names. */
export function acceptedPoseKeys(messages: History): string[] {
  const results = new Map<string, { index: number; native: boolean; custom: boolean }>();
  messages.forEach((value, index) => {
    const message = object(value);
    if (!message || message.role !== "toolResult" || message.isError || typeof message.toolCallId !== "string" || typeof message.toolName !== "string") return;
    const details = object(message.details);
    const snapshot = object(details?.pluginProblem);
    const custom = snapshot?.protocolVersion === 1 && typeof snapshot.problemId === "string" &&
      typeof snapshot.pluginId === "string" && typeof snapshot.typeId === "string";
    if (message.toolName === "problem" || custom) results.set(JSON.stringify([message.toolCallId, message.toolName]),
      { index, native: message.toolName === "problem", custom });
  });
  const poses: string[] = [];
  messages.forEach((value, index) => {
    const message = object(value);
    if (!message || message.role !== "assistant" || typeof message.id !== "string" || !Array.isArray(message.content)) return;
    const messageId = message.id;
    message.content.forEach((value: unknown, contentIndex: number) => {
      const part = object(value);
      if (!part || part.type !== "toolCall" || typeof part.id !== "string" || typeof part.name !== "string") return;
      const ack = results.get(JSON.stringify([part.id, part.name]));
      if (!ack || ack.index <= index || (!ack.native && !ack.custom)) return;
      poses.push(occurrenceKey({ messageId, contentIndex, toolCallId: part.id, toolName: part.name }));
    });
  });
  return poses;
}
export function parsePoseResponse(value: unknown, sessionId: string): string[] {
  const input = object(value);
  if (!input || input.sessionId !== sessionId || !Array.isArray(input.poses) || !input.poses.every(pose => typeof pose === "string"))
    throw new Error("Could not confirm the current practice problem. Your drawing has been kept.");
  return input.poses as string[];
}

/** Keep only explicitly parked attempts when another problem opens. */
export function parkedPoseKeys(messages: History): string[] {
  const parked = new Set<string>();
  for (const raw of messages) {
    const m = object(raw);
    if (m?.role !== "custom") continue;
    const d = object(m.details);
    if (typeof d?.problemCallId !== "string") continue;
    if (m.customType === "problem-dismissed" && d.reason === "later") parked.add(d.problemCallId);
    if (m.customType === "practice-action" && d.type === "resume") parked.delete(d.problemCallId);
  }
  return parked.size ? acceptedPoseKeys(messages).filter(key => parked.has(JSON.parse(key)[2])) : [];
}

/** Keep all open (unconcluded, unreplaced, undismissed) worksheet problems AND parked problems. */
export function retainedPoseKeys(messages: History): string[] {
  const cleanResults = new Map<string, Record<string, unknown>>();
  for (const raw of messages) {
    const m = object(raw);
    if (!m || m.role !== "toolResult" || m.isError || typeof m.toolCallId !== "string") continue;
    cleanResults.set(m.toolCallId, m);
  }
  const openIds: string[] = [];
  const parkedIds = new Set<string>();
  const removeOpen = (id: string) => {
    const idx = openIds.indexOf(id);
    if (idx >= 0) openIds.splice(idx, 1);
  };
  for (const raw of messages) {
    const m = object(raw);
    if (!m) continue;
    if (m.role === "custom") {
      const d = object(m.details);
      if (m.customType === "problem-dismissed") {
        const target = typeof d?.problemCallId === "string" ? d.problemCallId : openIds.at(-1);
        if (target) {
          removeOpen(target);
          if (d?.reason === "later") parkedIds.add(target);
        }
      } else if (m.customType === "practice-action" && d?.type === "resume" && typeof d.problemCallId === "string") {
        parkedIds.delete(d.problemCallId);
        if (!openIds.includes(d.problemCallId)) openIds.push(d.problemCallId);
      }
      continue;
    }
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    if (m.stopReason === "error" || m.stopReason === "aborted") continue;
    for (const partRaw of m.content) {
      const part = object(partRaw);
      if (!part || part.type !== "toolCall" || typeof part.id !== "string" || typeof part.name !== "string") continue;
      const ack = cleanResults.get(part.id);
      if (!ack) continue;
      const ackDetails = object(ack.details);
      const args = object(part.arguments);
      if (part.name === "conclude") {
        const explicit = (typeof args?.problemCallId === "string" ? args.problemCallId : undefined)
          ?? (typeof ackDetails?.problemCallId === "string" ? ackDetails.problemCallId : undefined);
        const target = explicit ?? openIds.at(-1);
        if (target) {
          removeOpen(target);
          if (args?.outcome !== "dismissed") parkedIds.delete(target);
        }
        continue;
      }
      const snapshot = object(ackDetails?.pluginProblem);
      const isCustom = snapshot?.protocolVersion === 1 && typeof snapshot.problemId === "string" &&
        typeof snapshot.pluginId === "string" && typeof snapshot.typeId === "string";
      if (part.name !== "problem" && !isCustom) continue;
      const replacesId = (typeof ackDetails?.replacesProblemCallId === "string" ? ackDetails.replacesProblemCallId : undefined)
        ?? (typeof args?.replacesProblemCallId === "string" ? args.replacesProblemCallId : undefined);
      if (replacesId) {
        const idx = openIds.indexOf(replacesId);
        if (idx >= 0) openIds.splice(idx, 1, part.id);
        else if (!openIds.includes(part.id)) openIds.push(part.id);
      } else if (!openIds.includes(part.id)) {
        openIds.push(part.id);
      }
    }
  }
  const keep = new Set<string>([...openIds, ...parkedIds]);
  return keep.size ? acceptedPoseKeys(messages).filter(key => keep.has(JSON.parse(key)[2])) : [];
}
