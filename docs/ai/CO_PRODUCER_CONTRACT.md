# AI Co-Producer — M1 contract (LAS-120)

Status: M1 of epic [LAS-118](https://genstek69.atlassian.net/browse/LAS-118). Builds on [ADR-005](../ADR-005-ai-co-producer.md)
(EQ proposal contract, single-owner preview, proposal freshness) and on LAS-174 (Suggestions measure the processed chain).
Tracking: GitHub issues #107 (spec) and #118 (re-dispatch).

M1 is a working **local** conversation. No model is connected, nothing is sent over the network, and no
setting changes unless the user presses **Apply** on an EQ card.

## What the user gets

- **AI Co-Producer** button in the masthead, in Classic and layouts A–D. It opens a non-modal drawer on the
  right edge, over the studio. The drawer sits below editor windows, menus and help popovers, adds no page
  overflow and moves no control.
- Between 761 and 1279 px the button reads "AI" (accessible name "AI Co-Producer"), and from 1001 to
  1199 px the header tools use a compact spacing. Measured against `main` in Classic and A–D at 23 widths
  × 3 heights, the page is never wider and the header never taller.
- A multi-turn, session-local chat:
  - roles, timestamps and a pending stage ("Measuring this track with your current settings…");
  - Cancel, Retry, Clear chat, and **Wide** to widen the drawer;
  - Enter sends, Shift+Enter adds a line, Escape closes and returns focus to the button;
  - example questions when the chat is empty.
- Mode label **Local analysis (no AI model)**. The Provider selector lists OpenAI, Claude, Gemini and Grok as
  *Not connected — integration in LAS-121*. Those options are disabled.
- A context line: decoded sample rate, channels, duration, stem count, settings revision, and what has
  been measured.
- Replies with separate parts:
  - **explanation**;
  - **evidence**, each item with provenance: Original or Processed, sample rate, algorithm version. Time
    markers carry a **Go to** button that seeks the player;
  - **actions**;
  - **risks and alternatives**;
  - **not available yet**;
  - **case references**;
  - **limits**.
- **EQ cards** (the only executable action): Preview (B), Current (A) at matched level, End comparison,
  Apply as one undo step, Reject, and Undo after Apply.
- **Privacy preview:** the checked request a provider *would* receive for the last message.

## Module boundaries

| Module | Role | React? |
| --- | --- | --- |
| `src/ai/chat-contract.js` | `mps-ai-chat` v1. Request builder (whitelisted context, file-name redaction, `findPrivateData`), response validator, provider list | no |
| `src/ai/capabilities.js` | Capability registry `mps-ai-capabilities-1`: `executable`, `manual` or `planned` per processor | no |
| `src/ai/case-library.js` | Case library `mps-cases-1`: real cases as reasoning patterns, each with a stated limitation and a source doc | no |
| `src/ai/chat-context.js` | Context facts from app state, fingerprint (project, track, stems, settings), change detection | no |
| `src/ai/local-responder.js` | Local mode: bounded topic table, deterministic answers, the provider that measures on demand (cancellable) | no |
| `src/ai/chat-session.js` | Conversation state machine: send, cancel, retry, clear, invalidation, action outcomes | no |
| `src/ai/candidate-ab.js` | Level-matched A/B of one EQ candidate over the shared preview slot | no |
| `src/ai/media-id.js` | Opaque per-File media id (never the name or bytes) | no |
| `src/AiCoProducer.jsx`, `src/ai-coproducer.css` | `useCoProducer` hook (session lives with the studio), toggle, drawer | yes |

Reused unchanged:

- `eq-proposal.js` (validation, merge, guards);
- `proposal-session.js` (freshness, one-step Apply);
- `preview-coordinator.js` (gains the owner `chat: 'ai-chat-eq'`);
- `suggestions.js` (`buildSuggestions`, A/B trim rules);
- the render worker's `suggest` and `match` modes;
- the analysis worker's timeline;
- `readWavHeader`.

`main.jsx` only mounts the hook, the toggle and the drawer. `SuggestionsPanel.jsx` is not modified.

## Conversation contract (`mps-ai-chat` v1)

**Request** (built by the app):

```
{ schema, version, kind: 'request', id, provider,
  context: { projectId, mediaId, chainRevision, sampleRate, channels, durationSeconds, stemCount,
             chain: { eq: { enabled, mode, activeBands }, compressor, limiter: { enabled, ceiling }, space },
             measurements: { original, processed, timeline } },
  history: [{ role, text }] (≤ 6, redacted), text (≤ 2000, redacted) }
```

- Context fields are copied from a whitelist; anything else is dropped.
- File names (track and stems) that the user types are replaced by `[track]`, in the text and in the history.
- `findPrivateData` refuses the request if binary data, a File/Blob, a function, a private key (`name`,
  `file`, `path`, `samples`, …) or a file name remains.

**Response** (untrusted, local or remote):

```
{ schema, version, kind: 'response', requestId, provider, intent,
  context: { projectId, mediaId, chainRevision, sampleRate },
  explanation, evidence[{ id, label, value, measuredOn, source, algorithm, sampleRate, atSeconds }],
  actions[{ id, title, capability, status, detail, risk, filters, proposal }],
  risks[], unsupported[{ capability, reason }], cases[caseId], limitations[] }
```

`validateChatResponse` refuses a response in any of these cases:

- unknown fields, or text over the length limits;
- an unknown topic, case or capability;
- evidence without a known `measuredOn` or `source`;
- another request id or another provider;
- a context that is not the request's.

It also enforces the capability registry:

- An action is `available` only for an `executable` capability (today only `master-eq`), and it must
  carry an EQ proposal.
- That proposal is revalidated with `validateEqPayload`. Its base must equal the request's settings
  revision, project and track.
- `manual` and `planned` actions may not carry a proposal.

The local mode passes through the same check, so it has no privileged path.

## Capability registry (exact M1 support)

| Capability | Status | In the chat |
| --- | --- | --- |
| Master parametric EQ | **executable** | Measured EQ proposals with Preview (B) / Current (A) at matched level, Apply (one undo step), Reject, Undo |
| Compressor, Limiter, Space | manual | Explained; the user sets them in their editors (proposals → LAS-119) |
| Per-stem width with protected bass | manual | Explained; set by hand in the Stems mixer (LAS-128 slice 1) |
| Export sample rate / bit depth | manual | Explained; set in the Export dialog |
| Master width / M/S, de-esser, dynamic EQ, section EQ/automation | planned | "Planned · no processor available", no Apply (M5 DSP) |
| Automatic pan correction | planned | Never offered: an intentional pan is not a defect |
| Per-stem measurements in chat | planned | LAS-122 |
| External AI model replies | planned | LAS-121 |

## Local mode

- **Topics.** One topic per message, first match in a fixed table: overview, loudness, tonal balance,
  stereo, sample rate, vocal, section/time, capabilities, unknown. The table includes a few Russian
  stems. Out-of-scope requests such as lyrics, poems or jokes are declined.
- **Measurements.** Only what the topic needs, only for the track and settings the request names, and
  every measurement can be cancelled:
  - the render worker's `suggest` render: original plus processed analysis (`mps-analysis-1`), cached
    per track and settings revision;
  - the timeline (`mps-timeline-1`), taken from the Analyze dialog when present;
  - the WAV header, for the file's own sample rate and bit depth.
- **Truthfulness.**
  - Every number shown is the report's own number.
  - Without a track, a measurement or a supported processor, the reply says so and recommends nothing.
  - Silent audio (RMS below −70 dBFS) gets no recommendation.
  - Whole-file correlation is never presented as proof of mono safety.
  - Upsampling is never presented as adding content.
- **Determinism.** The same question and measurements give the same answer. Proposal ids are random
  opaque ids.

## Freshness, cancel and stale answers

- **What a reply is tied to.** Each reply records the context fingerprint: project, track, stem count and
  settings revision.
- **When the context changes:**
  - a pending reply is aborted, including its worker job, and marked *stale* with the reason;
  - every earlier reply is marked *outdated*, permanently, so its actions stay disabled even after an
    Undo returns to the same revision;
  - a project or track change adds a notice in the chat.
- **Late answers.** An answer that arrives after a cancel or a context change is dropped. No stale answer
  can reach a new project or track.
- **Closing the panel** ends any A/B. Nothing keeps sounding from a hidden panel. The conversation is kept.
  A pending answer keeps preparing and the button shows a dot; the user can cancel it after reopening.
- **Preview ownership.** The chat previews under its own owner, `ai-chat-eq`, so it and the Suggestions
  panel (`ai-eq`) can never take over each other's preview. A reference preview or Compare reset ends the
  chat's A/B and its trim at once.
- **Shared level-match trim.** The engine has one preview trim. The chat sets it only while its own A/B
  runs, and closing or clearing the chat never resets it otherwise.
- **Known limitation.** The Suggestions panel resets that trim when it opens or closes. If the user opens
  or closes Suggestions during a chat A/B, the chat's level match is lost until Preview (B) is pressed
  again. Making the trim aware of its owner is follow-up work (LAS-123).

## Privacy boundary

- Raw audio, stems, file bytes and file names are never part of a request.
- Nothing is sent anywhere in M1. The test suite checks that no request leaves `127.0.0.1` during a
  conversation.
- The conversation lives only in memory: not in localStorage, the project file or a log. **Clear chat**
  removes it.
- No secrets exist in the frontend, the repository or the project files.
- Future providers (LAS-121):
  - they will receive only the checked request;
  - the user must preview and consent per request before anything is sent;
  - keys stay server-side.

## Feature flags

None. The feature is local, read-only until Apply, and has no network path. External providers are
disabled in the selector, and `chat-session` refuses to send to a provider that is not connected.

## Follow-on work (not in M1)

- **LAS-121 — providers.**
  - Server-side adapters for OpenAI, Claude, Gemini and Grok, with models verified from official docs at
    implementation time.
  - Protected server-side secrets.
  - Per-request consent showing the exact checked request.
  - Timeouts, cancellation, rate and cost limits.
  - Provider output through `validateChatResponse`.
  - Mocked contract tests.
- **LAS-122 — measurement context.**
  - Section-aware, band-aware stereo and mono metrics.
  - Per-stem measurements and source hash.
  - Uncertainty and alternative interpretations.
- **LAS-119 / LAS-123 — actions and QA.**
  - Proposals for other existing modules (compressor, limiter, space) once each has a validated schema.
  - A migration of `SuggestionsPanel` onto `candidate-ab.js` to remove the duplicated A/B logic.
  - Long-session, Save/Reopen and native WKWebView checks.
- **M5 — DSP PRs.** Master or band width and M/S, de-esser, dynamic EQ, section automation. Each needs its
  own approved processor before the chat may offer it.
