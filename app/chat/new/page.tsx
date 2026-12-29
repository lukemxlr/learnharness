import { NewSession } from "@/components/new-session";
import { getChat, readSettingsRecord } from "@/src/server";
import { slotsConfigured, storedLesson } from "@/src/core";
import { requirePageAuth } from "../../_lib/auth.ts";
import { resolveLibraryEntryById } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function NewSessionPage({
	searchParams,
}: {
	searchParams: Promise<{ mode?: string; library?: string; lesson?: string; section?: string }>;
}) {
	const { mode, library, lesson, section } = await searchParams;
	const query = new URLSearchParams();
	if (mode) query.set("mode", mode);
	if (library) query.set("library", library);
	if (lesson && section) { query.set("lesson",lesson); query.set("section",section); }
	const nextPath = query.size ? `/chat/new?${query}` : "/chat/new";
	await requirePageAuth(nextPath);
	const topic = mode === "practice" && lesson && section && /^[a-zA-Z0-9_-]+$/.test(lesson)
		? storedLesson(getChat(lesson))?.nodes.find(node => node.id === section)?.title : undefined;
	const entry = library ? resolveLibraryEntryById(library)?.entry : undefined;
	return (
		<NewSession
			initialTopic={topic}
			initialConfigured={slotsConfigured(readSettingsRecord()?.models)}
			mode={mode === "practice" ? "practice" : "teach"}
			initialLibraryRef={entry ? { id: entry.id, kind: entry.kind, labelSnapshot: entry.relPath } : undefined}
		/>
	);
}
