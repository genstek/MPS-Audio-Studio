# LAS-120 — AI Co-Producer M1: local interactive chat

Epic [LAS-118](https://genstek69.atlassian.net/browse/LAS-118). GitHub issues #107 (spec and acceptance) and
#118 (re-dispatch). Queue: #112. Contract and module boundaries: [docs/ai/CO_PRODUCER_CONTRACT.md](../../ai/CO_PRODUCER_CONTRACT.md).

## Recovery baseline

The two earlier automated runs reported finished work, but neither branch exists on the remote:

- `claude/issue-107-20261112-2059`;
- the branch of the run for #118.

None of their code was available. This slice was built fresh from `main` @ `b059f1e`, after LAS-174
(#116) and UI 2.0 Stage 2 (#110).

## What works

- **Entry and drawer.** An **AI Co-Producer** button in the masthead of Classic and layouts A–D opens a
  non-modal drawer. Keyboard support: Enter sends, Shift+Enter adds a line, Escape closes and returns focus
  to the button. Focus goes to the message box on open. The drawer can be widened.
- **Conversation.** Multi-turn and session-local, with roles, timestamps and a pending stage. It supports
  Cancel, Retry and Clear chat. Closing and reopening the panel keeps it.
- **Local analysis mode** (the only mode). Answers are deterministic and use only on-device measurements:
  - the processed-chain `suggest` render from LAS-174: original + processed, `mps-analysis-1`;
  - the timeline, `mps-timeline-1`;
  - the WAV header.

  Topics: overview, loudness, tonal balance, stereo, sample rate, vocal, a time position, capabilities.
  Anything else is declined honestly. With no track, no measurement or silent audio, the reply says so and
  recommends nothing.
- **Providers.** OpenAI, Claude, Gemini and Grok are listed as *Not connected — integration in LAS-121*
  and are disabled. Nothing is called; the session refuses to send to them.
- **EQ cards.** These use the validated proposal contract with Preview (B) / Current (A) at matched level,
  End comparison, Apply as one undo step, Reject and Undo. They preview under a new owner, `ai-chat-eq`,
  so the chat and the Suggestions panel can never override each other.
- **Other processors.** Compressor, limiter, space, per-stem width and export format are shown as manual.
  Master width, de-esser, dynamic EQ and section EQ are shown as planned. None gets an Apply button.
- **Stale answers.** A change of project, track, stems or settings cancels a pending answer, which is shown
  as stale. Earlier answers are permanently marked out of date, and their actions are disabled. Late
  answers are dropped.
- **Privacy.** A request contains only whitelisted context and the typed text, with file and project
  names redacted to `[track]`. It never contains audio, files or names. The checked request is shown under
  "Privacy". Nothing is stored or sent.

## What is deferred

- Live providers and consent: LAS-121.
- Section- and band-aware stereo and mono metrics, and per-stem measurements: LAS-122.
- Proposals for other modules: LAS-119.
- Native WKWebView and Ventura QA, and long sessions: LAS-123.
- New DSP (width, M/S, de-esser, dynamic EQ, section automation): M5.
- See "Limits" below for known gaps.

## Files

New:

- `src/ai/chat-contract.js`, `capabilities.js`, `case-library.js`, `chat-context.js`, `chat-session.js`,
  `local-responder.js`, `candidate-ab.js`, `media-id.js`
- `src/AiCoProducer.jsx`, `src/ai-coproducer.css`
- `tests/unit/ai-chat-contract.test.js`, `ai-local-responder.test.js`, `ai-chat-session.test.js`,
  `ai-candidate-ab.test.js`
- `tests/e2e/ai-coproducer.spec.js`
- `docs/ai/CO_PRODUCER_CONTRACT.md`, this note, `docs/screenshots/LAS-120/`

Changed:

- `src/main.jsx` — mounts the hook, the masthead button and the drawer; the `ai-coproducer` slot comment.
- `src/ai/preview-coordinator.js` — adds the owner `chat: 'ai-chat-eq'`.
- `src/styles.css` — compact header-tool spacing from 1001 to 1199 px (see below).

`SuggestionsPanel.jsx` is not changed.

## Header width (LAS-169)

The new button reads "AI" between 761 and 1279 px, and keeps the accessible name "AI Co-Producer". From
1001 to 1199 px the header tools use a compact spacing.

I measured the page against `main` in this container: Classic and layouts A–D, 23 widths from 761 to
1920 px, and 3 heights (450, 768, 1080).

- With the branch, the page is never wider and the header never taller than on `main`.
- From 1001 to 1050 px the branch is 40 px narrower than `main`.

## Commands and results

Run on Linux, headless Chromium 1243 (`PLAYWRIGHT_EXECUTABLE_PATH=/opt/pw-browsers/chromium`), Playwright 1.64.1.

| Check | Where / head | Result |
| --- | --- | --- |
| `npm ci` | local | exit 0 |
| `npm run lint` | local, `27cb9cf` and `a7fb190` | exit 0 |
| `npm run test:unit` | local `main` `b059f1e` (baseline) | 540 passed, 9 skipped |
| `npm run test:unit` | local `27cb9cf`; CI `27cb9cf` | **627 passed, 9 skipped** (+87 new: contract 26, local responder 40, session 13, candidate A/B 8) |
| `npm run build` | local `27cb9cf` | exit 0. Main bundle 563.75 kB (gzip 176.24 kB) against 507.91 kB (gzip 157.22 kB) on `main`. The over-500 kB warning already appears on `main`. |
| `tests/e2e/ai-coproducer.spec.js` | local `a7fb190` | **8/8 passed**; the stale-answer test passed 3/3 repeats with 2 workers |
| Full `npx playwright test --trace off` | CI `27cb9cf` (run 46578512790) | 243 passed, 20 skipped, 1 failed |
| Full `npx playwright test --trace off` | local `27cb9cf`, 2 workers | 229 passed, 20 skipped, 15 failed |

**The one CI failure** was my own stale-answer test. Decoding its 150 s fixture took longer than the 5 s
expect timeout on the runner. It is fixed in `a7fb190`: a 90 s fixture and an explicit 30 s load wait.
The CI results for `a7fb190` and later heads are in the PR.

**The 15 local failures:**

- **13 layout and overflow checks.** These are build-version 1024×768, LAS48-coverage ×5, LAS51-layout ×2
  and studio-layout 1024×768 ×5.
  - They are pre-existing in this container, which has no macOS/Segoe fonts and maps sans-serif to Inter.
  - Unmodified `main` fails the same specs here: 14 failures, a superset of these 13.
  - All of them pass on CI with the branch.
- **The stale-answer test.** Same fixture timeout as on CI; fixed.
- **`analysis.spec.js` LAS-26 main-thread long task.** 345 ms against a 200 ms limit under two-worker
  contention. It passes when run on its own (`--workers 1`) and passes on CI.

Not run:

- Manual macOS Ventura (2017 Intel) / WKWebView check — **NOT_RUN** (no macOS here).
- Listening — **NOT_RUN**. The UI tests prove which settings reach the chain, not audio quality.

## Limits

- Topics are a fixed table, one topic per message. A question that mixes topics gets the first match.
- Tonal suggestions keep the LAS-174 rules: whole-file octave averages and cuts only.
- Section answers use the timeline of the original file, not the processed render.
- The engine has one shared preview trim. Opening or closing the Suggestions panel during a chat A/B
  resets it, so the chat's level match is lost until Preview (B) is pressed again. Making the trim aware
  of its owner is follow-up work.
- The chat duplicates the Suggestions A/B rules in a framework-free module (`candidate-ab.js`). Moving
  `SuggestionsPanel` onto it is a follow-up, so this PR does not change Suggestions.
- Stem files are counted, not measured.

## Manual check — macOS Ventura 13 (Intel), not run

1. Run `npm ci && npm run dev`, open in Safari/Chrome at 761×450 and at full screen.
2. Press **AI Co-Producer** and ask “How loud is it?” without a track. The reply must say that no track is
   loaded and recommend nothing.
3. Import a WAV. Ask “What do you know about this track?”, then “How loud is it?”. Compare the original
   LUFS value with **Analyze**.
4. Ask “Any tonal problems?”. On an EQ card:
   - Preview (B), then Current (A): listen at matched level;
   - Apply: the mixer EQ shows the cut;
   - Undo: the settings are restored.
5. Change a knob. The card shows *Out of date* and its buttons are disabled.
6. Ask a measured question and press Cancel, or replace the track while it runs. The answer shows as
   cancelled or stale, and no answer appears for the old track.
7. Open **Privacy**. The request shows `[track]` instead of the file name.
8. Clear chat. Reload the page: no conversation is restored.
