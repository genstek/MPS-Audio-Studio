# AI provider boundary (LAS-121 / LAS-165) — refs #107, #112

Three separately reviewable slices. Slice 1 and the server gateway of slice 2 are implemented; the gateway is off by default and has never called a provider ([GATEWAY.md](GATEWAY.md)). The native helper and slice 3 (consent UI) are design only.

## Slice 1 — mock-backed adapter contract (implemented)
`src/ai/providers/contract.js`, `src/ai/providers/mock-adapter.js`, `tests/unit/ai-providers.test.js`.
- One contract for OpenAI, Anthropic, Gemini and Grok (`openai`, `anthropic`, `google-gemini`, `xai-grok`).
- **Configuration:** `providerId`, `model`, `mode`, `timeoutMs` (1–60 s), `maxOutputTokens`. Unknown fields and any credential-like field name are refused. `mode: 'live'` throws `live-disabled`.
- **Request:** only the `outboundPreview()` shape (typed text, rounded metrics, capability flags). Extra fields, samples and file names are refused; the file name has no field.
- **Cancellation/timeout:** `AbortSignal` and `timeoutMs`; both release timers and the in-flight count.
- **Errors:** `ProviderError` with `code` (`invalid-config`, `invalid-request`, `consent-required`, `consent-mismatch`, `live-disabled`, `cancelled`, `timeout`, `rate-limited`, `unavailable`, `invalid-response`) and `retryable`.
- **Output:** vendor-shaped synthetic payload → text → JSON → `validateReply(reply, { requireConnected: false })`. Providers get no privileged path; executable EQ still needs `validateEqPayload()`.
- **Consent (in-process model only):** `grantConsent()` binds one provider to one exact request digest, single use. The digest is a non-cryptographic stand-in; slice 3 must use SHA-256 over `canonicalJson`.
- Provider rows in `PROVIDERS` remain "Not connected". No UI change.

## Slice 2 — server gateway (implemented, off by default) and secure macOS helper (design, gated)
- The web/app process never holds a provider credential. Credentials live in the macOS Keychain (helper) or an authenticated server-side gateway (iOS), never in the project file, `localStorage` or the repo.
- The helper/gateway accepts only the validated request shape plus the consent digest, applies the timeout/size limits above, and returns text for the shared validators.
- Transport: local XPC / loopback with per-launch secret for the helper; TLS plus the existing account session (ADR-003) for the gateway. Apple signing and entitlements: see ADR-004 and `apple/`; unverified here (no macOS runner).
- Gateway: `server/ai/`, `tests/server/ai-gateway.test.js`, [GATEWAY.md](GATEWAY.md). Helper: not started.
- Needs owner decisions: real keys, gateway host, limit values.

## Slice 3 — per-request consent UI and enforcement (design, gated)
- Before every send, show the exact `outboundPreview()` JSON and the provider name; Send requires an explicit action. No "remember" setting in the first version.
- Consent is bound to provider + SHA-256 of the canonical request, single use, expires with the chat context key; any change to text or context invalidates it.
- The gateway already re-verifies the digest independently of the UI.
- Needs UX review (docs/UX_DESIGN.md).

## Limitations
No vendor SDK is used and no live response was verified; the gateway follows the vendors' reference pages. Not QA'd by the owner. Jira QA cases/plans/executions and release acceptance are left to Gennady.
