# Issue tracker

Use GitHub Issues in `lukemxlr/learnharness` for tickets. Pass `--repo lukemxlr/learnharness` to `gh issue` and `gh label`; for `gh api`, use paths under `repos/lukemxlr/learnharness/`.

- Create with `gh issue create` (use `--body-file` for multiline bodies); fetch with `gh issue view` (body, labels, comments); list and filter with `gh issue list` by state and label.
- Link the repo specification by path and section instead of copying it into the body (see [github-workflow.md](github-workflow.md)).
- Use GitHub sub-issues for parent-child relationships and issue dependencies for real blockers; if unavailable, use `Part of #<number>` or `Blocked by: #<number>` in the body. A ticket is unblocked when all its blockers are closed.
- Update labels with `gh issue edit`. Post the resolution on the issue before closing it.
- Pull requests are not tickets. Handle them through the Project `Inbox` and the reconciliation in [github-workflow.md](github-workflow.md).
