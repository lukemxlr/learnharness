"use client";

import { createContext, useContext } from "react";
import type { SettingsRevealGroup } from "@/src/core";

export interface SettingsDiscoveryContextValue {
	favorites: ReadonlySet<string>;
	toggleFavorite: (id: string) => void;
	highlightedTarget: string | null;
	revealRequest: { group: SettingsRevealGroup; nonce: number } | null;
	activePluginId: string | null;
}

export const SettingsDiscoveryContext = createContext<SettingsDiscoveryContextValue | null>(null);

export function useSettingsDiscovery(): SettingsDiscoveryContextValue | null {
	return useContext(SettingsDiscoveryContext);
}

export const PLUGIN_SETTING_CHANGED_EVENT = "lh:plugin-setting-changed";

export function notifyPluginSettingChanged(pluginId: string, key: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(PLUGIN_SETTING_CHANGED_EVENT, { detail: { pluginId, key } }));
}
