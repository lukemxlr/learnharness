import { MemoryPage } from "@/components/memory/memory-page";
import { getLearnerMemorySnapshot } from "@/src/server";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function LearningProfilePage({searchParams}: {searchParams: Promise<{entry?: string; tab?: string}>}) {
	await requirePageAuth("/memory");
	const initialSnapshot = getLearnerMemorySnapshot();
	const {entry, tab} = await searchParams;
	return <MemoryPage entryId={entry} improve={tab === "improve"} initialSnapshot={initialSnapshot} />;
}
