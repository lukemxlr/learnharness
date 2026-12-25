# Documentation

See [Switching between the fork and LearnHarness v0.9.3](v0.9.0/W3-PROFILWECHSEL.md) (German) for the guided transfer, recovery steps and known limitations.

Start with the [product and compatibility principles](PRODUKTVISION.md) (German) for the fork's long-term direction.
The [feature map](v0.9.0/A2-FUNKTIONSLANDKARTE.md) (German) compares the learning workflows and architecture with upstream v0.9.3.
The [compatibility report](v0.9.0/A3-KOMPATIBILITAET.md) (German) records profile transfer and plugin tests, including the limits of switching back.
The [desktop and iPad workflow review](v0.9.0/A4-PRODUKTPRUEFUNG.md) (German) covers session continuity, draft loss and outstanding hardware checks.
The [implementation plan after A2–A4](superpowers/plans/2026-12-22-lernarbeit-und-kompatibilitaet.md) (German) sets out the next tasks, acceptance tests and open decisions across releases.

## User guides

- [Getting started](getting-started.md) — connections, models, sessions, dictation, files, and notes imports.
- [Setup and operation](setup-and-operation.md) — Proxmox LXC server deployment, Cloudflare Tunnel, auth, headless ChatGPT OAuth, profile migration, Windows remote client, and iPad Safari usage.
- [Keyboard shortcuts](keyboard.md) — defaults, rebinding, and navigation.
- [Claude Code](claude-code.md) — use an installed CLI and troubleshoot its connection.
- [Custom and local models](custom-providers.md) — configure an OpenAI-compatible endpoint.
- [Context, caching, and costs](compaction-accounting.md) — understand the session meters and advanced cache preferences.
- [Learning-data skill](../skills/learnharness/SKILL.md) — a read-only guide and standalone readers for local learning records.

## Development and maintenance

- [Development](development.md) — setup, configuration, safe local work, debugging, and checks.
- [Architecture](architecture.md) — runtime flows, storage, and integration boundaries.
- [Developer handover](developer-handover.md) — branch architecture decisions, data formats, Docker/E2E commands, viewport matrix, and open hardware/VM tasks.
- [Prompt composition](../src/agent/prompts/README.md) — source fragments and user overrides.
- [Tool-content recovery](tool-content-recovery.md) — display-only recovery of model-authored escaping defects.
- [Desktop builds and releases](desktop-release.md) — packaging, release gates, and updates.

## Teaching method

[The theory of learning and teaching](teaching-methodology.md) is the owner's theory underlying the teaching method. It is not a runtime specification or evidence of measured learning outcomes.

## History

[Archived design documents](archive/README.md) preserve earlier plans and decisions. They are not current specifications or instructions for development.

## About these docs

These guides follow the repository source. For a particular installed release, use the documentation at its Git tag and its release notes. Archived plans are historical; unmerged proposals are not documented as available features.
