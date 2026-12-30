import type { PracticeComparisonOption, PracticeReportView } from "@/src/core";
import { stashOpeningPrompt } from "./opening-prompt";

type Version = { revision: string; compareId?: string };

async function request(url: string, method = "GET", data?: object) {
	const response = await fetch(url, {
		method, cache: "no-store",
		...(data && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
	});
	if (!response.ok) {
		const detail = await response.json().catch(() => null);
		throw new Error(detail?.error || (response.status === 409
			? "This session changed. Reload the report before continuing. Your draft will be kept."
			: "Could not complete the request. Please try again."));
	}
	return response;
}

export function practiceReportClient(chatId: string) {
	const base = "/api/chats/" + encodeURIComponent(chatId) + "/practice/";
	const report = base + "report";
	const launches = new Map<string, Promise<{ id: string; openingPrompt?: string }>>();
	return {
		async followUp(version: Version, key: string, mode: "retry" | "practice", stash = stashOpeningPrompt) {
			const body = { ...version, key, mode };
			const token = JSON.stringify(body);
			let launch = launches.get(token);
			if (!launch) {
				launch = request(base + "follow-up", "POST", body).then(res => res.json()).catch(error => {
					launches.delete(token);
					throw error;
				});
				launches.set(token, launch);
			}
			const { id, openingPrompt } = await launch;
			if (mode === "practice" && (!openingPrompt || !stash(id, openingPrompt))) {
				throw new Error("Could not open the session. Try again to use the same session.");
			}
			return "/chat/" + encodeURIComponent(id);
		},
		async exportReport(version: Version, includeNote: boolean) {
			const response = await request(report + ".pdf", "POST", { ...version, includeNote, format: "pdf" });
			const blob = await response.blob();
			if (response.headers.get("X-LH-PDF-Fallback") === "html" || blob.type.startsWith("text/html")) {
				return blob.slice(0, blob.size, "text/html");
			}
			if (!blob.type.startsWith("application/pdf")) throw new Error("Unexpected export format.");
			return blob;
		},
		async load(compareId?: string, draftBase?: string): Promise<PracticeReportView> {
			const view: PracticeReportView = await (await request(report + (compareId ? "?compareId=" + encodeURIComponent(compareId) : ""))).json();
			if (draftBase !== undefined && view.review.note !== draftBase) {
				throw new Error("Your saved note changed in another tab. Reload to review it alongside your draft.");
			}
			return view;
		},
		async choices(): Promise<PracticeComparisonOption[]> {
			return (await (await request(report + "?choices=1")).json()).choices;
		},
		async save(version: Version, changes: Partial<PracticeReportView["review"]>): Promise<PracticeReportView> {
			return (await request(report, "PATCH", { ...version, ...changes })).json();
		},
	};
}
