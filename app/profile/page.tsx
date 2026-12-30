import { PersonalProfilePage } from "@/components/profile/personal-profile-page";
import { getPersonalProfile } from "@/src/server";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
	await requirePageAuth("/profile");
	const initialProfile = getPersonalProfile();
	return <PersonalProfilePage initialProfile={initialProfile} />;
}
