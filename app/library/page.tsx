import { StudyLibrary } from "@/components/library/study-library";
import { listLibrary } from "@/src/server";
import { requirePageAuth } from "../_lib/auth";

export const dynamic = "force-dynamic";

export default async function LibraryPage() {
	await requirePageAuth("/library");
	return <StudyLibrary initial={listLibrary({ includeUsage: true })} />;
}
