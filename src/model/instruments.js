/**
 * The instrument a score is played on.
 *
 * This is not filing metadata — it decides how the follower listens. A single
 * line at a time is the easy case; several notes at once is the hard one, and
 * the onset-based features the tracker uses are noticeably happier with
 * percussive attacks than with a soft-tongued flute entry. Asking up front
 * means the follower can be told what to expect.
 */

export const INSTRUMENTS = [
  { id: 'piano', name: 'Piano', family: 'Keyboard & Harp', polyphonic: true },
  { id: 'harp', name: 'Harp', family: 'Keyboard & Harp', polyphonic: true },
  { id: 'organ', name: 'Organ', family: 'Keyboard & Harp', polyphonic: true },

  { id: 'violin', name: 'Violin', family: 'Strings', polyphonic: false },
  { id: 'viola', name: 'Viola', family: 'Strings', polyphonic: false },
  { id: 'cello', name: 'Cello', family: 'Strings', polyphonic: false },
  { id: 'doubleBass', name: 'Double Bass', family: 'Strings', polyphonic: false },
  { id: 'guitar', name: 'Guitar', family: 'Strings', polyphonic: true },

  { id: 'flute', name: 'Flute', family: 'Woodwinds', polyphonic: false },
  { id: 'recorder', name: 'Recorder', family: 'Woodwinds', polyphonic: false },
  { id: 'oboe', name: 'Oboe', family: 'Woodwinds', polyphonic: false },
  { id: 'clarinet', name: 'Clarinet', family: 'Woodwinds', polyphonic: false },
  { id: 'bassoon', name: 'Bassoon', family: 'Woodwinds', polyphonic: false },
  { id: 'saxophone', name: 'Saxophone', family: 'Woodwinds', polyphonic: false },

  { id: 'trumpet', name: 'Trumpet', family: 'Brass', polyphonic: false },
  { id: 'horn', name: 'Horn', family: 'Brass', polyphonic: false },
  { id: 'trombone', name: 'Trombone', family: 'Brass', polyphonic: false },
  { id: 'tuba', name: 'Tuba', family: 'Brass', polyphonic: false },

  { id: 'voice', name: 'Voice', family: 'Other', polyphonic: false },
  { id: 'other', name: 'Other', family: 'Other', polyphonic: false },
];

/** Fixed order, so the picker reads like a score rather than a dictionary. */
export const FAMILIES = ['Keyboard & Harp', 'Strings', 'Woodwinds', 'Brass', 'Other'];

export function instrument(id) {
  return INSTRUMENTS.find((i) => i.id === id) ?? INSTRUMENTS[0];
}

export function byFamily() {
  return FAMILIES.map((family) => ({
    family,
    instruments: INSTRUMENTS.filter((i) => i.family === family),
  }));
}
