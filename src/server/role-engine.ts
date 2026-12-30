/**
 * Shared BYOK Role Engine Resolver for M1–M5 Subagents (Curator, Reevaluator, Scope Architect, Exam Generator, Exam Grader).
 *
 * Honors independent per-role overrides (`slot` OR explicit `model` + `thinkingLevel`),
 * C05 background policy (provider allowlist, fallbacks, daily limits, usage ledger),
 * refuses honestly with ModelsNotConfiguredError / ProviderKeyMissingError / BackgroundPolicyBlockedError,
 * and enforces Vision capability checks when image-based grading is required.
 */

import type { ModelRole } from "../../config.ts";
import type { PiEngine, ResolvedModelSpec } from "../agent/models.ts";
import { createGuardedBackgroundEngine } from "./background-policy.ts";

export { VisionCapabilityRequiredError } from "./role-engine-errors.ts";

export function resolveConfiguredRoleEngine(
	role: ModelRole,
	options: { requireVision?: boolean; background?: boolean; automatic?: boolean; model?: ResolvedModelSpec } = {},
): PiEngine {
	return createGuardedBackgroundEngine(role, {
		requireVision: options.requireVision,
		background: options.background ?? true,
		automatic: options.automatic ?? (options.background ?? true),
		model: options.model,
	});
}
