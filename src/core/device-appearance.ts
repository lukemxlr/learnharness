import { sanitizeAppearance, type AppearanceSettings } from "./settings.ts";

export const DEVICE_APPEARANCE_KEY = "lh.appearance.v1";
// A null entry masks a shared value with the factory default. Absent entries inherit.
export type DeviceChanges = Record<string, string | boolean | number | null>;

function flatten(value: AppearanceSettings = {}): DeviceChanges {
	const fields: DeviceChanges = {};
	for (const [key, field] of Object.entries(value)) {
		if (field && typeof field === "object") {
			for (const [name, v] of Object.entries(field)) {
				if (v === null || typeof v === "string" || typeof v === "number") fields[key + "." + name] = v;
			}
		} else if (field !== undefined) fields[key] = field;
	}
	return fields;
}

export function deviceChanges(shared: AppearanceSettings | undefined, desired: AppearanceSettings): DeviceChanges {
	const base = flatten(shared),
		next = flatten(desired);
	const changes: DeviceChanges = {};
	for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
		if (base[key] !== next[key]) changes[key] = next[key] ?? null;
	}
	return changes;
}

export function applyDeviceChanges(shared: AppearanceSettings | undefined, changes: DeviceChanges) {
	if (!Object.keys(changes).length) return shared;
	const raw: Record<string, unknown> = Object.create(null);
	const colors: DeviceChanges = Object.create(null),
		md: DeviceChanges = Object.create(null);
	for (const [key, value] of Object.entries({ ...flatten(shared), ...changes })) {
		if (value === null) continue;
		if (key.startsWith("colors.")) colors[key.slice(7)] = value;
		else if (key.startsWith("mdRendering.")) md[key.slice(12)] = value;
		else raw[key] = value;
	}
	if (Object.keys(colors).length) raw.colors = colors;
	if (Object.keys(md).length) raw.mdRendering = md;
	return sanitizeAppearance(raw);
}

export function readDeviceChanges(text: string | null): DeviceChanges {
	try {
		const value = JSON.parse(text ?? "{}");
		if (
			value &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			Object.values(value).every((v) => v === null || ["string", "number", "boolean"].includes(typeof v))
		)
			return value;
	} catch {
		/* malformed device storage falls back to the server */
	}
	return {};
}
