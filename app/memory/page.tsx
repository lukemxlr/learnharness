import { MemoryPage } from "@/components/memory/memory-page";
import { getLearnerMemorySnapshot } from "@/src/server";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function LearningProfilePage() {
	await requirePageAuth("/memory");
	const initialSnapshot = getLearnerMemorySnapshot();
	return <MemoryPage initialSnapshot={initialSnapshot} />;
}
