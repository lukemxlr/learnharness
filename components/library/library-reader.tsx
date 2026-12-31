"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { LibraryEntry, SessionLibraryAccess } from "@/src/core";
import { collectSourceExcerptsFromMessages, isLibrarySourceAllowed, sourceAvailabilityStatus } from "@/src/core";
import { DocumentReaderPanel } from "@/components/document-reader-panel";
import { useSourceMeta } from "@/components/source-references";

interface ChatSummaryLike {
	id: string;
	title: string;
	settings?: { libraryAccess?: SessionLibraryAccess };
}

interface ChatDetailLike {
	id: string;
	title: string;
	messages: unknown[];
	settings?: { libraryAccess?: SessionLibraryAccess };
}

function ancestorIdsFor(entry: LibraryEntry, entries: readonly LibraryEntry[]): string[] {
	const byId = new Map(entries.map((item) => [item.id, item]));
	const ids: string[] = [];
	const seen = new Set<string>();
	let current: LibraryEntry | undefined = byId.get(entry.id) ?? entry;
	while (current && !seen.has(current.id) && ids.length < 64) {
		seen.add(current.id);
		ids.push(current.id);
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}
	return ids;
}

function sessionStatusText(status: string | undefined): string {
	switch (status) {
		case "read": return "Read by the tutor in this session.";
		case "unread": return "Not yet read by the tutor in this session.";
		case "revoked": return "Tutor access revoked — this file is not shared with this session.";
		case "unreadable": return "Unreadable — the file is missing or cannot be read.";
		case "error": return "This file could not be checked for this session. Local reading still works.";
		default: return "Checking this session…";
	}
}

export function LibraryReaderPanel({ entry, entries, onClose }: {
	entry: LibraryEntry;
	entries: readonly LibraryEntry[];
	onClose: () => void;
}) {
	const [chats, setChats] = useState<ChatSummaryLike[] | null>(null);
	const [selectedChatId, setSelectedChatId] = useState("");
	const [detail, setDetail] = useState<ChatDetailLike | null>(null);
	const [detailLoading, setDetailLoading] = useState(false);
	const [chatError, setChatError] = useState("");
	const { loading: metaLoading, meta, error: metaError } = useSourceMeta("library_file", entry.id, true);
	const ancestors = useMemo(() => ancestorIdsFor(entry, entries), [entry, entries]);

	useEffect(() => {
		setChats(null);
		setSelectedChatId("");
		setDetail(null);
		setChatError("");
		const controller = new AbortController();
		void fetch("/api/chats", { cache: "no-store", signal: controller.signal })
			.then(async (response) => {
				if (!response.ok) throw new Error("Sessions could not be loaded.");
				const payload = await response.json() as { chats?: ChatSummaryLike[] };
				if (!controller.signal.aborted) setChats(Array.isArray(payload.chats) ? payload.chats : []);
			})
			.catch((error: unknown) => {
				if (!controller.signal.aborted) {
					setChats([]);
					setChatError(error instanceof Error ? error.message : "Sessions could not be loaded.");
				}
			});
		return () => controller.abort();
	}, [entry.id]);

	useEffect(() => {
		setDetail(null);
		setChatError("");
		if (!selectedChatId) return;
		const controller = new AbortController();
		setDetailLoading(true);
		void fetch(`/api/chats/${encodeURIComponent(selectedChatId)}`, { cache: "no-store", signal: controller.signal })
			.then(async (response) => {
				if (!response.ok) throw new Error("This session could not be loaded.");
				const payload = await response.json() as ChatDetailLike;
				if (!controller.signal.aborted) setDetail(payload);
			})
			.catch((error: unknown) => {
				if (!controller.signal.aborted) setChatError(error instanceof Error ? error.message : "This session could not be loaded.");
			})
			.finally(() => { if (!controller.signal.aborted) setDetailLoading(false); });
		return () => controller.abort();
	}, [selectedChatId]);

	const receipts = useMemo(
		() => detail ? collectSourceExcerptsFromMessages(detail.messages as never[]).filter((item) => item.sourceKind === "library_file" && item.sourceId === entry.id) : [],
		[detail, entry.id],
	);
	const access = detail?.settings?.libraryAccess;
	const allowed = Boolean(meta?.status === "ok" && isLibrarySourceAllowed(access, meta.libraryAncestorIds ?? ancestors));
	const status = !selectedChatId
		? undefined
		: detailLoading || !detail || metaLoading
			? undefined
			: metaError || !meta
				? "error"
				: meta.status !== "ok"
					? "unreadable"
					: sourceAvailabilityStatus({ readable: true, allowed, hasReadExcerpt: receipts.length > 0 });

	const sessionPanel = (
		<div className="space-y-2" data-testid="library-reader-session">
			<label className="block space-y-1 text-xs font-medium">
				<span>Use with a session</span>
				<select
					aria-label="Choose a session"
					data-testid="library-reader-session-select"
					value={selectedChatId}
					onChange={(event) => setSelectedChatId(event.target.value)}
					className="block min-h-10 w-full rounded-md border bg-background px-2 text-sm"
				>
					<option value="">{chats === null ? "Loading sessions…" : "Choose a session…"}</option>
					{chats?.map((chat) => <option key={chat.id} value={chat.id}>{chat.title}</option>)}
				</select>
			</label>
			{selectedChatId ? (
				<p
					role="status"
					data-testid="library-session-source-status"
					data-source-status={status ?? "loading"}
					className="text-xs text-muted-foreground"
				>
					{sessionStatusText(status)}
				</p>
			) : null}
			{chatError ? <p role="alert" className="text-xs text-destructive">{chatError}</p> : null}
			<div className="flex flex-wrap items-center gap-1.5">
				{selectedChatId ? (
					<a
						href={`/chat/${encodeURIComponent(selectedChatId)}?source=${encodeURIComponent(entry.id)}`}
						data-testid="library-open-in-session"
						className="inline-flex min-h-9 items-center rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-accent"
					>
						Open in session
					</a>
				) : null}
				<a
					href={`/chat/new?library=${encodeURIComponent(entry.id)}`}
					data-testid="library-start-session"
					className="inline-flex min-h-9 items-center rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-accent"
				>
					Start new session with this file
				</a>
			</div>
			<p className="text-[11px] leading-snug text-muted-foreground">
				Reading, copying and notes stay local. Opening a session does not change its Library access; tutor actions follow that session&apos;s permissions.
			</p>
		</div>
	);

	return (
		<aside
			data-testid="library-reader-panel"
			aria-label="Document reader"
			className="fixed inset-y-0 right-0 z-40 flex w-[min(30rem,100vw)] flex-col border-l bg-background shadow-2xl"
		>
			<DocumentReaderPanel
				sourceKind="library_file"
				sourceId={entry.id}
				mode="library"
				sessionContext={false}
				sessionPanel={sessionPanel}
				onClose={onClose}
			/>
		</aside>
	);
}
