// LAS-120: a small, versioned library of real mastering cases the local Co-Producer cites as reasoning
// patterns. They are not presets, thresholds or universal rules: each states its limitation. Sources
// are the repository's own research notes; no private audio, stems or hearing data are stored here.
export const CASE_LIBRARY_VERSION = 'mps-cases-1';

const HISTORY = 'docs/audio-engineering/MASTERING_HISTORY_AUDIT_2026-11-12.md';
const POBUD = 'docs/audio-engineering/POBUD_ESHCHE_V5_CASE_STUDY.md';

export const CASES = Object.freeze([
  {
    id: 'MAYAK-308-DIP',
    title: 'Mayak: presence dip near 3:08',
    lesson: 'A time-localised spectral dip can come from the arrangement. An automatic broad +4 kHz master boost was avoided, and a time-local repair attempt did not remove the dip.',
    limitation: 'One song and the user’s own listening; not a threshold, a preset or proof of a defect.',
    source: HISTORY,
  },
  {
    id: 'MAYAK-GUITAR-PAN',
    title: 'Mayak: intentional guitar movement',
    lesson: 'The moving guitar pan was the user’s intent. An offset balance or stereo motion is not a phase defect and is not auto-centred.',
    limitation: 'Intent was confirmed by the user for this song only; other material needs its own check.',
    source: HISTORY,
  },
  {
    id: 'MAYAK-WET-VOCAL',
    title: 'Mayak Spatial V4: wet vocal repeats',
    lesson: 'Delayed vocal copies and a long reverb produced metallic consonants. Keep the lead vocal dry and check sends before adding ambience.',
    limitation: 'An experimental spatial render; it describes a risk, not a measured threshold.',
    source: HISTORY,
  },
  {
    id: 'POBUD-V5-ANCHOR',
    title: 'Pobud eshche V5: centred vocal and bass',
    lesson: 'Width came from placing guitar, keys and ambience while lead vocal and bass stayed centred, not from a global Side boost; already-wide synths and strings were left alone.',
    limitation: 'An 11-stem session approved by its listener; no width or LUFS setting transfers to other songs.',
    source: POBUD,
  },
  {
    id: 'POBUD-96K',
    title: 'Pobud eshche: 48 kHz → 96 kHz export',
    lesson: 'The listener liked a 96 kHz export of a 48 kHz master. Upsampling adds no content above the source’s Nyquist frequency, so that preference is not proof that 96 kHz sounds better.',
    limitation: 'Not a level-matched blind test.',
    source: POBUD,
  },
  {
    id: 'LISTENER-PREFERENCE',
    title: 'Listener approval is a preference',
    lesson: 'A listener-approved version shows that listener’s preference, not an absolute standard. Measurements assist, but a level-matched listening check decides.',
    limitation: 'Applies to every suggestion the Co-Producer makes.',
    source: HISTORY,
  },
].map(item => Object.freeze(item)));

export const caseById = id => CASES.find(item => item.id === id) ?? null;
