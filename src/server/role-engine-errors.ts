import type { ModelRole } from "../../config.ts";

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
