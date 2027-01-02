import Link from "next/link";

export function ProgressNav({ activity = false, page }: { activity?: boolean; page?: 'overview' | 'errors' | 'journal' | 'reports' }) {
	return (
		<nav aria-label="Progress" className="flex flex-wrap gap-1 border-b border-border">
			{[
				{ href: "/progress", label: "Overview", current: page === "overview" },
				{ href: "/progress/errors", label: "Errors", current: page === "errors" },
				{ href: "/progress/journal", label: "Journal & reviews", current: page === "journal" },
				{ href: "/progress/reports", label: "Reports", current: page === "reports" },
				{ href: "/memory", label: "Skills & weak spots", current: !activity && !page },
				{ href: "/activity", label: "Time & activity", current: activity },
			].map(({ href, label, current }) => (
				<Link prefetch={false} key={href} href={href} aria-current={current ? "page" : undefined}
					className="inline-flex min-h-11 items-center border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground hover:text-foreground aria-[current=page]:border-foreground aria-[current=page]:text-foreground">
					{label}
				</Link>
			))}
		</nav>
	);
}
