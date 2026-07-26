# ScoreFlip

Sheet music that turns its own pages, by listening to you play.

Import a PDF, play the piece through once turning pages by hand, and after that
ScoreFlip follows your playing and turns them for you. It runs entirely in the
browser — your scores and your audio never leave the device, and there is no
server to pay for.

> **Status: early.** The follower works and is tested, but only against
> synthesized audio so far. Whether it holds up on a real instrument in a real
> room is the open question. See [Known limitations](#known-limitations).

## Why not just read the score?

Because it can't. A PDF is a picture of a page — there is no data in it saying
"C, then E, then G". Getting notes out of an image means optical music
recognition, and on real piano scans the best open engines are wrong about
roughly two thirds of the symbols. Grand staves are the specific thing they
break on.

So ScoreFlip never reads the notation. It listens.

The practice pass records what the music *sounds like*, in order, together with
where you turned the pages. Following is then a matter of working out where in
that recording you currently are — which is a solved problem — rather than
recognising notes, which is not.

This also turns out to be *better* than reading the score even when you can. A
recorded performance implicitly encodes tempo, articulation and trills that a
symbolic score does not, and published results have audio-to-audio alignment
beating score-based alignment on every piece tested.

## Try it

No build step. Any static file server will do:

```bash
python3 -m http.server 8123
```

Then open `http://localhost:8123`.

Add a PDF, open it, press **Teach**, play the piece through turning pages as you
normally would, and press **Save**. Then press **Follow** and play it again.

Page turns fire about two seconds early, because turning as you reach the last
bar is already too late.

## How it works

```
mic → AudioWorklet → 48k↓24k → LSE features → online DTW → page turn
```

**Features.** Every 20 ms, an 84-bin log-frequency spectrum, half-wave-rectified
against the previous frame so only energy that just *arrived* survives, summed
over a ~100 ms window and L2-normalised. That last step matters more than it
looks: taking a difference discards steady state, so reverb tails and instrument
colour largely fall out, and normalising discards loudness.

**Tracking.** Banded online dynamic time warping against the reference, scoring
by cost *per step* rather than cost in total. Roughly 30 µs per frame, so about
0.15% of one core.

**Turning.** Three guards sit between an estimate and an actual page turn —
smoothed confidence, stability across consecutive frames, and forward-only — and
all of them fail closed. The cardinal sin is not turning late; it is turning to
the wrong page.

**Correcting.** Turn a page by hand while following and it takes that as "I'm
here", seeking the tracker rather than fighting you. Automatic recovery after a
stop takes seconds you do not have mid-rehearsal.

Bluetooth page-turn pedals work too — they present as keyboards, so the arrow
and page keys are wired up.

## Tests

```bash
node test/align.test.js      # tracking accuracy against a known alignment
node test/follow.test.js     # teach one performance, follow a different one
node test/tracking.test.js   # does it respond to tempo, or just replay a clock?
node test/contrast.test.js   # is a given reference localisable at all?
```

`tracking.test.js` is the interesting one. A follower that had quietly
degenerated into replaying its recorded timing would report the same position
rate however fast you played; this measures that it doesn't.

`contrast.test.js` exists because a real recording failed in a way every other
test missed.

## Known limitations

- **Only tested on synthesized audio.** Reference and live audio came from the
  same synthesizer, so onsets aligned perfectly. Real playing does not.
- **Onset-based features favour percussive instruments.** Piano is the best
  case. Violin and flute, with soft attacks, are expected to be harder and are
  not yet validated.
- **Practice looping is unsolved**, here and in the literature. Stopping, backing
  up and repeating four bars will lose the tracker. Turn auto-flip off to
  practise.
- **Browser storage can be evicted.** Safari in particular may clear IndexedDB
  for origins it considers inactive. Keep your original PDFs.
- **Handwritten and heavily reverberant material** are untested.

## Built with

- [PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0) for rendering, vendored in `vendor/`.
- Test fixtures derive from the [music21](https://www.music21.org/) corpus.
  *Maple Leaf Rag* (Scott Joplin, 1899) is public domain.

The approach follows published work on online time warping and audio-to-audio
alignment, particularly Dixon's OLTW and Arzt & Widmer's work on tracking via
reference performances.

## Licence

[GNU AGPL-3.0](LICENSE). If you run a modified version as a public service, you
have to share your changes.
