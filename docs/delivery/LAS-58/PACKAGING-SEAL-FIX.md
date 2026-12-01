# LAS-58 — development DMG resource-seal failure (issue #124)

## Observed (owner, 2026-11-27, Apple Silicon)
The development DMG from run 44881347579 (PR #120 head 288f42f6) would not open. macOS reported the app as damaged, and
`codesign --verify --deep --strict --verbose=4` returned `code has no resources but signature indicates they must be present`.
The installed SHA was not independently verified.

## Root cause
**Hypothesis, to be confirmed by the PR #126 Apple CI evidence below.**

- The CI build uses `CODE_SIGNING_ALLOWED=NO`.
- On arm64 the linker still writes an ad-hoc ("linker-signed") signature into each Mach-O. Xcode creates no bundle
  seal (`Contents/_CodeSignature/CodeResources`).
- The signature therefore refers to resources that nothing seals.
- The old workflow copied the app with `ditto` and built the DMG. It never ran `codesign --verify`, so CI stayed green
  even though the artifact was broken.

The workflow step **Record raw build signature (evidence only)** runs `scripts/apple/diagnose-app-signature.sh` on the
raw Xcode output before sealing. Its output is in the job log and in `SIGNATURE-DIAGNOSTICS.txt` inside the artifact.

## Fix
| File | What it does |
| --- | --- |
| `scripts/apple/seal-dev-app.sh` | Ad-hoc seals the **staged copy** after all resources are final. It signs nested Mach-O first (for example Xcode Debug `*.debug.dylib`), then the bundle with `apple/Mac.entitlements`. It does not use `--deep` and does not enable the hardened runtime: with ad-hoc signing, library validation would reject the Debug dylibs. It fails if `CodeResources` is missing, if resources are not sealed, or if the executable is still only linker-signed. Then it runs `codesign --verify --deep --strict`. |
| `scripts/apple/verify-dev-dmg.sh` | Runs `hdiutil verify`. Strictly verifies the app on the read-only mounted image and a copy taken out of it, with the same seal checks. Checks that arm64 and x86_64 are present, `minos` is 13.0 on each slice, and `WebAssets/index.html` exists. It can keep the extracted copy. |
| `scripts/apple/smoke-launch-app.sh` | Launches the app copied out of the DMG. It passes only if the process starts, opens its loopback asset server, is still running afterwards, and leaves no crash report. |
| `scripts/apple/diagnose-app-signature.sh` | Records the signature state for evidence. Never fails. |
| `scripts/apple/package-dev-macos.sh` | The local owner build uses the same seal and verification, and writes `SIGNATURE-DIAGNOSTICS.txt` next to `PROVENANCE.txt`. Output folders end in `-DEV-ADHOC`. |
| `.github/workflows/apple-build.yml` | Packaging only; build and test steps are unchanged. Order: raw-signature evidence → seal → DMG → verify the DMG copy → launch smoke → SHA-256 of every artifact → `PROVENANCE.txt` (PR head SHA, merge SHA, run URL, Xcode, architectures, minos, signature). Artifact names include the head SHA. If any check fails, the job fails and `apple-development-builds` is not uploaded; only `apple-signature-diagnostics` is. |

`package-macos.sh` (Developer ID signing and notarization) is unchanged and remains the only production path.

## Limits
- Ad-hoc sealing makes the bundle internally consistent for development. It is **not** Developer ID signing and **not**
  notarization. A DMG downloaded in a browser is quarantined, and Gatekeeper treats it as an unnotarized app.
- Do not remove quarantine, disable Gatekeeper, or re-sign a downloaded app. A "damaged" message means the seal is
  broken: rebuild from a CI run where these checks passed.
- The launch smoke shows that the bundle starts. It is not UI, audio or device QA.
- CI cannot disable networking, so the offline-launch gate is still owner QA.
- Sandbox entitlements under ad-hoc signing have not been checked on Ventura hardware.
- Owner MacBook QA (Apple Silicon and Intel Ventura) is still **PENDING**.

## Evidence
- Development environment: Linux. I ran `bash -n` and `shellcheck -S warning` on all changed scripts and parsed the
  workflow YAML. Nothing macOS-specific could run there.
- macOS: Apple build validation for PR #126. The run link and results will be recorded here once it has finished.
