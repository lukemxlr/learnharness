import { NewSession } from "@/components/new-session";
import { readSettingsRecord } from "@/src/server";
import { slotsConfigured } from "@/src/core";
import { requirePageAuth } from "../../_lib/auth.ts";
import { resolveLibraryEntryById } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function NewSessionPage({
	searchParams,
}: {
	searchParams: Promise<{ mode?: string; library?: string }>;
}) {
	const { mode, library } = await searchParams;
	const query = new URLSearchParams();
	if (mode) query.set("mode", mode);
	if (library) query.set("library", library);
	const nextPath = query.size ? `/chat/new?${query}` : "/chat/new";
	await requirePageAuth(nextPath);
	const entry = library ? resolveLibraryEntryById(library)?.entry : undefined;
	return (
		<NewSession
			initialConfigured={slotsConfigured(readSettingsRecord()?.models)}
			mode={mode === "practice" ? "practice" : "teach"}
			initialLibraryRef={entry ? { id: entry.id, kind: entry.kind, labelSnapshot: entry.relPath } : undefined}
		/>
	);
}
