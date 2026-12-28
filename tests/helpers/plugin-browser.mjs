import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import puppeteer from "puppeteer-core";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { preparePluginQuestionSubmission } from "../../src/server/plugin-questions.ts";
import { newUserMessage, pendingPluginQuestionOf } from "../../src/core/native-messages.ts";
import { stores } from "../../src/server/stores.ts";

const sessionId = "chat_mxykfdd5_ff7740eb";
const store = stores.chatStore;

async function submitCode(host, answer) {
	const { definition } = host.resolveQuestionType("coding-questions", "code", 1);
	// Fixed test driver reads the exact submission. Never execute learner text.
	const tests = { program: process.execPath, args: ["-"], code: 'require("node:assert/strict").equal(require("node:fs").readFileSync("answer.txt", "utf8"), "1+2+3")' };
	const input = { question: "Add three", type: "check", nodeId: "node", payload: {
		language: "javascript", starterCode: "1+2", modelSolution: "1+2+3", tests,
	} };
	const occurrence = { messageId: "pose", contentIndex: 0, toolCallId: "call", toolName: definition.teach.toolName };
	const snapshot = {
		protocolVersion: 2, requiresGrading: true, requiresAnswerRefinement: false, showThinking: true,
		pluginId: "coding-questions", typeId: "code", label: definition.label, variant: "teach",
		questionId: "question", contractVersion: 1, occurrence, input,
		questionSchema: definition.questionSchema, answerSchema: definition.answerSchema,
	};
	const pose = { ...fauxAssistantMessage([fauxToolCall(occurrence.toolName, input, { id: "call" })],
		{ stopReason: "toolUse" }), id: "pose", lhQuestions: { "0": snapshot } };
	store.saveMessages(sessionId, [...store.getChat(sessionId).messages, pose]);
	const chat = store.getChat(sessionId);
	const attempt = preparePluginQuestionSubmission(chat, {
		type: "plugin-question-answer", questionId: "question", occurrence, answer, thinking: "",
	}, host.resolveQuestionType);
	const grading = await attempt.grade(new AbortController().signal);
	assert.equal(grading.result?.status, "passed", JSON.stringify(grading));
	store.saveMessages(sessionId, [...chat.messages, ...attempt.finish(chat, grading)]);
}

function savedAnswer() {
	const { messages } = store.getChat(sessionId);
	assert.equal(pendingPluginQuestionOf(messages), undefined);
	const answers = messages.filter(message => message.details?.questionId === "question");
	assert.equal(answers.length, 1);
	const { answer, grading } = answers[0].details;
	assert.equal(answer, "1+2+3");
	assert.equal(grading.result.status, "passed");
	return { answer, grading };
}

async function drawAndSubmit(page) {
	const canvas = await page.waitForSelector("canvas.drawing-pad-ink", { visible: true });
	await canvas.scrollIntoView();
	const box = await canvas.boundingBox();
	assert.ok(box && box.width && box.height);
	// Drive an active browser pointer so the pad can capture it.
	const move = (x, y) => page.mouse.move(box.x + x * box.width, box.y + y * box.height);
	await move(.3, .3);
	await page.mouse.down();
	await move(.55, .4);
	await move(.7, .65);
	await page.mouse.up();
	await page.waitForFunction(() => window.manager.hasPendingSubmissionInput(window.target));
	// Preview the retained ink after closing and reopening the host surface.
	await page.evaluate(() => window.togglePad());
	await page.waitForSelector("canvas.drawing-pad-ink", { hidden: true });
	await page.evaluate(() => window.togglePad());
	await page.waitForFunction(() => {
		const ink = document.querySelector("canvas.drawing-pad-ink");
		return ink?.width && ink.height && ink.getContext("2d").getImageData(0, 0, ink.width, ink.height).data.some((v, i) => i % 4 === 3 && v);
	});
	const content = await page.evaluate(async () => {
		const runner = new window.P1.PluginSubmissionRunner();
		const mgr = window.manager;
		const prepare = async () => {
			const attempt = runner.begin(window.target, mgr.captureSubmissionInterceptors(), () => true);
			const submission = await attempt.prepare({ type: "text", content: { text: "P2 ink", images: [] } }, []);
			attempt.deliver();
			return { attempt, content: submission.content };
		};
		const first = await prepare();
		first.attempt.refused();
		if (!mgr.hasPendingSubmissionInput(window.target)) throw Error("Drawing lost after rejection");
		const retry = await prepare();
		window.acceptInk = retry.attempt.accepted;
		return retry.content;
	});
	assert.equal(content.images.length, 1);
	assert.equal(content.images[0].mimeType, "image/png");
	assert.match(content.images[0].data, /^iVBORw0KGgo/);
	const { messages } = store.getChat(sessionId);
	store.saveMessages(sessionId, [...messages, newUserMessage(content.text, content.images)]);
	assert.deepEqual(savedImage(), content.images[0]);
	await page.evaluate(() => window.acceptInk());
	await page.waitForFunction(() => !window.manager.hasPendingSubmissionInput(window.target));
}

function savedImage() {
	const messages = store.getChat(sessionId).messages.filter(m => m.role === "user" && m.content[0]?.text === "P2 ink");
	assert.equal(messages.length, 1);
	const image = messages[0].content[1];
	assert.equal(image.mimeType, "image/png");
	assert.match(image.data, /^iVBORw0KGgo/);
	return image;
}

export async function frontend(host, home) {
	const { outputFiles } = await build({
		stdin: {
			contents: 'export { PluginSubmissionRunner } from "./components/plugin-submission-runner.ts"; export { registerSurfaceBoundary } from "./components/plugin-surface-targets.ts"; export { PluginFrontendManager } from "./components/plugin-manager.ts"; export { createPluginUiStore } from "./components/plugin-ui-host.tsx";',
			resolveDir: process.cwd(),
		},
		bundle: true, write: false, globalName: "P1", platform: "browser", jsx: "automatic",
		// The core barrel also exports server-only coverage hashing. It is
		// unreachable here. Fail if the browser bundle ever needs it.
		plugins: [{ name: "server-only", setup(build) {
			build.onResolve({ filter: /^node:crypto$/ }, args => ({ path: args.path, external: true, sideEffects: false }));
		} }],
		define: { "process.env.NODE_ENV": '"production"' },
	});
	assert.ok(!outputFiles[0].text.includes('require("node:crypto")'));
	const browser = await puppeteer.launch({
		headless: true, ...(process.env.LH_P1_CHROME ? { executablePath: process.env.LH_P1_CHROME } : { channel: "chrome" }),
		args: ["--disable-background-networking"],
	});
	try {
		const page = await browser.newPage();
		const root = path.join(home, "core-plugins");
		await page.setRequestInterception(true);
		page.on("request", req => {
			const url = new URL(req.url());
			if (url.origin !== "http://localhost") return req.abort();
			if (url.pathname === "/") return req.respond({ contentType: "text/html", body: "<html><body></body></html>" });
			const file = path.resolve(root, url.pathname.slice(1));
			if (!file.startsWith(root + path.sep) || !file.endsWith(".js") || !fs.existsSync(file)) return req.abort();
			return req.respond({ contentType: "application/javascript", body: fs.readFileSync(file) });
		});
		await page.goto("http://localhost/");
		await page.exposeFunction("rpc", (id, { operation, input }) => host.call(id, operation, input));
		const errors = [];
		page.on("pageerror", error => errors.push(String(error)));
		await page.evaluate(() => { window.process = { env: { NODE_ENV: "production" } }; });
		await page.addStyleTag({ content: fs.readFileSync(path.join(root, "drawing-pad/styles.css"), "utf8") });
		await page.addStyleTag({ content: fs.readFileSync(path.join(root, "session-notes/styles.css"), "utf8") });
		await page.addScriptTag({ content: outputFiles[0].text });
		await page.evaluate(id => {
			const ui = window.P1.createPluginUiStore();
			window.sidePanels = [];
			window.pageWindows = new Map();
			window.manager = new window.P1.PluginFrontendManager({
				navigate() {}, pathname: () => "/chat/" + id,
				createUi: options => ({
					...ui.createUi(options),
					// The fixture supplies the session surface, the plugin renders its contents.
					openSurface(_target, props, opts) {
						const slot = document.body.appendChild(document.createElement("section"));
						slot.style.cssText = "position:fixed;inset:0;height:700px;width:800px";
						const cleanup = Promise.resolve(props.content(slot, opts.signal));
						return { update() {}, dispose() { void cleanup.then(off => off?.()); slot.remove(); } };
					},
				}),
				openRegisteredPageWindow(source, target) {
					const key = `${source.pluginId}:${source.id}`;
					const existing = window.pageWindows.get(key);
					if (existing?.source === source) return existing.handle;
					existing?.handle.dispose();
					const slot = document.body.appendChild(document.createElement("section"));
					slot.dataset.pageWindow = key;
					slot.style.cssText = "position:fixed;inset:0;height:700px;width:800px";
					const off = source.mount(slot, signal => ({
						surface: "session", sessionId: id, kind: "teaching",
						surfaceTarget: target ?? window.context.surfaceTarget,
						view: window.context.view, signal,
					}), err => { throw Error(err); });
					const handle = { dispose() {
						if (window.pageWindows.get(key)?.handle === handle) window.pageWindows.delete(key);
						off(); slot.remove();
					} };
					window.pageWindows.set(key, { source, handle });
					return handle;
				},
				closeRegisteredPageWindow(source) {
					const key = `${source.pluginId}:${source.id}`;
					const existing = window.pageWindows.get(key);
					if (existing?.source === source) existing.handle.dispose();
				},
				openRegisteredSidePanel(source, target) {
					const slot = document.body.appendChild(document.createElement("aside"));
					slot.dataset.sidePanel = `${source.pluginId}:${source.id}`;
					const off = source.mount(slot, signal => ({
						surface: "session", sessionId: id, kind: "teaching",
						surfaceTarget: target ?? window.context.surfaceTarget,
						view: window.context.view, signal,
					}), err => { throw Error(err); });
					const handle = { dispose() { off(); slot.remove(); } };
					window.sidePanels.push(handle);
					return handle;
				},
				async fetch(url, init) {
					// Preserve omitted input across the browser JSON bridge.
					const request = JSON.parse(init.body);
					return Response.json({ result: await window.rpc(url.split("/")[3], request) });
				},
				importModule: url => import("/" + url.split("/")[3] + "/main.js"),
			});
			const body = document.body.appendChild(document.createElement("main"));
			body.innerHTML = '<div data-session-surface-region><div data-session-surface-mounts></div></div>';
			const { target } = window.P1.registerSurfaceBoundary(body, new AbortController().signal, {});
			window.target = { type: "text", sessionId: id, sessionKind: "teaching", surfaceTarget: target, channels: ["content"] };
			window.context = { surface: "session", surfaceTarget: target, sessionId: id, kind: "teaching", view: { messages: [], input: { type: "text", text: "" } } };
			window.manager.registerShortcutPage("/chat/" + id, () => window.context);
		}, sessionId);
		return {
			async check(enabled, step, expectedNote) {
				await page.evaluate(infos => window.manager.reconcile(infos), host.list());
				await page.waitForFunction(phase => {
					const plugins = window.manager.getSnapshot().plugins;
					if (plugins.some(p => p.error)) throw Error(plugins.map(p => p.error).join(", "));
					return plugins.length === 5 && plugins.every(p => p.phase === phase);
				}, {}, enabled ? "active" : "disabled");
				const counts = await page.evaluate(() => {
					const s = window.manager.getSnapshot();
					const notes = s.plugins.find(p => p.info.id === "session-notes");
					return [s.questionRenderers.length, s.problemRenderers.length, s.codeBlocks.length,
						s.plugins.flatMap(p => p.actions).length, s.plugins.flatMap(p => p.views).length,
						notes?.placements.filter(p => p.id === "open-notes" && p.location === "top-bar").length ?? 0,
						notes?.selectionActions?.filter(a => a.action.id === "add-to-notes").length ?? 0];
				});
				if (!enabled) return assert.deepEqual(counts, [0, 0, 0, 0, 0, 0, 0]);
				assert.deepEqual(counts, [1, 1, 1, 6, 1, 1, 1]);
				const saved = step === "save" ? { status: "empty" } : { status: "ready", value: savedAnswer().answer };
				await page.evaluate(async answer => {
					const mgr = window.manager;
					const s = mgr.getSnapshot();
					const box = id => {
						const el = document.body.appendChild(document.createElement("div"));
						el.id = id;
						return el;
					};
					const controller = new AbortController();
					const signal = controller.signal;
					const editor = await s.questionRenderers[0].renderer.mountAnswerEditor(box("code"), {
						input: { payload: { language: "javascript", starterCode: "1+2" } },
						active: true, answer, signal, onChange: value => { window.answer = value; },
					});
					const block = s.codeBlocks.find(b => b.renderer.language === "tikz").renderer;
					const off = await block.mount(box("tikz"), { source: "P1 fragment", language: "tikz", incomplete: true, meta: "", signal });
					const library = s.plugins.find(p => p.info.id === "flashcards").views.find(v => v.id === "library");
					const unmount = mgr.mount("flashcards", library.mount, box("cards"), e => { throw e; });
					const draw = s.plugins.find(p => p.info.id === "drawing-pad").actions.find(a => a.id === "draw");
					const openNotes = s.plugins.find(p => p.info.id === "session-notes").actions.find(a => a.id === "open-notes");
					window.togglePad = () => draw.run(window.context);
					window.openNotes = () => openNotes.run(window.context);
					window.cleanup = () => {
						editor.dispose(); off?.(); unmount(); controller.abort();
						for (const panel of window.sidePanels.splice(0)) panel.dispose();
						for (const entry of [...window.pageWindows.values()]) entry.handle.dispose();
					};
				}, saved);
				if (step === "save") {
					await page.click("#code .cm-content");
					await page.keyboard.press("End");
					await page.keyboard.type("+3");
					await page.waitForFunction(() => window.answer?.value === "1+2+3");
					const answer = await page.evaluate(() => window.answer);
					assert.deepEqual(answer, { status: "ready", value: "1+2+3" });
					await submitCode(host, answer.value);
				}
				const badges = await page.evaluate(outcome => {
					const s = window.manager.getSnapshot();
					return [s.questionRenderers[0].renderer.formatGradingBadge(outcome)?.text,
						s.problemRenderers[0].renderer.formatProcessingBadge(outcome)?.text];
				}, savedAnswer().grading);
				assert.deepEqual(badges, ["Tests passed", "Tests passed"]);
				assert.equal(await page.$eval("#code .cm-content", el => el.innerText), "1+2+3");
				assert.equal(await page.$eval("#tikz", el => el.innerText), "P1 fragment");
				await page.evaluate(() => window.openNotes());
				await page.waitForFunction(expected => {
					const editor = document.querySelector(".lh-session-notes .cm-content");
					const heading = editor?.querySelector('[data-lh-md-heading="2"]');
					const error = document.querySelector(".lh-session-notes-error");
					return Boolean(editor && heading && error?.hidden) &&
						expected.split(/\r?\n/).filter(Boolean).every(line => editor.innerText.includes(line.replace(/^#{1,6}\s+/, "")));
				}, {}, expectedNote);
				await page.evaluate(() => window.togglePad());
				await page.waitForSelector("canvas.drawing-pad-ink");
				if (step === "save") await drawAndSubmit(page);
				else savedImage();
				await page.evaluate(() => window.togglePad());
				await page.waitForFunction(() => document.querySelector("#cards .fc-state-legend")?.textContent.includes("New 1"));
				assert.equal(await page.$eval("#cards .fc-error", el => el.textContent), "");
				await page.evaluate(() => window.cleanup());
				assert.equal(await page.$(".lh-session-notes"), null);
			},
			async close() {
				try {
					await page.evaluate(() => window.manager.dispose());
					assert.deepEqual(errors, [], "Unhandled plugin page errors");
				}
				finally { await browser.close(); }
			},
		};
	} catch (error) {
		await browser.close();
		throw error;
	}
}
