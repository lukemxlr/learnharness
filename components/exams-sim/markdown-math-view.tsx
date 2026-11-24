"use client";

/**
 * Shared KaTeX + Markdown renderer for Practice Exam prompts, answer previews,
 * recognized handwritten work, rubric criteria, and model solutions.
 * Uses pure Zone-3 `renderMarkdownMathHtml` (HTML-escaped, KaTeX trust: false).
 */

import { useMemo } from "react";
import { renderMarkdownMathHtml } from "@/src/core";
import { cn } from "@/lib/utils";

export function MarkdownMathView({
	content,
	className,
}: {
	content: string;
	className?: string;
}) {
	const html = useMemo(() => renderMarkdownMathHtml(content), [content]);
	if (!html) return null;
	return (
		<div
			className={cn(
				"lh-exam-markdown space-y-2 leading-relaxed [&_.lh-math-block]:my-2 [&_.lh-math-block]:overflow-x-auto [&_.lh-math-block]:text-center [&_.lh-md-h]:font-semibold [&_.lh-md-h]:text-foreground [&_.lh-md-list]:ml-5 [&_.lh-md-list]:list-disc [&_.lh-md-ol]:list-decimal [&_.lh-md-quote]:border-l-2 [&_.lh-md-quote]:border-border [&_.lh-md-quote]:pl-3 [&_.lh-md-quote]:italic [&_.lh-inline-code]:rounded [&_.lh-inline-code]:bg-background [&_.lh-inline-code]:px-1 [&_.lh-inline-code]:py-0.5 [&_.lh-inline-code]:font-mono [&_.lh-inline-code]:text-[0.9em] [&_.lh-code-block]:overflow-x-auto [&_.lh-code-block]:rounded-md [&_.lh-code-block]:border [&_.lh-code-block]:border-border [&_.lh-code-block]:bg-background [&_.lh-code-block]:p-3 [&_.lh-code-block]:font-mono [&_.lh-code-block]:text-xs [&_.lh-md-table]:w-full [&_.lh-md-table]:border-collapse [&_.lh-md-table]:text-xs [&_th]:border [&_th]:border-border [&_th]:bg-background [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1",
				className,
			)}
			dangerouslySetInnerHTML={{ __html: html }}
		/>
	);
}
