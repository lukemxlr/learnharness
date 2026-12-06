/**
 * Lightweight read-only server barrel for `app/api/health/route.ts`.
 * Exposes ONLY `getProfileHealth` so `/api/health` never loads the full
 * `@/src/server` barrel (`stores.ts`, `keys.ts`, etc.) before bootstrap completes.
 */
export { getProfileHealth, type ProfileHealthResult } from "../store/sqlite/profile-lock.ts";
