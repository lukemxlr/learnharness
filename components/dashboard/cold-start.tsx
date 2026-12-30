"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArrowRightIcon,
	BookOpenIcon,
	CompassIcon,
	DumbbellIcon,
	FolderOpenIcon,
	GraduationCapIcon,
	TargetIcon,
	UserRoundIcon,
} from "lucide-react";
import { PracticeSetup, usePracticeSetup } from "@/components/practice-setup";
import { Composer } from "@/components/composer";
import { startDraftSession } from "@/components/new-session";
import { SessionStarter } from "@/components/start-session";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { selectedModelUnavailable, useModelSetup } from "@/components/setup-cta";
import { formatAttachmentUploadError, uploadAttachmentFile } from "@/components/attachment-staging";
import { registerBrowserFileDropHandler } from "@/components/file-path-drop-zone";
import { LibraryPicker } from "@/components/library/library-picker";
import { Button } from "@/components/ui/button";
import { IntroGuideDialog, useOnboardingSettings } from "@/components/onboarding/onboarding-guide";
import { PersonalProfileWizardDialog } from "@/components/profile/personal-profile-editor";
import { skipPersonalProfileClient, usePersonalProfile } from "@/components/profile/profile-store";
import {
	isPersonalProfileEmpty,
	summarizePersonalProfile,
	type AttachmentRef,
	type LibraryRef,
	type PersonalLearningProfile,
} from "@/src/core";

export function ColdStart({
	initialConfigured,
	initialProfile,
	needsAiSetup,
	onOpenSetup,
	orbit,
}: {
	initialConfigured: boolean;
	initialProfile?: PersonalLearningProfile;
	needsAiSetup: boolean;
	onOpenSetup: () => void;
	orbit: ReactNode;
}) {
	const router = useRouter();
	const composerInputRef = useRef<HTMLDivElement>(null);
	const [mode, setMode] = useState<"teach" | "practice">("teach");
	const [text, setText] = useState("");
	const textRef = useRef("");
	const applyText = (v: string) => {
		textRef.current = v;
		setText(v);
	};
	const [libraryRefs, setLibraryRefs] = useState<LibraryRef[]>([]);
	const [attachments, setAttachments] = useState<AttachmentRef[]>([]);
	const attachmentsRef = useRef<AttachmentRef[]>([]);
	const [uploadingCount, setUploadingCount] = useState(0);
	const [uploadError, setUploadError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const setup = usePracticeSetup();
	const [startError, setStartError] = useState<string | false>(false);
	const startingRef = useRef(false);
	const starterRef = useRef(new SessionStarter());
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const { loaded: onboardingLoaded, general: onboardingGeneral, dismissIntro } = useOnboardingSettings();
	const [tourOpen, setTourOpen] = useState(false);
	const [tourFallbackEl, setTourFallbackEl] = useState<HTMLElement | null>(null);
	const { loaded: profileLoaded, profile } = usePersonalProfile(initialProfile);
	const [profileWizardOpen, setProfileWizardOpen] = useState(false);
	const [profileFallbackEl, setProfileFallbackEl] = useState<HTMLElement | null>(null);
	const [profileSkipBusy, setProfileSkipBusy] = useState(false);
	const [profileSkipError, setProfileSkipError] = useState<string | null>(null);

	const handleUploadFiles = useCallback(async (files: File[]) => {
		if (files.length === 0) return;
		setUploadError(null);
		setUploadingCount((c) => c + files.length);
		const uploaded: AttachmentRef[] = [];
		let lastError: string | null = null;
		for (const file of files) {
			try {
				uploaded.push(await uploadAttachmentFile(file));
			} catch (err) {
				lastError = formatAttachmentUploadError(err);
			}
		}
		setAttachments((prev) => {
			const next = [...prev];
			for (const ref of uploaded) {
				if (!next.some((item) => item.id === ref.id)) next.push(ref);
			}
			attachmentsRef.current = next;
			return next;
		});
		setUploadingCount((c) => Math.max(0, c - files.length));
		if (lastError) setUploadError(lastError);
	}, []);

	useEffect(() => {
		return registerBrowserFileDropHandler((files) => {
			void handleUploadFiles(files);
		});
	}, [handleUploadFiles]);

	const handleRemoveAttachment = useCallback((id: string, index: number) => {
		setAttachments((prev) => {
			const next = prev.filter((item, idx) => !(item.id === id && idx === index));
			attachmentsRef.current = next;
			return next;
		});
	}, []);

	const send = useCallback(() => {
		const draft = textRef.current.trim();
		const staged = attachmentsRef.current;
		if ((!draft && staged.length === 0) || startingRef.current || uploadingCount > 0) return;
		const strong = catalog?.slots.strong?.model;
		// Gate until catalog is loaded and a usable strong model exists; ColdStart
		// does not mount ModelPicker, so route every unconfigured/unavailable state
		// directly to SetupDialog while preserving the typed draft.
		if (!catalog || !configured || zeroKeys || selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) {
			onOpenSetup();
			return;
		}
		startingRef.current = true;
		setBusy(true);
		setStartError(false);
		void startDraftSession(
			draft,
			fetch,
			mode === "practice" ? "practice" : undefined,
			undefined,
			starterRef.current,
			JSON.stringify(catalog?.slots.strong),
			staged.length > 0 ? staged : undefined,
			libraryRefs,
			mode === "practice" ? setup.value : undefined,
		)
			.then((target) => {
				if (target) router.push(target);
				else {
					startingRef.current = false;
					setBusy(false);
				}
			})
			.catch((error) => {
				startingRef.current = false;
				setBusy(false);
				setStartError(error instanceof Error ? error.message : OPENING_PROMPT_FAILURE);
			});
	}, [router, configured, zeroKeys, catalog, mode, uploadingCount, setup.value, libraryRefs, onOpenSetup]);

	const canSend = uploadingCount === 0 && (text.trim().length > 0 || attachments.length > 0);

	return (
		<section data-testid="dashboard-cold-start" className="study-start mx-auto max-w-4xl space-y-6">
			<div className="flex items-center justify-between gap-6 pt-4 sm:pt-8">
				<div className="min-w-0 max-w-xl space-y-3">
					<h2 className="font-title text-balance tracking-tight">What would you like to study?</h2>
					<p className="text-base sm:text-lg text-muted-foreground">
						Ask a question, try a practice problem, or attach your notes to begin right away.
					</p>
					{needsAiSetup && (
						<div
							data-testid="dashboard-ai-setup-banner"
							className="flex flex-wrap items-center gap-3 pt-1"
						>
							<Button type="button" onClick={onOpenSetup} className="study-primary min-h-11 gap-2 px-5">
								<span>Set up tutor</span>
								<ArrowRightIcon className="size-4" aria-hidden="true" />
							</Button>
							<span className="text-xs text-muted-foreground">
								Connect a subscription or API key whenever you are ready to send.
							</span>
						</div>
					)}
				</div>
				{orbit}
			</div>

			{/* Direct entry composer with switchable Learn / Practice mode & attachments */}
			<div data-testid="cold-start-composer" className="space-y-2.5">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div
						role="group"
						aria-label="Session mode"
						className="inline-flex items-center gap-1 rounded-xl border border-border/70 bg-card/80 p-1"
					>
						<button
							type="button"
							data-testid="cold-start-mode-teach"
							aria-pressed={mode === "teach"}
							onClick={() => setMode("teach")}
							className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${mode === "teach" ? "bg-accent text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}
						>
							<BookOpenIcon className="size-4 shrink-0" aria-hidden="true" />
							<span>Learn</span>
						</button>
						<button
							type="button"
							data-testid="cold-start-mode-practice"
							aria-pressed={mode === "practice"}
							onClick={() => setMode("practice")}
							className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${mode === "practice" ? "bg-accent text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}
						>
							<DumbbellIcon className="size-4 shrink-0" aria-hidden="true" />
							<span>Practice</span>
						</button>
					</div>
					<LibraryPicker value={libraryRefs} onChange={setLibraryRefs} />
				</div>

				{startError && (
					<p role="alert" className="text-sm text-destructive">
						{startError}
					</p>
				)}

				<div
					data-attachment-composer=""
					className="overflow-hidden rounded-2xl border bg-card shadow-sm"
				>
					<Composer
						busy={busy}
						value={text}
						onChange={applyText}
						onSend={send}
						onStop={() => {}}
						canSend={canSend}
						inputRef={composerInputRef}
						attachments={attachments}
						uploading={uploadingCount > 0}
						uploadError={uploadError}
						onUploadFiles={(files) => { void handleUploadFiles(files); }}
						onRemoveAttachment={handleRemoveAttachment}
						onDismissUploadError={() => setUploadError(null)}
						placeholder={
							mode === "practice"
								? "Paste a problem or name a topic you want to practice…"
								: "Ask a question, name a topic, or drop a file to start…"
						}
					/>
				</div>
				{mode === "practice" && <PracticeSetup setup={setup} />}
			</div>

			{/* Three short paths below the composer */}
			<div className="divide-y border-y">
				{[
					{
						href: "/exams?create=exam",
						Icon: GraduationCapIcon,
						title: "Prepare for an exam",
						detail: "Turn slides, syllabi, or past papers into a structured study plan.",
						action: "Create an exam study plan",
					},
					{
						href: "/exams?create=learning_goal",
						Icon: TargetIcon,
						title: "Set a learning goal",
						detail: "Organize a subject or long-term topic at your own pace.",
						action: "Create a learning goal",
					},
					{
						href: "/library",
						Icon: FolderOpenIcon,
						title: "Add study materials",
						detail: "Upload notes, PDFs, or slides once and reuse them across sessions.",
						action: "Open Study Library",
					},
				].map(({ href, Icon, title, detail, action }) => (
					<Link
						prefetch={false}
						key={href}
						href={href}
						className="group flex min-h-11 items-center gap-4 py-4 sm:gap-6 sm:px-3 transition-colors hover:bg-accent/40"
					>
						<Icon className="size-5 shrink-0 text-[var(--study-ink)]" strokeWidth={1.6} aria-hidden="true" />
						<span className="flex-1 sm:grid sm:grid-cols-[34%_1fr] sm:items-center sm:gap-3">
							<span className="block text-lg font-semibold text-foreground">{title}</span>
							<span className="text-sm sm:text-base text-muted-foreground">{detail}</span>
						</span>
						<span className="sr-only">{action}</span>
						<ArrowRightIcon className="size-4 shrink-0 transition-transform group-hover:translate-x-1" aria-hidden="true" />
					</Link>
				))}
			</div>

			{/* Voluntary short intro guide — strictly decoupled from model setup */}
			{onboardingLoaded && !onboardingGeneral.introDismissed && (
				<div
					data-testid="cold-start-intro-banner"
					className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/60 px-4 py-3 text-sm"
				>
					<div className="flex items-center gap-2.5 min-w-0">
						<CompassIcon className="size-4 shrink-0 text-[var(--study-ink)]" aria-hidden="true" />
						<span className="text-foreground/90">
							New to LearnHarness? See how lessons, plans, and practice fit together.
						</span>
					</div>
					<div className="flex shrink-0 items-center gap-2">
						<Button
							type="button"
							size="sm"
							variant="outline"
							onClick={() => {
								setTourFallbackEl(composerInputRef.current);
								setTourOpen(true);
							}}
							className="min-h-11 px-3.5"
						>
							Take quick tour
						</Button>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							onClick={() => void dismissIntro()}
							className="min-h-11 text-muted-foreground hover:text-foreground"
						>
							Skip
						</Button>
					</div>
				</div>
			)}

			{/* Voluntary personal learning profile entry — strictly decoupled from model setup */}
			{profileLoaded && (
				isPersonalProfileEmpty(profile) && !profile.onboardingSkipped ? (
					<div
						data-testid="cold-start-profile-banner"
						className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/60 px-4 py-3 text-sm"
					>
						<div className="flex items-center gap-2.5 min-w-0">
							<UserRoundIcon className="size-4 shrink-0 text-[var(--study-ink)]" aria-hidden="true" />
							<span className="text-foreground/90">
								Want to add a voluntary learning profile? Share your background, goals, subjects, or preferences in 3 optional steps.
							</span>
						</div>
						<div className="flex shrink-0 items-center gap-2">
							<Button
								type="button"
								size="sm"
								variant="outline"
								data-testid="cold-start-profile-open"
								onClick={() => {
									setProfileFallbackEl(composerInputRef.current);
									setProfileWizardOpen(true);
								}}
								className="min-h-11 px-3.5"
							>
								Set up profile
							</Button>
							<Button
								type="button"
								size="sm"
								variant="ghost"
								disabled={profileSkipBusy}
								data-testid="cold-start-profile-skip"
								onClick={() => {
									setProfileSkipBusy(true);
									setProfileSkipError(null);
									void skipPersonalProfileClient().then((res) => {
										setProfileSkipBusy(false);
										if (!res.ok) setProfileSkipError(res.error);
									});
								}}
								className="min-h-11 text-muted-foreground hover:text-foreground"
							>
								{profileSkipBusy ? "Skipping…" : "Skip"}
							</Button>
						</div>
						{profileSkipError && (
							<p role="alert" className="w-full text-xs text-error">
								{profileSkipError}
							</p>
						)}
					</div>
				) : !isPersonalProfileEmpty(profile) ? (
					<div
						data-testid="cold-start-profile-summary"
						className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/60 px-4 py-3 text-sm"
					>
						<div className="flex items-center gap-2.5 min-w-0">
							<UserRoundIcon className="size-4 shrink-0 text-[var(--study-ink)]" aria-hidden="true" />
							<div className="min-w-0">
								<span className="block text-xs font-medium text-muted-foreground">Learning Profile</span>
								<span className="block truncate text-foreground/90" data-testid="cold-start-profile-summary-text">
									{summarizePersonalProfile(profile)}
								</span>
							</div>
						</div>
						<Button asChild size="sm" variant="outline" className="min-h-11 px-3.5">
							<Link prefetch={false} href="/profile" data-testid="cold-start-profile-edit">
								Edit profile
							</Link>
						</Button>
					</div>
				) : (
					<div
						data-testid="cold-start-profile-skipped"
						className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground"
					>
						<span>Learning profile skipped — completely optional, you can add it anytime.</span>
						<button
							type="button"
							data-testid="cold-start-profile-reopen"
							onClick={() => {
								setProfileFallbackEl(composerInputRef.current);
								setProfileWizardOpen(true);
							}}
							className="min-h-11 px-2 text-foreground underline underline-offset-2 hover:text-foreground/80"
						>
							Set up profile
						</button>
					</div>
				)
			)}

			<IntroGuideDialog
				open={tourOpen}
				returnFocusFallback={tourFallbackEl}
				onClose={() => setTourOpen(false)}
				onComplete={() => {
					setTourOpen(false);
					void dismissIntro();
				}}
			/>

			<PersonalProfileWizardDialog
				open={profileWizardOpen}
				returnFocusFallback={profileFallbackEl}
				onClose={() => setProfileWizardOpen(false)}
			/>
		</section>
	);
}
