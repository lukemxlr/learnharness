import { TopBar } from "@/components/top-bar";
import { requirePageAuth } from "../_lib/auth";

export const dynamic = "force-dynamic";

export default async function ProgressLayout({children}: {children: React.ReactNode}) {
	await requirePageAuth("/progress");
	return <div className="study-page flex h-dvh flex-col bg-background text-foreground font-sans">
		<TopBar><h1 className="font-title text-2xl tracking-tight sm:text-3xl">Progress</h1></TopBar>
		<main className="flex-1 overflow-y-auto p-5 sm:p-6">
			<div className="mx-auto max-w-5xl space-y-6">{children}</div>
		</main>
	</div>;
}
