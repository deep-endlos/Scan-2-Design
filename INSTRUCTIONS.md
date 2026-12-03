# Scan To Design — Parallel development instructions

## 1. Source of truth

Keep `AGENTS.md`, `AGENT_PROMPTS.md` and `INSTRUCTIONS.md` at the repository root. AGENTS.md defines product scope and technical contracts; its Section 12 overrides earlier conflicting technical requirements. AGENT_PROMPTS.md defines individual ownership and deliverables. This file defines the worktree and integration workflow. Escalate conflicts rather than silently changing contracts.

## 2. Initialize the repository (PowerShell)

From the project directory containing the three Markdown files:

```powershell
git init -b main
git add AGENTS.md AGENT_PROMPTS.md INSTRUCTIONS.md
git commit -m "docs: initialize project specification"
git worktree add -b feat/foundation ../sd-foundation main
```

If Git is already initialized, skip initialization and commit the documents on the existing integration branch. Commands below assume that branch is `main` and the directory is `scan-to-design`.

## 3. Run Agent 0 first

Open `../sd-foundation` as the agent's working directory. Give it the complete Agent 0 prompt. Review its contracts, fixtures, mock interfaces and build/test results. Agent 0 commits its own changes. From the main repository, with a clean working tree:

```powershell
git merge --no-ff feat/foundation
```

Do not launch implementation agents until the foundation contracts and package boundaries are frozen. Agree on dependency manifests, exports and interfaces before parallel implementation.

## 4. Create six independent worktrees

Run from the main repository after merging Agent 0:

```powershell
git worktree add -b feat/backend ../sd-backend main
git worktree add -b feat/processing ../sd-processing main
git worktree add -b feat/editor2d ../sd-editor2d main
git worktree add -b feat/viewer3d ../sd-viewer3d main
git worktree add -b feat/geometry ../sd-geometry main
git worktree add -b feat/app-shell ../sd-app-shell main
git worktree list
```

| Agent | Directory | Branch |
|---|---|---|
| 0 | sd-foundation | feat/foundation |
| 1 | sd-backend | feat/backend |
| 2 | sd-processing | feat/processing |
| 3 | sd-editor2d | feat/editor2d |
| 4 | sd-viewer3d | feat/viewer3d |
| 5 | sd-geometry | feat/geometry |
| 6 | sd-app-shell | feat/app-shell |

Open each directory in a separate agent session and provide its complete prompt. Worktrees share Git history, not working files or uncommitted changes. Use mocks and fixtures until dependent implementations are merged. Do not assume another worktree's code is available.

## 5. Mandatory instructions for every agent

You are working inside a dedicated Git worktree on a feature branch.

- Read AGENTS.md and INSTRUCTIONS.md completely before implementation.
- Verify your current working directory and assigned branch before editing.
- Only modify files within your assigned ownership boundaries, including your own assumptions report.
- Do not switch branches, merge branches, rebase, or modify other worktrees.
- Do not modify shared contracts without explicit approval (Agent 0 establishes the initial contracts; subsequent changes require approval).
- Do not overwrite another agent's implementation.
- Use mocks and fixtures when another agent's implementation is not yet available.
- Use isolated test databases, Redis queue prefixes, and object storage prefixes.
- Do not stop, remove, or reset shared Docker infrastructure.
- Run all relevant tests before completing your task; report any tests blocked by missing dependencies.
- Commit your changes to your assigned feature branch. Do not commit secrets, local environment files or generated dependencies.
- Report changed files, commit hash, test results, integration requirements, assumptions, and unresolved dependencies.

The main repository will be integrated separately by the orchestrator.

## 6. Shared infrastructure and isolation

Reuse the existing RustFS container and shared MongoDB/Redis instances. Do not create a separate infrastructure stack per agent unless necessary. Keep unauthenticated prototype services local-only.

| Resource | Isolation rule |
|---|---|
| MongoDB | Separate database per agent/test run |
| Redis/BullMQ | Unique queue prefix per agent/test run; never flush shared Redis |
| RustFS | Separate bucket or prefix per agent/test run; never delete shared objects |
| Environment | Local ignored .env per worktree; commit only safe examples |
| Dependencies | Install separately in each worktree using its package lockfiles |
| Ports | Unique frontend/backend ports when running concurrently |

Use the environment variable names established by Agent 1 and the foundation. The API and worker for a given test run must use the same queue prefix, database and storage namespace. Copy required local configuration explicitly; ignored files are not automatically copied into worktrees. Never expose credentials in logs or commits.

## 7. Dependency and integration rules

Agent 0 owns shared contracts and package exports; Agent 1 owns backend manifests and lockfiles; Agent 6 owns frontend manifests and lockfiles. Other agents report required dependency changes to the owner/orchestrator rather than editing those files independently. Coordinate shared package dependencies with Agent 0/orchestrator. If an interface is missing, record the proposed change and use a contract-compatible mock where possible. Do not claim integration tests passed against mocks alone.

After agents finish and commit, the orchestrator reviews branches and merges sequentially from a clean main worktree:

```powershell
git merge --no-ff feat/geometry
git merge --no-ff feat/backend
git merge --no-ff feat/processing
git merge --no-ff feat/editor2d
git merge --no-ff feat/viewer3d
git merge --no-ff feat/app-shell
```

Resolve conflicts explicitly, reconcile manifests and lockfiles, and run relevant tests after each merge. Some integration tests may be blocked until dependent branches are merged; record these and rerun after integration. If an agent needs updated main before finishing, the orchestrator coordinates that update with the agent stopped; agents must not merge or rebase autonomously.

Final gate: clean installs and builds of shared/backend/frontend; unit and API tests; real DXF and raster end-to-end tests; RustFS uploads; job recovery; version conflicts; source reset; validation and resume. Record failures and incomplete features. Do not deploy publicly without authentication and appropriate security review.

## 8. Cleanup

Only after all required changes are merged and verified, inspect `git worktree list` and each worktree's status. Preserve uncommitted or unmerged work. From main:

```powershell
git worktree remove ../sd-foundation
git worktree remove ../sd-backend
git worktree remove ../sd-processing
git worktree remove ../sd-editor2d
git worktree remove ../sd-viewer3d
git worktree remove ../sd-geometry
git worktree remove ../sd-app-shell
git worktree prune
```

Do not force removal to bypass dirty-worktree warnings. Feature branches may be retained for review or deleted separately with `git branch -d` after confirming they are merged.
