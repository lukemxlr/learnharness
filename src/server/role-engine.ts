/**
 * Shared BYOK Role Engine Resolver for M1–M5 Subagents (Curator, Reevaluator, Scope Architect, Exam Generator, Exam Grader).
 *
 * Honors independent per-role overrides (`slot` OR explicit `model` + `thinkingLevel`),
 * refuses honestly with ModelsNotConfiguredError / ProviderKeyMissingError, and enforces
 * Vision capability checks when image-based grading is required.
 */

import type { ModelRole } from "../../config.ts";
import { piEngineForSpec, type PiEngine, type ResolvedModelSpec } from "../agent/models.ts";
import {
	ModelsNotConfiguredError,
	ProviderKeyMissingError,
	ROLE_SLOT,
	type BackgroundModelRole,
	type ModelSlotName,
} from "../core/settings.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { providerKeyPresent } from "./keys.ts";
import { stores } from "./stores.ts";

export class VisionCapabilityRequiredError extends Error {
	readonly role: ModelRole;
	readonly modelId: string;
	constructor(role: ModelRole, modelId: string) {
		super(
			`The selected model for "${role}" (${modelId}) does not support image input. Choose a Vision-capable model in Settings → Agent to grade handwritten or scanned PDF pages.`,
		);
		this.name = "VisionCapabilityRequiredError";
		this.role = role;
		this.modelId = modelId;
	}
}

export function resolveConfiguredRoleEngine(
	role: ModelRole,
	options: { requireVision?: boolean; background?: boolean; model?: ResolvedModelSpec } = {},
): PiEngine {
	const record = stores.settingsStore.readSettings();
	const override = record?.agent?.models?.[role as BackgroundModelRole];
	const effectiveSlot: ModelSlotName = override?.slot ?? ROLE_SLOT[role];
	const spec = options.model ?? resolveRoleSpec(role, record);
	if (!spec) {
		throw new ModelsNotConfiguredError([effectiveSlot]);
	}
	if (!providerKeyPresent(spec.provider)) {
		throw new ProviderKeyMissingError(spec.provider, [effectiveSlot]);
	}
	const engine = piEngineForSpec(
		spec,
		options.background ?? true,
		undefined,
		() => stores.settingsStore.readSettings()?.models?.[effectiveSlot]?.cacheRetention,
	);
	if (options.requireVision && !engine.model.input.includes("image")) {
		throw new VisionCapabilityRequiredError(role, `${engine.model.provider}:${engine.model.id}`);
	}
	return engine;
}
