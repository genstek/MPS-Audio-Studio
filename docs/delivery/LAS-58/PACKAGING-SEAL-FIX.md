# LAS-58 — development DMG resource-seal failure (issue #124)

## Observed (owner, 2026-11-27, Apple Silicon)
The development DMG from run 44881347579 (PR #120 head 288f42f6) would not open. macOS reported the app as damaged, and
`codesign --verify --deep --strict --verbose=4` returned `code has no resources but signature indicates they must be present`.
The installed SHA was not independently verified.

## Root cause
**Confirmed on macOS CI** ([run 46572854438](https://github.com/genstek/MPS-Audio-Studio/actions/runs/46572854438),
head `e68e7253`, macOS 15 runner, Xcode 16.4). See Evidence below.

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

## Second defect found by the new checks: the CI app was arm64 only
The same run showed that the CI app was **not universal**: `lipo` reported `Non-fat file ... architecture: arm64`, and
`verify-dev-dmg.sh` failed with `FAIL: DMG app lacks x86_64 (has: arm64)`.

- `xcodebuild -destination 'platform=macOS'` matched two "My Mac" destinations (arm64 and x86_64). xcodebuild used the
  first one, and Xcode 16.4 compiled only `normal arm64`.
- The old workflow never checked architectures, so the DMG was named "universal" without being universal. The
  universal result in `BUILD-2026-11-02.md` was produced on macOS 14 with Xcode 15.4.
- The DMG the owner installed (run 44881347579, macOS 15 runner) was probably arm64 only as well. This was not
  checked. It did not matter on Apple Silicon, but such a build cannot run on the Intel Ventura QA Mac.
- Fix: the Debug macOS build in CI and in `build-macos.sh` now uses `-destination 'generic/platform=macOS'` ("Any Mac"),
  like the Release path already did. `AssetServerTests` still runs on the concrete destination.

## Evidence
- Development environment: Linux. I ran `bash -n` and `shellcheck -S warning` on all changed scripts and parsed the
  workflow YAML. Nothing macOS-specific could run there.
- macOS CI, [run 46572854438](https://github.com/genstek/MPS-Audio-Studio/actions/runs/46572854438) (head `e68e7253`):
  - Raw Xcode output before sealing: no `Contents/_CodeSignature`. Main executable
    `CodeDirectory ... flags=0x20002(adhoc,linker-signed)`, `Sealed Resources=none`, `Info.plist=not bound`.
    `MPSMac.debug.dylib` and `__preview.dylib` are also only linker-signed. `codesign --verify --deep --strict`:
    `code has no resources but signature indicates they must be present`. This is the owner's error, so the root
    cause is reproduced from a clean checkout.
  - After `seal-dev-app.sh`: two nested dylibs signed, then the bundle. `CodeDirectory flags=0x2(adhoc)`,
    `Sealed Resources version=2 rules=13 files=11`, `valid on disk`, `satisfies its Designated Requirement`.
  - `verify-dev-dmg.sh`: `hdiutil verify` VALID. Strict verification passed on the mounted app and on the copy taken
    out of the image. It then failed on the architecture check (arm64 only, see above). This is correct
    fail-closed behaviour: no `apple-development-builds` artifact was uploaded, only `apple-signature-diagnostics`.
  - The launch smoke did not run in this run, because packaging failed first.
- macOS CI after the universal fix, [run 46573638898](https://github.com/genstek/MPS-Audio-Studio/actions/runs/46573638898)
  (head `4dcaf5f7`, built merge commit `a5f77408`, macOS 15.8.2 arm64 runner, Xcode 16.4): **all steps PASS**.
  - Universal build: Xcode linked both `Objects-normal/arm64` and `Objects-normal/x86_64` with `lipo -create`.
    Executable archs `x86_64 arm64`, minos 13.0 on both slices.
  - Raw output still linker-signed, `Sealed Resources=none`, verify FAIL (recorded only; third reproduction).
    `spctl --assess` on the raw app: `rejected`.
  - Sealed: `flags=0x2(adhoc)`, `Sealed Resources version=2 rules=13 files=11`, `valid on disk`.
  - DMG: `hdiutil verify` VALID. The mounted app and its copy pass strict verification. Archs, minos and WebAssets
    checks pass.
  - Launch smoke on the copy taken out of the DMG: PASS. The `MPSMac` process listened on `127.0.0.1:64050`, was still
    running 5 s later, and there was no crash report.
  - `shasum -a 256 -c`: OK for `MPS-Audio-Studio-development-universal-adhoc-4dcaf5f7473a.dmg`
    (`7227ab17…afbf9`), `MPSMac-dev-adhoc-4dcaf5f7473a.zip` and `MPSiOS-simulator-only-4dcaf5f7473a.zip`.
  - The `apple-development-builds` artifact was uploaded with `PROVENANCE.txt`, `SHA256SUMS.txt` and
    `SIGNATURE-DIAGNOSTICS.txt` (14-day retention).
- Still **not** verified: Gatekeeper acceptance of a browser-downloaded copy (not notarized), offline launch, sandbox
  behaviour on Ventura hardware, and UI/audio QA. Owner MacBook QA (Apple Silicon and Intel Ventura) is PENDING. Use
  the artifact from the run on this PR's final head.
