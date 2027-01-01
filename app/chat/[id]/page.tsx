import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { PATHS } from "../../../config";
import { notFound } from "next/navigation";
import { ChatFromSeed } from "@/components/chat";
import { serializeSessionSeed } from "@/components/session-seed";
import { storedLesson, slotsConfigured, syncGoalLibraryAccess } from "@/src/core";
import { USER_AUTH_COOKIE_NAME, compactionInFlight, getChat, isTurnRunning, projectNativePoseMessages, readDispatchJobStatuses, readSettingsRecord, stores, turnFailure } from "@/src/server";
import { requirePageAuth } from "../../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string; source?: string }>;
}) {
	const [{ id }, { prompt, source }] = await Promise.all([params, searchParams]);
	const auth = await requirePageAuth(`/chat/${encodeURIComponent(id)}`);
	// Partition tab storage by profile and login without exposing the cookie or data path.
	const session = auth.authenticated ? (await cookies()).get(USER_AUTH_COOKIE_NAME)?.value : null;
	const draftScope = createHash("sha256").update(JSON.stringify([PATHS.data, auth.username, session])).digest("hex");
	const chat = getChat(id);
	if (!chat) notFound();
	const { goalId, roadmapNodeId } = chat.learningContext ?? {};
	const goal = goalId ? stores.goalsStore.getGoal(goalId) : null;
	const topic = goal && roadmapNodeId
		? goal.nodes.find((node) => node.id === roadmapNodeId)
		: undefined;
	const syncedAccess = goal
		? syncGoalLibraryAccess(
				chat.settings?.libraryAccess,
				chat.settings?.goalLibrarySync,
				goal.libraryRefs?.map((ref) => ref.id) ?? [],
			)
		: null;
	const effectiveLibraryAccess = syncedAccess ? syncedAccess.libraryAccess : chat.settings?.libraryAccess;
	const ambiguousLibraryIds = syncedAccess?.goalLibrarySync.ambiguousIds ?? [];
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	const inFlight = isTurnRunning(chat.id);
	const seedJson = serializeSessionSeed({
		// Same projection and JSON representation as GET /api/chats/[id].
		messages: projectNativePoseMessages(chat, inFlight),
		jobs: readDispatchJobStatuses(chat.id),
	});
	return (
		<ChatFromSeed
			initialTree={storedLesson(chat)}
			key={draftScope + chat.id}
			draftScope={draftScope}
			chatId={chat.id}
			title={chat.title}
			studyPlanTopic={goal ? { goalId: goal.id, id: topic?.id ?? "", title: topic?.title ?? goal.title } : undefined}
			kind={chat.kind ?? "teach"}
			seedJson={seedJson}
			practiceConfig={chat.settings?.practice}
			initialLibraryAccess={effectiveLibraryAccess}
			initialAmbiguousLibraryIds={ambiguousLibraryIds}
			initialSourceId={typeof source === "string" ? source : undefined}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={inFlight}
			initiallyCompacting={compactionInFlight(chat.id)}
		/>
	);
}
