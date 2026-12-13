"use client";

import Link from "next/link";
import { usePlugins } from "./plugins";

export function FlashcardLink({ from, id }: { from: "topic" | "watchpoint" | "session" | "library"; id: string }) {
	const { snapshot } = usePlugins();
	if (!snapshot.plugins.some(p => p.info.id === "flashcards" && p.info.status === "active")) return null;
	return <Link className="inline-flex min-h-9 items-center rounded-md px-2 text-sm hover:bg-accent"
		href={`/plugins/flashcards/library?from=${from}&id=${encodeURIComponent(id)}`}>Create flashcard</Link>;
}
