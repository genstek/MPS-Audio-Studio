# Reconciliation of draft PRs vs main 817e04e (issue #147)

Method: for each draft head, a throw-away merge commit (`git merge-tree` of `main` 817e04e + PR head) was built locally;
`npx vitest run` and `npx eslint .` were run on it (Linux, Node from CI image). Main itself: 40 files, 573 passed / 9 skipped, lint clean.
Playwright E2E, Apple build and macOS native QA were NOT run locally (no browsers/macOS here); PR heads' own CI (`test`, `apple-build`) was green on old base e943730.

| PR | Head | Merges clean on main | Unit (merged) | Lint | Scope delivered | Unmet / gap |
|----|------|----|----|----|----|----|
| #138 LAS-122/173 | 8253849 | yes | 575 pass | ok | `buildMeasurementContext` in `src/analysis-report.js` (+tests), embedded in report | Nothing consumes it (grep: only report). Assistant provenance + stale checks missing |
| #139 LAS-127 | c89fbf0 | yes | 577 pass | ok | Convert Apply/Undo, `convert-settings.js`, e2e | Mixed-rate stems and verified lossless format matrix not addressed |
| #140 LAS-128 | 4030d91 | **NO** – conflict in `src/LayoutDock.jsx` (overlaps #144) | n/a | n/a | per-stem width UI/doc | Needs rebase onto #144 before any depth/section work |
| #141 LAS-170/45/46/75/76 | 2a07319 | yes | 573 pass | ok | CSS-only slim sliders (+9 lines) | Only LAS-170 styling; no overflow fix, no mastering workflow controls |
| #142 LAS-121/165 | d66b79a | yes | 593 pass | ok | Provider contract + mock adapter + doc | No server-side consent contract; not wired to UI |
| #143 LAS-161-164 | 23b93eb | yes | 582 pass | ok | task/session model, synthetic data, `DevAgentsPanel` | Panel not mounted anywhere (grep); no Codex/Claude/Cursor mock adapters |

Verdict: #138, #139, #141, #142, #143 are safe, non-overlapping, partial. Merge order is the owner's call; none was merged.
I cannot push to those branches (token scoped to this branch), so no existing branch was updated.

## Dependency-ordered follow-ups (each = separate PR, none started here)
1. Measurement context -> Assistant (after #138): include context + provenance (file id, analysis version, window) in chat requests; reject/flag stale context when processed chain/source changes.
2. Mixed-rate stems + lossless format matrix (after #139): resample stems to session rate (see `src/resample.js`), matrix of WAV/AIFF/FLAC x 16/24/32f verified by decode round-trip.
3. Responsive overflow + mastering workflow controls (after #141, #144).
4. Server-side provider/consent contract (after #142): mock-only tests, no secrets or live calls.
5. Mount read-only DevAgentsPanel + mock Codex/Claude/Cursor adapters (after #143): no exec, no network.
6. Per-stem depth/section analysis: blocked until #140 is rebased and #144 stabilises.

## Other items (evidence only, no changes)
- #130 LAS-72: no timeout log located; recent timeouts were Linux CI and fixed (see issue comment). NOT_REPRODUCED; needs a run ID from owner.
- #122: historical CI triage; main `tests` last green per #130 report. #124 LAS-58: addressed by merged #126 (ad-hoc seal, verify, launch smoke); native QA is owner's.
- LAS-175/#121: tests merged, NOT_REPRODUCED, native QA with owner. LAS-166: hold for reproduction.
- #56 DSP expansion and LAS-38 VST/AU: gated; next slices must come from `docs/MASTERING_DSP_EXPANSION.md` and an ADR, none invented.
- Jira: no access here. Issues #129-136 embed only generic scope ("verify Jira scope") plus links to LAS keys; acceptance criteria themselves are not in the issues. Gap: owner must supply LAS-120/121/122/127/128/161-165/170 criteria. #112 queue checkboxes are unchanged. No epic or manual QA marked done.
