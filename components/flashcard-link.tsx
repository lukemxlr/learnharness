"use client";

import { CopyPlusIcon } from "lucide-react";
import Link from "next/link";
import { usePlugins } from "./plugins";

export function FlashcardLink({ from, id }: { from: "topic" | "watchpoint" | "session" | "library"; id: string }) {
	const { snapshot } = usePlugins();
	if (!snapshot.plugins.some(p => p.info.id === "flashcards" && p.info.status === "active")) return null;
	return <Link className={from === "session"
		? "lh-no-drag inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2.5 font-sans text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
		: "inline-flex min-h-11 items-center rounded-md px-2 text-sm hover:bg-accent"}
		aria-label={from === "session" ? "Create flashcard" : undefined}
		title={from === "session" ? "Create flashcard" : undefined}
		href={`/plugins/flashcards/library?from=${from}&id=${encodeURIComponent(id)}`}>
		{from === "session" && <CopyPlusIcon className="size-3.5" aria-hidden />}
		<span className={from === "session" ? "max-md:sr-only" : undefined}>{from === "session" ? "Flashcard" : "Create flashcard"}</span>
	</Link>;
}
