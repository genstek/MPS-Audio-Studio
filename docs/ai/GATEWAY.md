# AI gateway (LAS-121 / LAS-165, issue #150) — architecture, threat model and operation

**Status:** server part implemented, **off by default**, tested only against a fake provider on the local computer with dummy keys. No provider has ever been called, no key exists in the repository, and the studio's UI does not use it yet: every remote provider still reads "Not connected". The consent screen is the next, separate slice.

## Trust boundaries
1. **Browser ↔ studio server.** Existing account session (ADR-003): `HttpOnly` cookie, `X-MPS-Request` header and `Origin` check on every POST. No anonymous use.
2. **Studio server ↔ provider.** HTTPS to one fixed host per provider (`server/ai/adapters.js`). No setting, request field or redirect can change the host.
3. **Provider answer ↔ studio.** Untrusted text. It is parsed, checked and rebuilt before it is returned, and it can never run anything.

Keys exist only in the server process (environment, filled from the host's secret store). The browser, the WKWebView app, project files, the database and the logs never contain one.

## Request flow
| Step | Endpoint | What happens |
|---|---|---|
| 1 | `GET /api/ai/capabilities` | "Configured" / "Not configured", allowed models and limits. "Configured" means a key is present here, not that the provider accepted it. |
| 2 | `POST /api/ai/prepare` | Checks provider, model and the request shape; answers with the recipient, the exact payload and a random approval code. **Nothing is sent.** |
| 3 | The person reads the payload and approves it (UI: next slice) | |
| 4 | `POST /api/ai/send` | Needs the code, the digest and the same request. The server recomputes the SHA-256 over provider, host, model, chat context, instructions, request and output limit. Any difference refuses the request. |

An approval works once, for five minutes, for one user in one session; any attempt uses it up. It is held in memory only, so a restart cancels open approvals. Run one server process, or approvals would have to move to shared storage.

The answer repeats the `contextKey`; the studio must drop it when the track, project or chain has changed since. EQ suggestions come back as validated `mps-ai-eq-proposal` payloads (`validateEqPayload`) and still need Preview and Apply by the user.

## What is sent
Only the `outboundPreview()` shape: the typed question, sample rate, channel count, duration, rounded measurements, stem count, chain revision and capability flags, plus the fixed instructions in `server/ai/gateway.js`. There is no field for audio, file names, projects or account data, and measurement fields accept numbers only. A person can still type something private in the question; that is why the exact text is shown first.

## Threats and controls
| Threat | Control | Test |
|---|---|---|
| Public or anonymous use of someone's key | Session required, per-user rate limits, daily request and token limits, daily server total | `tests/server/ai-gateway.test.js` |
| CSRF, DNS rebinding | Header and `Origin` checks; no CORS answers; loopback by default; a public address needs `MPS_COOKIE_SECURE=1` | same |
| SSRF | Fixed hosts, fixed paths, model allow-list, redirects refused | same |
| Changed or replayed request | Server-side digest, single-use code bound to user and session | same |
| Key or private text in logs | Keys in a closure; error messages are fixed texts; provider error bodies are discarded unread; the audit entry is only `ai_sent_<provider>` | same (log and data folder are searched) |
| Runaway cost | Upper bound booked before every attempt; replaced by the provider's own count when it gives one; retries (at most 2) only for 429/503/529, inside the same time limit; no retry after a timeout or cut connection | same |
| Prompt injection, tool calls | No tools are offered; an answer with a tool call is refused; answers may contain only text and bounded EQ proposals; claimed "measured" evidence is refused | same |
| Oversized or endless answer | 256 KB and one total time limit; closing the page cancels the provider request | same |
| Provider unavailable | A specific error; never a switch to another provider or to a made-up answer | same |

## Configuration (server environment)
The server refuses to start when the gateway is on and any of these is missing or malformed.

| Variable | Meaning |
|---|---|
| `MPS_AI_GATEWAY=1` | Turns the gateway on. Anything else: off. |
| `MPS_AI_MAX_OUTPUT_TOKENS` | 64–4096 |
| `MPS_AI_TIMEOUT_MS` | 1000–60000, all attempts together |
| `MPS_AI_DAILY_REQUESTS_PER_USER`, `MPS_AI_DAILY_TOKENS_PER_USER` | Per account and UTC day |
| `MPS_AI_DAILY_TOKENS_TOTAL` | Whole server and UTC day |
| `MPS_AI_<P>_KEY`, `MPS_AI_<P>_MODELS` | `<P>` is `OPENAI`, `ANTHROPIC`, `GEMINI` or `XAI`; comma-separated model ids. Both or neither. |

- Put keys in the host's secret store, never in a file in this repository, a command line or CI. Do not turn the gateway on in CI.
- The token limits are a brake, not a price limit: prices differ per model. Set a spending limit at the provider too.
- Rotate: replace the variable, restart, revoke the old key at the provider. Incident: unset `MPS_AI_GATEWAY`, restart, revoke.
- Counts per user and day are kept 90 days and deleted with the account; the server total has no user in it.

## Providers
Read from the vendors' reference pages on 2026-12-22. **Not verified by a live call.**

| Provider | Endpoint | Note |
|---|---|---|
| OpenAI | `POST api.openai.com/v1/responses` | `store: false` |
| Claude | `POST api.anthropic.com/v1/messages` | `anthropic-version: 2026-10-21` |
| Gemini | `POST generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` | The key goes in `x-goog-api-key`. The pages read show that header for another method on the same host and `?key=` for this one; confirm it at the first live test. The key is deliberately never put in the address. |
| Grok | `POST api.grok.com/v1/responses` | `store: false`; host as documented on docs.grok.com |

`store: false` asks a provider not to keep the response for later retrieval. It is not a promise of zero retention: check each provider's data terms before offering it to users.

## Native macOS app: Not configured
Nothing here runs inside the Apple app. A local helper needs signing, a Keychain access group and an authenticated XPC channel, and that has to be built and tested on a Mac. There is no loopback listener and no key hand-off to the WKWebView. Until then the app stays local-only.

## Not done
- Consent screen, provider choice in the chat and stale-answer handling in the UI.
- Any live call, real key, deployment or price table.
- Security review by a second person.
