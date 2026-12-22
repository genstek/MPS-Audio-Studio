# AI Co-Producer — M1 contract (LAS-120)

Status: M1 of epic LAS-118 (#107, #118). The chat is local only. It uses no AI model, makes no network
call and holds no key. It builds on ADR-005 (EQ proposal contract, preview coordinator, proposal
session) and on LAS-174 (original-vs-processed measurement).

## Module boundaries
| Module | Role |
| --- | --- |
| `src/ai/chat-contract.js` | `mps-ai-chat` v1. Provider registry, capability registry, case library, `buildChatContext()`, `contextKey()`, `outboundPreview()`, `validateReply()`. |
| `src/ai/local-responder.js` | "Local analysis (no AI model)". Matches the question against a fixed list of intents (keyword tables) and answers each one from measurements and the capability registry. |
| `src/ai/chat-session.js` | Chat history for this session only. One request at a time. Cancel, retry and clear. Changing the context invalidates the chat. |
| `src/AiCoProducer.jsx` | Toggle in the Master panel's `ai-coproducer` slot, plus the full-height drawer: provider selector, context facts, "Measure original vs processed", conversation log, composer. |

## Reply shape (`mps-ai-chat-reply` v1)
Each reply holds these fields:
- `explanation`: plain text.
- `evidence[]`: each entry has a `kind` of `measured`, `capability`, `case` or `unknown`. A `measured` entry must carry `provenance { source: original|processed, algorithm, scope }`.
- `actions[]`: each action has a `capability` id from the registry. It may set `executable: true` only for a capability that really has a validated apply path.
- `risks[]`, `unsupported[]` (planned or not available), `cases[]` (case-library ids).
- `context { projectId, mediaId, chainRevision }`.

Unknown fields are refused. So is any provider other than a connected one.

## Capability registry (truth table)
| Capability | Available | Executable from chat in M1 |
| --- | --- | --- |
| Master EQ | yes | Yes. Chat and Suggestions use validated EQ proposals and share a single preview slot. |
| Compressor, Space, Limiter | yes | no (manual) |
| Per-stem width (LAS-128) | yes | no (manual, Stems mixer) |
| Export sample-rate conversion | yes | no (Export dialog) |
| Master width / M-S, de-esser, dynamic EQ, multiband, automation | **no** | shown as "Planned · no processor available" (M5) |
| Per-section spectral and stereo analysis (original file) | yes | no (Analyze → Timeline) |

## Evidence and invalidation
- **Original:** comes from the Analyze dialog's report, and only when that report is for the current file.
- **Timeline:** when that report has a timeline, stereo and position answers quote the measured 2 s window, with its algorithm, window and hop as provenance. Markers the user marked as intentional are left out of the advice (peaks and clipping never are). The processed render has no timeline yet.
- **Processed:** comes from the chat's own `startRender(file, { mode: 'suggest' })`, the same render and analysis as Suggestions (LAS-174). It is valid only for the media id and chain revision it was measured on. If the settings change, it shows as "Out of date" and is not used.
- **Context key:** `projectId|mediaId|chainRevision`. When it changes:
  - a pending answer is cancelled and its late result is ignored;
  - earlier answers are marked "Out of date" and offer Retry;
  - replacing the file also cancels a running measurement.
- Preview uses the shared audio preview slot and does not modify the chain. Apply commits one undo step. Old EQ cards cannot apply after the project, track or chain changes.
- A timestamp or a marker from the original timeline can cue the playhead within the loaded track. Replacing the track invalidates older navigation buttons.

## Privacy boundary
- The chat context holds opaque ids, the decoded format (rate, channels, duration) and measurement numbers. It never holds the file name, bytes or samples.
- `outboundPreview()` is the only shape a future adapter may receive. It holds the typed text, rounded metrics and capability flags, and no chain body. M1 builds it only for tests and for the future consent screen. Nothing sends it.
- History lives in memory for this session only. Clear chat empties it. Nothing goes to `localStorage`, the project file or the server.

## Providers
OpenAI, Claude, Gemini and Grok are listed as "Not connected — integration in LAS-121", and Send is disabled while one of them is selected. No client-side API calls are made. A paid consumer subscription is not assumed to grant API access.

## Feature flags
None. The drawer is part of the normal studio, like the other LAS features. In every layout, the toggle sits in the Master panel's `data-slot="ai-coproducer"` mount point. That panel scrolls, so the toggle cannot widen the page or the header. The drawer opens as a full-height overlay on the right edge.

## Follow-ups (not in M1)
- **LAS-121:** server-side provider adapters, with a per-request consent preview of `outboundPreview()`, timeouts, cancellation and cost/error handling. All provider output goes through `validateReply()` and `validateEqPayload()`.
- **LAS-122:** a timeline of the processed render, and stem-aware comparison.
- **LAS-119 / LAS-123:** additional proposal capabilities and expanded QA coverage.
- **M5:** new DSP processors (master width, de-esser, dynamic EQ, automation), each in its own PR.
