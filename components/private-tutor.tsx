"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export function PrivateTutor({ model }: { model: { provider: string; id: string; endpoint?: string } | null }) {
	const [messages, setMessages] = useState<string[]>([]);
	const [draft, setDraft] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const active = useRef<AbortController | null>(null);
	const log = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const clear = () => {
			active.current?.abort();
			active.current = null;
			setMessages([]);
			setDraft("");
			setError("");
			setPending(false);
		};
		const restore = (event: PageTransitionEvent) => {
			if (event.persisted) clear();
		};
		window.addEventListener("pagehide", clear);
		window.addEventListener("pageshow", restore);
		return () => {
			active.current?.abort();
			window.removeEventListener("pagehide", clear);
			window.removeEventListener("pageshow", restore);
		};
	}, []);
	useEffect(() => {
		if (log.current) log.current.scrollTop = log.current.scrollHeight;
	}, [messages, pending]);

	async function send() {
		if (!model || active.current || !draft.trim()) return;
		const controller = new AbortController();
		active.current = controller;
		const next = [...messages, draft.trim()];
		setError("");
		setPending(true);
		try {
			const res = await fetch("/api/private-tutor", {
				method: "POST",
				cache: "no-store",
				signal: controller.signal,
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...model, messages: next }),
			});
			const data = await res.json();
			if (controller.signal.aborted) return;
			if (!res.ok) {
				setError(data.error || "Could not send. Try again.");
				return;
			}
			setMessages([...next, data.text]);
			setDraft("");
		} catch {
			if (!controller.signal.aborted) setError("Connection lost. The provider may have received your message.");
		} finally {
			if (active.current === controller) {
				active.current = null;
				setPending(false);
			}
		}
	}

	return (
		<main className="mx-auto flex h-full max-w-3xl flex-col gap-4 overflow-auto bg-background pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] text-foreground sm:pt-[max(2rem,env(safe-area-inset-top))] sm:pr-[max(2rem,env(safe-area-inset-right))] sm:pb-[max(2rem,env(safe-area-inset-bottom))] sm:pl-[max(2rem,env(safe-area-inset-left))]">
			<header className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="text-xl font-semibold">Private text session</h1>
				<Button
					variant="outline"
					className="min-h-11"
					onClick={() => {
						active.current?.abort();
						setDraft("");
						setMessages([]);
						window.location.replace("/chat/new");
					}}
				>
					End &amp; clear
				</Button>
			</header>
			<section className="space-y-2 rounded-2xl border bg-muted/40 p-4 text-sm">
				<p>
					LearnHarness keeps this conversation in this tab only. Leaving or reloading clears it. No learner profile,
					progress tracking, files or plugins.
				</p>
				{model ? (
					<p className="[overflow-wrap:anywhere]">
						Each message sends this conversation to{" "}
						<strong>
							{model.provider} / {model.id}
						</strong>
						{model.endpoint && (
							<>
								{" "}
								at <code>{model.endpoint}</code>
							</>
						)}
						. The provider may retain it. Ending here cannot delete provider copies.
					</p>
				) : (
					<p>
						Select a connected non-CLI tutor in{" "}
						<a className="underline" href="/settings?section=agent">
							model settings
						</a>
						. CLI sessions have their own storage.
					</p>
				)}
			</section>
			{model && (
				<>
					<div role="log" ref={log} className="min-h-24 flex-1 space-y-4 overflow-y-auto">
						{!messages.length && !pending && <p className="text-muted-foreground">What would you like to learn?</p>}
						{messages.map((text, i) => (
							<article key={i} className={i % 2 ? "px-3" : "ml-auto w-fit max-w-[90%] rounded-2xl bg-muted p-3"}>
								<h2 className="mb-1 text-xs font-medium text-muted-foreground">{i % 2 ? "Tutor" : "You"}</h2>
								<p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
							</article>
						))}
						{pending && <p>Waiting for tutor…</p>}
					</div>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<form
						autoComplete="off"
						className="flex items-end gap-2"
						onSubmit={(event) => {
							event.preventDefault();
							void send();
						}}
					>
						<textarea
							aria-label="Private message"
							autoComplete="off"
							spellCheck={false}
							rows={3}
							maxLength={64000}
							readOnly={pending}
							className="min-w-0 flex-1 rounded-xl border bg-background p-3"
							placeholder="Ask your tutor…"
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
						/>
						<Button className="min-h-11" disabled={pending || !draft.trim()} type="submit">
							Send
						</Button>
					</form>
				</>
			)}
		</main>
	);
}
