import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	SETTINGS_CATALOG,
	buildSettingsCatalog,
	diffChangedSettingIds,
	findSettingsTarget,
	recordRecentSetting,
	sanitizeUserSettings,
	searchSettingsCatalog,
	toggleFavoriteSetting,
	type UserSettings,
} from "../src/core/index.ts";
import { parseGeneralSettingsBody } from "../src/server/settings-body.ts";

describe("C01 settings catalog & natural-language search", () => {
	it("C04 finds the privacy controls in German and English", () => {
		const catalog = buildSettingsCatalog({ enabledPluginIds: [] });
		for (const query of ["Datenschutz", "privacy", "Speicherort"]) {
			assert.equal(searchSettingsCatalog(catalog, query)[0]?.entry.id, "general.privacy");
		}
	});
	it("exposes unique target ids covering all built-in sections and core plugins", () => {
		const ids = new Set<string>();
		const sections = new Set<string>();
		for (const entry of SETTINGS_CATALOG) {
			assert.ok(entry.id.trim().length > 0, "id must be non-empty");
			assert.equal(ids.has(entry.id), false, `duplicate target id: ${entry.id}`);
			ids.add(entry.id);
			sections.add(entry.section);
			assert.ok(entry.label.trim().length > 0, `${entry.id}: label required`);
			assert.ok(entry.description.trim().length > 0, `${entry.id}: description required`);
			assert.ok(entry.domTarget.trim().length > 0, `${entry.id}: domTarget required`);
		}
		for (const section of ["study", "appearance", "keys", "agent", "graph", "keyboard", "general", "core-plugins", "plugins", "plugin:flashcards", "plugin:drawing-pad"]) {
			assert.ok(sections.has(section), `expected section ${section} in catalog`);
		}
	});

	it("ranks Flashcards daily new cards limit #1 for German and English natural-language questions", () => {
		const catalog = buildSettingsCatalog({ enabledPluginIds: ["flashcards", "drawing-pad"] });
		for (const query of [
			"Wie ändere ich die tägliche Anzahl neuer Karteikarten?",
			"Tageslimit neuer Karten",
			"neue Karten pro Tag Limit",
			"How do I change the daily limit of new flashcards?",
			"new cards per day",
		]) {
			const hits = searchSettingsCatalog(catalog, query);
			assert.ok(hits.length > 0, `expected hits for "${query}"`);
			assert.equal(hits[0]!.entry.id, "plugin.flashcards.newPerDay", `expected newPerDay first for "${query}", got ${hits[0]!.entry.id}`);
			assert.equal(hits[0]!.entry.section, "plugin:flashcards");
			assert.equal(hits[0]!.entry.pluginSettingKey, "newPerDay");
		}
	});

	it("finds built-in and plugin settings from German & English everyday phrasing and exposes reveal groups", () => {
		const catalog = buildSettingsCatalog({ enabledPluginIds: ["flashcards", "drawing-pad", "rich-code-blocks"] });
		const cases: Array<[string, string, string?]> = [
			["Schriftgröße größer machen", "appearance.prose-size"],
			["Dark Mode Theme wechseln", "appearance.theme"],
			["Klausur Timer ausblenden", "study.exam-timer"],
			["GoodNotes kariertes Papier", "study.paper-style"],
			["Wiederholungsintervall vor der Klausur", "study.refresh-sprint", "study-custom-intervals"],
			["Sicherung erstellen Backup", "general.backups"],
			["API Schlüssel hinzufügen", "keys.providers"],
			["Tastenkürzel ändern", "keyboard.shortcuts"],
			["Startseite festlegen", "general.start-page"],
			["Stiftfarbe im dunklen Modus", "plugin.drawing-pad.darkInkColor"],
			["System Prompts anpassen", "agent.prompts", "agent-advanced-system"],
			["Wissensgraph Extraktion ausschalten", "graph.enabled"],
			["Wo bearbeite ich mein Lernprofil?", "study.personal-profile"],
			["Zielnote und Fächer eintragen", "study.personal-profile"],
		];
		for (const [query, expectedId, expectedReveal] of cases) {
			const hits = searchSettingsCatalog(catalog, query);
			assert.ok(hits.length > 0, `expected hits for "${query}"`);
			assert.equal(hits[0]!.entry.id, expectedId, `expected ${expectedId} first for "${query}", got ${hits.slice(0, 3).map(h => h.entry.id).join(", ")}`);
			if (expectedReveal) {
				assert.equal(hits[0]!.entry.revealGroup, expectedReveal, `expected revealGroup ${expectedReveal} for ${expectedId}`);
			}
		}
	});

	it("marks disabled core plugin settings as disabled and routes to core-plugins without mutating state", () => {
		const catalog = buildSettingsCatalog({ enabledPluginIds: [] });
		const hits = searchSettingsCatalog(catalog, "Tageslimit neuer Karten");
		assert.ok(hits.length > 0);
		const hit = hits[0]!;
		assert.equal(hit.entry.id, "plugin.flashcards.newPerDay");
		assert.equal(hit.entry.pluginDisabled, true);
		assert.equal(hit.entry.section, "core-plugins");
	});

	it("dynamically indexes custom community plugin settings schemas", () => {
		const catalog = buildSettingsCatalog({
			enabledPluginIds: ["flashcards", "community-pomodoro"],
			dynamicPlugins: [
				{
					id: "community-pomodoro",
					name: "Pomodoro Timer",
					origin: "community",
					enabled: true,
					rows: [
						{ key: "workMinutes", label: "Focus block minutes", description: "Length of one focus session" },
					],
				},
			],
		});
		const hits = searchSettingsCatalog(catalog, "Pomodoro focus block");
		assert.ok(hits.length > 0);
		assert.equal(hits[0]!.entry.section, "plugin:community-pomodoro");
		assert.equal(hits[0]!.entry.pluginSettingKey, "workMinutes");
		assert.ok(findSettingsTarget(catalog, hits[0]!.entry.id));
	});

	it("toggles favorites, records deduplicated recent changes newest-first, and diffs modified setting ids", () => {
		let favs = toggleFavoriteSetting([], "appearance.prose-size");
		favs = toggleFavoriteSetting(favs, "plugin.flashcards.newPerDay");
		assert.deepEqual(favs, ["appearance.prose-size", "plugin.flashcards.newPerDay"]);
		favs = toggleFavoriteSetting(favs, "appearance.prose-size");
		assert.deepEqual(favs, ["plugin.flashcards.newPerDay"]);

		let recent = recordRecentSetting([], "appearance.prose-size", 1000);
		recent = recordRecentSetting(recent, "study.exam-timer", 2000);
		recent = recordRecentSetting(recent, "appearance.prose-size", 3000);
		assert.deepEqual(recent, [
			{ id: "appearance.prose-size", changedAt: 3000 },
			{ id: "study.exam-timer", changedAt: 2000 },
		]);

		const prev: UserSettings = { version: 2, appearance: { proseFontSize: 16 }, learner: { defaultExamTimerVisibility: "visible" } };
		const next: UserSettings = { version: 2, appearance: { proseFontSize: 18 }, learner: { defaultExamTimerVisibility: "hidden" }, general: { startPage: "graph" } };
		const changed = diffChangedSettingIds(prev, next);
		assert.deepEqual(changed.sort(), ["appearance.prose-size", "general.start-page", "study.exam-timer"]);
	});

	it("validates favoriteSettings and recentSettings strictly on write and sanitizes leniently on read", () => {
		const valid = parseGeneralSettingsBody({
			favoriteSettings: ["appearance.prose-size", "plugin.flashcards.newPerDay"],
			recentSettings: [{ id: "appearance.prose-size", changedAt: 1700000000000 }],
		});
		assert.equal(valid.ok, true);
		if (valid.ok) {
			assert.deepEqual(valid.settings.favoriteSettings, ["appearance.prose-size", "plugin.flashcards.newPerDay"]);
			assert.deepEqual(valid.settings.recentSettings, [{ id: "appearance.prose-size", changedAt: 1700000000000 }]);
		}

		assert.equal(parseGeneralSettingsBody({ favoriteSettings: "nope" }).ok, false);
		assert.equal(parseGeneralSettingsBody({ favoriteSettings: [""] }).ok, false);
		assert.equal(parseGeneralSettingsBody({ recentSettings: [{ id: "x", changedAt: -1 }] }).ok, false);
		assert.equal(parseGeneralSettingsBody({ recentSettings: [{ id: "", changedAt: 10 }] }).ok, false);

		const sanitized = sanitizeUserSettings({
			version: 2,
			general: {
				favoriteSettings: ["appearance.theme", 42, "", "appearance.theme"],
				recentSettings: [
					{ id: "study.exam-timer", changedAt: 2000 },
					{ id: "", changedAt: 1000 },
					{ id: "study.exam-timer", changedAt: 1500 },
				],
			},
		});
		assert.ok(sanitized);
		assert.deepEqual(sanitized.general?.favoriteSettings, ["appearance.theme"]);
		assert.deepEqual(sanitized.general?.recentSettings, [{ id: "study.exam-timer", changedAt: 2000 }]);
	});
});
