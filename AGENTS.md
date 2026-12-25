<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# No guessing

All design authority belongs to the human. **Never guess a design or implementation decision.** If anything is ambiguous — naming, behavior, data shapes, UX, defaults, scope boundaries, prompt wording — STOP and ask with the ask-user-question tool before proceeding. If you are "a little unsure," you are unsure: ask. A wrong guess is far more expensive than a question. Ask early, ask specific, one question per call.

Concretely: first investigate and plan rigorously (asking the user design questions along the way), get the plan approved by the user, and only then implement. Implementation should be mechanical execution of an approved plan — not interpretation.

## Agent skills

### Issue tracker

LearnHarness tracks issues in `lukemxlr/learnharness` on GitHub.
Before creating, editing, or closing tickets, read [the issue tracker guide](docs/agents/issue-tracker.md).

### Triage labels

LearnHarness uses the five standard triage labels.
Before applying or triaging labels, read [the label mapping](docs/agents/triage-labels.md).

### Domain docs

Before proposing or reviewing product, data, plugin, or upstream changes, read the [fork's product and compatibility principles](docs/PRODUKTVISION.md). Distinguish intended compatibility from verified support for specific versions.

LearnHarness uses a single-context layout.
Before exploring the codebase or naming domain concepts, read [the domain docs guide](docs/agents/domain.md).

### v0.9.0 planning & workflow

Spec, implementation plan, live status, and workflow for v0.9.0 (M1–M5; M0 closed) live in `docs/v0.9.0/`.
Before starting, delegating, or reviewing v0.9.0 work, read [the v0.9.0 status](docs/v0.9.0/STATUS.md) and [the execution workflow](docs/v0.9.0/WORKFLOW.md).

### GitHub workflow (binding)

GitHub is the coordination layer on top of the local process: [Project](https://github.com/users/lukemxlr/projects/1) (ongoing board maintenance is mandatory at every session start, checkpoint, integration, and release), [Discussions](https://github.com/lukemxlr/learnharness/discussions) (community Q&A, ideas, announcements, beta feedback), milestones M0–M5, and upstream intake issues.
Before creating issues, triaging Discussions, changing Project status, evaluating upstream changes, or syncing branches between public `main` and `develop/v0.9.0`, read [the GitHub workflow](docs/agents/github-workflow.md).
