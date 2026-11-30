import { isRequestAuthenticated, revokeUserSessions, serializeClearSessionCookie } from "@/src/server";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
	// Only rotate the server-side session secret when the caller holds a valid session,
	// preventing unauthenticated logout-DoS while ensuring real logouts immediately revoke stolen cookies.
	if (isRequestAuthenticated(request)) {
		revokeUserSessions();
	}
	return Response.json(
		{ ok: true },
		{
			status: 200,
			headers: {
				"Cache-Control": "no-store",
				"Set-Cookie": serializeClearSessionCookie(request),
			},
		},
	);
}
