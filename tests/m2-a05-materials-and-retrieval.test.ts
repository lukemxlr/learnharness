import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { tinyPdf, type TinyPage } from "./helpers/tiny-pdf.ts";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m2-a05-"));
const restoreDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m2-a05-restore-"));
process.env.LH_DATA_DIR = tempDir;
process.env.LH_AUTH_FILE = path.join(tempDir, "auth.json");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
bootstrapProfileStorage(tempDir);
bootstrapProfileStorage(restoreDir);

const { newUserMessage } = await import("../src/core/index.ts");
const {
	assembleMaterialBundle,
	attachMaterialToGoal,
	createBackupSnapshotV2,
	createGoal,
	createMockExamSimulation,
	expandLibraryRefsToMaterialSources,
	expandSessionLibraryAccessToMaterialSources,
	importBackupArchiveV2Async,
	importChatAttachmentToLibrary,
	launchGoalSession,
	resolveLibraryEntryById,
	resolveTurnAttachments,
	hydrateMessagesSync,
	storeAttachment,
	stores,
	updateGoal,
	uploadToLibrary,
} = await import("../src/server/index.ts");
const { extractReadableTextForLibraryPath, buildSessionLibraryPromptBrief } = await import("../src/server/library.ts");
const { createGoalMaterialTools, createOnDemandCoverageTracker } = await import("../src/server/goal-material-tools.ts");
const { createTeacherAgent, createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { studyPlanFolderPath } = await import("../components/library/library-picker.tsx");
const { POST: graphImportPost } = await import("../app/api/graph/import/route.ts");

const PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
	"base64",
);

function fakeModel(input: Array<"text" | "image">): Model<"openai-responses"> {
	return {
		id: "test-m2-model",
		name: "Test M2 Model",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://example.invalid",
		reasoning: false,
		input,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 4096,
	} as unknown as Model<"openai-responses">;
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempDir, { recursive: true, force: true });
	fs.rmSync(restoreDir, { recursive: true, force: true });
});

describe("M2 / A05: Study Library storage, shared material tools, mixed PDFs, retrieval, and backup/restore", () => {
	it("stores Coach & Exam uploads in Study Library folders with Decision A1 relink/non-overwrite rules and duplicate-content isolation", async () => {
		const bytesV1 = Buffer.from("# Chemie Skript v1\nRedoxreaktionen und Säure-Base-Titrationskurven.\n", "utf8");
		const bytesV2 = Buffer.from("# Chemie Skript v2 (NEUER INHALT)\nOrganische Chemie und Ester.\n", "utf8");

		// 1. Upload into plan folder
		const up1 = await uploadToLibrary({
			files: [{ relativePath: "skript.md", bytes: bytesV1 }],
			folderPath: "Study Plans/Chemie Klausur",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		assert.equal(up1.added.length, 1);
		const entry1 = up1.added[0]!;
		assert.equal(entry1.relPath, "Study Plans/Chemie Klausur/skript.md");

		// 2. Re-upload identical bytes to same folder -> relinks existing entry without overwriting or duplicating
		const upSame = await uploadToLibrary({
			files: [{ relativePath: "skript.md", bytes: bytesV1 }],
			folderPath: "Study Plans/Chemie Klausur",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		assert.equal(upSame.added.length, 0);
		assert.equal(upSame.reused?.length, 1);
		assert.equal(upSame.reused![0]!.id, entry1.id);

		// 3. Upload DIFFERENT content with same filename -> NEVER overwrites; creates numbered suffix alongside original
		const upConflict = await uploadToLibrary({
			files: [{ relativePath: "skript.md", bytes: bytesV2 }],
			folderPath: "Study Plans/Chemie Klausur",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		assert.equal(upConflict.added.length, 1);
		const entry2 = upConflict.added[0]!;
		assert.notEqual(entry2.id, entry1.id);
		assert.equal(entry2.relPath, "Study Plans/Chemie Klausur/skript (2).md");
		// Original bytes untouched!
		const resolvedOrig = resolveLibraryEntryById(entry1.id, tempDir)!;
		assert.equal(fs.readFileSync(resolvedOrig.absPath, "utf8"), bytesV1.toString("utf8"));

		// 4. Same content in a DIFFERENT folder keeps its own entry, folder, filename, and access boundary
		const upOtherFolder = await uploadToLibrary({
			files: [{ relativePath: "skript.md", bytes: bytesV1 }],
			folderPath: "Study Plans/Biologie",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		assert.equal(upOtherFolder.added.length, 1);
		assert.notEqual(upOtherFolder.added[0]!.id, entry1.id);
		assert.equal(upOtherFolder.added[0]!.relPath, "Study Plans/Biologie/skript.md");

		// 5. Spontaneous exam upload goes to Practice Exams/
		const upExam = await uploadToLibrary({
			files: [{ relativePath: "probe.md", bytes: Buffer.from("Altklausur Aufgabe 1", "utf8") }],
			folderPath: "Practice Exams",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		assert.equal(upExam.added[0]?.relPath, "Practice Exams/probe.md");
	});

	it("supports conscious chat attachment transfer to Study Library while strictly rejecting non-chat and exam-submission attachments", async () => {
		const chatPdf = tinyPdf([{ runs: [{ text: "Chat notes about stoichiometry", x: 50, y: 720 }] }]);
		const storedChatAtt = storeAttachment({ bytes: chatPdf, filename: "chat-notes.pdf", mimeType: "application/pdf", dataDir: tempDir });
		const chat = stores.chatStore.createChat("Chemie Hilfe", undefined, undefined, true);
		stores.chatStore.saveMessages(chat.id, [newUserMessage("Bitte schau dir das an", undefined, [storedChatAtt.ref])]);

		const saved = await importChatAttachmentToLibrary(chat.id, storedChatAtt.ref.id, { dataDir: tempDir });
		assert.equal(saved.reused, false);
		assert.equal(saved.entry.relPath, "Chat Imports/chat-notes.pdf");
		assert.equal(saved.ref.id, saved.entry.id);

		// Second conscious save relinks identically without duplicating
		const savedAgain = await importChatAttachmentToLibrary(chat.id, storedChatAtt.ref.id, { dataDir: tempDir });
		assert.equal(savedAgain.reused, true);
		assert.equal(savedAgain.entry.id, saved.entry.id);

		// Negative counter-case 1: attachment from another chat / unknown attachment is rejected
		const foreignAtt = storeAttachment({ bytes: Buffer.from("secret", "utf8"), filename: "foreign.txt", mimeType: "text/plain", dataDir: tempDir });
		await assert.rejects(
			() => importChatAttachmentToLibrary(chat.id, foreignAtt.ref.id, { dataDir: tempDir }),
			/does not belong to this session/i,
		);

		// Negative counter-case 2: exam submission attachment is strictly rejected even if referenced
		const examSubAtt = storeAttachment({ bytes: PNG_1X1, filename: "exam-answer.png", mimeType: "image/png", dataDir: tempDir });
		const sim = await createMockExamSimulation({ title: "Test Exam", subject: "Chemie", templateOnly: true, topics: ["Redox"] });
		const fullSim = stores.examSimStore.getSimulation(sim.id)!;
		const taskId = fullSim.tasks[0]!.id;
		fullSim.answers[taskId] = { taskId, text: "", attachmentIds: [examSubAtt.ref.id], flagged: false, updatedAt: new Date().toISOString() };
		stores.examSimStore.saveSimulation(fullSim);
		// Even if a crafted message references that ID, exam submissions are blocked from Study Library
		const craftedChat = stores.chatStore.createChat("Crafted", undefined, undefined, true);
		stores.chatStore.saveMessages(craftedChat.id, [newUserMessage("leak", undefined, [examSubAtt.ref])]);
		await assert.rejects(
			() => importChatAttachmentToLibrary(craftedChat.id, examSubAtt.ref.id, { dataDir: tempDir }),
			/Exam submissions cannot be added/i,
		);
	});

	it("prioritizes exam-relevant files beyond position 40, suppresses phantom tool guidance, and updates coverage on page-less text reads", async () => {
		const sources = Array.from({ length: 44 }, (_, i) => ({
			sourceKind: "library_file" as const,
			sourceId: `lib_f_bulk_${String(i + 1).padStart(4, "0")}`,
			displayName: `library://course/chapter_${String(i + 1).padStart(2, "0")}.txt`,
			mimeType: "text/plain" as const,
			bytes: Buffer.from(`Chapter ${i + 1} general background material.\n`, "utf8"),
		}));
		// Position 45 (beyond 40-file cap!) is exam-specific!
		const examSpecificId = "lib_f_exam_specific_45";
		sources.push({
			sourceKind: "library_file" as const,
			sourceId: examSpecificId,
			displayName: "library://course/Klausur_Uebersicht_2026.txt",
			mimeType: "text/plain" as const,
			bytes: Buffer.from("KLAUSUR_RELEVANT: Fehling-Probe und Tollens-Probe unterscheiden!\n" + "x".repeat(4000), "utf8"),
		});

		// Without tool guidance -> must NOT announce phantom tools!
		const noToolsBundle = await assembleMaterialBundle(sources, {
			maxTextChars: 1200,
			maxImages: 0,
			supportsVision: false,
			maxSources: 40,
			includeToolGuidance: false,
		});
		assert.equal(noToolsBundle.coverageSummaryForPrompt.includes("read_material_pages"), false, "Must not announce unavailable tools");
		assert.equal(noToolsBundle.coverageSummaryForPrompt.includes("search_study_material"), false);

		// With tool guidance -> exam-specific file at position 45 MUST be included inside the 40-file active set!
		const bundle = await assembleMaterialBundle(sources, {
			maxTextChars: 1200,
			maxImages: 0,
			supportsVision: false,
			maxSources: 40,
			includeToolGuidance: true,
		});
		assert.ok(bundle.coverageSummaryForPrompt.includes("read_material_pages"));
		assert.ok(bundle.excerpts.some((e) => e.filename.includes("Klausur_Uebersicht_2026.txt")), "Exam-specific file beyond pos 40 must be prioritized");
		const examCovBefore = bundle.coverage.find((c) => c.sourceId === examSpecificId)!;
		assert.equal(examCovBefore.status, "partial_budget");

		// Page-less text read via read_material_pages MUST update coverage display (Q3 / A05)
		const tracker = createOnDemandCoverageTracker();
		const tools = createGoalMaterialTools(sources, {
			supportsVision: false,
			initialCaches: bundle.caches,
			onMaterialInspected: tracker.onMaterialInspected,
		});
		const readRes = await tools.read_material_pages!.execute("call-1", {
			source: examSpecificId,
			offsetChars: 0,
			maxChars: 5000,
		});
		const readText = (readRes.content[0] as { text: string }).text;
		assert.ok(readText.includes("KLAUSUR_RELEVANT"));
		const updatedCov = tracker.applyToCoverage(bundle.coverage);
		const examCovAfter = updatedCov.find((c) => c.sourceId === examSpecificId)!;
		assert.ok(examCovAfter.charsIncluded > examCovBefore.charsIncluded, "charsIncluded must increase on page-less text read");
		assert.equal(examCovAfter.status, "full", "Reading full text must upgrade status to full");
		assert.ok(examCovAfter.warnings.some((w) => /Inspected text section/i.test(w)));
	});

	it("handles mixed text + scanned PDFs across attachment-delivery, Library grep/read, Goal/Tutor tools, and Exam Generator — and enforces revoked access", async () => {
		const mixedPdf = tinyPdf([
			{ runs: [{ text: "Page 1: Typed introduction to Thermodynamics and Enthalpy", x: 50, y: 720 }] },
			{ image: true }, // Page 2: scanned diagram/handwriting in the middle!
			{ runs: [{ text: "Page 3: Gibbs free energy dG = dH - T*dS", x: 50, y: 720 }] },
		]);

		// 1. Chat attachment delivery MUST NOT drop page 2 on mixed PDF!
		const storedMixed = storeAttachment({ bytes: mixedPdf, filename: "mixed-thermo.pdf", mimeType: "application/pdf", dataDir: tempDir });
		const userMsg = newUserMessage("Explain page 2 and 3", undefined, [storedMixed.ref]);
		// Text-only model: transparently reports scanned page 2 without dropping it silently
		const textOnlyMap = await resolveTurnAttachments(
			[userMsg],
			{ type: "text", text: "Explain", attachments: [storedMixed.ref] },
			{ model: fakeModel(["text"]) },
			{ dataDir: tempDir },
		);
		const textOnlyBlocks = hydrateMessagesSync([userMsg], textOnlyMap)[0] as { content: Array<{ type: string; text?: string }> };
		const combinedText = textOnlyBlocks.content.map((b) => b.text ?? "").join("\n");
		assert.ok(combinedText.includes("Thermodynamics"), "Must include text pages");
		assert.ok(combinedText.includes("scanned/visual pages: 2"), "Must report middle scanned page 2");
		assert.ok(combinedText.includes("does not support image input"), "Must transparently report missing vision capability");

		// Vision model: renders middle scanned page 2 as ImageContent alongside text!
		const visionMap = await resolveTurnAttachments(
			[userMsg],
			{ type: "text", text: "Explain", attachments: [storedMixed.ref] },
			{ model: fakeModel(["text", "image"]) },
			{
				dataDir: tempDir,
				renderPdfPages: async (_filePath, pageNums) => pageNums.map((page) => ({ page, png: PNG_1X1 })),
			},
		);
		const visionBlocks = hydrateMessagesSync([userMsg], visionMap)[0] as { content: Array<{ type: string; text?: string; data?: string }> };
		assert.ok(visionBlocks.content.some((b) => b.type === "image" && Boolean(b.data)), "Vision model must receive rendered middle scanned page");

		// 2. Upload mixed PDF to Library & check extractReadableTextForLibraryPath (for grep/read) + revoked access
		const libUp = await uploadToLibrary({
			files: [
				{ relativePath: "mixed-thermo.pdf", bytes: mixedPdf },
				{ relativePath: "secret-other.md", bytes: Buffer.from("TOP_SECRET_UNLINKED_TOPIC", "utf8") },
			],
			folderPath: "Study Plans/Thermo",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		const mixedEntry = libUp.added.find((e) => e.name === "mixed-thermo.pdf")!;
		const secretEntry = libUp.added.find((e) => e.name === "secret-other.md")!;
		const resolvedMixed = resolveLibraryEntryById(mixedEntry.id, tempDir)!;
		const extractedForGrep = await extractReadableTextForLibraryPath(resolvedMixed.absPath, tempDir);
		assert.ok(extractedForGrep, "Library PDF must return readable text for read/grep instead of raw binary");
		assert.ok(extractedForGrep.text.includes("Thermodynamics"));
		assert.ok(extractedForGrep.header?.includes("Scanned/visual pages: 2"));

		// Scoped session sources: ONLY mixedEntry permitted; secretEntry is NOT permitted (revoked/unlinked)
		const scopedSources = expandSessionLibraryAccessToMaterialSources(
			{ mode: "selected", allowedIds: [mixedEntry.id] },
			tempDir,
		);
		assert.equal(scopedSources.length, 1);
		assert.equal(scopedSources[0]!.sourceId, mixedEntry.id);
		const revokedTools = createGoalMaterialTools(scopedSources, { supportsVision: false, dataDir: tempDir });
		const secretSearch = await revokedTools.search_study_material!.execute("c-sec", { query: "TOP_SECRET_UNLINKED_TOPIC" });
		const secretSearchText = (secretSearch.content[0] as { text: string }).text;
		assert.ok(secretSearchText.includes("No text matches"), "Unlinked/revoked files must produce zero search hits");
		assert.equal(secretSearchText.includes("secret-other.md"), false, "Unlinked/revoked filename must never appear in search results");
		const secretRead = await revokedTools.read_material_pages!.execute("c-sec-r", { source: secretEntry.id });
		assert.equal((secretRead.details as { ok?: boolean }).ok, false, "Unlinked/revoked files must be refused by read_material_pages");

		// 3. Exam Generator actually receives and calls search_study_material / read_material_pages on the mixed PDF + legacy goal.materials!
		const legacyGoal = createGoal({ kind: "exam", title: "Thermo Exam", subject: "Physik", topics: ["Thermodynamik"] });
		const legacyAtt = storeAttachment({
			bytes: Buffer.from("Legacy goal attachment note: Carnot-Wirkungsgrad eta = 1 - T_c/T_h", "utf8"),
			filename: "legacy-carnot.txt",
			mimeType: "text/plain",
			dataDir: tempDir,
		});
		await attachMaterialToGoal(legacyGoal.id, legacyAtt.ref.id);
		updateGoal(legacyGoal.id, {
			libraryRefs: [{ id: mixedEntry.id, kind: "file", labelSnapshot: mixedEntry.relPath }],
		});

		const sawToolNames = new Set<string>();
		const observedToolResults: string[] = [];
		let step = 0;
		const scriptedEngine = {
			model: fakeModel(["text"]),
			level: "off" as const,
			streamFn: (_model: unknown, ctx: { messages?: Array<{ role?: string; toolsAdded?: Array<{ name?: string }>; content?: Array<{ text?: string }> }> }) => {
				for (const m of ctx?.messages ?? []) {
					if (m.role === "system") {
						for (const t of m.toolsAdded ?? []) {
							if (t.name) sawToolNames.add(t.name);
						}
					}
					if (m.role === "toolResult") {
						for (const c of m.content ?? []) {
							if (c.text) observedToolResults.push(c.text);
						}
					}
				}
				const stream = createAssistantMessageEventStream();
				step++;
				const msg: AssistantMessage =
					step === 1
						? {
								role: "assistant",
								content: [
									{ type: "toolCall", id: "tc_search", name: "search_study_material", arguments: { query: "Carnot" } },
									{ type: "toolCall", id: "tc_read", name: "read_material_pages", arguments: { source: mixedEntry.id, pages: "1-3" } },
								],
								api: "openai-responses",
								provider: "openai",
								model: "test-m2-model",
								usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
								stopReason: "toolUse",
								timestamp: Date.now(),
							}
						: {
								role: "assistant",
								content: [
									{
										type: "toolCall",
										id: "tc_submit",
										name: "submit_exam_paper",
										arguments: {
											title: "Thermo Probeklausur",
											instructions: "Bearbeite alle Aufgaben nachvollziehbar.",
											permittedAids: ["Formelsammlung"],
											tasks: [
												{
													title: "Carnot & Gibbs",
													prompt: "Leite den Carnot-Wirkungsgrad her und erkläre Gibbs-Energie.",
													maxPoints: 10,
													estimatedMinutes: 15,
													hiddenRubric: [{ description: "Korrekte Herleitung", maxPoints: 10 }],
													modelSolution: "eta = 1 - T_c/T_h; dG = dH - T dS.",
												},
											],
										},
									},
								],
								api: "openai-responses",
								provider: "openai",
								model: "test-m2-model",
								usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
								stopReason: "toolUse",
								timestamp: Date.now(),
							};
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "toolUse", message: msg });
					stream.end(msg);
				});
				return stream;
			},
		};

		const generatedSim = await createMockExamSimulation(
			{ goalId: legacyGoal.id, subject: "Physik", taskCount: 1 },
			{ engine: scriptedEngine as never },
		);
		assert.equal(step, 2, "Exam generator must execute material tool calls before submitting");
		assert.ok(sawToolNames.has("read_material_pages"), `Exam generator must register read_material_pages (saw: ${[...sawToolNames].join(", ")})`);
		assert.ok(sawToolNames.has("search_study_material"), `Exam generator must register search_study_material (saw: ${[...sawToolNames].join(", ")})`);
		assert.ok(observedToolResults.some((t) => t.includes("Carnot-Wirkungsgrad")), "search_study_material in Exam Generator must find legacy goal.materials");
		assert.ok(observedToolResults.some((t) => t.includes("Page 2 (scanned_image)")), "read_material_pages in Exam Generator must report middle scanned page 2");
		assert.ok(generatedSim.sourceCoverage?.some((c) => c.sourceId === legacyAtt.ref.id), "Legacy goal.materials must be read in exam generation");
		assert.ok(generatedSim.sourceCoverage?.some((c) => c.sourceId === mixedEntry.id), "Library ref must be read in exam generation");

		// 4. Optional Graph-Import endpoint validation for Study Library sources
		const badGraphImport = await graphImportPost(
			new Request("http://localhost/api/graph/import", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ libraryIds: ["not-a-valid-id"] }),
			}),
		);
		assert.equal(badGraphImport.status, 400);
		const missingGraphImport = await graphImportPost(
			new Request("http://localhost/api/graph/import", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ libraryIds: ["lib_f_deadbeef12345678"] }),
			}),
		);
		assert.equal(missingGraphImport.status, 200);
		const missingBody = (await missingGraphImport.json()) as { results: Array<{ ok: boolean; error?: string }> };
		assert.equal(missingBody.results.length, 1);
		assert.equal(missingBody.results[0]!.ok, false);
	});

	it("runs representative DE / EN / Math retrieval & latency check across mixed text and scanned PDFs without blocking concurrent chat reads", async () => {
		const corpusSources: Array<{
			sourceKind: "library_file";
			sourceId: string;
			displayName: string;
			mimeType: "application/pdf" | "text/markdown";
			bytes: Uint8Array;
		}> = [];

		// 12 multi-page PDFs (5 pages each = 60 pages, including mixed scanned pages + DE/EN/Math content)
		for (let i = 1; i <= 12; i++) {
			const pages: TinyPage[] = [
				{ runs: [{ text: `Vorlesung ${i} Chemie: Reaktionsenthalpie und Aktivierungsenergie Teil ${i}`, x: 40, y: 720 }] },
				{ runs: [{ text: `Lecture ${i} Calculus: Fundamental Theorem of Calculus and integration by parts`, x: 40, y: 720 }] },
				i % 3 === 0
					? { image: true } // Scanned diagram/formula page in every 3rd PDF
					: { runs: [{ text: `Mathematik ${i}: Integral f(x) dx = F(b) - F(a), Eigenwert lambda_${i}`, x: 40, y: 720 }] },
				{ runs: [{ text: i === 7 ? "DE_TARGET_PHRASE: Silber-Spiegel-Probe nach Tollens weist Aldehyde nach." : `Uebung ${i} Seite 4`, x: 40, y: 720 }] },
				{ runs: [{ text: i === 10 ? "EN_TARGET_PHRASE: Spectral theorem guarantees orthogonal diagonalization." : `Summary ${i} page 5`, x: 40, y: 720 }] },
			];
			corpusSources.push({
				sourceKind: "library_file",
				sourceId: `lib_f_corpus_pdf_${String(i).padStart(4, "0")}`,
				displayName: `library://corpus/doc_${String(i).padStart(2, "0")}.pdf`,
				mimeType: "application/pdf",
				bytes: tinyPdf(pages),
			});
		}
		// 12 Markdown docs (including Math formula target)
		for (let i = 1; i <= 12; i++) {
			const text =
				i === 5
					? "# Analysis Formelsammlung\nMATH_TARGET_PHRASE: ∫_a^b f'(x) dx = f(b) - f(a) und ∑_{k=1}^n k = n(n+1)/2\n"
					: `# Notes ${i}\nGeneral study notes for topic ${i}.\n`;
			corpusSources.push({
				sourceKind: "library_file",
				sourceId: `lib_f_corpus_md_${String(i).padStart(4, "0")}`,
				displayName: `library://corpus/notes_${String(i).padStart(2, "0")}.md`,
				mimeType: "text/markdown",
				bytes: Buffer.from(text, "utf8"),
			});
		}

		const t0 = performance.now();
		const bundle = await assembleMaterialBundle(corpusSources, {
			maxTextChars: 36_000,
			maxImages: 0,
			supportsVision: false,
			includeToolGuidance: true,
		});
		const assembleMs = Math.round(performance.now() - t0);

		const tools = createGoalMaterialTools(corpusSources, {
			supportsVision: false,
			initialCaches: bundle.caches,
		});

		// Measure cached search + concurrent read responsiveness
		const tSearch = performance.now();
		const [deHit, enHit, mathHit, missRes, concurrentList] = await Promise.all([
			tools.search_study_material!.execute("q-de", { query: "Silber-Spiegel-Probe" }),
			tools.search_study_material!.execute("q-en", { query: "orthogonal diagonalization" }),
			tools.search_study_material!.execute("q-math", { query: "∫_a^b f'(x) dx" }),
			tools.search_study_material!.execute("q-miss", { query: "NONEXISTENT_QUERY_XYZ_999" }),
			Promise.resolve(stores.chatStore.listChats()),
		]);
		const searchMs = Math.round(performance.now() - tSearch);

		assert.ok((deHit.content[0] as { text: string }).text.includes("doc_07.pdf"), "German hit must locate doc_07.pdf");
		assert.ok((deHit.content[0] as { text: string }).text.includes("Page 4"), "German hit must cite Page 4");
		assert.ok((enHit.content[0] as { text: string }).text.includes("doc_10.pdf"), "English hit must locate doc_10.pdf");
		assert.ok((mathHit.content[0] as { text: string }).text.includes("notes_05.md"), "Math hit must locate notes_05.md");
		assert.ok((missRes.content[0] as { text: string }).text.includes("No text matches"), "Miss must report honestly");
		assert.ok((missRes.content[0] as { text: string }).text.includes("scanned/visual pages 3"), "Scanned pages in mixed PDFs must be flagged on miss");
		assert.ok(Array.isArray(concurrentList), "Concurrent chat listing must succeed alongside material search");
		assert.ok(searchMs < 5000, `Cached retrieval across 24 docs should stay fast (took ${searchMs}ms; initial assemble ${assembleMs}ms)`);
	});

	it("preserves legacy goal.materials, new libraryRefs, synced chat libraryAccess, and existing coverage across V2 backup and restore", async () => {
		const goal = createGoal({
			kind: "exam",
			title: "Backup Restore Chemie",
			subject: "Chemie",
			topics: ["Säuren und Basen"],
		});
		const legacyAtt = storeAttachment({
			bytes: Buffer.from("Altes Planmaterial vor M2", "utf8"),
			filename: "alt-material.txt",
			mimeType: "text/plain",
			dataDir: tempDir,
		});
		await attachMaterialToGoal(goal.id, legacyAtt.ref.id);
		const libUp = await uploadToLibrary({
			files: [{ relativePath: "neu-material.md", bytes: Buffer.from("# Neues Bibliotheksmaterial\npH-Berechnung", "utf8") }],
			folderPath: "Study Plans/Backup Restore Chemie",
			conflictPolicy: "preserve",
			dataDir: tempDir,
		});
		const newEntry = libUp.added[0]!;
		updateGoal(goal.id, {
			libraryRefs: [{ id: newEntry.id, kind: "file", labelSnapshot: newEntry.relPath }],
		});
		const launched = launchGoalSession(goal.id, { nodeId: goal.nodes[0]!.id, mode: "teach" });
		stores.chatStore.saveMessages(launched.chatId, [newUserMessage("Teste Restore")]);

		const snapshot = createBackupSnapshotV2({ dataDir: tempDir, reason: "manual", includeLibrary: true });
		const archivePath = path.join(tempDir, ".backups", `${snapshot.id}.tar.gz`);
		assert.ok(fs.existsSync(archivePath), "V2 backup archive must be created");

		// Restore into fresh isolated profile dir
		const preview = await importBackupArchiveV2Async({
			source: archivePath,
			mode: "replace",
			dataDir: restoreDir,
		});
		assert.equal(preview.mode, "replace");

		// Verify restored library file & goal materials are readable in the restored directory
		const restoredEntry = resolveLibraryEntryById(newEntry.id, restoreDir);
		assert.ok(restoredEntry, "New library entry must survive V2 backup/restore with same stable ID");
		const restoredSources = expandLibraryRefsToMaterialSources(
			[{ id: newEntry.id, kind: "file", labelSnapshot: newEntry.relPath }],
			restoreDir,
		);
		assert.equal(restoredSources.length, 1);
		const restoredBundle = await assembleMaterialBundle(
			[
				{ sourceKind: "attachment", sourceId: legacyAtt.ref.id, displayName: "alt-material.txt" },
				...restoredSources,
			],
			{ maxTextChars: 10_000, maxImages: 0, supportsVision: false, dataDir: restoreDir },
		);
		assert.ok(restoredBundle.text.includes("Altes Planmaterial vor M2"), "Legacy goal.materials must be readable after V2 restore");
		assert.ok(restoredBundle.text.includes("pH-Berechnung"), "New Study Library material must be readable after V2 restore");
	});

	it("registers shared material tools on Tutor and Practice agents only when sources exist, matches prompt guidance, and sanitizes plan folder names", () => {
		const engine = {
			model: fakeModel(["text"]),
			level: "off" as const,
			streamFn: (() => createAssistantMessageEventStream()) as never,
		};
		const matTools = createGoalMaterialTools(
			[
				{
					sourceKind: "library_file",
					sourceId: "lib_f_0000000000000001",
					displayName: "library://Plan/notes.md",
					mimeType: "text/markdown",
					bytes: Buffer.from("Redox notes", "utf8"),
				},
			],
			{ supportsVision: false, dataDir: tempDir },
		);

		// Tutor without materials -> NO phantom material tools
		const bareTeacher = createTeacherAgent(undefined, { engine });
		const bareTeacherNames = bareTeacher.state.tools.map((t) => t.name);
		assert.equal(bareTeacherNames.includes("read_material_pages"), false);
		assert.equal(bareTeacherNames.includes("search_study_material"), false);

		// Tutor WITH materials -> registers both shared material tools
		const matTeacher = createTeacherAgent(undefined, { engine, materialTools: matTools });
		const matTeacherNames = matTeacher.state.tools.map((t) => t.name);
		assert.ok(matTeacherNames.includes("read_material_pages"));
		assert.ok(matTeacherNames.includes("search_study_material"));

		// Practice agent without vs with materials
		const practiceChat = stores.chatStore.createChat("Practice Mat Test", "practice", undefined, true);
		const practiceCtx = {
			chatId: practiceChat.id,
			chatStore: stores.chatStore,
		} as never;
		const barePractice = createPracticeAgent(practiceCtx, { engine });
		assert.equal(barePractice.state.tools.some((t) => t.name === "read_material_pages"), false);
		const matPractice = createPracticeAgent(practiceCtx, { engine, materialTools: matTools });
		assert.ok(matPractice.state.tools.some((t) => t.name === "read_material_pages"));
		assert.ok(matPractice.state.tools.some((t) => t.name === "search_study_material"));

		// Prompt brief must only announce material tools when registered
		const briefOff = buildSessionLibraryPromptBrief({ mode: "off", allowedIds: [] }, tempDir, {
			materialToolsRegistered: false,
			goalMaterials: [{ attachmentId: "att_1", filename: "old.pdf" }],
		});
		assert.equal(briefOff.includes("read_material_pages"), false);
		const briefLegacy = buildSessionLibraryPromptBrief({ mode: "selected", allowedIds: [] }, tempDir, {
			materialToolsRegistered: true,
			goalMaterials: [{ attachmentId: "att_1", filename: "old.pdf" }],
		});
		assert.ok(briefLegacy.includes("read_material_pages"));
		assert.ok(briefLegacy.includes("old.pdf"));

		// Plan folder sanitization prevents path splitting or illegal folder segments
		assert.equal(studyPlanFolderPath("Calculus 1/2: Midterm?"), "Study Plans/Calculus 1 2 Midterm");
		assert.equal(studyPlanFolderPath(".."), "Study Plans/Untitled Plan");
		assert.equal(studyPlanFolderPath("   "), "Study Plans/Untitled Plan");
	});
});

it("serves only selected visual PDF pages to Flashcards with live access", async () => {
	const { readFlashcardFile, flashcardWorkerMaterial } = await import("../src/server/flashcard-sources.ts");
	const { added } = await uploadToLibrary({ files: [
		{ relativePath: "mixed-card.pdf", bytes: tinyPdf([{ runs: [{ text: "Typed page about oxygen, atoms and ions in chemistry", x: 50, y: 720 }] }, { image: true }]) },
		{ relativePath: "scan-card.pdf", bytes: tinyPdf([{ image: true }]) },
	] });
	const chat = stores.chatStore.createChat("Card reading");
	for (const [i, book] of added.entries()) {
		stores.chatStore.saveSettings(chat.id, { libraryAccess: { mode: "selected", allowedIds: [book.id] } });
		const data = await readFlashcardFile({ kind: "session", id: chat.id, libraryId: book.id });
		assert.ok(data.visualPages?.includes(i ? 1 : 2));
		const input = { material: data.source };
		const task = flashcardWorkerMaterial(input)!;
		const read = task.tools(true)[0]!;
		assert.equal(read.name, "read_material_pages");
		const page = { source: book.id, pages: i ? "1" : "2", renderVision: true };
		const result = await read.execute("page", page);
		assert.ok(result.content.some(c => c.type === "image"));
		const secret = await read.execute("secret", { ...page, source: added[1-i]!.id });
		assert.ok(!secret.content.some(c => c.type === "image"));
		const text = flashcardWorkerMaterial(input)!;
		assert.ok(!(await text.tools(false)[0]!.execute("text", page)).content.some(c => c.type === "image"));
		stores.chatStore.saveSettings(chat.id, { libraryAccess: { mode: "off", allowedIds: [] } });
		assert.throws(task.authorize, /access/i);
		await assert.rejects(read.execute("revoked", page), /access/i);
	}
});
