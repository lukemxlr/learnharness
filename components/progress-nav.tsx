import Link from "next/link";

export function ProgressNav({ activity = false }: { activity?: boolean }) {
	return (
		<nav aria-label="Progress" className="flex flex-wrap gap-1 border-b border-border">
			{[
				{ href: "/memory", label: "Skills & weak spots", current: !activity },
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
