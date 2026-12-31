/**
 * v0.8.1 Regression Suite:
 * 1. Study Plan Coach material budgeting & on-demand reading tools
 *    - Exact user reproduction: 2 multi-page exam review PDFs + 8 midterm images + 1 large textbook
 *    - Both normal text PDFs and scanned/image-only PDFs
 *    - Controlled on-demand `read_material_pages` & `search_study_material` tools (strictly goal-scoped)
 * 2. Study Plan Coach UI on Desktop (Electron) & macOS files
 *    - Paperclip uploads real files instead of inserting unusable local file paths
 *    - Drag-and-drop stops propagation so FilePathDropZone never hijacks drops
 *    - macOS `.icloud` / 0-byte files produce a clear, actionable notice
 *    - Linked Study Library refs are visibly displayed; partial coverage auto-expands
 * 3. Archived Exams view & Restore flow (UI + zero-data-loss persistence)
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { tinyPdf } from "./helpers/tiny-pdf.ts";
import { assembleMaterialBundle, type MaterialBundleSource } from "../src/server/material-bundle.ts";
import {
	createGoalMaterialTools,
	MAX_TOOL_CALLS_PER_TURN,
	MAX_TOOL_VISION_IMAGES_PER_TURN,
} from "../src/server/goal-material-tools.ts";
import { createGoalsStore } from "../src/store/goals.ts";
import { computeExamReadiness } from "../src/core/goals/readiness.ts";
import { buildRecommendationsByBudget } from "../src/core/learner/recommendations.ts";
import { coachStudyPlanTurn } from "../src/agent/subagents/scope-architect.ts";
import { createAssistantMessageEventStream, type AssistantMessage, type Model, type StreamFunction } from "@earendil-works/pi-ai";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { FilePathDropZone } from "../components/file-path-drop-zone.tsx";
import type { GoalWithReadiness, LearningGoal } from "../src/core/contracts/goals.ts";

// Valid 1x1 PNG bytes for standalone midterm image fixtures
const TINY_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

function makeTextPdf(pageCount: number, prefix: string, repeatLines = 8): Uint8Array<ArrayBuffer> {
	const pages = Array.from({ length: pageCount }, (_, i) => {
		const pageNum = i + 1;
		const runs = Array.from({ length: repeatLines }, (__, lineIdx) => ({
			text: `${prefix} page ${pageNum} line ${lineIdx + 1}: key concept and derivation details for exam preparation.`,
			x: 40,
			y: 740 - lineIdx * 24,
			size: 11,
		}));
		return { runs };
	});
	return tinyPdf(pages);
}

function makeScannedPdf(pageCount: number): Uint8Array {
	const pages = Array.from({ length: pageCount }, () => ({ image: true as const }));
	return tinyPdf(pages);
}

let cleanupDom: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanupDom?.();
	cleanupDom = undefined;
});

async function setupDom({ desktop = true }: { desktop?: boolean } = {}) {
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
	Object.defineProperty(win, "sessionStorage", {
		configurable: true,
		value: {
			getItem: (k: string) => storage.get(k) ?? null,
			setItem: (k: string, v: string) => storage.set(k, v),
			removeItem: (k: string) => storage.delete(k),
			clear: () => storage.clear(),
		},
	});
	Object.defineProperty(win, "localStorage", {
		configurable: true,
		value: {
			getItem: (k: string) => storage.get(k) ?? null,
			setItem: (k: string, v: string) => storage.set(k, v),
			removeItem: (k: string) => storage.delete(k),
			clear: () => storage.clear(),
		},
	});
	Object.defineProperty(win, "location", {
		configurable: true,
		value: { search: "", pathname: "/exams", href: "http://localhost/exams" },
	});
	Object.defineProperty(win, "lh", {
		configurable: true,
		value: desktop
			? {
					getPathForFile: (file: File) => `/Users/kael/Library/Mobile Documents/com~apple~CloudDocs/${file.name}`,
					chooseAttachmentFolder: async () => "/Users/kael/Downloads",
				}
			: undefined,
	});
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, next] of Object.entries({
		React,
		window: win,
		self: win,
		document: doc,
		Node: win.Node,
		HTMLElement: win.HTMLElement,
		Element: win.Element,
		Event: win.Event,
		CustomEvent: win.CustomEvent,
		requestAnimationFrame: (cb: FrameRequestCallback) => {
			cb(0);
			return 0;
		},
		cancelAnimationFrame: () => {},
		EventSource: class {
			addEventListener() {}
			removeEventListener() {}
			close() {}
		},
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
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	return { win, doc, root };
}

function makeGoalWithReadiness(overrides?: Partial<LearningGoal>): GoalWithReadiness {
	const goal: LearningGoal = {
		id: "goal_calc_midterm",
		kind: "exam",
		title: "Calculus Midterm",
		subject: "Calculus",
		status: "active",
		examDate: "2026-12-20",
		materials: [],
		libraryRefs: [],
		scopeContract: {
			summary: "Integration and series",
			includedTopics: ["Integration by Parts", "Taylor Series"],
			excludedTopics: [],
			permittedAids: [],
			sourceAnchors: [],
		},
		modules: [{ id: "mod_1", title: "Core Calculus", order: 1 }],
		nodes: [
			{
				id: "node_1",
				moduleId: "mod_1",
				title: "Integration by Parts",
				description: "Master integration by parts",
				operators: ["calculate"],
				prerequisites: [],
				competencyIds: ["comp_1"],
				estimatedMinutes: 30,
			},
		],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: ["chat_session_1"],
		linkedExamSimIds: ["sim_1"],
		createdAt: "2026-11-20T10:00:00.000Z",
		updatedAt: "2026-11-25T10:00:00.000Z",
		...overrides,
	};
	return {
		goal,
		readiness: computeExamReadiness({
			goal,
			stateByCompetencyId: new Map(),
			watchpoints: [],
			evidence: [],
			examSims: [],
			canonicalIdMap: new Map(),
			now: new Date("2026-12-01T12:00:00.000Z"),
		}),
	};
}

describe("v0.8.1 Study Plan Coach: relevance-oriented budgeting & on-demand tools", () => {
	it("preserves all pages of two multi-page review PDFs alongside 8 midterm images and a large textbook", async () => {
		const review1 = makeTextPdf(5, "EXAM_REVIEW_ONE", 6);
		const review2 = makeTextPdf(5, "EXAM_REVIEW_TWO", 6);
		const textbook = makeTextPdf(90, "FULL_TEXTBOOK_CHAPTER", 12);

		const sources: MaterialBundleSource[] = [
			{ sourceKind: "attachment", sourceId: "att_textbook", displayName: "Full_Textbook_8th_Edition.pdf", bytes: textbook, mimeType: "application/pdf" },
			{ sourceKind: "attachment", sourceId: "att_review_1", displayName: "Exam_Review_1.pdf", bytes: review1, mimeType: "application/pdf" },
			{ sourceKind: "attachment", sourceId: "att_review_2", displayName: "Exam_Review_2.pdf", bytes: review2, mimeType: "application/pdf" },
			...Array.from({ length: 8 }, (_, i) => ({
				sourceKind: "attachment" as const,
				sourceId: `att_midterm_img_${i + 1}`,
				displayName: `midterm_photo_${i + 1}.png`,
				bytes: TINY_PNG,
				mimeType: "image/png" as const,
			})),
		];

		// Intentionally tight text budget (14k chars) so the 90-page textbook MUST be truncated,
		// while both 5-page exam review PDFs fit completely without being starved to page 1.
		const bundle = await assembleMaterialBundle(sources, {
			maxTextChars: 14_000,
			maxImages: 10,
			supportsVision: true,
		});

		const cov1 = bundle.coverage.find((c) => c.sourceId === "att_review_1")!;
		const cov2 = bundle.coverage.find((c) => c.sourceId === "att_review_2")!;
		const covBook = bundle.coverage.find((c) => c.sourceId === "att_textbook")!;

		assert.equal(cov1.status, "full", "Review PDF 1 should be included in full");
		assert.equal(cov2.status, "full", "Review PDF 2 should be included in full");
		assert.equal(cov1.unitsIncluded, 5, "All 5 pages of Review PDF 1 should be included");
		assert.equal(cov2.unitsIncluded, 5, "All 5 pages of Review PDF 2 should be included");
		assert.equal(covBook.status, "partial_budget", "Large textbook should be honestly marked partial_budget");

		// Verify all 5 pages of both review PDFs actually appear in bundle.text (not cut off after page 1!)
		for (let pg = 1; pg <= 5; pg++) {
			assert.ok(bundle.text.includes(`EXAM_REVIEW_ONE page ${pg}`), `Missing Review 1 page ${pg}`);
			assert.ok(bundle.text.includes(`EXAM_REVIEW_TWO page ${pg}`), `Missing Review 2 page ${pg}`);
		}
		// Exam-specific review PDFs appear BEFORE the bulky textbook in the assembled context
		assert.ok(
			bundle.text.indexOf("EXAM_REVIEW_ONE") < bundle.text.indexOf("FULL_TEXTBOOK_CHAPTER"),
			"Exam review PDFs should be ordered ahead of bulky reference textbooks",
		);
		// Coverage summary includes source IDs for on-demand tool lookups
		assert.ok(bundle.coverageSummaryForPrompt.includes("id: att_textbook"));
	});

	it("prevents 8 midterm images from starving two scanned multi-page review PDFs down to 1 page each", async () => {
		const scannedReview1 = makeScannedPdf(5);
		const scannedReview2 = makeScannedPdf(5);
		const scannedTextbook = makeScannedPdf(20);

		const sources: MaterialBundleSource[] = [
			...Array.from({ length: 8 }, (_, i) => ({
				sourceKind: "attachment" as const,
				sourceId: `img_${i + 1}`,
				displayName: `midterm_${i + 1}.png`,
				bytes: TINY_PNG,
				mimeType: "image/png" as const,
			})),
			{ sourceKind: "attachment", sourceId: "scan_review_1", displayName: "Exam_Review_Scan_1.pdf", bytes: scannedReview1, mimeType: "application/pdf" },
			{ sourceKind: "attachment", sourceId: "scan_review_2", displayName: "Exam_Review_Scan_2.pdf", bytes: scannedReview2, mimeType: "application/pdf" },
			{ sourceKind: "library_file", sourceId: "scan_book", displayName: "library://Full_Textbook.pdf", bytes: scannedTextbook, mimeType: "application/pdf" },
		];

		const bundle = await assembleMaterialBundle(sources, {
			maxTextChars: 48_000,
			maxImages: 10,
			supportsVision: true,
		});

		const cov1 = bundle.coverage.find((c) => c.sourceId === "scan_review_1")!;
		const cov2 = bundle.coverage.find((c) => c.sourceId === "scan_review_2")!;

		// Previously, 8 standalone images took 8/10 slots, leaving literally 1 page per PDF!
		assert.ok(cov1.visualAssetsInspected >= 3, `Expected >=3 pages rendered for scanned review 1, got ${cov1.visualAssetsInspected}`);
		assert.ok(cov2.visualAssetsInspected >= 3, `Expected >=3 pages rendered for scanned review 2, got ${cov2.visualAssetsInspected}`);
		assert.equal(cov1.status, "partial_budget");
		assert.equal(cov2.status, "partial_budget");
		assert.ok(bundle.images.length <= 10, "Must respect maxImages cap");
	});

	it("lets the coach read additional PDF pages (text & scanned) and search the textbook on demand, strictly scoped to bound materials", async () => {
		const scannedReview = makeScannedPdf(5);
		const textbookPages = Array.from({ length: 45 }, (_, i) => ({
			runs: [
				{
					text:
						i + 1 === 37
							? "Page 37 special theorem: Eigenvalue Decomposition and Spectral Theorem proof."
							: `Textbook page ${i + 1} general background discussion.`,
					x: 40,
					y: 720,
					size: 11,
				},
			],
		}));
		const textbook = tinyPdf(textbookPages);

		const sources: MaterialBundleSource[] = [
			{ sourceKind: "attachment", sourceId: "scan_rev", displayName: "Exam_Review_Scan.pdf", bytes: scannedReview, mimeType: "application/pdf" },
			{ sourceKind: "library_file", sourceId: "lib_book", displayName: "library://Linear_Algebra_Textbook.pdf", bytes: textbook, mimeType: "application/pdf" },
		];

		const inspectedLog: Array<{ sourceId: string; pagesRead: number[]; visualsInspected: number }> = [];
		const tools = createGoalMaterialTools(sources, {
			supportsVision: true,
			onMaterialInspected: (info) => inspectedLog.push(info),
		});

		// 1. Search finds page 37 in the large textbook without injecting the whole book
		const searchRes = await tools.search_study_material!.execute("call_1", { query: "Spectral Theorem" }, undefined);
		const searchText = searchRes.content.map((c: { type: string; text?: string }) => (c.type === "text" ? c.text : "")).join("");
		assert.ok(searchText.includes("Page 37"), `Expected search hit on Page 37, got: ${searchText}`);

		// 2. Read pages 36-38 of the textbook on demand
		const readBook = await tools.read_material_pages!.execute("call_2", { source: "lib_book", pages: "36-38" }, undefined);
		const bookText = readBook.content.map((c: { type: string; text?: string }) => (c.type === "text" ? c.text : "")).join("");
		assert.ok(bookText.includes("Spectral Theorem proof"));

		// 3. Read scanned pages 4-5 of the review PDF on demand -> returns rendered vision images
		const readScan = await tools.read_material_pages!.execute("call_3", { source: "Exam_Review_Scan.pdf", pages: "4-5" }, undefined);
		const imageBlocks = readScan.content.filter((c: { type: string }) => c.type === "image");
		assert.equal(imageBlocks.length, 2, "Expected 2 rendered page images for scanned pages 4-5");
		assert.ok(inspectedLog.some((e) => e.sourceId === "scan_rev" && e.pagesRead.includes(4) && e.pagesRead.includes(5)));

		// 4. Rejects arbitrary local filesystem paths outside bound goal materials
		const denied = await tools.read_material_pages!.execute("call_4", { source: "/Users/kael/Desktop/secret.pdf", pages: "1" }, undefined);
		const deniedText = denied.content.map((c: { type: string; text?: string }) => (c.type === "text" ? c.text : "")).join("");
		assert.ok(deniedText.includes("was not found"), `Expected unbound path to be rejected, got: ${deniedText}`);
	});

	it("enforces per-turn caps on tool calls and vision images and runs end-to-end inside coachStudyPlanTurn", async () => {
		const bigScan = makeScannedPdf(12);
		const textbook = makeTextPdf(30, "TEXTBOOK_TOPIC", 4);
		const sources: MaterialBundleSource[] = [
			{ sourceKind: "attachment", sourceId: "scan_12", displayName: "Scanned_Midterm_Review.pdf", bytes: bigScan, mimeType: "application/pdf" },
			{ sourceKind: "library_file", sourceId: "book_30", displayName: "library://Textbook.pdf", bytes: textbook, mimeType: "application/pdf" },
		];

		// 1. Verify cumulative vision-image cap (8/turn) and total tool-call cap (10/turn)
		const boundedTools = createGoalMaterialTools(sources, { supportsVision: true });
		let totalImages = 0;
		for (let i = 0; i < 3; i++) {
			const res = await boundedTools.read_material_pages!.execute(
				`vis_${i}`,
				{ source: "scan_12", pages: `${i * 4 + 1}-${i * 4 + 4}` },
				undefined,
			);
			totalImages += res.content.filter((c: { type: string }) => c.type === "image").length;
		}
		assert.equal(totalImages, MAX_TOOL_VISION_IMAGES_PER_TURN, "Vision images across tool calls must be capped per turn");

		let lastLimitText = "";
		for (let i = 3; i <= MAX_TOOL_CALLS_PER_TURN; i++) {
			const res = await boundedTools.search_study_material!.execute(`s_${i}`, { query: "TEXTBOOK_TOPIC" }, undefined);
			lastLimitText = res.content.map((c: { type: string; text?: string }) => (c.type === "text" ? c.text : "")).join("");
		}
		assert.ok(lastLimitText.includes("call limit"), `Expected tool-call cap notice, got: ${lastLimitText}`);

		// 2. Verify full multi-turn coachStudyPlanTurn loop invokes search -> read_material_pages -> submit_coach_reply
		const loopTools = createGoalMaterialTools(sources, { supportsVision: true });
		let step = 0;
		let sawPage25Content = false;
		const streamFn: StreamFunction = (model, context) => {
			const stream = createAssistantMessageEventStream();
			const base: AssistantMessage = {
				role: "assistant",
				content: [],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: Date.now(),
			};
			step++;
			queueMicrotask(() => {
				if (step === 1) {
					base.content = [
						{ type: "toolCall", id: "tc_1", name: "read_material_pages", arguments: { source: "book_30", pages: "25" } },
					];
				} else {
					const toolResultTexts = context.messages
						.filter((m) => m.role === "toolResult")
						.flatMap((m) => m.content.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text))
						.join("\n");
					sawPage25Content = toolResultTexts.includes("TEXTBOOK_TOPIC page 25");
					base.content = [
						{
							type: "toolCall",
							id: "tc_2",
							name: "submit_coach_reply",
							arguments: {
								reply: "I inspected page 25 of your textbook and drafted your plan.",
								suggestedReplies: ["Save this plan"],
							},
						},
					];
				}
				stream.push({ type: "done", reason: "toolUse", message: base });
				stream.end();
			});
			return stream;
		};
		const fakeModel = {
			id: "claude-sonnet-test",
			name: "Claude Sonnet Test",
			api: "anthropic-messages",
			provider: "anthropic",
			baseUrl: "",
			reasoning: false,
			input: ["text", "image"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 200_000,
			maxTokens: 8192,
		} as unknown as Model<"anthropic-messages">;

		const turn = await coachStudyPlanTurn({
			engine: { model: fakeModel, streamFn, level: "medium" } as never,
			goal: makeGoalWithReadiness().goal,
			history: [],
			userMessage: "Check page 25 of the textbook and help me plan.",
			materialsText: "Source coverage summary:\n- library://Textbook.pdf (id: book_30) [pdf, partial_budget]",
			materialTools: loopTools,
			existingCompetencies: [],
		});
		assert.equal(step, 2, "Coach should run tool turn then submit turn");
		assert.ok(sawPage25Content, "Coach must receive the on-demand page 25 content before submitting");
		assert.ok(turn.reply.includes("page 25"));
	});
});

describe("v0.8.1 Study Plan Coach UI: desktop uploads, DnD, macOS iCloud, library links & coverage", () => {
	it("uploads real files on Desktop instead of inserting path chips, blocks DnD bubbling, warns on .icloud, and shows library links + partial coverage", async () => {
		const { win, doc, root } = await setupDom({ desktop: true });
		const origFetch = globalThis.fetch;
		const fetchCalls: Array<{ url: string; method: string; body?: unknown }> = [];

		const goalData = makeGoalWithReadiness({
			nodes: [],
			libraryRefs: [{ id: "lib_1", kind: "file", labelSnapshot: "Midterm/Review_Notes.pdf" }],
			latestMaterialCoverage: [
				{
					sourceKind: "library_file",
					sourceId: "lib_1",
					displayName: "library://Midterm/Review_Notes.pdf",
					format: "pdf",
					status: "partial_budget",
					unitKind: "pages",
					unitsTotal: 10,
					unitsIncluded: 4,
					charsTotal: 40_000,
					charsIncluded: 16_000,
					visualAssetsTotal: 0,
					visualAssetsInspected: 0,
					warnings: ["Text budgeted to 16,000 of 40,000 chars (40%)."],
				},
			],
		});

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			fetchCalls.push({ url, method, body: init?.body });
			if (url === "/api/models") {
				return new Response(JSON.stringify({ models: [{ provider: "claude-code", id: "sonnet", name: "Claude Sonnet" }] }), { status: 200 });
			}
			if (url === "/api/library/upload" && method === "POST") {
				return new Response(
					JSON.stringify({
						added: [
							{
								id: "lib_f_review1",
								kind: "file",
								parentId: "lib_d_plan",
								name: "Exam_Review_1.pdf",
								relPath: "Study Plans/Calculus Midterm/Exam_Review_1.pdf",
								createdAt: "2026-12-01T12:00:00.000Z",
								updatedAt: "2026-12-01T12:00:00.000Z",
								sizeBytes: 2048,
								mimeType: "application/pdf",
								attachmentKind: "pdf",
							},
						],
						updated: [],
						reused: [],
						skipped: [],
					}),
					{ status: 200 },
				);
			}
			if (url.endsWith(`/api/goals/${goalData.goal.id}`) && method === "PUT") {
				return new Response(JSON.stringify(goalData), { status: 200 });
			}
			if (url.endsWith("/architect") && method === "POST") {
				return new Response(JSON.stringify(goalData), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		try {
			const { ScopeArchitectPanel } = await import("../components/exams/scope-architect-panel.tsx");
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<FilePathDropZone>
							<ScopeArchitectPanel goal={goalData.goal} readiness={goalData.readiness} onUpdated={() => {}} />
						</FilePathDropZone>
					</InteractionLayersProvider>,
				);
			});

			// 1. Library link chip is immediately visible in the Attached strip
			const libChip = doc.querySelector('[data-testid="coach-library-ref-chip"]');
			assert.ok(libChip, "Linked Study Library file must be visibly displayed in Coach");
			assert.ok(libChip.textContent?.includes("Midterm/Review_Notes.pdf"));

			// 2. Partial coverage strip stays collapsed by default and reveals truncation warning on expand
			const strip = doc.querySelector('[data-testid="material-coverage-strip"]');
			assert.ok(strip, "Coverage strip must be rendered");
			const stripToggle = strip.querySelector<HTMLButtonElement>("button[aria-expanded]");
			assert.equal(stripToggle?.getAttribute("aria-expanded"), "false", "Partial coverage should start collapsed by default");
			assert.equal(doc.querySelector('[data-testid="material-coverage-details"]'), null);
			await act(async () => {
				stripToggle?.click();
			});
			assert.equal(stripToggle?.getAttribute("aria-expanded"), "true");
			assert.ok(strip.textContent?.includes("Text budgeted to 16,000 of 40,000 chars"), "Expanding coverage should reveal truncation warning");

			// 3. On Desktop (Electron), clicking paperclip opens direct upload picker (NOT local-path Files/Folder menu!)
			const attachBtn = doc.querySelector<HTMLButtonElement>('[data-testid="attach-files"]')!;
			const picker = doc.querySelector<HTMLInputElement>('[data-testid="attach-files-input"]')!;
			let pickerClicked = 0;
			picker.click = () => {
				pickerClicked++;
			};
			await act(async () => {
				attachBtn.click();
			});
			assert.equal(pickerClicked, 1, "Clicking paperclip in Coach on Desktop should directly open file upload picker");
			assert.equal(doc.querySelector('[data-testid="attachment-popup"]'), null, "Should not show desktop local-path menu in Coach");

			// Picking a real PDF uploads directly to Study Library (/api/library/upload, preserve policy) and links via PUT /api/goals/:id (never inserts local path into composer)
			const pdfFile = new File([makeTextPdf(2, "REVIEW")], "Exam_Review_1.pdf", { type: "application/pdf" });
			Object.defineProperty(picker, "files", { configurable: true, value: [pdfFile] });
			await act(async () => {
				picker.dispatchEvent(new win.Event("change", { bubbles: true }));
			});
			const uploadCall = fetchCalls.find((c) => c.url === "/api/library/upload" && c.method === "POST");
			assert.ok(uploadCall, "Should upload PDF directly to /api/library/upload");
			assert.ok(uploadCall.body instanceof FormData, "Library upload should send FormData");
			assert.equal(uploadCall.body.get("folderPath"), "Study Plans/Calculus Midterm");
			assert.equal(uploadCall.body.get("conflictPolicy"), "preserve");
			assert.ok(
				fetchCalls.some((c) => c.url === `/api/goals/${goalData.goal.id}` && c.method === "PUT"),
				"Should link uploaded LibraryRef onto goal via PUT /api/goals/:id",
			);
			const editorText = doc.querySelector("[data-file-path-input]")?.textContent ?? "";
			assert.ok(!editorText.includes("/Users/kael"), "Must never insert raw local path into Coach composer");

			// 4. Drag-and-drop onto Coach stops propagation (FilePathDropZone does NOT emit local-path notice)
			//    and detects macOS .icloud placeholders cleanly
			const dropzone = doc.querySelector('[data-testid="study-plan-coach-dropzone"]')!;
			const icloudFile = new File([], ".Exam_Review_2.pdf.icloud", { type: "" });
			const dropEvent = Object.assign(new win.Event("drop", { bubbles: true, cancelable: true }), {
				dataTransfer: {
					types: ["Files"],
					files: [icloudFile],
					items: [{ kind: "file" }],
				},
			});
			await act(async () => {
				dropzone.dispatchEvent(dropEvent);
			});
			assert.ok(
				doc.body.textContent?.includes("iCloud Drive"),
				"Should show clear actionable iCloud download guidance for .icloud / 0-byte files",
			);
			assert.ok(
				!doc.body.textContent?.includes("Open a chat to attach file paths"),
				"FilePathDropZone must not hijack drops over the Study Plan Coach",
			);
		} finally {
			globalThis.fetch = origFetch;
		}
	});
});

describe("M2 review fix: skipped Study Library uploads are surfaced, never reported as added", () => {
	it("Coach: skipped upload shows the server reason, reports no addition, and links nothing to the goal", async () => {
		const { win, doc, root } = await setupDom({ desktop: true });
		const origFetch = globalThis.fetch;
		const fetchCalls: Array<{ url: string; method: string }> = [];
		const goalData = makeGoalWithReadiness({ nodes: [] });

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			fetchCalls.push({ url, method });
			if (url === "/api/models") {
				return new Response(JSON.stringify({ models: [{ provider: "claude-code", id: "sonnet", name: "Claude Sonnet" }] }), { status: 200 });
			}
			if (url === "/api/library/upload" && method === "POST") {
				return new Response(
					JSON.stringify({
						added: [],
						updated: [],
						reused: [],
						skipped: [{ path: "Study Plans/Calculus Midterm/Big.pdf", reason: "File exceeds the 25 MB limit." }],
						foldersCreated: 0,
						totalBytes: 0,
					}),
					{ status: 200 },
				);
			}
			if (url.endsWith(`/api/goals/${goalData.goal.id}`) && method === "PUT") {
				return new Response(JSON.stringify(goalData), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		try {
			const { ScopeArchitectPanel } = await import("../components/exams/scope-architect-panel.tsx");
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<FilePathDropZone>
							<ScopeArchitectPanel goal={goalData.goal} readiness={goalData.readiness} onUpdated={() => {}} />
						</FilePathDropZone>
					</InteractionLayersProvider>,
				);
			});
			const attachBtn = doc.querySelector<HTMLButtonElement>('[data-testid="attach-files"]')!;
			const picker = doc.querySelector<HTMLInputElement>('[data-testid="attach-files-input"]')!;
			picker.click = () => {};
			await act(async () => {
				attachBtn.click();
			});
			const pdfFile = new File([makeTextPdf(2, "REVIEW")], "Big.pdf", { type: "application/pdf" });
			Object.defineProperty(picker, "files", { configurable: true, value: [pdfFile] });
			await act(async () => {
				picker.dispatchEvent(new win.Event("change", { bubbles: true }));
			});
			assert.ok(
				doc.body.textContent?.includes("Could not add Study Plans/Calculus Midterm/Big.pdf: File exceeds the 25 MB limit."),
				"Skipped upload reason must be surfaced to the learner",
			);
			assert.ok(!doc.body.textContent?.includes("Added Big.pdf"), "Skipped upload must never be reported as added");
			assert.equal(
				fetchCalls.some((c) => c.url.endsWith(`/api/goals/${goalData.goal.id}`) && c.method === "PUT"),
				false,
				"Skipped upload must not link anything onto the goal",
			);
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it("Exam material picker: skipped upload shows the server reason and adds no ref", async () => {
		const { win, doc, root } = await setupDom({ desktop: true });
		const origFetch = globalThis.fetch;
		let capturedRefs: unknown[] | undefined;

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/library/upload" && (init?.method ?? "GET") === "POST") {
				return new Response(
					JSON.stringify({
						added: [],
						updated: [],
						reused: [],
						skipped: [{ path: "Practice Exams/Big.pdf", reason: "Quota reached." }],
						foldersCreated: 0,
						totalBytes: 0,
					}),
					{ status: 200 },
				);
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		try {
			const { ExamMaterialPicker } = await import("../components/library/exam-material-picker.tsx");
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<ExamMaterialPicker
							refs={[]}
							setRefs={(next) => {
								capturedRefs = next;
							}}
							attachments={[]}
							setAttachments={() => {}}
							onUploading={() => {}}
						/>
					</InteractionLayersProvider>,
				);
			});
			const input = doc.querySelector<HTMLInputElement>('input[aria-label="Upload exam materials"]')!;
			assert.ok(input, "exam upload input present");
			const pdfFile = new File([makeTextPdf(2, "REVIEW")], "Big.pdf", { type: "application/pdf" });
			Object.defineProperty(input, "files", { configurable: true, value: [pdfFile] });
			await act(async () => {
				input.dispatchEvent(new win.Event("change", { bubbles: true }));
			});
			assert.ok(
				doc.body.textContent?.includes("Could not add Practice Exams/Big.pdf: Quota reached."),
				"Skipped upload reason must be surfaced to the learner",
			);
			assert.deepEqual(capturedRefs, [], "Skipped upload must not add any library ref");
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it("Coach: a skipped upload followed by an HTTP failure keeps both messages and links nothing", async () => {
		const { win, doc, root } = await setupDom({ desktop: true });
		const origFetch = globalThis.fetch;
		const fetchCalls: Array<{ url: string; method: string }> = [];
		const goalData = makeGoalWithReadiness({ nodes: [] });

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			fetchCalls.push({ url, method });
			if (url === "/api/models") {
				return new Response(JSON.stringify({ models: [{ provider: "claude-code", id: "sonnet", name: "Claude Sonnet" }] }), { status: 200 });
			}
			if (url === "/api/library/upload" && method === "POST") {
				const name = (init?.body as FormData | undefined)?.get("file");
				const fileName = name instanceof File ? name.name : "";
				if (fileName === "Explode.pdf") {
					return new Response(JSON.stringify({ error: "Upload exploded." }), { status: 500 });
				}
				return new Response(
					JSON.stringify({
						added: [],
						updated: [],
						reused: [],
						skipped: [{ path: "Study Plans/Calculus Midterm/Big.pdf", reason: "File exceeds the 25 MB limit." }],
						foldersCreated: 0,
						totalBytes: 0,
					}),
					{ status: 200 },
				);
			}
			if (url.endsWith(`/api/goals/${goalData.goal.id}`) && method === "PUT") {
				return new Response(JSON.stringify(goalData), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		try {
			const { ScopeArchitectPanel } = await import("../components/exams/scope-architect-panel.tsx");
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<FilePathDropZone>
							<ScopeArchitectPanel goal={goalData.goal} readiness={goalData.readiness} onUpdated={() => {}} />
						</FilePathDropZone>
					</InteractionLayersProvider>,
				);
			});
			const attachBtn = doc.querySelector<HTMLButtonElement>('[data-testid="attach-files"]')!;
			const picker = doc.querySelector<HTMLInputElement>('[data-testid="attach-files-input"]')!;
			picker.click = () => {};
			await act(async () => {
				attachBtn.click();
			});
			const bigFile = new File([makeTextPdf(2, "REVIEW")], "Big.pdf", { type: "application/pdf" });
			const explodeFile = new File([makeTextPdf(2, "REVIEW")], "Explode.pdf", { type: "application/pdf" });
			Object.defineProperty(picker, "files", { configurable: true, value: [bigFile, explodeFile] });
			await act(async () => {
				picker.dispatchEvent(new win.Event("change", { bubbles: true }));
			});
			assert.ok(
				doc.body.textContent?.includes("Could not add Study Plans/Calculus Midterm/Big.pdf: File exceeds the 25 MB limit."),
				"Earlier skip reason must survive a later HTTP failure",
			);
			assert.ok(doc.body.textContent?.includes("Upload exploded."), "HTTP failure must be surfaced");
			assert.ok(!doc.body.textContent?.includes("Added Big.pdf"), "Skipped file must not be reported as added");
			assert.equal(
				fetchCalls.some((c) => c.url.endsWith(`/api/goals/${goalData.goal.id}`) && c.method === "PUT"),
				false,
				"Nothing linked should be written to the goal",
			);
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it("Coach: a linked upload before a later HTTP failure is still linked and reported", async () => {
		const { win, doc, root } = await setupDom({ desktop: true });
		const origFetch = globalThis.fetch;
		const fetchCalls: Array<{ url: string; method: string }> = [];
		const goalData = makeGoalWithReadiness({ nodes: [] });

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			fetchCalls.push({ url, method });
			if (url === "/api/models") {
				return new Response(JSON.stringify({ models: [{ provider: "claude-code", id: "sonnet", name: "Claude Sonnet" }] }), { status: 200 });
			}
			if (url === "/api/library/upload" && method === "POST") {
				const name = (init?.body as FormData | undefined)?.get("file");
				const fileName = name instanceof File ? name.name : "";
				if (fileName === "Explode.pdf") {
					return new Response(JSON.stringify({ error: "Upload exploded." }), { status: 500 });
				}
				return new Response(
					JSON.stringify({
						added: [
							{
								id: "lib_f_review1",
								kind: "file",
								parentId: "lib_d_plan",
								name: "Good.pdf",
								relPath: "Study Plans/Calculus Midterm/Good.pdf",
								createdAt: "2026-12-01T12:00:00.000Z",
								updatedAt: "2026-12-01T12:00:00.000Z",
								sizeBytes: 2048,
								mimeType: "application/pdf",
								attachmentKind: "pdf",
							},
						],
						updated: [],
						reused: [],
						skipped: [],
						foldersCreated: 0,
						totalBytes: 2048,
					}),
					{ status: 200 },
				);
			}
			if (url.endsWith(`/api/goals/${goalData.goal.id}`) && method === "PUT") {
				return new Response(JSON.stringify(goalData), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		try {
			const { ScopeArchitectPanel } = await import("../components/exams/scope-architect-panel.tsx");
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<FilePathDropZone>
							<ScopeArchitectPanel goal={goalData.goal} readiness={goalData.readiness} onUpdated={() => {}} />
						</FilePathDropZone>
					</InteractionLayersProvider>,
				);
			});
			const attachBtn = doc.querySelector<HTMLButtonElement>('[data-testid="attach-files"]')!;
			const picker = doc.querySelector<HTMLInputElement>('[data-testid="attach-files-input"]')!;
			picker.click = () => {};
			await act(async () => {
				attachBtn.click();
			});
			const goodFile = new File([makeTextPdf(2, "REVIEW")], "Good.pdf", { type: "application/pdf" });
			const explodeFile = new File([makeTextPdf(2, "REVIEW")], "Explode.pdf", { type: "application/pdf" });
			Object.defineProperty(picker, "files", { configurable: true, value: [goodFile, explodeFile] });
			await act(async () => {
				picker.dispatchEvent(new win.Event("change", { bubbles: true }));
			});
			assert.ok(doc.body.textContent?.includes("Upload exploded."), "HTTP failure must be surfaced");
			assert.ok(doc.body.textContent?.includes("Added Good.pdf."), "Earlier linked upload must still be reported");
			assert.ok(
				fetchCalls.some((c) => c.url.endsWith(`/api/goals/${goalData.goal.id}`) && c.method === "PUT"),
				"Earlier linked upload must still be written to the goal",
			);
		} finally {
			globalThis.fetch = origFetch;
		}
	});
});

describe("M2 accepted semantics: paused legacy materials in the existing session selection", () => {
	it("flags ambiguous legacy grants inside the session library dialog", async () => {
		const { win, doc, root } = await setupDom({ desktop: false });
		// HostDialog/Radix need browser globals linkedom lacks (computed style, MutationObserver, ...).
		const restoreModalDom = installModalDom({ window: win, document: doc } as unknown as ReturnType<typeof parseHTML>);
		const origFetch = globalThis.fetch;
		globalThis.fetch = (async () => new Response(JSON.stringify({}), { status: 200 })) as typeof fetch;
		try {
			const { SessionLibraryControl } = await import("../components/library/session-library-access.tsx");
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<SessionLibraryControl
							chatId="chat_legacy"
							initialAccess={{ mode: "selected", allowedIds: ["lib_f_1"] }}
							initialAmbiguousIds={["lib_f_2", "lib_f_3"]}
						/>
					</InteractionLayersProvider>,
				);
			});
			const trigger = doc.querySelector<HTMLButtonElement>('button[aria-label="Library access: 1 item"]')!;
			assert.ok(trigger, "library access trigger present");
			await act(async () => {
				trigger.click();
			});
			assert.ok(
				doc.body.textContent?.includes("Previously available materials (2) are paused until you allow them again"),
				"Paused legacy materials must be flagged in the existing selection dialog",
			);
			assert.ok(doc.body.textContent?.includes("Edit shared materials"), "Re-grant must go through the existing material selection");
		} finally {
			restoreModalDom();
			globalThis.fetch = origFetch;
		}
	});
});

describe("v0.8.1 Archived Exams: view, restore, and zero-data-loss persistence", () => {
	it("preserves all topics, competencies, materials, and linked sessions across archive and restore", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-goals-archive-"));
		try {
			const store = createGoalsStore(tmpDir);
			const original = makeGoalWithReadiness().goal;
			store.saveGoal(original);

			// Archive
			store.saveGoal({ ...original, status: "archived" });
			const archived = store.getGoal(original.id);
			assert.equal(archived?.status, "archived");
			assert.equal(archived?.nodes.length, original.nodes.length);
			assert.deepEqual(archived?.linkedSessionIds, original.linkedSessionIds);
			assert.deepEqual(archived?.linkedExamSimIds, original.linkedExamSimIds);

			// Restore
			store.saveGoal({ ...archived!, status: "active" });
			const restored = store.getGoal(original.id);
			assert.equal(restored?.status, "active");
			assert.deepEqual(restored?.nodes, original.nodes);
			assert.deepEqual(restored?.linkedSessionIds, original.linkedSessionIds);
			assert.deepEqual(restored?.linkedExamSimIds, original.linkedExamSimIds);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("excludes archived exams from active learning recommendations and restores recommendations on unarchive", () => {
		const activeItem = makeGoalWithReadiness({ status: "active" });
		const archivedItem = makeGoalWithReadiness({ status: "archived" });
		const emptyFlashcards = { available: false, enabled: false, dueNow: 0, overdueCount: 0, totalCards: 0, decks: [] };

		const archivedRecs = buildRecommendationsByBudget({
			competencies: [],
			watchpoints: [],
			goals: [archivedItem],
			flashcards: emptyFlashcards,
		});
		const allArchivedRecs = [...archivedRecs["10"], ...archivedRecs["25"], ...archivedRecs["45"]];
		assert.equal(
			allArchivedRecs.some((r) => r.goalId === archivedItem.goal.id || r.id.includes(archivedItem.goal.id)),
			false,
			"Archived exam must NOT produce any active roadmap or mock-exam recommendations",
		);

		const restoredRecs = buildRecommendationsByBudget({
			competencies: [],
			watchpoints: [],
			goals: [activeItem],
			flashcards: emptyFlashcards,
		});
		const allRestoredRecs = [...restoredRecs["10"], ...restoredRecs["25"], ...restoredRecs["45"]];
		assert.equal(
			allRestoredRecs.some((r) => r.goalId === activeItem.goal.id && r.kind === "roadmap_node"),
			true,
			"Restoring the exam to active must immediately resume its study recommendations",
		);
	});

	const router = {
		bfcacheId: "fixture",
		back() {},
		forward() {},
		refresh() {},
		hmrRefresh() {},
		push() {},
		replace() {},
		async prefetch() {},
	};

	it("updates Today quietly after a solution and ignores a late pre-solution response", async () => {
		const { doc, root } = await setupDom({ desktop: false });
		const { DashboardPage } = await import("../components/dashboard/dashboard-page.tsx");
		const { ServerEventsProvider } = await import("../components/server-events.tsx");
		const origFetch = globalThis.fetch;
		const pending: Array<(r: Response) => void> = [];
		const listeners = new Map<string, (data: string) => void>();
		const flashcards = { available: false, enabled: false, dueNow: 0, overdueCount: 0, totalCards: 0, decks: [] };
		const snapshot = (goals: GoalWithReadiness[]) => ({
			isColdStart: false, exams: goals, learningGoals: [], heatmap12Weeks: [], flashcards,
			recentSessions: [{
				id: "recent", title: "Buffer calculations", kind: "practice" as const, phase: "probe" as const,
				createdAt: "2026-12-01", updatedAt: new Date(2026, 11, 2, 0, 15).toISOString(), messageCount: 3,
				pendingQuestion: false, pendingProblem: true, busy: false, compacting: false,
			}],
			achievements: [{ id: "c1", title: "Titration curves", subject: "Chemistry", at: "2026-12-02", proofCount: 2 }],
			recommendationsByBudget: buildRecommendationsByBudget({ goals, flashcards, competencies: [], watchpoints: [] }),
			memorySummary: { totalCompetencies: 0, consolidated: 0, provisional: 0, activeWatchpoints: 0, dueBlindRetests: 0, dueRefreshChecks: 0 },
		});
		const item = makeGoalWithReadiness();
		const before = snapshot([makeGoalWithReadiness({
			nodes: item.goal.nodes.map(node => ({ ...node, estimatedMinutes: 20 })),
		})]);
		const after = snapshot([item]);
		globalThis.fetch = async input => String(input).startsWith("/api/dashboard")
			? new Promise<Response>(resolve => pending.push(resolve))
			: new Response("{}", { status: 404 });
		try {
			await act(async () => root.render(
				<AppRouterContext.Provider value={router}>
					<ServerEventsProvider connect={() => ({
						onEvent(name, cb) { listeners.set(name, cb); },
						onOpen() {}, close() {},
					})}>
						<InteractionLayersProvider><DashboardPage initialSnapshot={before} /></InteractionLayersProvider>
					</ServerEventsProvider>
				</AppRouterContext.Provider>,
			));
			assert.ok(doc.querySelector('[data-testid="daily-goal"]'), "Today exposes the daily goal even when the time service is unavailable");
			const resume = doc.querySelector('a[href="/chat/recent"]');
			assert.equal(resume?.getAttribute("aria-label"), "Resume Buffer calculations");
			const description = resume?.getAttribute("aria-describedby");
			assert.ok(description);
			assert.match(doc.getElementById(description)?.textContent ?? "", /Open problem.*Dec 2, 2026/);
			assert.equal(doc.querySelector('nav[aria-label="Free study"] a[href="/chat/new"]')?.textContent, "Learn");
			assert.equal(doc.querySelector('nav[aria-label="Free study"] a[href="/chat/new?mode=practice"]')?.textContent, "Practice");
			// Verify proofCount > 1 renders spaced-checks copy in Achievements tab
			const achTab = doc.getElementById("today-Achievements") as HTMLButtonElement;
			await act(async () => { achTab.click(); });
			assert.match(doc.getElementById("today-panel")?.textContent ?? "", /Solved independently on separate checks/);
			const title = after.recommendationsByBudget["25"][0]!.title;
			assert.ok(!doc.body.textContent?.includes(title));
			await act(async () => {
				listeners.get("learner-memory-changed")?.("{}");
				listeners.get("record-changed")?.("{}");
				listeners.get("turn-settled")?.("{}");
			});
			assert.equal(pending.length, 4, "mount revalidation plus memory, record-changed, and turn-settled notifications");
			await act(async () => pending[3]!(Response.json(after)));
			await act(async () => pending[2]!(Response.json(before)));
			await act(async () => pending[1]!(Response.json(before)));
			await act(async () => pending[0]!(Response.json(before)));
			assert.equal(doc.querySelector('[data-testid="dashboard-next-actions"] h3')?.textContent, title);
			assert.equal(doc.querySelector('[role="dialog"]'), null);
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it("surfaces archived exams in ExamsOverview (even when it was the only exam) and restores them via PUT status=active", async () => {
		const { doc, root } = await setupDom({ desktop: false });
		const origFetch = globalThis.fetch;
		const putBodies: Array<Record<string, unknown>> = [];
		const item = makeGoalWithReadiness();

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes(`/api/goals/${item.goal.id}`) && init?.method === "PUT") {
				const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
				putBodies.push(parsed);
				return new Response(
					JSON.stringify({
						...item,
						goal: { ...item.goal, status: parsed.status },
					}),
					{ status: 200 },
				);
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		try {
			const { ExamsOverview } = await import("../components/exams/exams-overview.tsx");
			const { ServerEventsProvider } = await import("../components/server-events.tsx");
			await act(async () => {
				root.render(
					<AppRouterContext.Provider value={router}>
						<ServerEventsProvider>
							<InteractionLayersProvider>
								<ExamsOverview initialGoals={[item]} initialSimulations={[{
									id: "sim-archive", goalId: item.goal.id, title: "Limits mock", subject: item.goal.subject,
									status: "in_progress", taskCount: 1, totalPoints: 5, durationMinutes: null,
									scoreRatio: null, needsReviewCount: 0, committedToMemory: false,
									createdAt: item.goal.createdAt, updatedAt: item.goal.updatedAt,
								}]} />
							</InteractionLayersProvider>
						</ServerEventsProvider>
					</AppRouterContext.Provider>,
				);
			});

			assert.match(doc.body.textContent ?? "", /Limits mock/);
			// Open "..." menu and click "Archive plan"
			const moreBtn = doc.querySelector<HTMLButtonElement>(`button[aria-label="More options for ${item.goal.title}"]`)!;
			await act(async () => {
				moreBtn.click();
			});
			const archiveBtn = Array.from(doc.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
				b.textContent?.includes("Archive plan"),
			)!;
			await act(async () => {
				archiveBtn.click();
			});

			assert.equal(putBodies.at(-1)?.status, "archived");

			assert.doesNotMatch(doc.body.textContent ?? "", /Limits mock/);
			// Even though it was the ONLY exam, the archived exam is immediately visible (not lost in an empty state!)
			assert.ok(doc.querySelector('[data-testid="archived-goal-banner"]'), "Should show archive confirmation banner with Undo");
			const archivedSection = doc.querySelector('[data-testid="archived-goals-section"]');
			assert.ok(archivedSection, "Archived section must remain visible when archiving the only exam");
			assert.ok(archivedSection.querySelector("button[aria-expanded]")?.classList.contains("min-h-11"),
				"The archive toggle has the same 44px touch target as the banner actions");
			assert.ok(
				archivedSection.querySelector('[data-testid="archived-goal-card"]')?.textContent?.includes("Calculus Midterm"),
				"Archived exam card must be visible with Restore button",
			);

			// Click "Restore" on the archived card
			const restoreBtn = Array.from(archivedSection.querySelectorAll<HTMLButtonElement>("button")).find(
				(b) => b.textContent?.trim() === "Restore",
			)!;
			await act(async () => {
				restoreBtn.click();
			});

			assert.equal(putBodies.at(-1)?.status, "active");
			assert.match(doc.body.textContent ?? "", /Limits mock/);
			assert.equal(doc.querySelector('[data-testid="archived-goal-card"]'), null, "Restored exam leaves Archived list");
			assert.ok(doc.body.textContent?.includes("Upcoming Exams"), "Restored exam returns to Upcoming Exams");
		} finally {
			globalThis.fetch = origFetch;
		}
	});
});
