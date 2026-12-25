import { createHash } from "node:crypto";
import { parsePluginManifest } from "../core/plugins.ts";
import { readCommunityPluginZip } from "./community-plugin-zip.ts";

export interface SelectedRelease {
	id: string;
	repository: string;
	version: string;
	apiVersion: number;
	minAppVersion: string;
	sha256: string;
}

export function verifyCommunityPluginPackage(zip: Buffer, selected: SelectedRelease, appVersion: string) {
	if (createHash("sha256").update(zip).digest("hex") !== selected.sha256) throw new Error("Release checksum mismatch");
	const files = readCommunityPluginZip(zip, selected.id);
	const raw = files.get("manifest.json");
	if (!raw || raw.length > 32 * 1024) throw new Error("Missing or oversized manifest");
	const manifest = parsePluginManifest(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)), selected.id, appVersion);
	if (manifest.version !== selected.version || manifest.apiVersion !== selected.apiVersion || manifest.minAppVersion !== selected.minAppVersion) {
		throw new Error("Manifest does not match the catalog release");
	}
	for (const file of [manifest.main, manifest.backend, manifest.styles]) {
		if (file && !files.get(file)?.length) throw new Error("Missing or empty plugin entry");
	}
	return files;
}
