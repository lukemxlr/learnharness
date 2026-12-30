import { privateTutorModel } from "@/src/server";
import { requirePageAuth } from "../_lib/auth.ts";
import { PrivateTutor } from "@/components/private-tutor";

export const dynamic = "force-dynamic";

export default async function PrivatePage() {
	await requirePageAuth("/private");
	return <PrivateTutor model={privateTutorModel()} />;
}
