# Feasibility: hosting AU and VST3 plugins

Issue #56, item 9. Date: 2026-12-24. A study only: no code, no plugin was loaded, nothing was run on a Mac. It builds on [LAS-37](../delivery/LAS-37/README.md) (design and a tested bridge with stand-in plugins) and adds what [ADR-004](../ADR-004-apple-packaging.md) changed: there is now a native macOS app. Statements with a number come from the sources below; the rest is judgement and marked so.

## Answer

- **In the browser: not possible.** A web page cannot load native code. This stays so for the web studio.
- **In the Mac app: possible for Audio Units, and the smallest useful step is offline rendering through one AU.** Apple describes that the system loads them in a separate process since macOS 11 [1]. If this holds for our app, the hardest part of LAS-37, crash isolation, need not be written.
- **VST3 in the Mac app: possible, but larger.** The licence is no longer an obstacle [4]. We would need our own host code and our own separate process.
- **On iPhone and iPad: only AUv3 extensions** could be considered. Not part of this proposal.
- **Recommendation:** do not start before the open Mac checks of the app are done. Then a spike of a few days (estimate) with Apple's own built-in Audio Units, with the go / no-go criteria below.

## Ways compared

| | A. AU in the Mac app | B. VST3 in the Mac app | C. Local bridge for the browser (LAS-37) |
|---|---|---|---|
| Who gets it | users of the Mac app | users of the Mac app | web users who install a helper; macOS, Windows, Linux |
| Finding plugins | system list, `AVAudioUnitComponentManager` [2] | own scan of the VST3 folders | own scan |
| Crash isolation | separate system process since macOS 11 [1], to be measured | own helper process | own process per plugin (prototype passed with stand-ins) |
| Intel-only plugins on Apple silicon | meant to work [1]; a developer reports failures [3] | not in the same process | a separate Intel helper |
| Offline render | `AVAudioEngine` manual rendering [5] | own render loop | own render loop |
| Sandbox | conflict for older AUs, see below | the user picks the plugin or folder; Apple confirms this route [6] | the helper would be outside the sandbox |
| Browser permission | none | none | Chrome asks for access to the loopback network [7] |
| Extra licence | none | VST3 SDK: MIT since 3.8 [4] | depends on the library |
| Work (estimate) | small | large | largest, plus a second product to sign and update |

## What decides it

**Sandbox.** `apple/Mac.entitlements` turns the App Sandbox on. A sandboxed host may open only Audio Units marked as sandbox-safe. The entitlement `com.apple.security.temporary-exception.audio-unit-host` allows the others after a question to the user, but can make the system switch off the app's sandbox completely [8]. Apple's note on this is old and predates the separate process of macOS 11, so which plugins really open today must be measured. The choice would be: only sandbox-safe plugins, or an app without a full sandbox outside the App Store.

**Signing.** The app uses the hardened runtime, which refuses code from other developers. Loading VST3 into our own process needs `com.apple.security.cs.disable-library-validation`, and Gatekeeper then checks the app more strictly [9]. If that is needed, it belongs in a small helper and not in the main app (judgement). Whether AUs in the system's process need it must be checked in the spike.

**Licences.** VST 3 is under MIT since version 3.8, without a fee or a signed agreement; the VST name and logo still have trademark rules [4]. JUCE is AGPLv3 or commercial [10]. For way A it is not needed. This corrects the unverified licence notes in LAS-37. It is not legal advice.

**The studio's own rules.** They are harder for foreign plugins than for our modules:

| Rule | With a plugin |
|---|---|
| Preview equals export | Not guaranteed. A plugin may contain random or free-running parts. So: render once per sample rate, keep that render, and let the limiter process the same samples in preview and export. When the export has another rate than the preview, the plugin runs again and strict equality is lost; the studio must say so |
| Latency compensated | The plugin reports it, the host must cut it. Must be measured with an impulse, not trusted |
| Projects open everywhere | The web studio cannot run the plugin. The project must keep the plugin's identity, version and state, and say clearly that it is missing |
| True-peak ceiling holds | Only if our limiter runs after the plugin |
| Originals untouched | The plugin gets audio buffers, never the file |

## Proposed design for the spike (way A)

```
studio in WKWebView ──PCM──▶ Swift host ──AVAudioEngine, offline──▶ Audio Unit (system process)
        ▲                                                                   │
        └──────────── processed PCM + reported latency + state ─────────────┘
```

- Behind a build flag, not visible in the released app. One slot before the limiter. Its output is kept as a "frozen" render that belongs to one source, one set of the settings before it, one plugin state and one sample rate; a change of any of them makes it old. The spike keeps preview and export at the source's rate; an export at another rate needs its own render.
- Audio goes over the app's own loopback server or a WebKit message handler. The server is read-only by ADR-004, so a write route needs its own token check and an update of the ADR.
- The plugin's window is a separate native window; it cannot be part of the web page.

## Go / no-go

Continue only if all of these pass on an Intel and an Apple silicon Mac:

1. Apple's low-pass AU changes a sine as its settings say, within 0.1 dB; bypassed, the samples are equal.
2. An impulse is back at its place after compensation, at 44.1, 48 and 96 kHz.
3. Two renders of the same input with a deterministic AU are equal.
4. State saved and restored gives the same render after a restart of the app.
5. A plugin that crashes or hangs ends in a message; the app and the project stay.
6. At least one permitted third-party AU opens with the sandbox left on. Otherwise the sandbox question goes to the owner before any more work.
7. The signed and notarized app still opens normally.

VST3 (way B) is decided after that, and only if a wanted plugin exists as VST3 and not as AU. The bridge (way C) stays a design: LAS-37 answered the old Private Network Access preflight, which Chrome has replaced by a permission prompt [7], so its pairing would need a change.

## Not in scope

Shipping, recommending or scanning commercial plugins; preset packs; any claim of plugin support before the criteria pass.

## Open for the owner

- May the Mac app give up the full sandbox, if third-party plugins need it?
- Which plugin is actually wanted? One concrete name decides between A and B faster than any prototype.

## Sources

Read on 2026-12-24, partly as stored copies from the last months.

1. Apple, [Debugging Out-of-Process Audio Units on Apple Silicon](https://developer.apple.com/documentation/audiotoolbox/debugging-out-of-process-audio-units-on-apple-silicon). It says that since macOS 11 the system loads audio units into a separate process "that depends on the architecture or host preference". Another Apple page [2] says that AUv2 units are loaded into the host's process. Which one applies to our app must be measured (criterion 5).
2. Apple, [Migrating Your Audio Unit Host to the AUv3 API](https://developer.apple.com/documentation/audiotoolbox/migrating-your-audio-unit-host-to-the-auv3-api)
3. Apple Developer Forums, [Hosting x86 Audio Units on Silicon Mac](https://developer.apple.com/forums/thread/805894): one developer's report, no answer from Apple
4. Steinberg, [VST 3 License](https://steinbergmedia.github.io/vst3_dev_portal/pages/VST+3+Licensing/VST3+License)
5. Apple, [Performing offline audio processing](https://developer.apple.com/documentation/avfaudio/performing-offline-audio-processing)
6. Apple Developer Forums, [Loading User Installed VST3 Plugins While Remaining Sandboxed on MacOS](https://developer.apple.com/forums/thread/845750): an Apple engineer tested loading a foreign bundle that the user picked, not a VST3 plugin
7. Chrome, [Local Network Access](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)
8. Apple, [Technical Note TN2312](https://developer.apple.com/library/archive/technotes/tn2312/_index.html) (archived)
9. Apple, [Disable Library Validation Entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.disable-library-validation)
10. JUCE, [LICENSE.md](https://github.com/juce-framework/JUCE/blob/master/LICENSE.md)
