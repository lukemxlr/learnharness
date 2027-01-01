import Link from "next/link";

export function EvidenceLink({id,children}: {id: string; children: React.ReactNode}) {
	const key = encodeURIComponent(id);
	return <Link prefetch={false} href={"/memory?entry=" + key + "#evidence-" + key}
		className="inline-flex min-h-11 items-center gap-2 underline underline-offset-4">{children}</Link>;
}
