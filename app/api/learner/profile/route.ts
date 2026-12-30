import {
	clearPersonalProfile,
	getPersonalProfile,
	tutorContextActive,
	PersonalProfileError,
	savePersonalProfile,
	setPersonalProfileOnboardingSkipped,
} from "@/src/server";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function GET() {
	return Response.json(
		{ profile: getPersonalProfile(), tutorContextActive: tutorContextActive() },
		{ headers: NO_STORE_HEADERS },
	);
}

export async function PUT(req: Request) {
	const body = await req.json().catch(() => undefined);
	if (body === undefined) {
		return Response.json({ error: "Invalid JSON body." }, { status: 400, headers: NO_STORE_HEADERS });
	}
	try {
		const profile = savePersonalProfile(body);
		return Response.json({ profile, tutorContextActive: tutorContextActive() }, { headers: NO_STORE_HEADERS });
	} catch (err) {
		if (err instanceof PersonalProfileError) {
			return Response.json({ error: err.message }, { status: err.status, headers: NO_STORE_HEADERS });
		}
		throw err;
	}
}

export async function PATCH(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.onboardingSkipped !== "boolean") {
		return Response.json(
			{ error: "PATCH requires a JSON object with boolean onboardingSkipped." },
			{ status: 400, headers: NO_STORE_HEADERS },
		);
	}
	const profile = setPersonalProfileOnboardingSkipped(body.onboardingSkipped);
	return Response.json({ profile, tutorContextActive: tutorContextActive() }, { headers: NO_STORE_HEADERS });
}

export async function DELETE(req: Request) {
	const url = new URL(req.url);
	const section = url.searchParams.get("section");
	try {
		const result = clearPersonalProfile(section);
		return Response.json(
			{ profile: result.profile, deleted: result.deleted, tutorContextActive: tutorContextActive() },
			{ headers: NO_STORE_HEADERS },
		);
	} catch (err) {
		if (err instanceof PersonalProfileError) {
			return Response.json({ error: err.message }, { status: err.status, headers: NO_STORE_HEADERS });
		}
		throw err;
	}
}
