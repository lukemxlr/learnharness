/**
 * THE SERVER-SIDE SURFACE — the only src module (besides the core barrel)
 * that app/ may import. Route handlers and server components come through
 * here; nothing under app/ touches src/store or src/agent directly.
 */

export * from "./chat-handler.ts";
export * from "./events-stream.ts";
export * from "./chats.ts";
export { projectNativePoseMessages } from "./antigravity-pose.ts";
export * from "./graph.ts";
export * from "./source-organization.ts";
export * from "./source-deletion.ts";
export { NotesImportError } from "../agent/subagents/extraction.ts";
export { convertPdf } from "../agent/subagents/pdf-ops.ts";
export { joinPages } from "../agent/subagents/pdf-markdown.ts";
export * from "./commit-positions.ts";
export * from "./jobs.ts";
export { prepareSubmissionImages, prepareSubmissionImageChannels } from "./submission-images.ts";
export * from "./error-notes.ts";
export * from "./error-patterns.ts";
export * from "./stores.ts";
export { refreshWorkerRequestAdmission } from "../agent/worker-request-admission.ts";
export { readRenderSettings, writeRenderSettings } from "../store/render-settings.ts";
// The settings record + prompt overrides (settings-storage wave, 2026-09-19).
// The *Record aliases keep the app/api/settings routes explicit about which
// seam they touch (the raw record, not the chat-section convenience view).
export {
	readSettings as readSettingsRecord,
	writeSettings as writeSettingsRecord,
	settingsStore,
} from "../store/settings.ts";
export { promptOverrides } from "../store/prompt-overrides.ts";
export { themeStore } from "../store/themes.ts";
export { readThemeBoot, type ThemeBoot } from "./theme-boot.ts";
export { isValidSegmentPath } from "../core/prompt-segments.ts";
// The canonical segment discovery/resolution lives in the agent layer
// (composition is an agent concern); the barrel re-exports it for the
// routes — server→agent is the lawful direction (chat-handler precedent).
export { effectivePromptSegments, allSegmentPaths, readPromptOverride } from "../agent/prompt-segments.ts";

// The auth/keys composition (auth-keys wave, 2026-09-19): the curated
// key catalog + the env-reflecting store behind GET/PUT/DELETE /api/keys.
// Importing this module runs the idempotent boot fill-gap — every consumer
// keeps its plain process.env reads (that seam is the point).
export * from "./keys.ts";
export * from "./search.ts";
export { authStore } from "../store/auth.ts";
export * from "./settings-body.ts";
export { fileAccessConfigurationError } from "./file-access.ts";
export * from "./turn-liveness.ts";
export * from "./turn-runs.ts";
export * from "./dismissal-park.ts";
export * from "./compaction.ts";
export { sideChats, createSideChatService, type SideChatService, type SideChatDeps, type SideStreamEvent } from "./side-chat.ts";
export { runPiTurn, piTurnResponse, type PiTurnHandle, type PiTurnSpec } from "./pi/ui-stream.ts";
export * from "./observability.ts";
export { abortPluginWorkerActivity } from "./plugin-worker-activity.ts";
export * from "./model-catalog.ts";
export { refreshModelCatalog } from "./remote-model-catalog.ts";
export { subscriptionControlsResponse, subscriptionBrowserResponse } from "./web-subscription-http.ts";
export { sessionCost } from "./pricing.ts";
export { initializePlugins, reloadPluginsAfterDataChange, getPluginHost, getPluginAgentContributions, getPluginQuestionTypeResolver, pluginTransport } from "./plugins.ts";
export { createPluginDocumentRoute } from "./plugin-transport.ts";
export { pluginProblemAvailabilityOf, type ProblemTypeResolver } from "./plugin-problems.ts";
export { pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, preparePluginQuestionDismissal, type QuestionTypeResolver } from "./plugin-questions.ts";
export { claudeCodeInstallationResponse } from "./claude-code.ts";
export { antigravityInstallationResponse } from "./antigravity.ts";
// The custom endpoint module (registers into piModels() + probes for models).
// No import side effects; the boot sync lives in stores.ts.
export * from "./custom-provider.ts";
export { customProviderGet, customProviderMutation } from "./custom-provider-http.ts";
export * from "./attachments.ts";
export * from "./document-extract.ts";
export * from "./office-extract.ts";
export * from "./material-bundle.ts";
export * from "./attachment-delivery.ts";
export * from "./pdf-page-inspector.ts";
export * from "./role-engine.ts";
export * from "./background-policy.ts";
export * from "./learner-memory.ts";
export * from "./personal-profile.ts";
export * from "./study-modes.ts";
export * from "./study-streak.ts";
export * from "./journal-reviews.ts";
export * from "./progress-reports.ts";
export * from "./tutor-context.ts";
export * from "./activity-index.ts";
export { getProgressActivity } from "./progress.ts";
export * from "./daily-goal.ts";
export * from "./weekly-plan.ts";
export * from "./goals.ts";
export { goalSources, validateSourceRules } from "./goal-source-rules.ts";
export { searchSelectedPassages } from "./selected-passages.ts";
export * from "./goal-links.ts";
export * from "./flashcards-summary.ts";
export * from "./dashboard.ts";
export * from "./exam-pdf-export.ts";
export * from "./practice-report.ts";
export * from "./practice-report-pdf.ts";
export * from "./practice-follow-up.ts";
export * from "./create-configured-chat.ts";
export { renderHtmlToPdfBuffer } from "./print-pdf.ts";
export * from "./exam-sim.ts";
export * from "./user-auth.ts";
export * from "./backup-guards.ts";
export { backupPlan, saveBackupPlan, runBackupPlan, folderStatus, retryFolderCopy, queueFolderCopy } from "./backup-plan.ts";
export * from "./backups-v2.ts";
export { assertProfileAdmitsOperation, assertProfileReady } from "../store/sqlite/profile-lock.ts";
export {
	assembleBackupTransferToFile, clearLibraryTransfer, createLibraryFolder, deleteLibraryEntry,
	expandLibraryRefsToMaterialSources, expandSessionLibraryAccessToMaterialSources, importChatAttachmentToLibrary,
	libraryFileResponseHeaders, LibraryValidationError,
	isLibraryTransferPinned, listLibrary, MAX_LIBRARY_TRANSFER_FILE_BYTES, MAX_LIBRARY_UPLOAD_FILES, MAX_LIBRARY_ZIP_UPLOAD_BYTES,
	moveOrRenameLibraryEntry, readBackupTransfer, readLibraryDocumentExtracted, readLibraryTransfer,
	resolveLibraryEntryById, stageLibraryTransferFile, uploadToLibrary, withPinnedLibraryTransfer,
} from "./library.ts";
export * from "./source-documents.ts";
export * from "./version-check.ts";
export { readBoundedJson } from "./custom-provider-body.ts";
export { privateTutorModel, privateTutorReply } from "./private-tutor.ts";
export { lessonSession } from "./lesson-review.ts";
export { switchProfile } from "./profile-switch.ts";
export { isHttpsRequest, effectiveRequestHost, effectiveRequestProto } from "./desktop-access.ts";
