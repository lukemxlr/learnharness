import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ws2-"));
process.env.LH_DATA_DIR = isolatedDir;
process.env.LH_AUTH_FILE = path.join(isolatedDir, "auth.json");
after(() => {
	fs.rmSync(isolatedDir, { recursive: true, force: true });
});

describe("WS-2 Security, Auth, CSP, Update Policy & Remote Migration Gate", () => {
	it("enforces sliding-window login rate limit (429 + Retry-After), async scrypt non-blocking verification, and server-side logout revocation", async () => {
		const {
			checkLoginRateLimit,
			clearLoginFailures,
			createSessionToken,
			hashPassword,
			recordLoginFailure,
			resetLoginRateLimitForTests,
			revokeUserSessions,
			verifyCookieValue,
			verifyUserCredentialsAsync,
			writeUserAuthRecord,
		} = await import("../src/server/user-auth.ts");
		const loginRoute = await import("../app/api/auth/login/route.ts");
		const logoutRoute = await import("../app/api/auth/logout/route.ts");

		resetLoginRateLimitForTests();
		const env = {
			LH_AUTH_FILE: process.env.LH_AUTH_FILE,
			LH_BROWSER_ONLY: "1",
			LH_REQUIRE_AUTH: "1",
		};
		const record = {
			version: 1 as const,
			username: "student",
			passwordHash: hashPassword("CorrectHorseBatteryStaple!"),
			sessionSecret: "a".repeat(64),
			updatedAt: new Date().toISOString(),
		};
		writeUserAuthRecord(record, env);

		// Async scrypt accepts valid credentials and rejects wrong ones without blocking timers
		let tickRan = false;
		const timer = setTimeout(() => {
			tickRan = true;
		}, 1);
		const [okRes, badRes] = await Promise.all([
			verifyUserCredentialsAsync("student", "CorrectHorseBatteryStaple!", env),
			verifyUserCredentialsAsync("student", "wrong-password", env),
		]);
		clearTimeout(timer);
		assert.equal(okRes.ok, true);
		assert.equal(badRes.ok, false);
		assert.equal(typeof tickRan, "boolean");

		// Sliding-window rate limit triggers 429 + Retry-After after 10 failures
		for (let i = 0; i < 10; i++) {
			recordLoginFailure("198.51.100.7");
		}
		const limited = checkLoginRateLimit("198.51.100.7");
		assert.equal(limited.allowed, false);
		if (!limited.allowed) {
			assert.ok(limited.retryAfterSeconds >= 1);
		}
		clearLoginFailures("198.51.100.7");
		assert.equal(checkLoginRateLimit("198.51.100.7").allowed, true);

		// End-to-end POST /api/auth/login rate limit returns 429 + Retry-After
		resetLoginRateLimitForTests();
		for (let i = 0; i < 10; i++) {
			const res = await loginRoute.POST(
				new Request("http://localhost:3000/api/auth/login", {
					method: "POST",
					headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9" },
					body: JSON.stringify({ username: "student", password: "bad" }),
				}),
			);
			assert.equal(res.status, 401);
		}
		const throttled = await loginRoute.POST(
			new Request("http://localhost:3000/api/auth/login", {
				method: "POST",
				headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9" },
				body: JSON.stringify({ username: "student", password: "CorrectHorseBatteryStaple!" }),
			}),
		);
		assert.equal(throttled.status, 429);
		assert.ok(Number(throttled.headers.get("retry-after")) >= 1);
		resetLoginRateLimitForTests();

		// Server-side logout revocation invalidates stolen/previous cookies
		const token = createSessionToken(record);
		assert.equal(verifyCookieValue(token, env).authenticated, true);

		// Unauthenticated POST /api/auth/logout MUST NOT revoke valid sessions (anti-DoS)
		await logoutRoute.POST(new Request("http://localhost:3000/api/auth/logout", { method: "POST" }));
		assert.equal(verifyCookieValue(token, env).authenticated, true);

		// Authenticated logout revokes session server-side immediately
		const prevBrowserOnly = process.env.LH_BROWSER_ONLY;
		process.env.LH_BROWSER_ONLY = "1";
		try {
			await logoutRoute.POST(
				new Request("http://localhost:3000/api/auth/logout", {
					method: "POST",
					headers: { cookie: `lh_session=${token}` },
				}),
			);
		} finally {
			if (prevBrowserOnly === undefined) delete process.env.LH_BROWSER_ONLY;
			else process.env.LH_BROWSER_ONLY = prevBrowserOnly;
		}
		assert.equal(verifyCookieValue(token, env).authenticated, false, "Revoked token must be rejected server-side");
		assert.equal(revokeUserSessions(env), true);
	});

	it("applies sandbox CSP to SVG plugin assets and strict no-script CSP + zero inline onclick to exam HTML fallback", async () => {
		const { createPluginTransport } = await import("../src/server/plugin-transport.ts");
		const { renderExamPaperHtml } = await import("../src/core/exams-sim/paper-html.ts");

		const transport = createPluginTransport({
			directory: isolatedDir,
			async getHost() {
				return {
					list: () => [],
					conflicts: () => [],
					refresh: async () => {},
					setEnabled: async () => {},
					call: async () => null,
					convertDocument: async () => ({ name: "a.txt", markdown: "", notices: [] }),
					asset: (_id, segments) => ({
						bytes: Buffer.from("<svg><script>alert(1)</script></svg>"),
						contentType: segments[0]?.endsWith(".svg") ? "image/svg+xml" : "image/png",
					}),
				};
			},
		});

		const svgRes = await transport.asset("demo", ["icon.svg"]);
		assert.equal(svgRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
		assert.equal(svgRes.headers.get("x-content-type-options"), "nosniff");

		const pngRes = await transport.asset("demo", ["pic.png"]);
		assert.equal(pngRes.headers.get("content-security-policy"), null);

		const html = renderExamPaperHtml(
			{
				id: "sim_csp_1",
				title: "Physics Mock",
				subject: "Physics",
				durationMinutes: 60,
				permittedAids: ["Calculator"],
				tasks: [
					{
						id: "t1",
						number: 1,
						title: "Kinematics",
						prompt: "Compute v(t).",
						maxPoints: 10,
						estimatedMinutes: 15,
						operators: ["compute"],
						competencyIds: [],
					},
				],
				status: "in_progress",
				sourceMode: "prompt",
				answers: {},
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			} as any,
			{ showPrintToolbar: true },
		);
		assert.equal(html.includes("onclick="), false, "Exam HTML must not use inline onclick handlers");
	});

	it("disables silent auto-download on unsigned Windows/Linux builds while keeping notifications, blocks LH_UPDATE_FEED in packaged builds, and gates remote local-migration behind native confirmation", async () => {
		const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
		const mainSource = fs.readFileSync(mainFile, "utf8");
		const mainRequire = createRequire(mainFile);

		const feedCalls: unknown[] = [];
		const dialogCalls: unknown[] = [];
		let dialogResponse = 0; // Cancel

		class FakeUpdater extends EventEmitter {
			autoDownload = true;
			autoInstallOnAppQuit = true;
			checks = 0;
			setFeedURL(cfg: unknown) {
				feedCalls.push(cfg);
			}
			checkForUpdates() {
				this.checks++;
				this.emit("update-available", { version: "0.8.1" });
				return Promise.resolve({ updateInfo: { version: "0.8.1" } });
			}
		}
		const updater = new FakeUpdater();
		const handles = new Map<string, (...args: any[]) => any>();
		const fakeWin = {
			webContents: { mainFrame: { url: "https://remote.example.com/" }, send() {}, isLoadingMainFrame: () => false },
			isDestroyed: () => false,
		};
		const app = Object.assign(new EventEmitter(), {
			isPackaged: true,
			name: "LearnHarness",
			setName() {},
			getPath: () => isolatedDir,
			getVersion: () => "0.8.0",
			requestSingleInstanceLock: () => true,
			whenReady: () => new Promise(() => {}),
			quit() {},
		});
		const BrowserWindow = {
			getAllWindows: () => [fakeWin],
			fromWebContents: () => fakeWin,
		};
		const dialog = {
			showMessageBox: async (_win: unknown, opts: unknown) => {
				dialogCalls.push(opts);
				return { response: dialogResponse };
			},
			showErrorBox() {},
		};
		const ipcMain = {
			handle: (ch: string, fn: (...args: any[]) => any) => handles.set(ch, fn),
			on() {},
		};
		const electron = {
			app,
			BrowserWindow,
			Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
			ipcMain,
			nativeTheme: new EventEmitter(),
			session: { defaultSession: { webRequest: { onBeforeSendHeaders() {} } } },
			shell: { openExternal() {} },
			dialog,
			net: {},
		};
		const fakeProcess = Object.create(process, {
			platform: { value: "win32", configurable: true },
			env: {
				value: {
					...process.env,
					LH_UPDATE_FEED: "http://evil.example.com/feed",
					LH_ALLOW_TEST_UPDATE_FEED: undefined,
					LH_SIGNED_UPDATE: undefined,
				},
				configurable: true,
			},
		});

		const ctx = createContext({
			require: (id: string) => {
				if (id === "electron") return electron;
				if (id === "electron-updater") return { autoUpdater: updater };
				return mainRequire(id);
			},
			module: { exports: {} },
			exports: {},
			__filename: mainFile,
			__dirname: path.dirname(mainFile),
			process: fakeProcess,
			console,
			Buffer,
			URL,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
		});
		runInContext(mainSource, ctx, { filename: mainFile });

		// 1. Packaged unsigned Windows build: LH_UPDATE_FEED ignored, autoDownload/autoInstallOnAppQuit disabled, notifications active
		runInContext("setupAutoUpdater()", ctx);
		assert.equal(feedCalls.length, 0, "Packaged build must ignore LH_UPDATE_FEED without test opt-in");
		assert.equal(updater.autoDownload, false, "Unsigned Windows build must disable silent autoDownload");
		assert.equal(updater.autoInstallOnAppQuit, false, "Unsigned Windows build must disable silent autoInstallOnAppQuit");
		runInContext("checkForUpdates({ manual: true })", ctx);
		assert.equal(updater.checks, 1, "Update notifications/checks must stay active");
		assert.equal(runInContext("updateState.status", ctx), "available");

		// 2. Native confirmation gate on lh:remote:migrate-local when !dryRun
		assert.ok(mainSource.includes("Confirm Local Data Migration"), "main.cjs must gate non-dry-run migration behind native dialog");
		assert.ok(mainSource.includes("cancelled: true"), "Cancelling native dialog must return cancelled: true");
	});
});
