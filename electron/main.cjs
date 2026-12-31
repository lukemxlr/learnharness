/**
 * LearnHarness — the Electron shell (wrapper milestone, 2026-09-17).
 *
 * What this process is and is not:
 *   IS:  a thin launcher + security guard around the app's real server —
 *        `next build`'s standalone server.js (Next 16), spawned as a child
 *        on 127.0.0.1 with the BYOK auth file and the LH_DATA_DIR seam.
 *   NOT: a host for any app logic. Everything — teacher turns, extraction,
 *        the graph — runs in the Next server, unchanged.
 *
 * Pattern (fact-checked 2026-09-17 against current Electron 44 / Next 16
 * docs — see .memory release-strategy + electron-wrapper notes):
 *   - spawn via process.execPath + ELECTRON_RUN_AS_NODE=1 (Electron's
 *     bundled Node 24; the runAsNode fuse must stay enabled);
 *   - the server dir ships UNPACKED via extraResources (asar archives are
 *     read-only and native .node/dylib can't dlopen from one);
 *   - all mutable state under userData (never inside the .app bundle —
 *     translocated apps are read-only);
 *   - keys ride the child's ENV, never argv; auth.json (BYOK) is a flat
 *     {VAR: value} JSON map, plaintext, mode 0600 — server-managed since
 *     the auth-keys wave (2026-09-19): the child reads/writes it DIRECTLY
 *     (LH_AUTH_FILE below) and reflects values into its own env. The old
 *     spawn-time env injection retired with that wave — a copy made here
 *     would shadow every settings-page key change until restart.
 */

const { app, BrowserWindow, Menu, ipcMain, nativeTheme, session, shell, dialog, screen, net: electronNet } = require("electron");
const { expandAppWindow } = require("./window-expansion.cjs");
const { registerUIPreferences } = require("./ui-preferences.cjs");
const { pickAttachmentPath } = require("./attachment-picker.cjs");
const { createChatGPT, fileStore } = require("./chatgpt.cjs");
const { attachChatGPTChild, trustedSender, chatGPTControl } = require("./chatgpt-ipc.cjs");
const { createSubscriptions, loadSubscriptionSDK } = require("./subscriptions.cjs");
const { attachSubscriptionChild, subscriptionControl } = require("./subscription-ipc.cjs");
const { desktopAPIHeaders, HEADER: DESKTOP_API_HEADER } = require("./desktop-api.cjs");
const { openWebSubscriptionBrowser } = require("./web-subscription-browser.cjs");
const {
	readRemoteConfig,
	writeRemoteConfig,
	resolveInitialRemoteConfig,
	allowedOriginForConfig,
	shouldUseLocalDataDir,
	validateServerUrl,
	isPrivateLanOrTailscaleHttpOrigin,
	isCloudflareAccessUrl,
	detectCloudflareAccessResponse,
	probeServerHealth,
} = require("./remote-config.cjs");
const { inspectLocalDataDir, migrateLocalDataToServer } = require("./local-migrate-v2.cjs");
const { randomBytes } = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const SERVER_SETUP_DOCS_URL = "https://github.com/lukemxlr/learnharness/blob/main/docs/setup-and-operation.md";
function getAppVersion() {
	try {
		if (typeof app.getVersion === "function") {
			const v = app.getVersion();
			if (typeof v === "string" && v.trim()) return v.trim();
		}
	} catch {
		/* fallback to package.json */
	}
	try {
		const pkg = require("../package.json");
		return typeof pkg?.version === "string" ? pkg.version : "";
	} catch {
		return "";
	}
}

// Mirrors SIDEBAR_AUTOCLOSE in components/sidebar.tsx — keep in sync (the
// renderer owns the number; this is the IPC widen target).
const SIDEBAR_AUTOCLOSE = 928;

const PRODUCT_NAME = "LearnHarness";

// APP NAME → userData (owner, 2026-10-10): the Application Support dir is
// exactly "LearnHarness" in dev AND packaged. Packaged Electron would
// otherwise derive it from package.json "name" (now lowercase
// "learnharness"), and productName metadata alone doesn't reach app.name.
// Must run before the LH_DEV_URL suffix below — dev becomes
// "LearnHarness-dev".
app.setName(PRODUCT_NAME);
const AUTH_FILE = () => path.join(app.getPath("userData"), "auth.json");
const DATA_DIR = () => path.join(app.getPath("userData"), "data");

// Resolve the saved palette before window creation; renderer reports keep
// it current after live saves. This helper needs no compiled server bundle.
const { normalizeAppearance, themeSourceFor, serverDataDir, readAppearance, chromeColors } = require("./appearance-chrome.cjs");
let appearance = normalizeAppearance(null);

function applyChrome(win) {
	if (win.isDestroyed()) return;
	const colors = chromeColors(appearance);
	win.setBackgroundColor(colors.color);
	if (process.platform !== "darwin") win.setTitleBarOverlay(colors);
}

/** The packaged standalone server (extraResources → Resources/server).
 *  In dev LH_DEV_URL short-circuits everything: no spawn, no packaging —
 *  the window points at the running `next dev` server (full HMR). */
function serverEntry() {
	// extraResources ships the whole .next payload under server/standalone/
	// (copied from .next with an explicit filter — see electron-builder.yml).
	return path.join(process.resourcesPath, "server", "standalone", "server.js");
}

// ─── Single instance: two instances would fight over the data dir ─────────
// ─── Browser-service helper (Wave E stage 3, owner 2026-10-10) ────────
// The render engines for agent jobs: PDFs and SVGs rasterize natively
// (pdfjs+Skia, resvg — no browser); DEMOS execute JS and need one. The
// app's own Chromium serves that via this helper — the server spawns
//   <this binary> --browser-service
// and connects over CDP (system Chrome stays the fallback). Handshake:
// the helper prints "BROWSER_SERVICE_CDP <port>" on stdout once the CDP
// endpoint listens. Lifetime: parent IPC disconnect/death = quit.
// MUST run before the single-instance lock — a helper is a second
// instance of this very binary, and before the LH_DEV_URL redirect — the
// helper owns no user data at all.
let appliedInsecureLanMic = false;
let appliedInsecureLanOrigin = null;

// Pre-ready Chromium flag for explicit user opt-in: allow microphone/Dictation
// over a trusted private LAN or Tailscale HTTP origin (must run before app.whenReady).
try {
	if (
		!process.argv.includes("--browser-service") &&
		!process.env.LH_DEV_URL &&
		!process.argv.includes("--local") &&
		process.env.LH_LOCAL_MODE !== "1"
	) {
		const bootCfg = readRemoteConfig(app.getPath("userData"));
		if (
			bootCfg?.mode === "remote" &&
			bootCfg.allowInsecureLanMic === true &&
			isPrivateLanOrTailscaleHttpOrigin(bootCfg.serverUrl)
		) {
			app.commandLine?.appendSwitch?.("unsafely-treat-insecure-origin-as-secure", bootCfg.serverUrl);
			appliedInsecureLanMic = true;
			appliedInsecureLanOrigin = bootCfg.serverUrl;
		}
	}
} catch {
	/* ignore pre-ready check errors in stripped test stubs */
}

if (process.argv.includes("--browser-service")) {
	const { waitForBrowserService } = require("./browser-service-readiness.cjs");
	// Own the helper's entire startup lifetime, including the readiness wait.
	const lifetime = new AbortController();
	const parentClosed = () => {
		lifetime.abort(new Error("browser-service parent IPC disconnected"));
		app.quit();
	};
	(async () => {
		try {
			// Full Windows Electron replaces stdin with synthetic EOF. Use the
			// real Node IPC channel, and refuse to start an unowned helper.
			if (!process.channel || !process.connected) throw new Error("browser-service requires connected parent IPC");
			process.once("disconnect", parentClosed);
			app.dock?.hide();
			const port = await freePort();
			// Must land before app-ready for Chromium to pick it up.
			app.commandLine.appendSwitch("remote-debugging-port", String(port));
			await app.whenReady();
			// A hidden window keeps the app lifecycle ordinary on every
			// platform (no window-all-closed handler is installed here).
			const win = new BrowserWindow({ show: false });
			await win.loadURL("about:blank");
			// Window load is not a DevTools HTTP readiness barrier. Confirm the
			// endpoint before both production and smoke clients see the handshake.
			await waitForBrowserService(port, { signal: lifetime.signal });
			if (!lifetime.signal.aborted) console.log(`BROWSER_SERVICE_CDP ${port}`);
		} catch (err) {
			if (lifetime.signal.aborted) return; // Parent disconnect is normal.
			console.error("browser-service failed:", err);
			app.exit(1);
		}
	})();
} else {
	// Dev shell (LH_DEV_URL) runs BESIDE the packaged app, not instead of it:
	// its own userData so (a) the single-instance lock — checked below — doesn't
	// silently kill it, and (b) it never reads/writes the real app's
	// localStorage, auth.json, or logs. Must run before the lock check.
	if (process.env.LH_DEV_URL) {
		app.setPath("userData", `${app.getPath("userData")}-dev`);
	}

	// The whole normal boot — lock included — lives in this else: a helper is
	// a SECOND instance of this very binary on purpose (the running app owns
	// the lock), so it must never reach this check.
	if (!app.requestSingleInstanceLock()) {
		app.quit();
	} else {
		app.on("second-instance", () => {
			const win = BrowserWindow.getAllWindows()[0];
			if (win) {
				if (win.isMinimized()) win.restore();
				win.focus();
			}
		});
		main().catch(async (err) => {
			const message = err instanceof Error ? err.message : String(err);
			log(`fatal startup error: ${message}`);
			try {
				dialog.showErrorBox("LearnHarness could not start", `${message}\n\nDetails were written to userData/logs/main.log.`);
			} catch { /* ignore if app not ready */ }
			try {
				await shutdownServerGracefully();
			} catch { /* best effort before exit */ }
			app.exit(1);
		});
	}
}

let serverProcess = null;
let chatgpt = null;
let chatgptChild = null;
let subscriptions = null;
let subscriptionChild = null;
// Per-launch request capability, never OAuth tokens and never renderer state.
let desktopAPISecret = null;
let reopenWindow = null;
const trustedAppWindows = new Set();
const setupWindows = new Set();
let remoteModeActive = false;
let activeRemoteConfig = { mode: "unset", serverUrl: null };
let activeRemoteOrigin = null;
let lastRemoteError = null;
let currentRemoteWindow = null;
let currentSetupWindow = null;
let swappingWindow = false;
let restartingSafely = false;
let staticAllowedUrl = null;

const REMOTE_CSP = [
	"default-src 'self'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'none'",
	"object-src 'none'",
	"script-src 'self' 'unsafe-inline'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob:",
	"font-src 'self' data:",
	"media-src 'self' blob:",
	"worker-src 'self' blob:",
	"connect-src 'self' wss://api.deepgram.com",
].join("; ");

function originForHttpUrl(raw) {
	if (typeof raw !== "string" || !raw) return null;
	try {
		const parsed = new URL(raw);
		if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
			return null;
		}
		return parsed.origin;
	} catch {
		return null;
	}
}

function getAllowedOrigin(fallbackUrl = staticAllowedUrl) {
	if (remoteModeActive) return allowedOriginForConfig(activeRemoteConfig);
	if (!fallbackUrl) return null;
	try {
		return new URL(fallbackUrl).origin;
	} catch {
		return null;
	}
}

// A GUI shell must never die to a stray exception (EPIPE dialogs, a race
// in an event handler): the window + child server are the product, and
// anything main-side is recoverable by logging it. Log-and-continue.
process.on("uncaughtException", (err) => {
	try {
		log(`uncaught: ${err?.stack ?? err}`);
	} catch {
		/* nothing left to write to */
	}
});

let stdoutState = "unobserved";

function stopMirroringStdout(err) {
	stdoutState = "broken";
	// The reader disappearing is normal. Keep other sink errors diagnosable
	// without routing them back through the failed sink.
	if (err?.code !== "EPIPE") log(`stdout failed: ${err?.stack ?? err}`);
}

/** A free TCP port (listen(0) → the kernel assigns one). The close→spawn
 *  race is theoretical; localhost ports are rarely contended, and a failed
 *  spawn surfaces in the health check with the child's stderr in the log. */
function freePort() {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

/** BYOK keys: auth.json in userData, flat {VAR: value} map, 0600 —
 *  SERVER-MANAGED since the auth-keys wave (2026-09-19). This shell no
 *  longer reads or injects it: the child gets LH_AUTH_FILE below and does
 *  its own read/reflect/write, so a key saved in the settings page takes
 *  effect on the next model call — no restart. Real environment variables
 *  still win over the file inside the child (its documented rule). */

function log(line) {
	const stamp = new Date().toISOString();
	if (stdoutState !== "broken") {
		try {
			if (stdoutState === "unobserved") {
				// A failed pipe can emit an async error instead of throwing.
				// Don't let uncaughtException log back to that pipe (#1512).
				// Observe it only once we actually use the log mirror.
				process.stdout?.on("error", stopMirroringStdout);
				stdoutState = "mirroring";
			}
			console.log(`[lh ${stamp}] ${line}`);
		} catch (err) {
			stopMirroringStdout(err);
		}
	}
	// Belt and braces: also append to userData/logs so a misbehaving child
	// can be diagnosed after the window is gone. Best effort only.
	try {
		const dir = path.join(app.getPath("userData"), "logs");
		fs.mkdirSync(dir, { recursive: true });
		const logFile = path.join(dir, "main.log");
		try {
			const stat = fs.statSync(logFile);
			if (stat.size >= 5 * 1024 * 1024) {
				try { fs.rmSync(path.join(dir, "main.log.1"), { force: true }); } catch { /* ignore */ }
				fs.renameSync(logFile, path.join(dir, "main.log.1"));
			}
		} catch { /* file does not exist yet */ }
		fs.appendFileSync(logFile, `[${stamp}] ${line}\n`);
	} catch {
		/* best effort */
	}
}

function startServer(port) {
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			// Only the macOS backend needs this: Next's native title setter
			// otherwise checks this Node-mode process in as a foreground app.
			process.platform === "darwin"
				? ["--require", path.join(process.resourcesPath, "server-title-guard.cjs"), serverEntry()]
				: [serverEntry()],
			{
				cwd: path.dirname(serverEntry()),
				env: {
					...process.env,
					ELECTRON_RUN_AS_NODE: "1",
					NODE_ENV: "production",
					PORT: String(port),
					HOSTNAME: "127.0.0.1", // the server defaults to 0.0.0.0 — never
					LH_DATA_DIR: DATA_DIR(),
					// The auth/keys store — the child reads AND writes this file itself
					// (no env injection anymore: a spawn-time copy would shadow every
					// settings-page key change until restart; env wins over file).
					LH_AUTH_FILE: AUTH_FILE(),
					LH_DESKTOP_SERVER: "1",
					...(process.argv.includes("--plugin-safe-mode") ? { LH_PLUGIN_SAFE_MODE: "1" } : {}),
					LH_DESKTOP_API_SECRET: desktopAPISecret,
				},
				stdio: ["ignore", "pipe", "pipe", "ipc"],
			},
		);
		serverProcess = child;
		chatgptChild = attachChatGPTChild(child, chatgpt);
		subscriptionChild = attachSubscriptionChild(child, subscriptions);
		const fwd = (buf) => buf.toString().trimEnd().split("\n").forEach((l) => l && log(`server: ${l}`));
		child.stdout.on("data", fwd);
		child.stderr.on("data", fwd);
		child.on("exit", (code, signal) => {
			log(`server exited (code=${code} signal=${signal})`);
			serverProcess = null;
			chatgptChild?.dispose();
			chatgptChild = null;
			subscriptionChild?.dispose();
			subscriptionChild = null;
			chatgpt?.close();
			subscriptions?.close();
		});
		resolve(child);
	});
}

/** No "ready" event exists — poll `/api/health` until the profile is READY.
 *
 * Boot is differentiated: a temporary `503 { ok:false, retryable:true }`
 * (e.g. BOOT_IN_PROGRESS during legacy migration) keeps polling; a final
 * `503 { ok:false, retryable:false }` (PROFILE_LOCKED / QUARANTINED / BOOT_FAILED)
 * fail-fasts immediately with the exact lock path and §6.4 recovery reference.
 * Only `200 { ok:true }` counts as ready. */
function waitUntilUp(url, tries = 150) {
	const healthUrl = new URL("/api/health", url).toString();
	const trackedChild = serverProcess;
	return new Promise((resolve, reject) => {
		let lastDescription = "";
		const attempt = (n) => {
			if (
				trackedChild &&
				(trackedChild.exitCode != null || trackedChild.signalCode != null)
			) {
				reject(
					new Error(
						`Server process exited before becoming ready on ${healthUrl} (code=${trackedChild.exitCode} signal=${trackedChild.signalCode})`,
					),
				);
				return;
			}
			let settled = false;
			const retryOrFail = (description) => {
				if (settled) return;
				settled = true;
				lastDescription = description || lastDescription;
				if (n <= 0) {
					reject(
						new Error(
							`Server never became ready on ${healthUrl}${lastDescription ? `: ${lastDescription}` : ""}`,
						),
					);
					return;
				}
				setTimeout(() => attempt(n - 1), 200);
			};
			// The packaged child runs with LH_DESKTOP_SERVER=1: its API gate refuses
			// every /api request without the per-launch capability header, including
			// this readiness probe. Send the same secret the trusted window uses.
			const req = http.get(healthUrl, { headers: desktopAPISecret ? { [DESKTOP_API_HEADER]: desktopAPISecret } : {} }, (res) => {
				const chunks = [];
				let bytes = 0;
				res.on("data", (chunk) => {
					if (settled) return;
					bytes += chunk.length;
					if (bytes > 16_384) {
						retryOrFail("health response exceeded maximum size");
						res.destroy();
						req.destroy();
						return;
					}
					chunks.push(chunk);
				});
				res.on("error", (err) => {
					retryOrFail(err?.message || "health response failed");
				});
				res.on("end", () => {
					if (settled) return;
					let body = null;
					try {
						body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
					} catch {
						/* invalid JSON is not readiness */
					}
					if (res.statusCode === 200 && body?.ok === true) {
						settled = true;
						resolve(body);
						return;
					}
					if (res.statusCode === 503 && body?.ok === false && body?.retryable === false) {
						settled = true;
						const code = typeof body.code === "string" && body.code ? body.code : "BOOT_FAILED";
						const detail = typeof body.error === "string" && body.error ? body.error : "unknown boot failure";
						const lockPath = typeof body.lockPath === "string" && body.lockPath ? body.lockPath : null;
						reject(
							new Error(
								`Server failed to start (${code}): ${detail}` +
								(lockPath ? `. Lock file: ${lockPath}` : "") +
								". See docs/setup-and-operation.md §6.4 for the offline lock/recovery procedure.",
							),
						);
						return;
					}
					const code = typeof body?.code === "string" && body.code ? ` (${body.code})` : "";
					retryOrFail(`HTTP ${res.statusCode ?? "unknown"}${code}`);
				});
			});
			req.on("error", (err) => {
				retryOrFail(err?.message || `server never answered on ${healthUrl}`);
			});
			req.setTimeout?.(5000, () => {
				req.destroy(new Error("health request timed out"));
			});
		};
		attempt(tries);
	});
}

let shutdownPromise = null;
let serverShutdownComplete = false;

/**
 * The single idempotent shutdown path for the child server across all quit paths.
 * Sends `{ type: "lh:shutdown" }` so the child drains maintenance, closes SQLite,
 * and removes `.profile.lock`; only a timeout falls back to a hard kill.
 */
function shutdownServerGracefully({ timeoutMs = 4000 } = {}) {
	if (shutdownPromise) return shutdownPromise;
	shutdownPromise = (async () => {
		try {
			chatgpt?.close?.();
		} catch { /* best effort */ }
		try {
			subscriptions?.close?.();
		} catch { /* best effort */ }

		const child = serverProcess;
		if (!child || serverShutdownComplete || child.exitCode != null || child.signalCode != null) {
			if (serverProcess === child) serverProcess = null;
			serverShutdownComplete = true;
			return;
		}

		await new Promise((resolve) => {
			let finished = false;
			let timer;
			const finish = () => {
				if (finished) return;
				finished = true;
				if (timer !== undefined) clearTimeout(timer);
				resolve();
			};
			timer = setTimeout(() => {
				try {
					child.kill("SIGKILL");
				} catch {
					try { child.kill?.(); } catch { /* already gone */ }
				}
				if (serverProcess === child) serverProcess = null;
				finish();
			}, timeoutMs);
			timer?.unref?.();
			child.once("exit", () => {
				serverShutdownComplete = true;
				if (serverProcess === child) serverProcess = null;
				finish();
			});
			try {
				if (child.connected && typeof child.send === "function") {
					child.send({ type: "lh:shutdown" });
				} else {
					child.kill("SIGTERM");
				}
			} catch {
				try { child.kill("SIGTERM"); } catch { /* already gone */ }
			}
		});
		serverShutdownComplete = true;
	})();
	return shutdownPromise;
}

function killServer() {
	chatgpt?.close();
	subscriptions?.close();
	if (!serverProcess) return;
	const child = serverProcess;
	serverProcess = null;
	serverShutdownComplete = true;
	child.kill("SIGTERM");
	setTimeout(() => {
		try {
			child.kill("SIGKILL");
		} catch {
			/* already gone */
		}
	}, 3000);
}

/** Links leaving the app window may open only in a browser or mail client:
 *  the same schemes chat markdown makes clickable. Other schemes (smb:,
 *  file:, search-ms:, any app's custom handler) are dropped, and only the
 *  scheme is logged. */
const EXTERNAL_LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);
function openExternalLink(target) {
	let scheme = "unparseable";
	try {
		scheme = new URL(target).protocol;
	} catch { /* logged below */ }
	if (EXTERNAL_LINK_SCHEMES.has(scheme)) {
		void shell.openExternal(target);
		return;
	}
	log(`external link blocked (scheme ${scheme.slice(0, 40)})`);
}

/** Security posture (all defaults asserted explicitly; the guards are the
 *  checklist's own recommendations for localhost-app shells):
 *  - deny-by-default permission handler allowing only our loopback origin
 *    (groundwork for the mic/STT milestone — Electron auto-approves by
 *    default, we do not);
 *  - will-navigate pinned to the app origin; window.open always denied —
 *    external links go to the real browser via shell.openExternal, for
 *    http, https and mailto only (openExternalLink). */
function installPermissionHandlers(fallbackUrl) {
	const allowedPermissions = new Set(["media", "clipboard-sanitized-write", "local-fonts"]);
	const fromOwnOrigin = (origin, permission) => {
		const allowed = getAllowedOrigin(fallbackUrl);
		return Boolean(allowed && origin && origin === allowed && allowedPermissions.has(permission));
	};
	session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
		const requestOrigin = originForHttpUrl(details?.requestingUrl);
		callback(fromOwnOrigin(requestOrigin, permission));
	});
	session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => {
		return fromOwnOrigin(origin, permission);
	});
}

function windowChromeOptions() {
	return {
		width: 1440,
		height: 900,
		title: PRODUCT_NAME,
		...(process.platform === "darwin"
			? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 22.5 } }
			: {
				titleBarStyle: "hidden",
				titleBarOverlay: chromeColors(appearance),
				autoHideMenuBar: true,
			}),
		backgroundColor: chromeColors(appearance).color,
		show: false,
		minWidth: 640,
		minHeight: 600,
	};
}

let activeCfAuthPromise = null;
let lastCfAuthAt = 0;

function readHeaderCaseInsensitive(headers, targetLower) {
	if (!headers || typeof headers !== "object") return undefined;
	for (const [key, val] of Object.entries(headers)) {
		if (key.toLowerCase() === targetLower) return val;
	}
	return undefined;
}

function probeWithElectronRequest(serverUrl, timeoutMs = 5000, probePath = "/api/health") {
	const validated = validateServerUrl(serverUrl);
	if (!validated.ok) return Promise.resolve({ ok: false, error: validated.error });
	const origin = validated.origin;
	const safePath = typeof probePath === "string" && probePath.startsWith("/") ? probePath : "/api/health";
	const healthUrl = `${origin}${safePath}`;
	return new Promise((resolve) => {
		let settled = false;
		let timer;
		let req;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) {
				clearTimeout(timer);
				timer = undefined;
			}
			resolve(result);
		};
		try {
			req = electronNet.request({
				method: "GET",
				url: healthUrl,
				redirect: "manual",
				useSessionCookies: true,
			});
			req.setHeader("Accept", "application/json");
		} catch (err) {
			finish({ ok: false, error: err?.message || "Could not create health request." });
			return;
		}
		timer = setTimeout(() => {
			finish({ ok: false, error: `Connection timed out after ${timeoutMs}ms.` });
			try { req.abort(); } catch { /* ignore */ }
		}, timeoutMs);
		timer?.unref?.();

		req.on("redirect", (statusCode, _method, redirectUrl, responseHeaders) => {
			const wwwAuth = readHeaderCaseInsensitive(responseHeaders, "www-authenticate");
			const cf = detectCloudflareAccessResponse(statusCode, redirectUrl, wwwAuth);
			if (cf.isCfAccess) {
				finish({
					ok: false,
					needsCloudflareAuth: true,
					origin,
					authUrl: cf.authUrl || redirectUrl || healthUrl,
					teamOrigin: cf.teamOrigin,
					error: "Cloudflare Access sign-in required.",
				});
			} else {
				finish({ ok: false, error: `Server redirected unexpectedly (HTTP ${statusCode}).` });
			}
			try { req.abort(); } catch { /* ignore */ }
		});

		req.on("response", (res) => {
			const loc = readHeaderCaseInsensitive(res.headers, "location");
			const wwwAuth = readHeaderCaseInsensitive(res.headers, "www-authenticate");
			const cf = detectCloudflareAccessResponse(res.statusCode, loc, wwwAuth);
			if (cf.isCfAccess) {
				finish({
					ok: false,
					needsCloudflareAuth: true,
					origin,
					authUrl: cf.authUrl || healthUrl,
					teamOrigin: cf.teamOrigin,
					error: "Cloudflare Access sign-in required.",
				});
				try { req.abort(); } catch { /* ignore */ }
				return;
			}
			const chunks = [];
			let bytes = 0;
			res.on("data", (chunk) => {
				if (settled) return;
				bytes += chunk.length;
				if (bytes > 16_384) {
					finish({ ok: false, error: "Server health response exceeded maximum size." });
					try { req.abort(); } catch { /* ignore */ }
					return;
				}
				chunks.push(chunk);
			});
			res.on("end", () => {
				if (settled) return;
				if (res.statusCode !== 200) {
					finish({ ok: false, error: `Server responded with HTTP ${res.statusCode ?? "unknown"}.` });
					return;
				}
				try {
					const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
					if (body && body.ok === true) finish({ ok: true, origin });
					else finish({ ok: false, error: "Server health check returned an unexpected response." });
				} catch {
					finish({ ok: false, error: "Server health check returned invalid JSON." });
				}
			});
			res.on("error", (err) => {
				finish({ ok: false, error: err?.message || "Server health response failed." });
			});
		});

		req.on("error", (err) => {
			finish({ ok: false, error: err?.message || "Could not reach the server." });
		});

		req.end();
	});
}

function probeWithElectronSession(serverUrl, opts = {}) {
	if (typeof electronNet?.request === "function") {
		const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : 5000;
		return probeWithElectronRequest(serverUrl, timeoutMs, opts.probePath);
	}
	return probeServerHealth(serverUrl, opts);
}

/**
 * Isolated modal BrowserWindow for Cloudflare Access authentication (Email OTP,
 * Passkey, or SSO). Runs with ZERO preload/IPC access and shares Electron's
 * persistent defaultSession cookie jar so `CF_Authorization` is stored cleanly
 * for the main remote window.
 */
function openCloudflareAccessWindow(serverOrigin, authUrl) {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			resolve(result);
		};
		const parent = (currentRemoteWindow && !currentRemoteWindow.isDestroyed?.())
			? currentRemoteWindow
			: (currentSetupWindow && !currentSetupWindow.isDestroyed?.())
				? currentSetupWindow
				: undefined;

		const authWin = new BrowserWindow({
			width: 520,
			height: 700,
			...(parent ? { parent, modal: true } : {}),
			title: "Cloudflare Access Sign-In",
			autoHideMenuBar: true,
			backgroundColor: chromeColors(appearance).color,
			webPreferences: {
				contextIsolation: true,
				sandbox: true,
				nodeIntegration: false,
			},
		});

		try {
			const ua = authWin.webContents.getUserAgent?.();
			if (typeof ua === "string" && ua.includes("Electron/")) {
				authWin.webContents.setUserAgent?.(ua.replace(/\s*Electron\/[^\s]+/g, ""));
			}
		} catch { /* optional */ }

		const completeReturnToOrigin = (targetUrl) => {
			if (settled) return;
			const targetOrigin = originForHttpUrl(targetUrl);
			if (targetOrigin && targetOrigin === serverOrigin && !targetUrl.includes("/cdn-cgi/access/")) {
				lastCfAuthAt = Date.now();
				const flush = session.defaultSession.cookies?.flushStore?.();
				Promise.resolve(flush)
					.catch(() => {})
					.finally(() => {
						finish({ ok: true });
						closeWindowSafely(authWin);
					});
			}
		};

		authWin.webContents.on("will-navigate", (event, target) => {
			let parsed;
			try { parsed = new URL(target); } catch { event.preventDefault(); return; }
			if (parsed.protocol !== "https:") {
				event.preventDefault();
			}
		});
		authWin.webContents.on("will-redirect", (event, target) => {
			let parsed;
			try { parsed = new URL(target); } catch { event.preventDefault(); return; }
			if (parsed.protocol !== "https:") {
				event.preventDefault();
			}
		});
		authWin.webContents.on("did-navigate", (_event, target) => {
			completeReturnToOrigin(target);
		});
		authWin.webContents.setWindowOpenHandler?.(({ url: target }) => {
			let parsed;
			try { parsed = new URL(target); } catch { return { action: "deny" }; }
			if (parsed.protocol === "https:") {
				void authWin.loadURL(target);
			}
			return { action: "deny" };
		});
		authWin.once("closed", () => {
			finish({ ok: false, error: "Cloudflare Access sign-in was cancelled." });
		});

		const startUrl = typeof authUrl === "string" && authUrl.startsWith("https://")
			? authUrl
			: `${serverOrigin}/api/health`;
		void authWin.loadURL(startUrl);
	});
}

function triggerCloudflareReauth(serverOrigin, authUrl, { reloadRemote = false } = {}) {
	if (!serverOrigin) return Promise.resolve({ ok: false, error: "No remote server configured." });
	if (Date.now() - lastCfAuthAt < 3000) return Promise.resolve({ ok: true });
	if (activeCfAuthPromise) return activeCfAuthPromise;
	activeCfAuthPromise = (async () => {
		try {
			log(`cloudflare-access: opening sign-in modal for ${serverOrigin}`);
			const res = await openCloudflareAccessWindow(serverOrigin, authUrl);
			if (res.ok && reloadRemote && currentRemoteWindow && !currentRemoteWindow.isDestroyed?.()) {
				currentRemoteWindow.webContents.reload?.();
			}
			return res;
		} finally {
			activeCfAuthPromise = null;
		}
	})();
	return activeCfAuthPromise;
}

function createWindow(url, opts = {}) {
	const isRemote = opts.remote === true;
	const preloadFile = opts.preloadFile ?? (isRemote ? "preload-remote.cjs" : "preload.cjs");
	staticAllowedUrl = url;
	const win = new BrowserWindow({
		...windowChromeOptions(),
		webPreferences: {
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			...(!isRemote && process.env.LH_DEV_URL ? { additionalArguments: ["--lh-web-subscriptions"] } : {}),
			preload: path.join(__dirname, preloadFile),
		},
	});

	trustedAppWindows.add(win);
	win.once("closed", () => {
		trustedAppWindows.delete(win);
		if (currentRemoteWindow === win) currentRemoteWindow = null;
	});
	installPermissionHandlers(url);

	const checkNavigation = (event, target) => {
		const targetOrigin = originForHttpUrl(target);
		const allowed = getAllowedOrigin(url);
		if (!allowed || targetOrigin !== allowed) {
			event.preventDefault();
			if (isRemote && allowed && isCloudflareAccessUrl(target)) {
				void triggerCloudflareReauth(allowed, target, { reloadRemote: true });
				return;
			}
			openExternalLink(target);
		}
	};
	win.webContents.on("will-navigate", checkNavigation);
	win.webContents.on("will-redirect", checkNavigation);
	win.webContents.setWindowOpenHandler(({ url: target }) => {
		openExternalLink(target);
		return { action: "deny" };
	});

	if (isRemote) {
		win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
			if (!isMainFrame || errorCode === -3) return;
			if (win.isDestroyed?.() || win !== currentRemoteWindow) return;
			lastRemoteError = errorDescription || `Connection failed (${errorCode})`;
			log(`remote load failed (${errorCode}): ${lastRemoteError}`);
			openReconnectWindow();
		});
		win.webContents.on("context-menu", (_event, params) => {
			if (win.isDestroyed?.() || win !== currentRemoteWindow) return;
			const template = [];
			if (params?.isEditable) {
				template.push(
					{ role: "undo" },
					{ role: "redo" },
					{ type: "separator" },
					{ role: "cut" },
					{ role: "copy" },
					{ role: "paste" },
					{ role: "selectAll" },
					{ type: "separator" },
				);
			} else if (params?.selectionText) {
				template.push({ role: "copy" }, { type: "separator" });
			}
			template.push(
				{
					label: "Change Server URL…",
					click: () => {
						if (win.isDestroyed?.() || win !== currentRemoteWindow) return;
						lastRemoteError = null;
						openSetupWindow("setup.html");
					},
				},
				{
					label: "Reload",
					click: () => {
						if (win.isDestroyed?.() || win !== currentRemoteWindow) return;
						win.webContents.reload?.();
					},
				},
				{
					label: "Reconnect",
					click: () => {
						if (win.isDestroyed?.() || win !== currentRemoteWindow) return;
						lastRemoteError = null;
						openReconnectWindow();
					},
				},
			);
			const menu = Menu.buildFromTemplate(template);
			if (typeof menu?.popup === "function") {
				menu.popup({ window: win });
			}
		});
	}

	opts.beforeLoad?.(win);
	void win.loadURL(url);
	// Zoom truth reaches the renderer for EVERY load (reload, nav): the
	// renderer's --lh-zoom must never go stale. The fallback catcher below
	// covers ⌘= / layout variants the menu's ⌘Plus may not claim — menu-
	// claimed keys never reach before-input-event, so exactly one of the
	// two applies any given zoom keypress.
	win.webContents.on("did-finish-load", () => {
		win.webContents.send("lh:zoom", win.webContents.getZoomFactor());
	});
	win.webContents.on("before-input-event", (event, input) => {
		if (input.type !== "keyDown" || !(input.meta || input.control)) return;
		if (input.key === "=" || input.key === "+") zoomStep(win, +1);
		else if (input.key === "-") zoomStep(win, -1);
		else if (input.key === "0") applyZoom(win, 1);
		else return;
		event.preventDefault();
	});

	win.once("ready-to-show", () => win.show());
	return win;
}

function createSetupWindow(pageName) {
	const win = new BrowserWindow({
		...windowChromeOptions(),
		webPreferences: {
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			preload: path.join(__dirname, "preload-setup.cjs"),
		},
	});
	setupWindows.add(win);
	win.once("closed", () => {
		setupWindows.delete(win);
		if (currentSetupWindow === win) currentSetupWindow = null;
	});
	installPermissionHandlers(null);
	win.webContents.on("will-navigate", (event) => { event.preventDefault(); });
	win.webContents.on("will-redirect", (event) => { event.preventDefault(); });
	win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	const filePath = path.join(__dirname, pageName);
	if (typeof win.loadFile === "function") void win.loadFile(filePath);
	else void win.loadURL(pathToFileURL(filePath).href);
	win.once("ready-to-show", () => win.show());
	return win;
}

function closeWindowSafely(win) {
	if (!win) return;
	trustedAppWindows.delete(win);
	setupWindows.delete(win);
	try {
		if (!win.isDestroyed?.()) win.close();
	} catch { /* already closed */ }
}

function openRemoteWindow(origin) {
	swappingWindow = true;
	try {
		const prevRemote = currentRemoteWindow;
		const prevSetup = currentSetupWindow;
		const next = createWindow(origin, { remote: true, preloadFile: "preload-remote.cjs" });
		currentRemoteWindow = next;
		currentSetupWindow = null;
		if (prevRemote && prevRemote !== next) closeWindowSafely(prevRemote);
		if (prevSetup) closeWindowSafely(prevSetup);
		return next;
	} finally {
		swappingWindow = false;
	}
}

function openSetupWindow(pageName = "setup.html") {
	swappingWindow = true;
	try {
		const prevRemote = currentRemoteWindow;
		const prevSetup = currentSetupWindow;
		const next = createSetupWindow(pageName);
		currentSetupWindow = next;
		currentRemoteWindow = null;
		if (prevSetup && prevSetup !== next) closeWindowSafely(prevSetup);
		if (prevRemote) closeWindowSafely(prevRemote);
		return next;
	} finally {
		swappingWindow = false;
	}
}

// Keep the remote tab (and its origin-scoped sessionStorage) only for
// reconnect. Setup always has a separate, local-only preload.
let reconnectTab = null;
function openReconnectWindow() {
	const tab = currentRemoteWindow;
	if (!tab || tab.isDestroyed()) return;
	const dialog = createSetupWindow("remote-reconnect.html");
	currentRemoteWindow = null;
	currentSetupWindow = dialog;
	reconnectTab = tab;
	trustedAppWindows.delete(tab);
	tab.hide();
	dialog.once("closed", () => {
		if (reconnectTab !== tab) return;
		reconnectTab = null;
		closeWindowSafely(tab);
	});
	return dialog;
}

function isTrustedSetupSender(event) {
	const win = BrowserWindow.fromWebContents(event.sender);
	if (!win || win.isDestroyed?.() || !setupWindows.has(win)) return false;
	if (event.senderFrame !== event.sender.mainFrame) return false;
	try {
		const parsed = new URL(event.senderFrame.url);
		if (parsed.protocol !== "file:") return false;
		const page = path.basename(parsed.pathname);
		return page === "setup.html" || page === "remote-reconnect.html";
	} catch {
		return false;
	}
}

function installRemoteWebRequestHandlers() {
	session.defaultSession.webRequest?.onHeadersReceived?.({ urls: ["<all_urls>"] }, (details, callback) => {
		const responseHeaders = details.responseHeaders ? { ...details.responseHeaders } : {};
		const requestOrigin = originForHttpUrl(details.url);
		const allowed = getAllowedOrigin();
		if (allowed && requestOrigin === allowed) {
			const hasCsp = Object.keys(responseHeaders).some((k) => {
				if (k.toLowerCase() !== "content-security-policy") return false;
				const val = responseHeaders[k];
				const values = Array.isArray(val) ? val : [val];
				return values.some((v) => typeof v === "string" && v.trim().length > 0);
			});
			if (!hasCsp) {
				for (const k of Object.keys(responseHeaders)) {
					if (k.toLowerCase() === "content-security-policy") delete responseHeaders[k];
				}
				responseHeaders["Content-Security-Policy"] = [REMOTE_CSP];
			}
			if (
				details.resourceType === "mainFrame" &&
				[502, 503, 504, 530].includes(details.statusCode) &&
				currentRemoteWindow &&
				!currentRemoteWindow.isDestroyed?.() &&
				(details.webContentsId === undefined || details.webContentsId === currentRemoteWindow.webContents?.id)
			) {
				lastRemoteError = `Server unavailable (HTTP ${details.statusCode})`;
				setImmediate(() => {
					if (currentRemoteWindow && !currentRemoteWindow.isDestroyed?.()) {
						openReconnectWindow();
					}
				});
			}
			const locHeader = readHeaderCaseInsensitive(responseHeaders, "location");
			const wwwHeader = readHeaderCaseInsensitive(responseHeaders, "www-authenticate");
			const cf = detectCloudflareAccessResponse(details.statusCode, locHeader, wwwHeader);
			if (
				cf.isCfAccess &&
				currentRemoteWindow &&
				!currentRemoteWindow.isDestroyed?.() &&
				(details.webContentsId === undefined || details.webContentsId === currentRemoteWindow.webContents?.id)
			) {
				setImmediate(() => {
					void triggerCloudflareReauth(allowed, cf.authUrl || details.url, {
						reloadRemote: details.resourceType === "mainFrame",
					});
				});
			}
		}
		callback({ responseHeaders });
	});
}

/* ── Zoom (owner round 7, 2026-10-05): ⌘±/⌘0 as an OWNED ladder ──────────
 * The stock zoomIn/zoomOut roles change zoomLevel silently — the renderer
 * never learns the factor, and the native traffic lights (physical-fixed,
 * hiddenInset) drift out of relation to the scaled chrome: the graph
 * button rides away from them zoomed in, content slides under them
 * zoomed out. Here zoom is explicit: a factor ladder, applied through
 * setZoomFactor, and broadcast to the renderer ("lh:zoom" — it publishes
 * --lh-zoom so gutter lengths can divide by it and stay PHYSICAL-
 * constant). The traffic lights themselves stay at their construction
 * position ({x:16, y:22.5} — Electron 44 has NO runtime setter, only
 * the BrowserWindow option), which is HIG-correct anyway: native lights
 * hug the window corner while the web chrome compensates around them.
 * Vertical note: at large factors the taller bands' content centers
 * drift below the fixed lights — accepted (the alternative, moving the
 * lights, is impossible without rebuilding the window). */
const ZOOM_LADDER = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

/* ── Auto-update (Wave C, owner 2026-10-10: silent download + restart ─────
 * banner; checks at startup + every 24h) ─────────────────────────────────
 *
 * Feed: GitHub Releases (electron-builder.yml publish → app-update.yml,
 * baked + signed into the bundle). macOS needs the app signed (it is —
 * Developer ID) and updates ride the zip target (Squirrel.Mac); blockmaps
 * give differential downloads for free. Windows uses NSIS; Linux uses
 * AppImage or DebUpdater (6.8.9 supports deb; installation can request
 * administrator permission via the package manager — owner 2026-10-11).
 *
 * Hard rules:
 *  - DEV NEVER UPDATES: !app.isPackaged skips the updater entirely — the
 *    dev world runs `next dev` and has no signed bundle.
 *  - THE UPDATER CAN NEVER TAKE THE APP DOWN: every event and check is
 *    caught and logged (feed down, disk full, bad signature — all just
 *    log lines; the app keeps working, update or no update).
 *  - LH_UPDATE_FEED (env): overrides the baked GitHub feed with a generic
 *    local server — the pre-release verification drill (serve
 *    latest-mac.yml + zip + blockmap from any localhost HTTP dir and
 *    watch a real installed copy find/download/restart). Test-only seam.
 *
 * Install path: the downloaded update applies on quit (autoInstallOnAppQuit
 * — Squirrel.Mac stages natively and swaps on relaunch). The renderer
 * banner asks for an immediate restart via "lh:update-install"; we kill
 * the child server FIRST — deterministic ordering: the server lives
 * inside the .app bundle Squirrel is about to replace (extraResources),
 * and before-quit alone would race the swap. */
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const GITHUB_LATEST_RELEASE_URL = "https://api.github.com/repos/lukemxlr/learnharness/releases/latest";
let autoUpdater = null; // electron-updater's, packaged builds only
let useGithubReleaseCheck = false; // unsigned macOS .dmg builds have no latest-mac.yml feed
// Observational only: this snapshot NEVER gates a check, download or install.
// The revision lets late subscribers reject an older in-flight IPC snapshot.
let updateState = { status: "idle", version: null, revision: 0 };

function parseSemver(raw) {
	const clean = String(raw || "").trim().replace(/^v/i, "").split("+")[0];
	const match = /^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(clean);
	if (!match) return null;
	return {
		core: [Number(match[1]), Number(match[2]), Number(match[3] || 0)],
		pre: match[4] ? match[4].split(".") : null,
	};
}

function isNewerVersion(candidate, current) {
	const a = parseSemver(candidate);
	const b = parseSemver(current);
	if (!a || !b) return false;
	for (let i = 0; i < 3; i++) {
		if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i];
	}
	if (!a.pre && !b.pre) return false;
	if (!a.pre) return true;
	if (!b.pre) return false;
	for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
		if (i >= a.pre.length) return false;
		if (i >= b.pre.length) return true;
		const ai = a.pre[i], bi = b.pre[i];
		if (ai === bi) continue;
		const aNum = /^\d+$/.test(ai), bNum = /^\d+$/.test(bi);
		if (aNum && bNum) return Number(ai) > Number(bi);
		if (aNum !== bNum) return !aNum;
		return ai > bi;
	}
	return false;
}

function checkGithubReleaseUpdate() {
	const currentVersion = typeof app.getVersion === "function" ? app.getVersion() : "";
	const fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch : null;
	if (!fetchImpl) {
		log("update check failed: fetch unavailable");
		reportUpdateStatus("error");
		return;
	}
	reportUpdateStatus("checking");
	const controller = typeof AbortController === "function" ? new AbortController() : null;
	const timer = controller ? setTimeout(() => controller.abort(), 10_000) : null;
	fetchImpl(GITHUB_LATEST_RELEASE_URL, {
		headers: {
			Accept: "application/vnd.github+json",
			"User-Agent": `LearnHarness/${currentVersion || "desktop"}`,
		},
		...(controller ? { signal: controller.signal } : {}),
	})
		.then(async (res) => {
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = await res.json();
			const tag = typeof data?.tag_name === "string" ? data.tag_name.trim() : "";
			const latest = tag.replace(/^v/i, "");
			if (!parseSemver(latest)) throw new Error(`invalid release tag: ${tag || "(empty)"}`);
			if (isNewerVersion(latest, currentVersion)) {
				reportUpdateStatus("available", latest);
			} else {
				reportUpdateStatus("up-to-date");
			}
		})
		.catch((err) => {
			log(`update check failed: ${err?.message ?? err}`);
			reportUpdateStatus("error");
		})
		.finally(() => {
			if (timer) clearTimeout(timer);
		});
}

function reportUpdateStatus(status, version = null) {
	try {
		// A later check/error must not hide an update already staged for quit.
		if (updateState.status === "downloaded" && status !== "downloaded") return;
		updateState = { status, version: typeof version === "string" ? version : null, revision: updateState.revision + 1 };
		for (const win of BrowserWindow.getAllWindows()) {
			try {
				win.webContents.send("lh:update-status", updateState);
			} catch {
				/* window mid-teardown — snapshot retrieval covers a later load */
			}
		}
	} catch {
		/* Status reporting must never interrupt the updater. */
	}
}

/** Read the SAME data directory passed to the packaged server. Only an
 * explicit false opts out; absent/corrupt/unreadable settings keep updates ON.
 * Re-read for each automatic check so saving the toggle needs no restart. */
function automaticUpdatesEnabled() {
	if (remoteModeActive) {
		try {
			return readRemoteConfig(app.getPath("userData")).autoUpdate !== false;
		} catch {
			return true;
		}
	}
	try {
		const settings = JSON.parse(fs.readFileSync(path.join(DATA_DIR(), "settings.json"), "utf8"));
		return settings?.general?.autoUpdate !== false;
	} catch {
		return true;
	}
}

function checkForUpdates({ manual = false } = {}) {
	if (!autoUpdater && !useGithubReleaseCheck) return;
	if (!manual && !automaticUpdatesEnabled()) {
		log("auto-update: automatic check skipped (turned off in Settings)");
		return;
	}
	if (useGithubReleaseCheck) {
		checkGithubReleaseUpdate();
		return;
	}
	// Do not gate on display state: a stale spinner/error must never disable
	// future background checks. electron-updater owns its in-flight work.
	autoUpdater
		.checkForUpdates()
		.then((result) => {
			// A declined check (e.g. an unsupported package) establishes no
			// latest-version claim. Real results arrive through updater events.
			if (!result) reportUpdateStatus("idle");
		})
		.catch((err) => {
			log(`update check failed: ${err?.message ?? err}`);
			reportUpdateStatus("error");
		});
}

let downloadedUpdate = false;
let installing = null;
let backupRequestId = 0;
function backupBeforeUpdate(child) {
	return requestBackupOperation(child, { type: "lh:backup-before-update" }, "lh:backup-result");
}
function requestBackupOperation(child, message, responseType) {
	if (!child?.connected) return Promise.resolve(false);
	return new Promise(resolve => {
		const id = ++backupRequestId;
		const finish = ok => {
			clearTimeout(timer);
			child.removeListener("message", receive);
			child.removeListener("exit", failed);
			resolve(ok);
		};
		const failed = () => finish(false);
		const receive = msg => {
			// Give the optional copy a short grace period. Only the local backup gates installation.
			if (message.type === "lh:backup-before-update" && msg?.type === "lh:backup-local-ready" && msg.id === id) {
				clearTimeout(timer);
				timer = setTimeout(() => finish(true), 15000);
			}
			if (msg?.type === responseType && msg.id === id) finish(msg.ok === true);
		};
		let timer = setTimeout(failed, 10 * 60 * 1000);
		child.on("message", receive);
		child.once("exit", failed);
		try { child.send({ ...message, id }, err => { if (err) failed(); }); }
		catch { failed(); }
	});
}

async function installUpdateNow(restart = true) {
	if (!downloadedUpdate || !autoUpdater) return false;
	if (installing) return installing;
	installing = (async () => {
		if (!remoteModeActive && !(await backupBeforeUpdate(serverProcess))) {
			log("Update postponed because the profile backup failed.");
			dialog?.showErrorBox?.("Update postponed", "Could not back up this profile. Check free space and retry from Settings.");
			return false;
		}
		await shutdownServerGracefully();
		autoUpdater.autoRunAppAfterInstall = restart;
		autoUpdater.quitAndInstall(!restart, restart);
		return true;
	})();
	try { return await installing; }
	finally { installing = null; }
}

function isUnsignedMacAppBundle() {
	if (process.platform !== "darwin") return false;
	if (process.env.LH_UPDATE_FEED) return false;
	if (typeof process.execPath !== "string" || !process.execPath.includes(".app/Contents/MacOS/")) return false;
	if (typeof spawnSync !== "function") return false;
	try {
		const res = spawnSync("codesign", ["-dv", process.execPath], { encoding: "utf8", timeout: 3000 });
		if (res.error) return false;
		if (res.status !== 0) return true;
		const out = `${res.stdout || ""}\n${res.stderr || ""}`;
		return /Signature=adhoc/i.test(out) || !/^Authority=/m.test(out);
	} catch {
		return false;
	}
}

function isUnsignedUpdateBuild() {
	if (process.platform === "darwin") return isUnsignedMacAppBundle();
	// Windows & Linux builds currently ship unsigned (electron-builder.yml: signExecutable: false,
	// verifyUpdateCodeSignature: false). Unless explicitly flagged signed, never silently download
	// or auto-install unsigned binaries — keep update notifications active instead.
	if (process.platform === "win32" || process.platform === "linux") {
		return process.env.LH_SIGNED_UPDATE !== "1";
	}
	return false;
}

function isAllowedUpdateFeedUrl(rawUrl) {
	try {
		const parsed = new URL(String(rawUrl));
		if (parsed.protocol === "https:") return true;
		if (parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
			return true;
		}
		return false;
	} catch {
		return false;
	}
}

function setupAutoUpdater() {
	if (!app.isPackaged) {
		log("auto-update: dev build — updater disabled");
		reportUpdateStatus("disabled");
		return;
	}
	if (isUnsignedMacAppBundle()) {
		// Unsigned macOS builds ship as .dmg only (no Squirrel.Mac .zip / latest-mac.yml).
		// Check GitHub Releases directly so users get accurate update notifications instead of a 404.
		useGithubReleaseCheck = true;
		log("auto-update: unsigned macOS bundle — checking GitHub Releases for update notifications");
		return;
	}
	try {
		autoUpdater = require("electron-updater").autoUpdater;
	} catch (err) {
		log(`auto-update: electron-updater unavailable (${err?.message ?? err}) — updates disabled`);
		reportUpdateStatus("disabled");
		return;
	}
	const feed = process.env.LH_UPDATE_FEED;
	if (feed) {
		if (app.isPackaged && process.env.LH_ALLOW_TEST_UPDATE_FEED !== "1") {
			log("auto-update: ignoring LH_UPDATE_FEED in packaged production build");
		} else if (!isAllowedUpdateFeedUrl(feed)) {
			log(`auto-update: rejecting insecure LH_UPDATE_FEED (${feed})`);
		} else {
			autoUpdater.setFeedURL({ provider: "generic", url: feed });
			log(`auto-update: LH_UPDATE_FEED override → ${feed}`);
		}
	}
	const unsignedBuild = isUnsignedUpdateBuild();
	autoUpdater.autoDownload = !unsignedBuild;
	// Local installs go through our backup gate, including normal quit.
	autoUpdater.autoInstallOnAppQuit = remoteModeActive && !unsignedBuild;
	if (unsignedBuild) {
		log("auto-update: unsigned build — update notifications enabled, silent auto-download and auto-install disabled");
	}
	// Route every updater log line through the shell's own log (userData/
	// logs/main.log) — feed failures must be diagnosable after the fact.
	autoUpdater.logger = {
		info: (m) => log(`updater: ${m}`),
		warn: (m) => log(`updater warn: ${m}`),
		debug: (m) => {}, // too chatty for the persistent log
		error: (m) => log(`updater error: ${m}`),
	};
	autoUpdater.on("checking-for-update", () => reportUpdateStatus("checking"));
	autoUpdater.on("update-available", (info) =>
		reportUpdateStatus(autoUpdater.autoDownload ? "downloading" : "available", info?.version),
	);
	autoUpdater.on("update-not-available", () => reportUpdateStatus("up-to-date"));
	autoUpdater.on("update-downloaded", (info) => {
		downloadedUpdate = true;
		log(`update downloaded: ${info?.version} — banner shown`);
		reportUpdateStatus("downloaded", info?.version);
	});
	autoUpdater.on("error", (err) => {
		log(`updater error: ${err?.message ?? err}`);
		reportUpdateStatus("error");
	});
}

/** One result surface for manual checks. Preload buffers the navigation
 * request until React subscribes, including when all macOS windows closed. */
function checkForUpdatesFromMenu() {
	try {
		const win = BrowserWindow.getAllWindows()[0] ?? reopenWindow?.();
		if (win) {
			if (win.isMinimized()) win.restore();
			win.focus();
			const openSettings = () => {
				try { win.webContents.send("lh:open-settings", "general"); } catch { /* window closed */ }
			};
			if (win.webContents.isLoadingMainFrame()) win.webContents.once("did-finish-load", openSettings);
			else openSettings();
		}
	} catch {
		/* Navigation failure must not prevent the manual check. */
	}
	checkForUpdates({ manual: true });
}

function zoomStep(win, dir) {
	const current = win.webContents.getZoomFactor();
	const next =
		dir > 0
			? ZOOM_LADDER.find((f) => f > current + 0.001) ?? ZOOM_LADDER[ZOOM_LADDER.length - 1]
			: [...ZOOM_LADDER].reverse().find((f) => f < current - 0.001) ?? ZOOM_LADDER[0];
	applyZoom(win, next);
}

function applyZoom(win, factor) {
	factor = Math.min(2, Math.max(0.75, factor)); // ladder clamps; ⌘0 = 1
	win.webContents.setZoomFactor(factor);
	win.webContents.send("lh:zoom", factor);
}

/** macOS needs an application menu with the Edit roles — without one,
 *  Cmd+C/V/A do nothing in the renderer. Everything else stays minimal. */
function installMenu({ remoteMode = false, onChangeServerUrl } = {}) {
	const appSubmenu = [
		{ role: "about" },
		...(remoteMode
			? [
				{ label: "Change Server URL…", accelerator: "CommandOrControl+Alt+S", click: () => onChangeServerUrl?.() },
				{ label: "Check for Updates…", click: () => checkForUpdatesFromMenu() },
			]
			: [
				...(onChangeServerUrl ? [{ label: "Connect to Server…", accelerator: "CommandOrControl+Alt+S", click: () => onChangeServerUrl() }] : []),
				...(!process.env.LH_DEV_URL ? [{
					label: "Restart without Community plugins",
					click: () => {
						if (restartingSafely) return;
						const args = process.argv.slice(1).filter(arg => arg !== "--plugin-safe-mode");
						app.relaunch({ args: [...args, "--plugin-safe-mode"] });
						restartingSafely = true;
						app.quit();
					},
				}] : []),
				{ label: "Check for Updates…", click: () => checkForUpdatesFromMenu() },
			]),
		{ type: "separator" },
		{ role: "hide" },
		{ role: "hideOthers" },
		{ type: "separator" },
		{ role: "quit" },
	];
	const template = [
		{
			label: app.name,
			submenu: appSubmenu,
		},
		{ label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
		{
			label: "View",
			submenu: [
				{ role: "reload" },
				{ role: "toggleDevTools" },
				{ type: "separator" },
				// OWNED zoom (see applyZoom): the roles change zoomLevel
				// silently; these broadcast the factor and re-seat the
				// traffic lights. The renderer's --lh-zoom depends on
				// hearing every change.
				{
					label: "Actual Size",
					accelerator: "CommandOrControl+0",
					click: () => { const win = BrowserWindow.getAllWindows()[0]; if (win) applyZoom(win, 1); },
				},
				{
					label: "Zoom In",
					accelerator: "CommandOrControl+Plus",
					click: () => { const win = BrowserWindow.getAllWindows()[0]; if (win) zoomStep(win, +1); },
				},
				{
					label: "Zoom Out",
					accelerator: "CommandOrControl+-",
					click: () => { const win = BrowserWindow.getAllWindows()[0]; if (win) zoomStep(win, -1); },
				},
				{ type: "separator" },
				{ role: "togglefullscreen" },
			],
		},
		{ role: "windowMenu" },
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function main() {
	app.on("window-all-closed", () => {
		if (swappingWindow) return;
		chatgpt?.pause();
		subscriptions?.pause();
		// macOS convention: the app stays resident, reactivated from the Dock.
		if (process.platform !== "darwin") app.quit();
	});

	// The child must not outlive us — cover every quit path. Normal quits drain the
	// child via IPC so SQLite closes and `.profile.lock` is removed (Windows stale-lock
	// prevention); `killServer` remains only as a synchronous last resort.
	let quitAfterGracefulShutdown = false;
	let quitPendingAfterShutdown = false;
	app.on("before-quit", (event) => {
		if (quitAfterGracefulShutdown) return;
		if (!serverProcess || serverShutdownComplete) return;
		event.preventDefault();
		if (quitPendingAfterShutdown) return;
		quitPendingAfterShutdown = true;
		if (downloadedUpdate && !remoteModeActive && !restartingSafely) {
			void installUpdateNow(false).then(installed => {
				if (!installed) {
					quitAfterGracefulShutdown = true;
					void shutdownServerGracefully().finally(() => app.quit());
				}
			});
			return;
		}
		void shutdownServerGracefully()
			.catch(() => { /* last-resort exit below */ })
			.finally(() => {
				quitAfterGracefulShutdown = true;
				app.quit();
			});
	});
	process.on("exit", killServer);
	process.on("SIGHUP", killServer);

	await app.whenReady();

	const devUrl = process.env.LH_DEV_URL;
	const forceLocal = process.argv.includes("--local") || process.env.LH_LOCAL_MODE === "1";
	const initialConfig = !devUrl && !forceLocal ? resolveInitialRemoteConfig(app.getPath("userData")) : null;
	const isLocalMode = Boolean(devUrl || forceLocal || shouldUseLocalDataDir(initialConfig));
	remoteModeActive = !isLocalMode;

	if (!remoteModeActive) {
		// Read the same record/custom theme the server uses before constructing
		// any native window, including the external development shell.
		appearance = readAppearance(serverDataDir({
			devUrl: process.env.LH_DEV_URL, env: process.env,
			packagedDataDir: DATA_DIR(), repoRoot: path.join(__dirname, ".."),
		}));
		nativeTheme.themeSource = themeSourceFor(appearance.mode);

		// Dev mode: point at a running `next dev` server (LH_DEV_URL) — no
		// spawn, no packaging, full HMR. The rest of this shell still applies
		// (guards, menu, single instance).
		const url = devUrl ?? `http://127.0.0.1:${await freePort()}`;
		staticAllowedUrl = url;
		if (!devUrl) {
			desktopAPISecret = randomBytes(32).toString("hex");
			const ownedOrigin = new URL(url).origin;
			// All URLs, not only /api: remove the header again on external redirects.
			session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
				callback({ requestHeaders: desktopAPIHeaders(details, ownedOrigin, desktopAPISecret, [...trustedAppWindows]) });
			});
			chatgpt = createChatGPT({
				store: fileStore(path.join(app.getPath("userData"), "chatgpt-credentials.json")),
				openExternal: (target) => shell.openExternal(target),
				onChange: (value) => {
					chatgptChild?.send(value);
					for (const win of BrowserWindow.getAllWindows()) win.webContents.send("lh:chatgpt:changed");
				},
			});
			subscriptions = createSubscriptions({
				directory: app.getPath("userData"),
				loadSDK: () => loadSubscriptionSDK(path.dirname(serverEntry())),
				openExternal: (target) => shell.openExternal(target),
				onChange: (snapshot) => {
					subscriptionChild?.send(snapshot);
					for (const win of BrowserWindow.getAllWindows()) win.webContents.send("lh:subscriptions:changed");
				},
			});
			await subscriptions.ready;
			log(`starting server: ${serverEntry()}`);
			log(`data dir: ${DATA_DIR()}${fs.existsSync(AUTH_FILE()) ? " · auth.json: present" : " · auth.json: ABSENT (no BYOK keys yet)"}`);
			await startServer(new URL(url).port);
			await waitUntilUp(url);
			log(`server up: ${url}`);
		} else {
			log(`dev mode: ${devUrl} — waiting for server`);
			const { waitForDevServer } = require("./dev-server-readiness.cjs");
			const startup = new AbortController();
			const cancelStartup = () => startup.abort(new Error("Development startup cancelled by application quit"));
			app.once("before-quit", cancelStartup);
			try {
				await waitForDevServer(devUrl, { signal: startup.signal });
				if (startup.signal.aborted) return;
				log(`dev server ready: ${devUrl}`);
			} catch (error) {
				if (!startup.signal.aborted) {
					log(`dev server startup failed: ${error?.message ?? error}`);
					app.exit(1);
				}
				return;
			} finally {
				app.removeListener("before-quit", cancelStartup);
			}
		}

		// Renderer controls contain no token/URL/code operation. The separate server
		// child is the only recipient of credential leases over inherited IPC.
		ipcMain.handle("lh:chatgpt:control", async (event, command) => {
			if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(url), BrowserWindow)) return { error: "Untrusted desktop request." };
			if (command?.op === "start-headless" || command?.op === "complete-headless") return { error: "Headless ChatGPT sign-in is unavailable in desktop mode." };
			if (!chatgpt || !serverProcess?.connected) return { available: false, pending: false, activeId: null, accounts: [], error: "ChatGPT sign-in requires the desktop app's private server connection. Browser-only and externally launched development servers keep API-key connections." };
			return chatGPTControl(command, chatgpt);
		});

		ipcMain.handle("lh:subscriptions:control", async (event, command) => {
			if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(url), BrowserWindow)) throw new Error("Untrusted desktop request.");
			if (!subscriptions || !serverProcess?.connected) {
				if (command?.op === "status") return [];
				throw new Error("Subscription sign-in requires the desktop app's private server connection.");
			}
			return subscriptionControl(command, subscriptions);
		});

		// The dev shell has no browser tabs. Only a one-use action on its own
		// Next server may be resolved here; never accept an arbitrary external URL.
		ipcMain.handle("lh:subscriptions:web-browser", async (event, action) => {
			if (!devUrl || !trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(url), BrowserWindow)) throw new Error("Untrusted development request.");
			await openWebSubscriptionBrowser(action, getAllowedOrigin(url), { openExternal: (target) => shell.openExternal(target) });
		});

		ipcMain.handle("lh:backup:folder", async (event, action) => {
			const origin = getAllowedOrigin(url);
			const child = serverProcess;
			if (!child?.connected || !trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) ||
				!trustedSender(event, origin, BrowserWindow) || !["choose", "disable"].includes(action)) return false;
			const folder = action === "choose" ? await pickAttachmentPath(event, "folder", {
				BrowserWindow, dialog, trustedAppWindows, origin,
			}) : null;
			if (action === "choose" && !folder) return true;
			return requestBackupOperation(child, { type: "lh:backup-folder", folder }, "lh:folder-result");
		});

		ipcMain.handle("lh:attachment:pick", (event, mode) => pickAttachmentPath(event, mode, {
			BrowserWindow, dialog, trustedAppWindows, origin: getAllowedOrigin(url),
		}));

		installMenu({
			remoteMode: false,
			...(!devUrl ? {
				onChangeServerUrl: () => {
					lastRemoteError = null;
					if (currentSetupWindow && !currentSetupWindow.isDestroyed?.()) {
						currentSetupWindow.focus?.();
						return;
					}
					currentSetupWindow = createSetupWindow("setup.html");
				},
			} : {}),
		});

		if (!devUrl) {
			ipcMain.handle("lh:local:switch-to-server", (event) => {
				const win = BrowserWindow.fromWebContents(event.sender);
				if (!trustedAppWindows.has(win) || !trustedSender(event, getAllowedOrigin(url), BrowserWindow)) {
					throw new Error("Untrusted desktop request.");
				}
				lastRemoteError = null;
				if (currentSetupWindow && !currentSetupWindow.isDestroyed?.()) {
					currentSetupWindow.focus?.();
					return { ok: true };
				}
				currentSetupWindow = createSetupWindow("setup.html");
				return { ok: true };
			});
		}

		// Auto-update (Wave C): wire the updater before the window so the
		// banner channel is live from first paint; the first check and the 24h
		// interval fire after it below. setupAutoUpdater's contract: failures
		// are log lines — this can never block boot.
		setupAutoUpdater();
		ipcMain.on("lh:update-install", async (event) => {
			if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(url), BrowserWindow)) {
				log("auto-update: ignored install request from an untrusted sender");
				return;
			}
			await installUpdateNow();
		});
		ipcMain.handle("lh:update:get", (event) => {
			if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(url), BrowserWindow)) throw new Error("Untrusted desktop request.");
			return updateState;
		});
		ipcMain.handle("lh:update:check", (event) => {
			if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(url), BrowserWindow)) throw new Error("Untrusted desktop request.");
			checkForUpdates({ manual: true });
		});

		reopenWindow = () => { chatgpt?.resume(); subscriptions?.resume(); return createWindow(url); };
	} else {
		appearance = normalizeAppearance(null);
		nativeTheme.themeSource = themeSourceFor(appearance.mode);
		activeRemoteConfig = initialConfig ?? { mode: "unset", serverUrl: null, allowInsecureLanMic: false };
		activeRemoteOrigin = allowedOriginForConfig(activeRemoteConfig);
		lastRemoteError = null;

		installRemoteWebRequestHandlers();
		installMenu({
			remoteMode: true,
			onChangeServerUrl: () => {
				lastRemoteError = null;
				openSetupWindow("setup.html");
			},
		});

		setupAutoUpdater();
		ipcMain.on("lh:update-install", async (event) => {
			if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) {
				log("auto-update: ignored install request from an untrusted sender");
				return;
			}
			await installUpdateNow();
		});
		ipcMain.handle("lh:update:get", (event) => {
			if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) throw new Error("Untrusted desktop request.");
			return updateState;
		});
		ipcMain.handle("lh:update:check", (event) => {
			if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) throw new Error("Untrusted desktop request.");
			checkForUpdates({ manual: true });
		});

		ipcMain.handle("lh:remote:get-auto-update", (event) => {
			const win = BrowserWindow.fromWebContents(event.sender);
			if (!trustedAppWindows.has(win) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) {
				throw new Error("Untrusted remote request.");
			}
			return readRemoteConfig(app.getPath("userData")).autoUpdate !== false;
		});

		ipcMain.handle("lh:remote:set-auto-update", (event, enabled) => {
			const win = BrowserWindow.fromWebContents(event.sender);
			if (!trustedAppWindows.has(win) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) {
				throw new Error("Untrusted remote request.");
			}
			const nextVal = Boolean(enabled);
			const current = readRemoteConfig(app.getPath("userData"));
			if (current.mode === "remote" && current.serverUrl) {
				activeRemoteConfig = writeRemoteConfig(app.getPath("userData"), {
					mode: "remote",
					serverUrl: current.serverUrl,
					allowInsecureLanMic: Boolean(current.allowInsecureLanMic),
					autoUpdate: nextVal,
				});
			}
			return nextVal;
		});

		ipcMain.handle("lh:remote:change-server", (event) => {
			const win = BrowserWindow.fromWebContents(event.sender);
			if (!trustedAppWindows.has(win) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) {
				throw new Error("Untrusted remote request.");
			}
			lastRemoteError = null;
			openSetupWindow("setup.html");
			return { ok: true };
		});

		ipcMain.handle("lh:remote:inspect-local", (event) => {
			const win = BrowserWindow.fromWebContents(event.sender);
			if (!trustedAppWindows.has(win) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) {
				throw new Error("Untrusted remote request.");
			}
			return inspectLocalDataDir(DATA_DIR());
		});

		ipcMain.handle("lh:remote:migrate-local", async (event, opts) => {
			const win = BrowserWindow.fromWebContents(event.sender);
			if (!trustedAppWindows.has(win) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) {
				throw new Error("Untrusted remote request.");
			}
			const targetOrigin = activeRemoteOrigin;
			if (!targetOrigin) {
				return { ok: false, error: "Not connected to a remote server." };
			}
			const dryRun = Boolean(opts?.dryRun);
			if (!dryRun) {
				let preview;
				try {
					preview = inspectLocalDataDir(DATA_DIR());
				} catch (err) {
					return {
						ok: false,
						error: err instanceof Error ? err.message : String(err),
					};
				}
				const counts = preview?.counts ?? {};
				const summary = [
					`Target server: ${targetOrigin}`,
					`Local chats: ${counts.chats ?? 0}, attachments: ${counts.attachments ?? 0}, flashcards: ${counts.flashcards ?? 0}`,
					"",
					"Your local data will be uploaded and merged into the remote server. Secrets (API keys and credentials) are never uploaded.",
				].join("\n");
				const confirm = await dialog.showMessageBox(win, {
					type: "warning",
					buttons: ["Cancel", "Migrate Local Data"],
					defaultId: 0,
					cancelId: 0,
					noLink: true,
					title: "Confirm Local Data Migration",
					message: `Upload local study data to ${targetOrigin}?`,
					detail: summary,
				});
				if (confirm?.response !== 1) {
					return { ok: false, cancelled: true, error: "Migration cancelled by user." };
				}
				// Re-validate the trusted window/sender AND immutable target origin after
				// the dialog: a remote-server switch while the modal is open must abort.
				if (
					!win ||
					win.isDestroyed?.() ||
					!trustedAppWindows.has(win) ||
					!trustedSender(event, getAllowedOrigin(), BrowserWindow) ||
					activeRemoteOrigin !== targetOrigin
				) {
					return {
						ok: false,
						cancelled: true,
						error: "Migration target or window changed while the confirmation dialog was open.",
					};
				}
			}
			const fetchImpl = typeof electronNet?.fetch === "function"
				? (...args) => electronNet.fetch(...args)
				: globalThis.fetch;
			return migrateLocalDataToServer({
				dataDir: DATA_DIR(),
				userDataDir: app.getPath("userData"),
				serverOrigin: targetOrigin,
				dryRun,
				fetchImpl,
				probeRedirectImpl: () => probeWithElectronSession(targetOrigin, { probePath: "/api/auth/session" }),
			});
		});

		reopenWindow = () => (activeRemoteOrigin ? openRemoteWindow(activeRemoteOrigin) : openSetupWindow("setup.html"));
	}

	// Shared setup-window & read-only app-version IPC (setup IPC strictly gated
	// to local setup.html / remote-reconnect.html via isTrustedSetupSender).
	ipcMain.handle("lh:app:version", (event) => {
		const win = BrowserWindow.fromWebContents(event.sender);
		if (!trustedAppWindows.has(win) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) {
			throw new Error("Untrusted desktop request.");
		}
		return getAppVersion();
	});

	if (!devUrl) {
		ipcMain.handle("lh:setup:get-state", (event) => {
			if (!isTrustedSetupSender(event)) throw new Error("Untrusted setup request.");
			return {
				serverUrl: activeRemoteConfig.serverUrl ?? "",
				allowInsecureLanMic: Boolean(activeRemoteConfig.allowInsecureLanMic),
				currentMode: remoteModeActive ? (activeRemoteOrigin ? "remote" : "unset") : "local",
				canCancel: Boolean(activeRemoteOrigin || !remoteModeActive),
				lastError: lastRemoteError,
			};
		});

		ipcMain.handle("lh:setup:open-docs", (event) => {
			if (!isTrustedSetupSender(event)) throw new Error("Untrusted setup request.");
			openExternalLink(SERVER_SETUP_DOCS_URL);
			return { ok: true };
		});

		ipcMain.handle("lh:setup:use-local", (event) => {
			if (!isTrustedSetupSender(event)) throw new Error("Untrusted setup request.");
			writeRemoteConfig(app.getPath("userData"), { mode: "local", serverUrl: null, allowInsecureLanMic: false });
			if (!remoteModeActive) {
				if (currentSetupWindow) closeWindowSafely(currentSetupWindow);
				currentSetupWindow = null;
				return { ok: true, mode: "local" };
			}
			if (typeof app.relaunch === "function" && typeof app.exit === "function") {
				app.relaunch();
				app.exit(0);
			}
			return { ok: true, mode: "local", relaunching: true };
		});

		ipcMain.handle("lh:setup:save", async (event, rawUrl, opts) => {
			if (!isTrustedSetupSender(event)) throw new Error("Untrusted setup request.");
			const validated = validateServerUrl(rawUrl);
			if (!validated.ok) return { ok: false, error: validated.error };
			const wantLanMic =
				opts?.allowInsecureLanMic === true && isPrivateLanOrTailscaleHttpOrigin(validated.origin);

			let probe = await probeWithElectronSession(validated.origin);
			if (!probe.ok && probe.needsCloudflareAuth) {
				const cfRes = await openCloudflareAccessWindow(validated.origin, probe.authUrl);
				if (!cfRes.ok) return { ok: false, error: cfRes.error || "Cloudflare Access sign-in was cancelled." };
				probe = await probeWithElectronSession(validated.origin);
			}
			if (!probe.ok) return { ok: false, error: probe.error };

			const saved = writeRemoteConfig(app.getPath("userData"), {
				mode: "remote",
				serverUrl: validated.origin,
				allowInsecureLanMic: wantLanMic,
			});
			const needsRelaunch =
				!remoteModeActive ||
				wantLanMic !== appliedInsecureLanMic ||
				(wantLanMic && validated.origin !== appliedInsecureLanOrigin);

			if (needsRelaunch && typeof app.relaunch === "function" && typeof app.exit === "function") {
				await shutdownServerGracefully();
				app.relaunch();
				app.exit(0);
				return { ok: true, serverUrl: validated.origin, relaunching: true };
			}

			activeRemoteConfig = saved;
			activeRemoteOrigin = allowedOriginForConfig(saved);
			lastRemoteError = null;
			openRemoteWindow(activeRemoteOrigin);
			return { ok: true, serverUrl: activeRemoteOrigin };
		});

		ipcMain.handle("lh:setup:reconnect", async (event) => {
			if (!isTrustedSetupSender(event)) throw new Error("Untrusted setup request.");
			if (!activeRemoteOrigin) return { ok: false, error: "No server URL configured." };
			let probe = await probeWithElectronSession(activeRemoteOrigin);
			if (!probe.ok && probe.needsCloudflareAuth) {
				const cfRes = await openCloudflareAccessWindow(activeRemoteOrigin, probe.authUrl);
				if (!cfRes.ok) {
					lastRemoteError = cfRes.error || "Cloudflare Access sign-in was cancelled.";
					return { ok: false, error: lastRemoteError };
				}
				probe = await probeWithElectronSession(activeRemoteOrigin);
			}
			if (!probe.ok) {
				lastRemoteError = probe.error;
				return { ok: false, error: probe.error };
			}
			if (!isTrustedSetupSender(event) || event.sender !== currentSetupWindow?.webContents) {
				return { ok: false, error: "Reconnect window closed." };
			}
			lastRemoteError = null;
			const tab = reconnectTab;
			if (tab && !tab.isDestroyed()) {
				reconnectTab = null;
				currentRemoteWindow = tab;
				trustedAppWindows.add(tab);
				closeWindowSafely(currentSetupWindow);
				installPermissionHandlers(activeRemoteOrigin);
				void tab.loadURL(activeRemoteOrigin);
				tab.show();
			} else {
				openRemoteWindow(activeRemoteOrigin);
			}
			return { ok: true, serverUrl: activeRemoteOrigin };
		});

		ipcMain.handle("lh:setup:open", (event) => {
			if (!isTrustedSetupSender(event)) throw new Error("Untrusted setup request.");
			lastRemoteError = null;
			openSetupWindow("setup.html");
			return { ok: true };
		});

		ipcMain.handle("lh:setup:cancel", (event) => {
			if (!isTrustedSetupSender(event)) throw new Error("Untrusted setup request.");
			if (!remoteModeActive) {
				if (currentSetupWindow) closeWindowSafely(currentSetupWindow);
				currentSetupWindow = null;
				return { ok: true };
			}
			if (!activeRemoteOrigin) return { ok: false };
			lastRemoteError = null;
			openRemoteWindow(activeRemoteOrigin);
			return { ok: true };
		});
	}

	// Sidebar-at-narrow-window (owner, 2026-09-17): the renderer auto-closes
	// the sidebar below SIDEBAR_AUTOCLOSE (928px); opening it again at that
	// width asks the window to widen instead — the layout never has to
	// accommodate a narrow window + open sidebar. Top-left stays fixed, the
	// window grows right. No-op when already wide.
	// The renderer's first paint can race did-finish-load — it asks for
	// the current factor itself (mirrors "lh:zoom" pushes).
	registerUIPreferences({ ipcMain, BrowserWindow, trustedAppWindows, origin: () => getAllowedOrigin(), profile: app.getPath("userData") });
	ipcMain.handle("lh:zoom:get", (event) => {
		const win = BrowserWindow.fromWebContents(event.sender);
		if (!trustedAppWindows.has(win) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) return 1;
		return win?.webContents.getZoomFactor() ?? 1;
	});
	ipcMain.on("lh:expand-window", (event, minimumCssWidth) => expandAppWindow(event, minimumCssWidth, {
		BrowserWindow, screen, trustedAppWindows, origin: () => getAllowedOrigin(), sidebarThreshold: SIDEBAR_AUTOCLOSE,
	}));
	// The renderer reports every appearance write (and the record on load):
	// the chrome follows without a restart.
	ipcMain.on("lh:appearance", (event, next) => {
		if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, getAllowedOrigin(), BrowserWindow)) return;
		appearance = normalizeAppearance(next);
		nativeTheme.themeSource = themeSourceFor(appearance.mode);
		for (const win of BrowserWindow.getAllWindows()) applyChrome(win);
	});

	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) reopenWindow();
	});

	if (!remoteModeActive) {
		createWindow(staticAllowedUrl, {
			beforeLoad: (firstWindow) => {
				const fromFirstWindow = (event) => !firstWindow.isDestroyed() && event.sender === firstWindow.webContents &&
					trustedSender(event, getAllowedOrigin(staticAllowedUrl), BrowserWindow);
				let messages;
				if (app.isPackaged && !devUrl) {
					const { dismissalStore, startMessages } = require("./startup-messages.cjs");
					messages = startMessages(firstWindow, dismissalStore(app.getPath("userData")));
				}
				ipcMain.handle("lh:startup-message:take", (event) => (messages && fromFirstWindow(event) ? messages.take() : null));
				ipcMain.handle("lh:startup-message:dismiss", (event, id) => !!messages && fromFirstWindow(event) && messages.dismiss(id));
			},
		});
		log(`window open: ${staticAllowedUrl}`);
		// Startup + 24h checks stay main-owned and read the current preference.
		// No renderer subscription is required; late loads retrieve the snapshot.
		if (autoUpdater) {
			checkForUpdates();
			setInterval(() => checkForUpdates(), UPDATE_CHECK_INTERVAL_MS);
		}
	} else if (activeRemoteOrigin) {
		openRemoteWindow(activeRemoteOrigin);
		log(`remote window open: ${activeRemoteOrigin}`);
		if (autoUpdater) {
			checkForUpdates();
			setInterval(() => checkForUpdates(), UPDATE_CHECK_INTERVAL_MS);
		}
	} else {
		openSetupWindow("setup.html");
		log("remote setup window open");
		if (autoUpdater) {
			checkForUpdates();
			setInterval(() => checkForUpdates(), UPDATE_CHECK_INTERVAL_MS);
		}
	}
}
