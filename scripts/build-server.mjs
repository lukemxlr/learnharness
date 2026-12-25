/**
 * build-server.mjs — curate the Electron shell's server payload.
 *
 * `next build` (output: "standalone") produces .next/standalone/ with
 * server.js + the traced node_modules subset, but leaves two pieces
 * outside that the docs require us to copy: public/ and .next/static/.
 * This script finishes the job and sanity-checks the result — including
 * the exclusion that keeps the repo's real data/ OUT of the bundle
 * (see next.config.ts outputFileTracingExcludes). It also removes exact
 * build-only paths the tracer sweeps in: plugin authoring projects,
 * old installers and the development Electron runtime. Broad trace exclusions break externals.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { validateCorePackages } from "./build-core-plugins.mjs";
import { buildPluginAuthoring } from "./build-plugin-authoring.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const STANDALONE = path.join(ROOT, ".next", "standalone");

const copyTree = (from, to) => {
	fs.cpSync(from, to, { recursive: true });
};

const exists = (p) => fs.existsSync(p);

if (!exists(path.join(STANDALONE, "server.js"))) {
	console.error("[build-server] .next/standalone/server.js missing — run `next build` first (output: 'standalone').");
	process.exit(1);
}

// 0) Reverse-proxy header boundary: Next.js builds request.url / request.nextUrl
// from X-Forwarded-Proto/Host before proxy.ts or route handlers execute. Strip
// untrusted forwarded headers at the raw HTTP server layer unless LH_TRUST_PROXY=1.
const PROXY_GUARD_SENTINEL = "/* lh-proxy-header-guard */";
const PROXY_GUARD_WRAPPER = `${PROXY_GUARD_SENTINEL}
import http from "node:http";

// Profile shutdown owns signals until admitted work has drained and SQLite is closed.
process.env.NEXT_MANUAL_SIG_HANDLE = "true";

if (process.env.LH_TRUST_PROXY !== "1") {
	const origEmit = http.Server.prototype.emit;
	http.Server.prototype.emit = function (event, req, ...rest) {
		if (event === "request" && req && req.headers) {
			delete req.headers["x-forwarded-proto"];
			delete req.headers["x-forwarded-host"];
			delete req.headers["x-forwarded-port"];
			delete req.headers["forwarded"];
		}
		return origEmit.call(this, event, req, ...rest);
	};
}

await import("./next-server.js");
`;
const standaloneServerPath = path.join(STANDALONE, "server.js");
const standaloneNextServerPath = path.join(STANDALONE, "next-server.js");
const currentServerSource = fs.readFileSync(standaloneServerPath, "utf8");
if (!currentServerSource.includes(PROXY_GUARD_SENTINEL)) {
	fs.writeFileSync(standaloneNextServerPath, currentServerSource, "utf8");
} else if (!exists(standaloneNextServerPath)) {
	console.error("[build-server] .next/standalone/next-server.js missing behind proxy guard wrapper — re-run `next build`.");
	process.exit(1);
}
fs.writeFileSync(standaloneServerPath, PROXY_GUARD_WRAPPER, "utf8");

// 1) Static assets: public/ → standalone/public, .next/static → standalone/.next/static
const staticFrom = path.join(ROOT, ".next", "static");
const staticTo = path.join(STANDALONE, ".next", "static");
if (!exists(staticFrom)) {
	console.error("[build-server] .next/static missing — the build looks incomplete.");
	process.exit(1);
}
copyTree(staticFrom, staticTo);
if (exists(path.join(ROOT, "public"))) {
	copyTree(path.join(ROOT, "public"), path.join(STANDALONE, "public"));
}

// 2) Safety: the repo's real data/ must NEVER ride along in the bundle.
const leakedData = path.join(STANDALONE, "data");
if (exists(leakedData)) {
	console.error("[build-server] REFUSING: standalone contains a data/ directory — repo session data would ship in the app.");
	console.error("             Check outputFileTracingExcludes in next.config.ts.");
	process.exit(1);
}

// 2b) Safety: the repo's dev SECRETS must never ride along either — the
// same trace sweep that catches data/ shipped the repo-root auth.json
// (the DEV BYOK key store, 0600) byte-identical into the DMG (caught in
// the 2026-10-08 payload audit; excluded in next.config.ts — this guard
// makes a regression loud instead of silent).
const subscriptionSecrets = fs.readdirSync(STANDALONE).filter((name) => /^(chatgpt|github-copilot|xai)-credentials\.json|^user-auth\.json/.test(name));
for (const secret of ["auth.json", "user-auth.json", ...subscriptionSecrets, ".env", ".env.local"]) {
	if (exists(path.join(STANDALONE, secret))) {
		console.error(`[build-server] REFUSING: standalone contains ${secret} — dev secrets would ship in the app.`);
		console.error("             Check outputFileTracingExcludes in next.config.ts.");
		process.exit(1);
	}
}

const leakedProfileArtifacts = fs
	.readdirSync(STANDALONE)
	.filter((name) => /^(?:learnharness\.db(?:-(?:wal|shm|journal)|\.migrating.*)?|\.profile\.lock|\.migrating.*|\.restore-(?:rollback|stage)-.*|\.restore-committed|\.replace-journal\.json)$/i.test(name));
for (const artifact of leakedProfileArtifacts) {
	console.error(`[build-server] REFUSING: standalone contains ${artifact} — profile database or lock files would ship in the app.`);
	console.error("             Check outputFileTracingExcludes in next.config.ts.");
	process.exit(1);
}

// Turbopack relocates Shiki out of @streamdown/code's nested dependency tree.
// Restore the scoped packages beside the relocated copy for native ESM resolution.
const tracedExternals = path.join(STANDALONE, ".next", "node_modules");
const shikiScope = path.join(ROOT, "node_modules", "@streamdown", "code", "node_modules", "@shikijs");
if (exists(tracedExternals) && exists(shikiScope)) {
	for (const external of fs.readdirSync(tracedExternals)) {
		if (!/^shiki-[a-f0-9]+$/.test(external)) continue;
		copyTree(shikiScope, path.join(tracedExternals, external, "node_modules", "@shikijs"));
	}
}

// Assemble plugin assets only after refusing unsafe traced data/credentials.
// Runtime native plugin loader is deliberately outside Next's module graph.
// Copy it explicitly: external plugin entries must be loaded by native Node,
// not interpreted as build-time imports by webpack/Turbopack.
copyTree(path.join(ROOT, "scripts", "plugin-loader.cjs"), path.join(STANDALONE, "scripts", "plugin-loader.cjs"));
try {
	const core = path.join(ROOT, "core-plugins"), packagedCore = path.join(STANDALONE, "core-plugins");
	validateCorePackages(ROOT, core);
	fs.rmSync(packagedCore, { recursive: true, force: true });
	copyTree(core, packagedCore);
	validateCorePackages(ROOT, packagedCore);
} catch (error) {
	console.error("[build-server] REFUSING: Core plugin payload is missing or unsafe. Run npm run plugins:build-core.", error);
	process.exit(1);
}

// Reassemble from current source, never reuse a potentially stale dev download.
// Ship the complete portable skill plus its static ZIP; no application toolchain.
buildPluginAuthoring({ root: ROOT, standalone: true });

// 2c) Payload curation (2026-10-11): the trace sweep can copy repo-root
// plugins/ (authoring sources/tests), dist/ (previous installers), and the development Electron
// runtime (the demo helper's dev-only require). Neither belongs in the
// server: packaged helpers use process.execPath, the app's own binary.
// Remove ONLY these standalone-root paths AFTER tracing — excluding a
// generic dist/** earlier broke pi-ai / pi-agent-core's runtime dist/.
// Never touch ROOT/dist or ROOT/node_modules/electron (the running app
// and the build runtime); native canvas/resvg packages stay untouched.
for (const extra of ["plugins", "dist", path.join("node_modules", "electron")]) {
	const target = path.join(STANDALONE, extra);
	if (exists(target)) {
		fs.rmSync(target, { recursive: true, force: true });
		console.log(`[build-server] removed build-only payload: ${extra}`);
	}
}

// 3) Sanity: runtime-read assets must be present, including prompts and
//    PDF.js's WASM image resources, which are loaded on demand.
for (const asset of [
	path.join("scripts", "plugin-loader.cjs"),
	path.join("public", "plugin-loader.js"),
	path.join("src", "agent", "system-prompt.md"),
	path.join("src", "agent", "prompts", "teacher", "20-teaching.md"),
	path.join("src", "agent", "prompts", "side-chat", "00-base.md"),
	path.join("src", "agent", "prompts", "side-chat", "90-style.md"),
	...["jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm"].map((file) => path.join("node_modules", "pdfjs-dist", "wasm", file)),
]) {
	if (!exists(path.join(STANDALONE, asset))) {
		console.error(`[build-server] runtime asset missing from the trace: ${asset}`);
		process.exit(1);
	}
}

// 4) Emit explicit storage capability metadata so scripts/update-server.sh can
//    distinguish SQLite-capable builds (even pre-0.9.0 dev builds) from legacy JSON releases.
const bundleMetaPath = path.join(STANDALONE, "lh-bundle-meta.json");
fs.writeFileSync(
	bundleMetaPath,
	`${JSON.stringify({ storageEngine: "sqlite", dbSchemaVersion: 1 }, null, "\t")}\n`,
	"utf8",
);

console.log("[build-server] server payload ready:", STANDALONE);
