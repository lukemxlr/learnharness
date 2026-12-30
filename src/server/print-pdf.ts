import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { resolveChromeExecutablePath } from "../agent/subagents/headless.ts";

let cachedKatexCss: string | null | undefined;

/**
 * Load KaTeX CSS with `.woff2` fonts embedded as self-contained data URIs so
 * both Chromium PDF export and Safari Print → Save as PDF render formulas offline.
 */
export function loadInlineKatexCss(): string | undefined {
	if (cachedKatexCss !== undefined) return cachedKatexCss ?? undefined;
	try {
		const katexDist = path.join(/* turbopackIgnore: true */ PATHS.root, "node_modules", "katex", "dist");
		const cssPath = path.join(/* turbopackIgnore: true */ katexDist, "katex.min.css");
		if (!fs.existsSync(/* turbopackIgnore: true */ cssPath)) {
			cachedKatexCss = null;
			return undefined;
		}
		const rawCss = fs.readFileSync(/* turbopackIgnore: true */ cssPath, "utf8");
		// Inline only modern woff2 fonts (supported by Chrome & Safari/WebKit) and strip legacy woff/ttf URLs
		const inlined = rawCss.replace(
			/src:\s*url\(fonts\/([^)]+?\.woff2)\)\s*format\("woff2"\)[^;}]*/g,
			(_match, filename: string) => {
				const fontPath = path.join(/* turbopackIgnore: true */ katexDist, "fonts", filename);
				try {
					const b64 = fs.readFileSync(/* turbopackIgnore: true */ fontPath).toString("base64");
					return `src:url(data:font/woff2;base64,${b64}) format("woff2")`;
				} catch {
					return "";
				}
			},
		);
		cachedKatexCss = inlined;
		return inlined;
	} catch {
		cachedKatexCss = null;
		return undefined;
	}
}

export async function renderHtmlToPdfBuffer(html: string): Promise<Buffer | null> {
	const executablePath = resolveChromeExecutablePath();
	if (!executablePath) return null;

	const puppeteer = (await import("puppeteer-core")).default;
	const browser = await puppeteer.launch({
		headless: true,
		executablePath,
		args: ["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"],
	});
	try {
		const page = await browser.newPage();
		await page.setRequestInterception(true);
		page.on("request", (request) => {
			void (request.url().startsWith("data:") ? request.continue() : request.abort());
		});
		await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
		const bytes = await page.pdf({
			format: "A4",
			printBackground: true,
			margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
		});
		return Buffer.from(bytes);
	} finally {
		await browser.close().catch(() => {});
	}
}
