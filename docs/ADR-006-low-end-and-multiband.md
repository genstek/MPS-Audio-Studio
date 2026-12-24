# ADR-006: crossovers of the bass enhancement and the multiband compressor

Date: 2026-12-24. Issue: #56, item 7. Status: accepted for both; the bass enhancement is built first.

## Question

Both processors have to treat a part of the spectrum on its own. The usual ways to split a signal each cost something:

| Way | Phase | Delay | Sum of the bands with nothing to do |
|---|---|---|---|
| Linkwitz-Riley split, minimum phase | turns around every crossover, also at rest | none | same level, different samples |
| Linear-phase split | none | about 40 ms or more for a crossover near 100 Hz, on or off, since the chain's delay must not change | exact |
| **No split: filters on the untouched sound** | only while and where the gain moves | none | **exact** |

## Decision

No split. The sound stays in one piece, and each processor changes it with minimum-phase filters:

- **Bass enhancement**: harmonics are made from a filtered copy of the low end and added. The copy's phase does not matter to the sound itself.
- **Multiband compressor**: the bands are split only for measuring their level. The gains are applied with one low shelf and one high shelf around an overall gain, whose shapes move with the reduction. With no reduction every filter is at 0 dB and gives the input samples.

## Why

- Bypass and "nothing to do" can be verified exactly, as for the other processors.
- No pre-echo in front of kick drums, which long linear-phase filters give at low frequencies.
- No more delay in live playback and none to compensate.

## Price

- While the gain moves, the phase around the crossovers moves with it, as with any analog-style equalizer.
- Shelves of 12 dB per octave separate the bands less sharply than a 24 dB split. A band's gain reaches into its neighbours.
- The low cut of the bass enhancement turns the phase of the low end, which can raise peaks a little.

## When to look again

If a sharper separation is asked for, a linear-phase split can be an export-only choice, once live and export may differ in delay.
