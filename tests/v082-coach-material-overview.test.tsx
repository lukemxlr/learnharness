import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";

import { tinyPdf } from "./helpers/tiny-pdf.ts";
import type { GoalWithReadiness, LearningGoal, MaterialCoverageEntry } from "../src/core/index.ts";
import { computeExamReadiness } from "../src/core/goals/readiness.ts";
import { assembleMaterialBundle, type MaterialBundleSource } from "../src/server/material-bundle.ts";
import { createGoalMaterialTools } from "../src/server/goal-material-tools.ts";
import { deduplicateMaterialNotes } from "../components/material-coverage-strip.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

function makeTextPdf(pageCount: number, prefix: string): Uint8Array {
	const pages = Array.from({ length: pageCount }, (_, i) => {
		const pageNum = i + 1;
		return {
			runs: [
				{
					text: `${prefix} PAGE ${pageNum} UNIQUE_MARKER_${pageNum}`,
					x: 40,
					y: 740,
					size: 11,
				},
			],
		};
	});
	return tinyPdf(pages);
}

function makeLargeCoverageAndWarnings(): {
	coverage: MaterialCoverageEntry[];
	warnings: string[];
} {
	const coverage: MaterialCoverageEntry[] = [];
	const warnings: string[] = [
		"40 additional source file(s) exceeded the 40-file generation limit and were not included.",
	];

	for (let i = 1; i <= 12; i++) {
		coverage.push({
			sourceKind: "library_file",
			sourceId: `lib_full_${i}`,
			displayName: `library://pscd/lec_${String(i).padStart(2, "0")}.pdf`,
			format: "pdf",
			status: "full",
			unitKind: "pages",
			unitsTotal: 8,
			unitsIncluded: 8,
			charsTotal: 4000,
			charsIncluded: 4000,
			visualAssetsTotal: 0,
			visualAssetsInspected: 0,
			warnings: [],
		});
	}

	for (let i = 1; i <= 28; i++) {
		const isImage = i > 12;
		const displayName = isImage
			? `library://pscd/images/nature_${String(i).padStart(2, "0")}.jpg`
			: `library://pscd/practica_${i}.pdf`;
		const warningText = isImage
			? "Showing 0 of 1 visual items available for visual inspection."
			: "Text budgeted to 2,400 of 3,000 chars (80%).";
		coverage.push({
			sourceKind: "library_file",
			sourceId: `lib_partial_${i}`,
			displayName,
			format: isImage ? "jpg" : "pdf",
			status: "partial_budget",
			unitKind: isImage ? "images" : "pages",
			unitsTotal: isImage ? 1 : 6,
			unitsIncluded: isImage ? 0 : 4,
			charsTotal: isImage ? 0 : 3000,
			charsIncluded: isImage ? 0 : 2400,
			visualAssetsTotal: isImage ? 1 : 0,
			visualAssetsInspected: 0,
			warnings: [warningText],
		});
		warnings.push(`${displayName}: ${warningText}`);
	}

	for (let i = 41; i <= 80; i++) {
		coverage.push({
			sourceKind: "library_file",
			sourceId: `lib_overflow_${i}`,
			displayName: `library://pscd/extra_${i}.pdf`,
			format: "pdf",
			status: "partial_budget",
			unitKind: "lines",
			unitsTotal: 0,
			unitsIncluded: 0,
			charsTotal: 0,
			charsIncluded: 0,
			visualAssetsTotal: 0,
			visualAssetsInspected: 0,
			warnings: ["Not inspected because the generation file limit was reached."],
		});
	}

	return { coverage, warnings };
}

function makeGoalFixture(coverage: MaterialCoverageEntry[]): GoalWithReadiness {
	const now = new Date().toISOString();
	const goal: LearningGoal = {
		id: "goal_v082_large",
		kind: "exam",
		title: "Final",
		subject: "PSCD",
		status: "active",
		createdAt: now,
		updatedAt: now,
		examDate: "2026-12-21",
		materials: [
			{
				attachmentId: "att_img",
				filename: "image.png",
				addedAt: now,
				pageCount: 1,
				textPages: 0,
				scannedPages: 1,
				annotatedPages: 0,
				emptyPages: 0,
				unreadablePages: 0,
				warnings: [],
				format: "png",
				unitKind: "images",
				unitsTotal: 1,
			},
		],
		libraryRefs: [{ id: "folder_pscd", kind: "folder", labelSnapshot: "pscd" }],
		latestMaterialCoverage: coverage,
		scopeContract: {
			summary: "Final exam prep",
			includedTopics: ["Concurrency basics", "Semaphores"],
			excludedTopics: [],
			permittedAids: [],
			sourceAnchors: [],
		},
		modules: [{ id: "m1", title: "Concurrencia básica", order: 0 }],
		nodes: [],
		draftPlan: {
			scopeContract: {
				summary: "Examen final de PSCD",
				includedTopics: ["Ejercicios de concurrencia"],
				excludedTopics: [],
				permittedAids: [],
				sourceAnchors: [],
			},
			modules: [{ id: "m1", title: "Concurrencia básica", order: 0 }],
			nodes: [
				{
					id: "n1",
					moduleId: "m1",
					title: "Ejercicios de concurrencia y exclusión mutua",
					description: "Problemas de concurrencia básica",
					operators: ["analyze"],
					estimatedMinutes: 45,
					prerequisites: [],
					sourceRef: "Sesiones 01-03.pdf",
					competencyIds: [],
				},
			],
		},
		coachMessages: [
			{
				id: "cm_1",
				role: "assistant",
				content: "Para afinarlo, dos preguntas: ¿Cuántas horas puedes dedicar al día?",
				at: now,
			},
		],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: [],
		linkedExamSimIds: [],
	};
	return {
		goal,
		readiness: computeExamReadiness({
			goal,
			stateByCompetencyId: new Map(),
			watchpoints: [],
			evidence: [],
			examSims: [],
		}),
	};
}

let cleanupDom: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanupDom?.();
	cleanupDom = undefined;
});

async function setupDom() {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active, configurable: true });
	const selection = {
		anchorNode: null as Node | null,
		anchorOffset: 0,
		focusNode: null as Node | null,
		focusOffset: 0,
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(doc, { getSelection: () => selection, oninput: null });
	win.HTMLElement.prototype.focus = function () {
		active = this;
	};
	win.HTMLElement.prototype.scrollIntoView = () => {};
	win.HTMLElement.prototype.getBoundingClientRect = () => ({
		x: 200,
		y: 600,
		left: 200,
		right: 240,
		top: 600,
		bottom: 640,
		width: 40,
		height: 40,
		toJSON() {},
	});
	const storage = new Map<string, string>();
	const storageImpl = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => storage.set(k, v),
		removeItem: (k: string) => storage.delete(k),
		clear: () => storage.clear(),
	};
	Object.defineProperty(win, "sessionStorage", { configurable: true, value: storageImpl });
	Object.defineProperty(win, "localStorage", { configurable: true, value: storageImpl });
	Object.defineProperty(win, "location", {
		configurable: true,
		value: { search: "", pathname: "/exams/goal_v082_large", href: "http://localhost/exams/goal_v082_large" },
	});

	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, next] of Object.entries({
		React,
		window: win,
		document: doc,
		Node: win.Node,
		HTMLElement: win.HTMLElement,
		Element: win.Element,
		Event: win.Event,
		CustomEvent: win.CustomEvent,
		sessionStorage: storageImpl,
		localStorage: storageImpl,
		requestAnimationFrame: (cb: FrameRequestCallback) => {
			cb(0);
			return 0;
		},
		cancelAnimationFrame: () => {},
		IS_REACT_ACT_ENVIRONMENT: true,
		innerWidth: 1200,
		innerHeight: 800,
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: next });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	cleanupDom = async () => {
		await act(async () => {
			root.unmount();
		});
		for (const [name, desc] of previous) {
			if (desc) Object.defineProperty(globalThis, name, desc);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	return { win, doc, root };
}

describe("v0.8.2 Study Plan Coach: compact collapsed material overview & deduplicated warnings", () => {
	it("deduplicates per-file warnings already present in coverage while preserving unique bundle-level notes", () => {
		const { coverage, warnings } = makeLargeCoverageAndWarnings();
		const extra = deduplicateMaterialNotes(coverage, [
			...warnings,
			"40 additional source file(s) exceeded the 40-file generation limit and were not included.",
			'"library://pscd/missing.pdf" could not be found and was skipped.',
		]);
		assert.deepEqual(extra, [
			"40 additional source file(s) exceeded the 40-file generation limit and were not included.",
			'"library://pscd/missing.pdf" could not be found and was skipped.',
		]);

		const withMissing: MaterialCoverageEntry[] = [
			...coverage,
			{
				sourceKind: "library_file",
				sourceId: "lib_missing",
				displayName: "library://pscd/missing.pdf",
				format: "pdf",
				status: "unreadable",
				unitKind: "pages",
				unitsTotal: 0,
				unitsIncluded: 0,
				charsTotal: 0,
				charsIncluded: 0,
				visualAssetsTotal: 0,
				visualAssetsInspected: 0,
				warnings: ['File "library://pscd/missing.pdf" could not be found on disk.'],
			},
		];
		assert.deepEqual(
			deduplicateMaterialNotes(withMissing, [
				...warnings,
				'"library://pscd/missing.pdf" could not be found and was skipped.',
			]),
			["40 additional source file(s) exceeded the 40-file generation limit and were not included."],
		);
	});

	it("consolidates warnings into one collapsed-by-default height-capped strip without blocking chat, composer, or draft plan", async () => {
		const { win, doc, root } = await setupDom();
		const origFetch = globalThis.fetch;
		const { coverage, warnings } = makeLargeCoverageAndWarnings();
		const fixture = makeGoalFixture(coverage);

		let architectCalls = 0;

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/models") {
				return new Response(
					JSON.stringify({ models: [{ provider: "claude-code", id: "sonnet", name: "Claude Sonnet" }] }),
					{ status: 200 },
				);
			}
			if (url.endsWith("/architect") && init?.method === "POST") {
				architectCalls++;
				return new Response(
					JSON.stringify({
						...fixture,
						warnings,
					}),
					{ status: 200 },
				);
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		try {
			const { ScopeArchitectPanel } = await import("../components/exams/scope-architect-panel.tsx");
			let current = fixture;
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<ScopeArchitectPanel
							goal={current.goal}
							readiness={current.readiness}
							onUpdated={(next) => {
								current = next;
							}}
						/>
					</InteractionLayersProvider>,
				);
			});

			// 1. Trigger a coach message so the API returns the full 29-item warnings array
			const editor = doc.querySelector<HTMLElement>('[data-testid="composer"] [contenteditable="true"]');
			assert.ok(editor, "Composer editor must be rendered");
			await act(async () => {
				editor.textContent = "Analiza mis materiales por favor";
				editor.dispatchEvent(new win.Event("input", { bubbles: true }));
			});
			const form = doc.querySelector<HTMLFormElement>('[data-testid="composer"]');
			assert.ok(form, "Composer form must be rendered");
			const sendBtn = doc.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
			assert.ok(sendBtn, "Send button must be rendered");
			assert.equal(sendBtn.disabled, false, "Send button must be enabled after typing");
			await act(async () => {
				form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
			});
			assert.equal(architectCalls, 1, "Submitting composer should call /architect and receive warnings");

			// 2. The legacy uncollapsible "Notes about your uploaded files:" banner must NOT exist
			assert.equal(
				doc.body.textContent?.includes("Notes about your uploaded files:"),
				false,
				"Legacy top-level warnings banner must not render",
			);

			// 3. The single consolidated MaterialCoverageStrip stays collapsed by default
			const strip = doc.querySelector('[data-testid="material-coverage-strip"]');
			assert.ok(strip, "Consolidated MaterialCoverageStrip must be rendered");
			assert.ok(
				strip.textContent?.includes("12 full · 68 partial or limited"),
				"Collapsed strip should show compact coverage summary",
			);
			const toggle = strip.querySelector<HTMLButtonElement>("button[aria-expanded]");
			assert.equal(toggle?.getAttribute("aria-expanded"), "false", "Strip must default to collapsed");
			assert.equal(
				doc.querySelector('[data-testid="material-coverage-details"]'),
				null,
				"Details list must not be rendered while collapsed",
			);

			// 4. Chat transcript, composer, and Draft Study Plan are all present and unobstructed
			assert.ok(doc.body.textContent?.includes("Para afinarlo, dos preguntas"), "Chat transcript must remain visible");
			assert.ok(doc.body.textContent?.includes("Draft Study Plan"), "Draft Study Plan panel must remain visible");
			assert.ok(doc.querySelector('[data-testid="composer"] [contenteditable="true"]'), "Composer must remain present");

			// 5. Expanding reveals height-capped scrollable details with deduplicated general note
			await act(async () => {
				toggle?.click();
			});
			assert.equal(toggle?.getAttribute("aria-expanded"), "true");
			const details = doc.querySelector<HTMLElement>('[data-testid="material-coverage-details"]');
			assert.ok(details, "Details container should render when expanded");
			assert.ok(
				details.className.includes("overflow-y-auto") && details.className.includes("max-h-"),
				"Expanded details must enforce a bounded max-height with vertical scrolling",
			);

			const notesList = details.querySelector('[data-testid="material-coverage-notes"]');
			assert.ok(notesList, "Unique bundle-level note should appear inside expanded details");
			const noteItems = notesList.querySelectorAll("li");
			assert.equal(
				noteItems.length,
				1,
				"Per-file warnings already in coverage must not be duplicated into general notes",
			);
			assert.ok(
				noteItems[0]?.textContent?.includes("40 additional source file(s) exceeded the 40-file generation limit"),
			);

			// 6. Collapsing hides details again
			await act(async () => {
				toggle?.click();
			});
			assert.equal(toggle?.getAttribute("aria-expanded"), "false");
			assert.equal(doc.querySelector('[data-testid="material-coverage-details"]'), null);
		} finally {
			globalThis.fetch = origFetch;
		}
	});
});

describe("v0.8.2 On-demand material tools: files beyond the 40-file initial limit remain reachable", () => {
	it("lets search_study_material and read_material_pages access text and PDF files past index 40", async () => {
		const sources: MaterialBundleSource[] = [];
		for (let i = 1; i <= 44; i++) {
			sources.push({
				sourceKind: "library_file",
				sourceId: `lib_${i}`,
				displayName: `library://course/note_${String(i).padStart(2, "0")}.md`,
				mimeType: "text/markdown",
				bytes: new TextEncoder().encode(`# Lecture ${i}\nRegular content for item ${i}.`),
			});
		}
		sources.push({
			sourceKind: "library_file",
			sourceId: "lib_45",
			displayName: "library://course/extra_45_monitors.md",
			mimeType: "text/markdown",
			bytes: new TextEncoder().encode("# Monitors & Condition Variables\nOVERFLOW_TOKEN_ALPHA_45 explains Hoare vs Mesa semantics."),
		});
		for (let i = 46; i <= 49; i++) {
			sources.push({
				sourceKind: "library_file",
				sourceId: `lib_${i}`,
				displayName: `library://course/extra_${i}.txt`,
				mimeType: "text/plain",
				bytes: new TextEncoder().encode(`Extra file ${i}`),
			});
		}
		sources.push({
			sourceKind: "library_file",
			sourceId: "lib_50",
			displayName: "library://course/extra_50_exam.pdf",
			mimeType: "application/pdf",
			bytes: makeTextPdf(2, "OVERFLOW_PDF_50"),
		});

		const bundle = await assembleMaterialBundle(sources, {
			maxTextChars: 48_000,
			maxImages: 10,
			supportsVision: true,
		});
		assert.equal(bundle.excerpts.length, 40, "Initial bundle should only pre-extract the first 40 sources");
		assert.equal(bundle.coverage.length, 50, "Coverage should account for all 50 sources");
		assert.ok(
			bundle.coverageSummaryForPrompt.includes("lib_45") && bundle.coverageSummaryForPrompt.includes("lib_50"),
			"Prompt coverage summary must expose source IDs of overflow files so the coach can request them on demand",
		);
		assert.equal(
			bundle.text.includes("OVERFLOW_TOKEN_ALPHA_45"),
			false,
			"Overflow file body should not be pre-injected into the initial bundle text",
		);

		const tools = createGoalMaterialTools(sources, { supportsVision: true });
		assert.ok(tools.search_study_material && tools.read_material_pages);

		const searchMd = await tools.search_study_material.execute("tc_1", { query: "OVERFLOW_TOKEN_ALPHA_45" });
		const searchMdText = searchMd.content.map((c) => ("text" in c ? c.text : "")).join("\n");
		assert.ok(
			searchMdText.includes("extra_45_monitors.md") && searchMdText.includes("Hoare vs Mesa"),
			"search_study_material must find matches inside files beyond the 40-file initial limit",
		);

		const readMd = await tools.read_material_pages.execute("tc_2", { source: "lib_45" });
		const readMdText = readMd.content.map((c) => ("text" in c ? c.text : "")).join("\n");
		assert.ok(
			readMdText.includes("OVERFLOW_TOKEN_ALPHA_45") && readMdText.includes("Hoare vs Mesa"),
			"read_material_pages must read text/markdown files beyond the 40-file initial limit",
		);

		const searchPdf = await tools.search_study_material.execute("tc_3", { query: "OVERFLOW_PDF_50" });
		const searchPdfText = searchPdf.content.map((c) => ("text" in c ? c.text : "")).join("\n");
		assert.ok(
			searchPdfText.includes("extra_50_exam.pdf") && searchPdfText.includes("Page 1"),
			"search_study_material must find matches inside PDF files beyond the 40-file initial limit",
		);

		const readPdf = await tools.read_material_pages.execute("tc_4", { source: "extra_50_exam.pdf", pages: "2" });
		const readPdfText = readPdf.content.map((c) => ("text" in c ? c.text : "")).join("\n");
		assert.ok(
			readPdfText.includes("OVERFLOW_PDF_50 PAGE 2 UNIQUE_MARKER_2"),
			"read_material_pages must read pages from PDF files beyond the 40-file initial limit",
		);
	});
});
