# DSP research knowledge log — 2026-11-13

Scope: research/test proposals only. **No production DSP changes, no Jira issues, no validation of current implementation.** Sources are established technical publications; novelty here is their application to MPS acceptance tests, not a claim of new publication. Reviewed against README description of LAS-127; existing prior research log not found at two checked paths. Thresholds marked *proposed* must be approved and measured against independent reference implementations.

## 1. ITU-R BS.1770-5 (2023-11-22): programme loudness and true peak
URL: https://www.itu.int/rec/R-REC-BS.1770-5-202311-I
Confidence: high for normative measurement definitions; unverified for MPS implementation.
Confirmed: K-weighted channel-dependent loudness, gating, and oversampled true-peak detection are distinct from sample peak. Oversampled meter at >=192 kHz is described for dBTP.
Limit: specification defines measurement, not a universally correct mastering target or guaranteed reconstruction of every analogue output.
DSP requirement proposal: expose integrated LUFS, sample peak and true peak separately; A/B loudness matching must measure both outputs over the same selection with the same gate, and apply reversible monitor-only gain, never alter source/master exports.
QA fixture: stereo 48 kHz WAV with known calibration tone, silence segments, inter-sample peak stress signal, plus independent BS.1770 reference outputs.
Steps: measure full file, repeat after inserting silence, compare sample-peak vs TP, toggle A/B matching and export.
Expected: reproducible LUFS within proposed ±0.2 LU of independently validated reference; TP within proposed ±0.2 dB; exported samples identical with monitor A/B toggled. Pass only if all; fail on clipping, gate mismatch, export mutation.
Edges: all silence/undefined LUFS, mono, anti-phase stereo, short clips, 96 kHz, NaN/Inf input.

## 2. EBU Tech 3341 (2023-11-21): EBU Mode loudness metering
URL: https://tech.ebu.ch/publications/tech3341
Confidence: high for published meter behavior.
Confirmed: standardizes momentary (400 ms), short-term (3 s), integrated and meter test signals; published revision notes test signals and LRA stability indicator.
Limit: metering accuracy does not by itself imply perceptual equality of two masters.
DSP requirement proposal: distinguish M/S/I displays; reset meter state on new playback analysis and avoid carrying old programme statistics into next track.
QA fixture: official EBU minimum-requirement test signals and 400-ms/3-s stepped-level fixture.
Steps: play/analyze each signal, check M/S/I versus supplied reference, reset and load new file, compare chunked vs single-pass analysis.
Expected: conform to official tolerances for each fixture; no old-track state contamination. Fail if official reference test fails or analysis differs across chunk boundaries beyond defined numeric tolerance.
Edges: shorter than 3 s, silence, seeks, paused playback, channel layout changes.

## 3. AES AESTD1008.1.21-9 (2021-09-24): streaming loudness
URL: https://aes.org/community/technical-council/technical-document-aestd1008/
Confidence: high for scope and recommendations, medium for applicability to a particular distributor.
Confirmed: recommendations cover streaming/on-demand loudness consistency, dynamic range, metadata and peak control; document supersedes AES TD1004.
Limit: guidance targets distribution; platform-specific normalization is not universal and codec output may overshoot pre-encode peaks.
DSP requirement proposal: delivery profiles must be explicit and configurable, not silently force all music to one LUFS; provide separate pre-encode TP and post-codec verification stage where codecs exist.
QA fixture: master near configured ceiling, high-frequency transient, AAC/Opus encoded and decoded references.
Steps: measure PCM, encode/decode via fixed codec version, measure decoded TP and loudness, verify warnings and no hidden destructive gain.
Expected: report differences and warn when selected profile ceiling is exceeded; no promise that pre-encode -1 dBTP guarantees decoded ceiling. Pass if warnings reflect reference; fail if only sample peak is checked.
Edges: limiter disabled, mono, album/track modes, codec variants, 16/24-bit export.

## 4. libsoxr primary engineering documentation (copyright 2007–2018; repository file undated)
URLs: https://github.com/chirlu/soxr/blob/master/README ; https://github.com/chirlu/soxr/blob/master/src/soxr.h
Confidence: high for API capabilities and documented latency, medium for general performance claims.
Confirmed: configurable phase, passband, stopband and precision; HQ 44.1→48 kHz can incur ~1000 output samples (~20 ms) latency. API reports delay and clip count; one-shot default differs from streaming default (LQ vs HQ).
Limit: library properties do not establish MPS Kaiser resampler correctness; upsampling 48→96 kHz adds no original spectral information.
MPS context: README says LAS-127 uses polyphase Kaiser windowed sinc, ~100 dB stopband, preserves pitch/duration and round(frames*ratio), and exports 96k/24bit. This is a claim in documentation, NOT verified by this research run.
DSP requirement proposal: validate existing LAS-127 against independent high-quality reference and explicit spectral tolerances, not replace algorithm without evidence; document output bit depth and dithering policy separately from sample rate.
QA fixture: 44.1/48 kHz multitone, 0.9 lower-Nyquist sweep, out-of-band chirp for downsampling, impulse, DC, stereo anti-phase, 1-sample and 1,000,001-sample WAV.
Steps: convert 44.1→96, 48→96, 96→48, 96→44.1; inspect WAV header, exact frame count, frequency response, aliases, stereo phase, impulse latency and clipping; compare whole-file and chunked outputs.
Expected: frames=round(N*out/in) per MPS documented contract; preserved duration/pitch; proposed passband ripple <=0.1 dB in specified band and alias attenuation >=90 dB for controlled fixture (engineering proposal, not confirmed MPS capability); 24-bit PCM is actual encoded format, not a metadata label. Fail on wrong header, dropped frames, phase mismatch or spectral threshold breach.
Edges: non-integer ratio, end-of-stream flushing, >1GiB guard, low memory, 16-bit source, zero-length input.

## Cross-source synthesis and hypotheses
**Confirmed by publications:** BS.1770 defines a measurement framework; EBU supplies meter requirements; AES offers delivery guidance; libsoxr documents filter tradeoffs and latency.
**Hypotheses requiring MPS experiments:** ±0.2 LU/dB meter agreement; 0.1 dB ripple; 90 dB alias rejection; LUFS matching alone yields perceptually fair A/B (it may not for different spectra/transients).
**Next test proposals:** prioritize independent loudness/TP oracle, A/B non-destructive monitor gain, LAS-127 spectral regression and frame-count tests. Mid/Side/mono stem tests remain a next-cycle research topic, not presented as newly validated here.


---

## Research cycle 2026-11-20 — additional sources (not implementation verification)
Checked against entries 1–4 above: no repeated source. Dates below are publication dates, not dates of new discoveries. **No MPS code was executed.** All numerical acceptance thresholds labelled PROPOSED require baseline/oracle validation.

### 5. W3C Audio EQ Cookbook — 2021-06-08
Primary: https://www.w3.org/TR/audio-eq-cookbook/
Confidence HIGH for published coefficient equations; MPS applicability CONDITIONAL (must first identify its actual EQ implementation).
Evidence/method: Robert Bristow-Johnson's biquad analog prototypes transformed using bilinear transform with frequency prewarping; defines peaking, shelves, low/high-pass, notch, all-pass, and Q/BW/S parameter semantics. Analytic property: equal peaking boost and cut with same Q and f0 ideally cancel in cascade; NOT a measured MPS result.
Limits: not a numerical-stability or click-free automation guarantee; finite precision, coefficient smoothing, cascaded gain and high-frequency warping require independent tests.
DSP proposal: document EQ filter type, sample-rate-specific coefficients and Q definition; ensure parameter changes do not mutate unrelated modules; protect against unstable/invalid coefficients.
QA EQ-01 fixture: 48k and 96k float stereo impulses, 1 kHz -18 dBFS sine, 20 Hz–20 kHz logarithmic sweep; independent RBJ coefficient oracle.
Steps: render peak +6 dB at 1 kHz Q=1; render matching -6 dB in cascade; FFT/transfer-function compare, then automate f0/Q/gain over block boundaries.
Expected: peak center gain +6 dB; inverse cascade near unity in static state. PROPOSED pass: center error <=0.1 dB, inverse response <=0.1 dB over 30 Hz–18 kHz after settling; no NaN/Inf or out-of-range coefficients. Fail on excess error, runaway signal, or unrelated Dynamics/Limiter parameter changes. Edge: f0 near Nyquist, Q extremes, zero gain, silence, 1-sample buffers, rapid changes, bypass and Undo/Redo. Relates to reported EQ slider/Undo-Redo cross-module bug; not proof of cause.

### 6. ITU-R BS.2051-3 — 2022-05
Primary: https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.2051-3-202205-I%21%21PDF-E.pdf
Confidence HIGH for defined loudspeaker layouts and labels; MEDIUM relevance to future multichannel/stem routing.
Evidence/method: normative sound-system loudspeaker configurations and channel positions; recommendation notes 100 microsecond alignment accuracy at central listening position when speakers are not on a sphere. This is a playback alignment recommendation, NOT a mono compatibility pass criterion.
Limits: multichannel speaker layout standard does not define a universal stereo Mid/Side width algorithm or guarantee mono compatibility.
DSP proposal: make channel mapping explicit and reversible; never silently reinterpret stereo M/S as surround channels. For stereo define M=(L+R)/2, S=(L-R)/2 and reconstruct L=M+S, R=M-S; mono fold-down policy must be explicit.
QA MS-01 fixture: stereo identical L=R, anti-phase L=-R, L-only impulse, decorrelated stereo noise, 11-stem synchronized 48k set (if accessible and authorized).
Steps: encode M/S, decode, sum to mono, measure sample residual and RMS per fixture, then change width and compare fold-down.
Expected: identical stereo S=0; anti-phase M=0; M/S roundtrip reproduces L/R. PROPOSED pass: float64 roundtrip max absolute error <1e-12 for finite inputs within [-1,1]; anti-phase mono cancellation within numerical floor. This is not a subjective quality threshold. Fail on channel swaps, unintended gain, hidden polarity inversion. Edges: zero/one-sample stems, unequal stem lengths, channel layout metadata, nonfinite samples, 24-bit export quantization, near-zero RMS correlation undefined. Note: mathematical M/S identities are independent of BS.2051 and are recorded as engineering test design, not a normative requirement of this recommendation.

### 7. Julius O. Smith III, Physical Audio Signal Processing — Windowed Sinc Interpolation (online book, page undated; checked 2026-11-20)
Primary: https://www.dsprelated.com/freebooks/pasp/Windowed_Sinc_Interpolation.html
Confidence HIGH for sampling theory and algorithmic derivation; MPS performance UNKNOWN.
Evidence/method: sampled-signal reconstruction by sinc interpolation, finite window approximation and cutoff reduction when downsampling to avoid aliasing. Derived compute-cost dependence on higher of input/output rates and extra boundary samples required for convolution. No measured benchmark for MPS.
Limits: ideal sinc is infinite; practical filter length/window trades stopband rejection, transition bandwidth, latency and ringing. 48→96k does not recover information absent from 48k source.
DSP proposal (LAS-127): document passband/stopband, boundary policy, delay compensation and exact frame-count contract separately; test downsampling as well as 96k export; keep 24-bit PCM encoding/dither separate from sample-rate conversion.
QA SRC-02 fixture: 44.1/48/96k impulses at first/middle/last sample, 1 kHz sine, passband sweep, 30 kHz sine at 96k for 96→48 alias test, 1,000,001-frame stereo file; independent offline high-quality reference.
Steps: convert 44.1→96, 48→96, 96→48, 96→44.1 in whole-buffer and random-sized chunks, flush tails, inspect PCM header, duration, FFT alias and endpoint impulse energy.
Expected: documented frame count round(N*Fo/Fi), correct header and no dropped tail; PROPOSED pass: passband ripple <=0.1 dB within *specified* band and out-of-band rejection >=90 dB for controlled test, after excluding transition band and window leakage. Fail on wrong length, unexplained latency shift, >threshold aliases, missing tail or channel divergence. Edges: 0/1 samples, noninteger ratios, DC, near Nyquist, nonfinite input, large files, dither on/off. These thresholds are engineering hypotheses, not sourced MPS measurements.

### 8. AES17:2020 — Measurement of digital audio equipment (2020-11-21)
Primary catalog: https://www.aes.org/publications/standards/search.cfm?docID=21
Publisher status: https://aes.org/standards/standards-development/project-status/
Confidence HIGH for scope/date; LIMITED for detailed normative tolerances (full paid text not accessed).
Evidence/method: AES standard methods for specifying and verifying digital-audio equipment performance. Current AES standards committee status lists AES17:2020 under review. Do not infer exact standard tolerances from catalog abstract.
Limits: some equipment measurement conditions are hardware-specific; not all are appropriate for software DSP. This is not a substitute for BS.1770 loudness/TP.
DSP proposal: establish repeatable independent measurement harness for gain, noise, distortion, clipping and export bit depth, with clearly defined stimulus/reference and measurement bandwidth.
QA MEAS-01 fixture: 48/96k 24-bit PCM silence, -20 dBFS 997 Hz sine, near-full-scale sine, low-level dithered sine, independent measurement tool/version.
Steps: import/export bypass; measure gain, noise floor, THD+N, PCM format and compare with fixture/reference; repeat with EQ bypass and enabled.
Expected: bypass is sample-preserving if contract says lossless, otherwise bounded by declared dither/quantization; correct 24-bit PCM container. PROPOSED pass: gain error <=0.05 dB for steady tone, no unexpected clipping or NaN; THD+N threshold TBD from validated baseline, not asserted as AES17 compliance. Fail on format mismatch or undocumented signal alteration. Edges: 16→24-bit padding, 24→16-bit dither, mono/stereo, denormals, silence, intersample peak. Do not claim AES17 compliance until licensed full standard and test method are reviewed.

### Consolidated evidence / next actions
Verified external claims: W3C RBJ equations and filter definitions; ITU multichannel layout recommendation; Smith's windowed-sinc derivation; AES17:2020 scope and active review. No empirical measurements of MPS were performed.
Hypotheses: ±0.1 dB EQ response, 1e-12 M/S roundtrip float64, <=0.1 dB SRC ripple, >=90 dB SRC rejection, <=0.05 dB gain error. These are provisional engineering thresholds, not published performance claims.
Priority test proposals: (1) EQ module isolation and Undo/Redo regression; (2) stereo M/S/mono fixtures for future stem workflow; (3) LAS-127 chunk-boundary, anti-alias and output-format checks; (4) reproducible measurement harness. No production DSP changes or Jira issues authorized.


---

## Research cycle 2026-11-27 — stem integrity and final quantization
Compared with entries 1–8; both sources are new to this journal, not newly published. No MPS execution or Jira changes. All acceptance tolerances below are proposals.

### 9. Le Roux et al., SDR — Half-baked or Well Done? (ICASSP May 2019; preprint 2018-11-06)
Primary full text: https://arxiv.org/pdf/1811.02508 ; DOI: 10.1109/ICASSP.2019.8683855 ; checked 2026-11-27.
Confidence: high for mathematical metric; conditional for stereo music.
Evidence: projection of estimate onto reference, with SI-SDR = 10 log10(projected energy / residual energy). Analytical counterexamples demonstrate shortcomings of filter-tolerant BSS_eval SDR. Scale invariance means an estimate multiplied by a nonzero scalar can score perfectly despite wrong gain. This is a mathematical result, not a measured MPS benchmark.
Limit: single-channel separation focus; cannot establish perceived spatial position, height, or mix quality. A polarity reversal can also score perfectly. No claim that SI-SDR should evaluate intentional EQ or panning.
DSP proposal: for stem import/bypass or future separation with ground truth, report SI-SDR alongside signed gain, sample alignment, residual and channel mapping; separately measure per-stem L/R energy and mono fold-down. Never use aggregate stereo width as evidence of localization.
QA STEM-03 fixture: two known orthogonal equal-energy mono signals s and n, each 1 second at 48 kHz, e.g. 997 and 1500 Hz, peak 0.1; estimate s+0.1n; gain-only 0.5s; inverted -s; silence; stereo pair with swapped channels.
Steps: compute projection and residual in float64; compare independent analytic oracle; run gain and polarity checks; compare channel mapping and frame alignment; repeat with imported stems in bypass when available.
Expected: first estimate 20 dB SI-SDR analytically; gain-only and inverted cases zero residual (infinite or explicitly capped score), but separate signed gain detects 0.5 and -1; silent reference explicitly undefined. Proposed pass: finite score within 0.05 dB of oracle, signed gain within 0.001 of expected, no channel swap or silent-reference false pass. Fail on incorrect metric or missed gain/polarity error. Edges: unequal lengths, one-sample shift, near-zero reference, nonfinite samples, intentional processing excluded from bypass oracle.
Spatial follow-up hypothesis: per-stem time/frequency L/R energy and mono loss can diagnose crowded center, but perceived height/depth requires controlled listening and appropriate renderer. No spatial performance claim.

### 10. Lipshitz, Wannamaker, Vanderkooy — Quantization and Dither: A Theoretical Survey (JAES 40(5), May 1992, pp.355–375)
Primary paper copy: https://hajim.rochester.edu/ece/sites/zduan/teaching/ece472/reading/Lipshitz_1992.pdf ; checked 2026-11-27.
Confidence: high for ideal quantizer theory and reported simulation; conditional for MPS export.
Evidence: sections 5.4 and 6, figures 9–10. Non-subtractive triangular PDF dither with 2 LSB peak-to-peak makes conditional first and second error moments constant; total error variance delta^2/4. Authors simulate 1 kHz sine at 4 LSB peak-to-peak and estimate spectrum using 60 half-overlapped Hann 512-point records at assumed 44.1 kHz. Reported noise floor increase 4.8 dB relative to subtractive case. Higher moments may remain input dependent; no claim of full statistical independence.
DSP proposal (LAS-127 export follow-up, current issue status not checked): retain floating precision through SRC and processing; if selected, apply TPDF once at final integer quantization, independent random draws per channel, document clipping/headroom and bit-exact bypass policy. Do not add dither to untouched integer padding by default; 96 kHz does not restore lost information.
QA DITHER-01 fixture: float64 96 kHz, 24-bit step delta=2^-23 normalized; 1 million samples per DC offset 0, 0.25, 0.5, 0.75 LSB; 1 kHz sine at 4 LSB peak-to-peak; fixed test seed; independent rounding oracle; stereo silence and near-full-scale cases.
Steps: export with dither enabled, decode signed PCM24, compute error relative to input in LSB units per offset; repeat with disabled dither and exact 16-to-24 padding; check header and clipping counters; repeat independent seeds.
Expected theoretical RMS 0.5 LSB (~-144.5 dBFS relative to unit peak), mean zero, variance 0.25 LSB^2 for ideal unclipped TPDF. Proposed pass: abs(mean) <=0.01 LSB and variance 0.24–0.26 LSB^2 per offset; exact padding preserves samples with dither off; no integer wraparound; clipping explicitly reported. Fail on wrong format, systematic offset-dependent noise, overflow, or unintended repeat quantization. Edges: full-scale rails (exclude clipped samples from moment oracle), silence policy, float32 precision near full scale, stereo RNG correlation, chunk boundaries, reproducible test seed versus production randomness.
No claim of audible improvement at 24 bits; validate with measurements before changing export.

### Consolidation
Confirmed: SI-SDR scale invariance and TPDF first/second moment results under stated assumptions. Proposed: numerical QA tolerances, per-stem spatial diagnostics, final-stage dither policy. No production DSP tests run; no code or Jira changes. Next cycle: independent spatial localization/controlled listening sources.


---

## Research cycle 2026-12-04 — controlled listening and fair comparison
Novel relative to entries 1–10, not newly published. Primary ITU recommendation pages and relevant full-text excerpts checked 2026-12-04. No listening panel or MPS execution performed; current issue status not verified.

### 11. ITU-R BS.1116-3 (approved 2015-02-04; editorial amendments 2023)
Primary: https://www.itu.int/rec/R-REC-BS.1116-3-201502-I
Full text: https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1116-3-201502-I%21%21PDF-E.pdf
Confidence HIGH for sections 4, 4.1, 4.2; UNKNOWN for MPS perceptual performance.
Confirmed methodology: double-blind three-stimulus comparison, known reference A, randomized hidden reference and processed candidate B/C, continuous impairment ratings 1–5. Training precedes grading; close temporal alignment and artifact-free switching are important. Section 4.2 gives approximately 40 ms as an example total switching fade and recommends sessions of 20–30 minutes maximum. These are methodological parameters, not measured DSP quality results.
Limit: intended for subtle impairments, not preference ranking of intentionally different mixes; no evidence here that 96 kHz export sounds better. LUFS equality is not proof of equal perceived loudness. No panel data extracted or generated.
DSP proposal: separate transparent-processing evaluation (SRC, bypass, subtle EQ) from creative preference. Provide synchronized blind comparison, reversible monitor-only loudness compensation, and export isolation. Log gain, delay, randomization seed and selection. A/B mode alone is not BS.1116 compliance.
QA LISTEN-01 fixture: 48 kHz stereo 20-second transient-rich synthetic excerpt, identical hidden reference, candidate with known 480-frame delay and +3 dB gain, separate candidate with subtle EQ; independent loudness and alignment oracle.
Steps: compensate known latency and level for the gain-only candidate, randomize B/C over 100 seeded trials, capture switch output, compare source/export hashes before and after, inspect labels and logs. Expected: same playback position, no identity leakage, identical hidden reference before switching; candidate gain compensation is monitor-only. Proposed pass: residual alignment <=1 sample, loudness difference <=0.2 LU for valid measured selections, identical source/export hashes with deterministic export settings, no NaN/Inf; for identical inputs switching output matches declared fade envelope within 1e-6 full scale. Both B/C assignments occur; replay same seed reproduces sequence. Fail on leaked identity, mutation, unreported clipping or alignment breach. Edges: silence/undefined LUFS, short selections, seek, repeated rapid switching, unequal sample rates, limiter headroom. Listening quality itself remains untested; pre-register panel design and confidence intervals before drawing conclusions. Relevance: LAS-127 perceptual follow-up and A/B; not a verified current feature.

### 12. ITU-R BS.1534-3 (approved 2015-10-14; editorial amendments 2023)
Primary: https://www.itu.int/rec/R-REC-BS.1534-3-201510-I/en
Full text: https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1534-3-201510-I%21%21PDF-E.pdf
Confidence HIGH for scope and reference/anchor methodology; MEDIUM for adaptation to stem evaluation.
Confirmed: MUSHRA targets intermediate impairments, uses hidden reference and relevant anchors; the recommendation cautions that anchor choice affects results. Sections 9–10 address statistical analysis and reporting. No numerical comparative performance data extracted; this is a test-method standard, not an algorithm benchmark.
Limit: requires meaningful reference; artistic mix preferences and perceived height/depth cannot be inferred from a single quality score. A custom stem-artifact panel is not automatically compliant MUSHRA.
DSP proposal: for future stem processing with ground truth, support a separate offline evaluation harness with synchronized reference, hidden reference, multiple candidate renders and explicitly defined anchors; retain per-excerpt ratings and processing metadata, report mono and stereo separately. Avoid using SI-SDR alone as quality verdict.
QA LISTEN-02 fixture: synthetic or licensed 48 kHz stereo stems with known clean sum; identical hidden reference, candidate with controlled bleed (0.1 amplitude of unrelated stem), candidate with 3.5 kHz low-pass as illustrative anchor, and candidate with polarity reversal on one channel. These anchors are proposed for pilot, not asserted as normative anchor set.
Steps: render equal-duration aligned files; independently verify injected bleed and filter response; normalize monitor level where valid without altering assets; randomize candidate labels; capture stereo and mono sessions separately; export anonymized ratings and mapping after completion.
Expected: all stimuli available and aligned; reference identity concealed; metadata and raw ratings retained; mono cancellation of deliberately anti-phase component measurable independently. Proposed pass: exact frame counts, <=1 sample alignment error, injected bleed gain 0.1 +/-0.001, no missing/duplicate candidate IDs, no score outside configured 0–100 scale, deterministic mapping with test seed, no source mutation. Fail on missing anchor/reference, identity leakage, incorrect fixture or data loss. Edges: silent stem, undefined loudness, identical candidates, incomplete session, clipping after compensation, unequal durations. Subjective hypothesis: listeners may distinguish bleed or mono loss despite similar aggregate metrics; requires trained panel and predeclared statistical analysis, not an automatic pass threshold.
Relevance: future stem QA and mono compatibility; no verified Jira linkage.

### Consolidation
Two new sources, total 12 numbered entries. Confirmed: distinction between subtle and intermediate impairment evaluation, controlled references and anchors, and importance of alignment. Proposed only: monitor tolerances, fixture thresholds and adapted listening workflows. No production code or Jira changes. Next cycle: spatial localization evidence or independent SRC measurement methods.


---

## Research cycle 2026-12-11 — latency compensation and parallel stem paths
Compared with entries 1–12: new technical materials, not newly published. No MPS execution. Publication dates of live documentation are unspecified; checked 2026-12-11. No empirical benchmark reported by these sources; numerical examples below are analytical predictions and proposed QA criteria.

### 13. JUCE DryWetMixer — primary API engineering documentation
URL: https://docs.juce.com/master/classjuce_1_1dsp_1_1DryWetMixer.html
Confidence HIGH for documented API contract, UNKNOWN for MPS implementation.
Confirmed: dry path can be delayed to match wet-path latency; mix proportion endpoints select dry or wet; reset clears state. Multiple mixing rules exist. This does not establish that MPS uses JUCE or that compensation corrects frequency-dependent phase.
DSP proposal: track latency per stem/parallel path, align before summing or A/B, specify linear versus equal-power mix law, reset state on transport discontinuities according to explicit contract.
QA ALIGN-01: fixture 48/96 kHz stereo impulses and 1 kHz sine, identical dry and wet with artificial 24-sample delay at 48 kHz (48 at 96 kHz); independent array-shift oracle. Steps: render uncompensated and compensated at 0/50/100% linear mix, compare aligned outputs after warmup, repeat random block sizes and seek/reset. Expected analytical: uncompensated 48 kHz half mix cancels 1 kHz (half-period delay); compensated identical signals retain unity gain. Proposed pass: peak residual <=1e-6 FS versus delayed reference in steady state, no channel swap, exact integer impulse alignment; fail on cancellation after compensation or stale samples after defined reset. Edges: zero delay, maximum supported delay, unequal stem lengths, latency changes during playback, empty buffers, equal-power law tested separately (not unity for identical correlated signals). Relevance: reported stem-engine distortion and A/B; current issue status not verified.

### 14. JUCE Oversampling — primary API engineering documentation
URL: https://docs.juce.com/develop/classjuce_1_1dsp_1_1Oversampling.html
Confidence HIGH for documented latency interface; UNKNOWN for MPS.
Confirmed: oversampling latency may be fractional; optional integer-latency mode adds compensation; higher-quality filters trade CPU for filtering performance. No numerical quality benchmark is provided in cited API.
DSP proposal: distinguish internal oversampling from 96 kHz export SRC; expose effective path latency, account for fractional samples, reinitialize on sample-rate/block configuration changes. Never assume oversampling alone ensures true-peak compliance.
QA OS-01: fixture 48/96 kHz impulses, 997 Hz and 10 kHz tones at -18 dBFS, nonlinear test processor with known polynomial transfer, independent high-rate offline oracle. Steps: compare bypass and 2x/4x modes, measure latency and alias bins after settling, align parallel paths, repeat at varying block sizes and after reset. Expected: declared latency agrees with measured delay for linear-phase configuration; nonlinear alias energy compared against independent oracle and baseline. Proposed pass: integer mode impulse alignment within 1 sample for symmetric FIR path; no NaN/Inf or dropped frames; alias energy improvement versus non-oversampled baseline for preselected alias-producing fixture (absolute threshold TBD after baseline). Fail on unreported latency, state contamination, or regression against approved oracle. Edges: IIR frequency-dependent group delay (do not use single impulse peak as universal oracle), near Nyquist, clipping, CPU overload, mode change, mono/stereo. Relevance: true peak and stem parallel processing; no current implementation claim.

### 15. Julius O. Smith III — Delay-Line and Signal Interpolation, Physical Audio Signal Processing
URL: https://www.dsprelated.com/freebooks/pasp/Delay_Line_Signal_Interpolation.html
Date: online chapter undated; checked 2026-12-11. Distinct chapter and new finding relative to windowed-sinc entry 7.
Confidence HIGH for fixed-delay mathematical derivation.
Confirmed: linear fractional-delay interpolation is a one-zero FIR with frequency-dependent amplitude error; allpass interpolation trades magnitude accuracy for delay accuracy. For half-sample linear interpolation, derived magnitude is abs(cos(pi*f/Fs)); at 48 kHz and 12 kHz this is -3.0103 dB, at 96 kHz and 12 kHz approximately -0.688 dB. These are calculated values, not published measured MPS results.
DSP proposal: fractional alignment must have explicit magnitude and phase error budgets; do not silently use linear interpolation as transparent full-band compensation.
QA FRAC-01: fixture 1-second coherent 1/12/20 kHz tones at 48 and 96 kHz, stereo identical channels, half-sample delay, float64 analytic reference. Steps: evaluate linear interpolator and candidate higher-quality delay, discard startup, measure steady-state amplitude and phase; compare mono sum with aligned reference. Expected: linear oracle matches formula; candidate transparent mode assessed separately. Proposed pass: linear oracle within 0.02 dB of formula; transparent candidate <=0.1 dB magnitude error over declared passband (hypothesis; phase tolerance TBD), no nonfinite samples or channel mismatch. Fail on hidden attenuation or incorrect latency reporting. Edges: integer delay, near Nyquist, time-varying delay (separate modulation test), silence, block boundaries, startup/tail.
Consolidation: three new materials; total 15 numbered entries. Prioritize ALIGN-01 for stem routing and OS-01/FRAC-01 for parallel processing. All thresholds are proposals; no production code or Jira changes.


## Research cycle 2026-12-18 — stem reconstruction and interactive audio regressions

Three sources newly checked against all 15 existing numbered entries. New to this log, not necessarily recently published. Read-only issue search on 2026-12-18 found open #145 (owner-reported distortion while moving mouse in stem playback, Classic unaffected; native listening not run according to issue), #133/#91 (LAS-128 phase-safe soundstage), and #94 (LAS-123 QA gates). The issue descriptions are context, not independent verification. No production code, issue, or Jira changes. All test proposals below are NOT_RUN; numerical acceptance values are provisional MPS hypotheses unless identified as algebraic or source-reported results.

### 16. Wisdom et al. — Differentiable Consistency Constraints for Improved Deep Speech Enhancement

- URL: https://research.google/pubs/differentiable-consistency-constraints-for-improved-deep-speech-enhancement/
- Preprint: https://arxiv.org/abs/1811.08521 (2018-11-20); ICASSP 2019. Checked 2026-12-18. Author manuscript text inspected via https://scispace.com/pdf/differentiable-consistency-constraints-for-improved-deep-3ie1mn9241.pdf (direct arXiv PDF and mirror screenshot unavailable; equations and results read in extracted manuscript and headline result cross-checked with authors' institutional abstract).
- Confidence HIGH for additive mixture model and algebra; MEDIUM for generalizing speech experiments to music; UNKNOWN for MPS.
- Evidence (§3, §4): time-frequency estimates can be constrained to reconstruct a mixture; authors additionally constrain estimates to valid STFT representations. A two-source speech/noise neural experiment at 16 kHz (134.2 h training, 6.2 h each validation/test) reported mean SI-SDR improvement of 10.6 dB for best combined configuration versus 9.9 dB baseline. This +0.7 dB is not an isolated effect of mixture projection, nor a music-stem benchmark. Frequency/time-dependent weighting and STFT projection do not generally commute.
- Limit: an externally mastered reference may not be the linear sum of provided stems; independent normalization, reverb, mastering, missing sources, and time offsets can invalidate the model. Exact sum does not imply correct separation or spatial quality. Do not silently distribute residual into stems or force a processed mix to match the input. SI-SDR alone is insensitive to nonzero scalar gain (including sign); use absolute residual/gain/polarity checks too.
- DSP proposal MIX-R1: for explicitly declared complete additive stem sets, perform channel-preserving residual diagnostics at aligned, unity-gain, pre-effects float boundary. Report peak/RMS residual, source provenance, sample rate, offset and length. For unknown/incomplete sets report 'not comparable' or diagnostic-only; no auto-correction. Candidate opt-in projection only after separate evaluation, with provenance and undo. Link https://github.com/genstek/MPS-Audio-Studio/issues/145 and https://github.com/genstek/MPS-Audio-Studio/issues/91.
- QA MIX-01 fixture: 4 stereo float stems, 2 s at 48/96 kHz; distinct 137/311/997/2017 Hz tones at peak 0.05 FS, unequal L/R gains, opposite-polarity segment and a silent stem variant; independently sum float64 to reference, then inject one missing stem, L/R swap, 1-sample delay, and gain error independently. Steps: import exact additive set, disable FX and normalize, set unity/unmuted/neutral routing with documented stereo pan convention; capture aligned bus before master; compare channel-wise samples against reference; repeat each fault; test diagnostic against nonadditive limited reference. Expected/pass: exact set peak absolute residual <=1e-6 FS and no nonfinite values (provisional float tolerance); each injected fault above this threshold flagged, never silently corrected; limited/unknown reference not classified as exact-additive failure. Fail on false pass, altered input stems, swapped channels or false claim of reconstruction. Edges: all zero (absolute residual, no divide by zero), unequal rates/lengths (block or explicitly align), one/many stems, intentional pan/solo/FX outside neutral contract. Candidate unweighted time-domain correction oracle (derived from additive model, not a recommendation to implement): residual r=x-sum(s); s'_j=s_j+r/J; sum(s')=x algebraically; verify residual and independent per-stem reference fidelity separately; zero residual must be no-op. For musical evaluation use licensed or synthetic reference stems, absolute error plus SI-SDR, mono and blinded listening before accepting any correction.

### 17. Aaron Wishnick — Time-Varying Filters for Musical Applications (DAFx-14, 2014-09-01 to 05)

- Archive: https://www.dafx.de/paper-archive/details/yfd4LbdXr2Cywsqxfby8ug
- Paper: https://www.dafx.de/paper-archive/2014/dafx14_aaron_wishnick_time_varying_filters_for_.pdf ; checked 2026-12-18, including page 6 image (Table 4, Fig. 3). Confidence HIGH for paper's stated scope and results; MEDIUM for MPS transfer.
- Evidence: compares second-order filter structures under parameter changes, provides a stability argument for the specified SVF and tests transients objectively and perceptually. Stability does not guarantee inaudible switching. The 48 kHz / 100 Hz sine listening experiment involved 21 experienced listeners; Fig. 3 shows approximate means of 60 for SVF and 70 for stabilized transposed DF-II, not evidence that SVF universally wins. Reference used a 10 ms Hann-smoothed gain envelope. DC response tests favor SVF under tested conditions. Distinct from static EQ Cookbook entry 5.
- Limit: narrow signal set and selected transitions; no universal smoothing time, threshold or guarantee for MPS's implementation, high-Q music, cascades or sample-rate changes.
- DSP proposal EQ-R2: make parameter transitions time-defined and bounded; preserve filter state appropriately, validate coefficient/parameter updates, distinguish numerical stability, endpoint response and transient audibility. Evaluate SVF or stabilized alternative against current design, not a mandated rewrite. Link #145 and #94: no claim EQ caused the reported distortion.
- QA EQ-MOVE-01 fixture: 48/96 kHz float stereo 100 Hz sine (peak 0.05 FS), 997 Hz and seeded broadband noise; DC 0.05 FS for offline only; fixed EQ event list with steps and sweeps (center 200→2000 Hz, Q 0.7→8, gain -6→+6 dB; supported bounds only), repeated at deterministic sample indices; independent float64 static transfer-function oracle. Steps: render 10 s each, replay events in blocks 64/128/256 and irregular sizes (same sample timestamps), compare settled endpoint amplitude, peak/finite state and transition spectra. For DC steady-state low-pass unity-gain case hold input constant, change cutoff/Q and compare to 0.05 FS; record transient. Compare ramp candidate with abrupt baseline for preselected gain-switch event on sine: measure 2–20 kHz energy in same 100 ms Hann window around event (exclude deliberate signal components). Expected/pass proposals: endpoint amplitude within 0.1 dB of oracle, no NaN/Inf or sample peak >=1 FS on these low-level fixtures, DC deviation <=1e-5 FS for a candidate claiming invariant DC behavior after settling, deterministic block replay max difference <=1e-5 FS where sample-accurate scheduling is supported, >=6 dB reduction of transition-band energy vs abrupt baseline on specified gain step (hypothesis, not a universal criterion). Fail on instability, unintended resets, endpoint mismatch or regression. Edges: min/max valid Q/frequency, close to Nyquist, rapid drag reversals, identical-value updates, silence after impulse, bypass, stereo channel coherence, invalid inputs. If transition targets cannot be reproduced, log unsupported sample-accurate scheduling instead of declaring pass. Listening evaluation follows entries 11/12 and does not substitute for numeric tests.

### 18. PortAudio — real-time stream callback contract (v19 API engineering documentation)

- URL: https://files.portaudio.com/docs/v19-doxydocs/portaudio_8h.html (PaStreamCallback, PaStreamCallbackFlags).
- Supplementary first-party engineering note: https://github.com/PortAudio/portaudio/wiki/Tips_Callbacks (wiki revision dated 2020-09-24). API page publication date not specified; checked 2026-12-18.
- Confidence HIGH for API contract, MEDIUM as architecture-neutral design guidance, UNKNOWN for actual backend in MPS. No claim that MPS uses PortAudio.
- Evidence: callback must finish within real-time deadlines; avoid allocation, blocking work, and file access on that path. Status flags expose buffer insertion/discard situations. Documentation is contractual guidance, not a measured MPS performance benchmark. Derived nominal budget = 1000*N/Fs ms: 128 frames at 48 kHz = 2.667 ms; at 96 kHz = 1.333 ms. Actual platform callback quantum must be measured, not assumed from requested buffer.
- DSP proposal RT-R3: separate UI events, analysis, logging, asset decoding and graph construction from render callback; use bounded preallocated command/state exchange with explicit coalescing policy and safe graph transition. Instrument timing and underruns without blocking callback. Offline render and realtime monitoring must have equivalent DSP semantics for same deterministic state, while export is isolated from UI-only activity. Link open #145 https://github.com/genstek/MPS-Audio-Studio/issues/145 (native listening pending per issue), #94 https://github.com/genstek/MPS-Audio-Studio/issues/94. Root cause of mouse distortion remains unverified.
- QA RT-UI-01 fixture: four/eight synthetic stereo stems with distinguishable tones and transient markers at 48/96 kHz; supported native Intel Ventura and Apple Silicon configurations; record build SHA, device, actual rate/quantum, CPU and output path. Steps: capture 60 s idle baseline with neutral parameters, then 60 s scripted mouse movement (no parameter changes) at 120 events/s, scrolling, panel redraw, analyzer enabled, repeat 3 times; capture render buffers and physical/digital loopback where available; compare against offline reference after latency alignment; collect callback durations, deadlines and underrun counters; separately run deterministic parameter edits and compare with identical offline automation. Expected/pass proposals on declared supported workload: zero observed underruns/deadline misses after startup, correct frame counts and finite samples; callback p99 <=70% of measured nominal budget (engineering headroom hypothesis, not guaranteed by PortAudio); neutral digital pre-device capture peak error <=1e-5 FS versus aligned deterministic reference with dither/monitor-only gain disabled; no audible clicks/dropouts in native listening, no input files modified. Fail on repeatable distortion with UI-only activity or any underflow under supported load. Edges: small/variable buffers, background workload, sleep/wake, device/rate change, rapid graph switching, stop/restart, UI idle vs busy, overload beyond supported profile (must report degradation, not silently corrupt output). Physical loopback requires calibrated latency/noise tolerance and is not a bitwise oracle; record as NOT_RUN if native access unavailable.

Consolidation: 18 distinct numbered sources. Priority for next implementation/QA review: RT-UI-01 first (open P0 #145, separate scheduling from parameter-change failures); EQ-MOVE-01 second; MIX-01 for neutral reconstruction diagnostics. Earlier LUFS/true peak/SRC/dither tests remain in the log; no duplicate source added for those topics in this cycle. Do not interpret research or proposed thresholds as evidence that a fix is shipped or verified.
