import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { slotsConfigured, syncGoalLibraryAccess } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, readSettingsRecord, stores, turnFailure } from "@/src/server";
import { requirePageAuth } from "../../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	await requirePageAuth(`/chat/${encodeURIComponent(id)}`);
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
	return (
		<Chat
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			studyPlanTopic={goal ? { goalId: goal.id, id: topic?.id ?? "", title: topic?.title ?? goal.title } : undefined}
			plannedSession={goal ? chat.learningContext?.plannedSession : undefined}
			kind={chat.kind ?? "teach"}
			// Wave D: the record IS native agent history — the client view is
			// derived app-side (core/view.ts projectView; GET serves the same
			// native messages).
			initialMessages={chat.messages}
			initialLibraryAccess={effectiveLibraryAccess}
			initialAmbiguousLibraryIds={ambiguousLibraryIds}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={isTurnRunning(chat.id)}
			initiallyCompacting={compactionInFlight(chat.id)}
		/>
	);
}
