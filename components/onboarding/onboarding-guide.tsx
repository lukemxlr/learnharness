"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	BookOpenIcon,
	CheckCircle2Icon,
	CompassIcon,
	GraduationCapIcon,
	LightbulbIcon,
	MessageCircleQuestionIcon,
	XIcon,
} from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";
import {
	resolveSettings,
	type FeatureHintId,
	type GeneralSettings,
	type UserSettings,
} from "@/src/core";
import { cn } from "@/lib/utils";

export const INTRO_STEPS: ReadonlyArray<{
	title: string;
	body: string;
	detail: string;
}> = [
	{
		title: "Learn or practice directly",
		body: "Start from Today or + New session whenever you have a question or a problem. You can switch between Learn and Practice before sending without losing your text or attachments.",
		detail: "Your tutor works through ideas step by step in Learn, or poses independent problems in Practice.",
	},
	{
		title: "Organize goals and materials",
		body: "Create an exam or learning goal in Study Plans, or upload notes and slides to Study Library. Your materials stay under your control and can be attached to any session.",
		detail: "You never need a study plan to start asking questions or practicing.",
	},
	{
		title: "Ask side questions and sketch",
		body: "Highlight any explanation to open a contextual side question, or pin the Drawing Pad beside a problem to work out steps by hand.",
		detail: "Your lesson history, drafts, and sketches stay separate and preserved.",
	},
	{
		title: "Build verified mastery",
		body: "Flashcards, practice exams, and independent checks track what you can solve on your own — without hints or empty streaks.",
		detail: "You can reopen this tour or adjust feature hints anytime in Settings → General.",
	},
];

export const FEATURE_HINT_COPY: Readonly<Record<FeatureHintId, { title: string; body: string }>> = {
	"side-questions": {
		title: "Side questions stay anchored",
		body: "Ask a clarification here without interrupting the main lesson or losing your answer draft.",
	},
	"drawing-pad": {
		title: "Work out steps on the Drawing Pad",
		body: "Pin the sheet beside a problem, sketch freely, and attach it when you are ready to submit.",
	},
	"study-plans": {
		title: "Turn goals and materials into a plan",
		body: "Create an exam or learning goal to organize topics, link files from your library, and get timed next steps on Today.",
	},
	flashcards: {
		title: "Spaced repetition without spoilers",
		body: "Review due cards anytime. Independent checks stay separate from card solutions.",
	},
	"practice-exams": {
		title: "Simulate real exam conditions",
		body: "Practice exams pause AI hints until you submit, so you can test what holds up under time pressure.",
	},
};

const DEFAULT_GENERAL = resolveSettings(null).general;

export function useOnboardingSettings() {
	const [loaded, setLoaded] = useState(false);
	const [rawGeneral, setRawGeneral] = useState<GeneralSettings>({});
	const rawRef = useRef<GeneralSettings>({});
	const writeSeq = useRef(0);

	const load = useCallback(async () => {
		const seq = writeSeq.current;
		try {
			const res = await fetch("/api/settings", { cache: "no-store" });
			if (!res.ok) return;
			const data = (await res.json()) as { settings?: UserSettings | null };
			if (seq !== writeSeq.current) return;
			const next = data.settings?.general ?? {};
			rawRef.current = next;
			setRawGeneral(next);
			setLoaded(true);
		} catch {
			// Offline/unauthenticated render stays quiet without flashing banners
		}
	}, []);

	useEffect(() => {
		void load();
		return onSettingsSaved((section) => {
			if (section === "general") void load();
		});
	}, [load]);

	const patchGeneral = useCallback(async (patch: Partial<GeneralSettings>) => {
		const seq = ++writeSeq.current;
		const next: GeneralSettings = { ...rawRef.current, ...patch };
		rawRef.current = next;
		setRawGeneral(next);
		setLoaded(true);
		try {
			const res = await fetch("/api/settings/general", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(next),
			});
			if (!res.ok || seq !== writeSeq.current) return;
			notifySettingsSaved("general");
		} catch {
			// Best-effort UI preference write
		}
	}, []);

	const resolved = {
		autoUpdate: rawGeneral.autoUpdate ?? DEFAULT_GENERAL.autoUpdate,
		startPage: rawGeneral.startPage ?? DEFAULT_GENERAL.startPage,
		introDismissed: rawGeneral.introDismissed ?? DEFAULT_GENERAL.introDismissed,
		featureHints: rawGeneral.featureHints ?? DEFAULT_GENERAL.featureHints,
		dismissedHints: rawGeneral.dismissedHints ?? DEFAULT_GENERAL.dismissedHints,
	};

	const dismissIntro = useCallback(() => patchGeneral({ introDismissed: true }), [patchGeneral]);
	const setFeatureHints = useCallback((enabled: boolean) => patchGeneral({ featureHints: enabled }), [patchGeneral]);
	const dismissHint = useCallback((id: FeatureHintId) => {
		const current = rawRef.current.dismissedHints ?? [];
		if (current.includes(id)) return Promise.resolve();
		return patchGeneral({ dismissedHints: [...current, id] });
	}, [patchGeneral]);
	const resetHints = useCallback(
		() => patchGeneral({ featureHints: true, dismissedHints: [] }),
		[patchGeneral],
	);

	return {
		loaded,
		general: resolved,
		dismissIntro,
		setFeatureHints,
		dismissHint,
		resetHints,
	};
}

const STEP_ICONS = [BookOpenIcon, GraduationCapIcon, MessageCircleQuestionIcon, CheckCircle2Icon] as const;

export function IntroGuideDialog({
	open,
	onClose,
	onComplete,
}: {
	open: boolean;
	onClose: () => void;
	onComplete: () => void;
}) {
	const [step, setStep] = useState(0);
	const current = INTRO_STEPS[step]!;
	const Icon = STEP_ICONS[step]!;
	const isFirst = step === 0;
	const isLast = step === INTRO_STEPS.length - 1;

	const finish = () => {
		setStep(0);
		onComplete();
	};

	return (
		<HostDialog
			open={open}
			onClose={() => {
				setStep(0);
				onClose();
			}}
			aria-label="Quick tour of LearnHarness"
			backdropProps={{
				className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-[1px] p-4",
				"data-testid": "intro-guide-backdrop",
			}}
			frame={
				<div
					data-testid="intro-guide-dialog"
					className="w-full max-w-lg rounded-2xl border border-border bg-card p-6 text-foreground shadow-2xl font-sans"
				/>
			}
		>
			<div className="flex items-start justify-between gap-4">
				<div className="flex items-center gap-2.5 text-xs font-mono text-muted-foreground">
					<CompassIcon className="size-4 text-[var(--study-ink)]" aria-hidden="true" />
					<span>Step {step + 1} of {INTRO_STEPS.length}</span>
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="Close tour"
					onClick={finish}
					className="size-11 -mr-2 -mt-2 text-muted-foreground hover:text-foreground"
				>
					<XIcon className="size-4" aria-hidden="true" />
				</Button>
			</div>

			<div className="mt-4 space-y-3">
				<div className="flex items-center gap-2.5">
					<Icon className="size-5 shrink-0 text-[var(--study-ink)]" aria-hidden="true" />
					<h2 className="font-title text-2xl leading-snug tracking-tight text-foreground">
						{current.title}
					</h2>
				</div>
				<p className="text-base leading-relaxed text-foreground/90">{current.body}</p>
				<p className="text-sm leading-relaxed text-muted-foreground">{current.detail}</p>
			</div>

			<div className="mt-5 flex items-center gap-1.5" aria-hidden="true">
				{INTRO_STEPS.map((item, idx) => (
					<span
						key={item.title}
						className={cn(
							"h-1.5 rounded-full transition-all",
							idx === step ? "w-6 bg-[var(--study-ink)]" : "w-1.5 bg-border",
						)}
					/>
				))}
			</div>

			<div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
				<Button
					type="button"
					variant="ghost"
					onClick={finish}
					className="min-h-11 text-sm text-muted-foreground hover:text-foreground"
				>
					Skip tour
				</Button>
				<div className="flex items-center gap-2">
					{!isFirst && (
						<Button
							type="button"
							variant="outline"
							onClick={() => setStep((s) => Math.max(0, s - 1))}
							className="min-h-11 px-4"
						>
							Back
						</Button>
					)}
					{isLast ? (
						<Button
							type="button"
							onClick={finish}
							className="study-primary min-h-11 px-5"
						>
							Done
						</Button>
					) : (
						<Button
							type="button"
							onClick={() => setStep((s) => Math.min(INTRO_STEPS.length - 1, s + 1))}
							className="study-primary min-h-11 px-5"
						>
							Next
						</Button>
					)}
				</div>
			</div>
		</HostDialog>
	);
}

export function FeatureHint({
	id,
	className,
}: {
	id: FeatureHintId;
	className?: string;
}) {
	const { loaded, general, dismissHint, setFeatureHints } = useOnboardingSettings();
	if (!loaded || !general.featureHints || general.dismissedHints.includes(id)) return null;
	const copy = FEATURE_HINT_COPY[id];
	return (
		<aside
			data-testid={`feature-hint-${id}`}
			aria-label={copy.title}
			className={cn(
				"flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/60 px-4 py-3 text-sm font-sans",
				className,
			)}
		>
			<div className="flex min-w-0 flex-1 items-start gap-2.5">
				<LightbulbIcon className="mt-0.5 size-4 shrink-0 text-[var(--study-ink)]" aria-hidden="true" />
				<div className="min-w-0 space-y-0.5">
					<p className="font-medium text-foreground">{copy.title}</p>
					<p className="text-xs leading-relaxed text-muted-foreground">{copy.body}</p>
				</div>
			</div>
			<div className="flex shrink-0 flex-wrap items-center gap-1.5">
				<Button
					type="button"
					size="sm"
					variant="ghost"
					onClick={() => void setFeatureHints(false)}
					className="min-h-11 text-xs text-muted-foreground hover:text-foreground"
				>
					Turn off hints
				</Button>
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={() => void dismissHint(id)}
					className="min-h-11 px-3 text-xs"
				>
					Got it
				</Button>
			</div>
		</aside>
	);
}
