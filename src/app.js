/**
 * Wiring: library grid, import, and the reader.
 */

import { Library, canFollow } from './model/library.js';
import { byFamily, instrument } from './model/instruments.js';
import { Reader, ScoreDocument } from './reader/reader.js';
import { AudioCapture, openMicrophone } from './audio/capture.js';
import { FeatureExtractor } from './audio/features.js';
import { ReferenceRecorder, MIN_USEFUL_CONTRAST } from './audio/reference.js';
import { Follower } from './audio/follower.js';

const el = (id) => document.getElementById(id);

const library = await Library.open();
Library.requestPersistence().then((granted) => {
  if (!granted) {
    console.warn('Storage is not persistent — the browser may evict saved scores.');
  }
});

const reader = new Reader(el('reader-surface'));
let openScore = null;
let chromeTimer = null;

// ------------------------------------------------------------------ library

async function renderLibrary() {
  const scores = await library.all();
  el('empty').hidden = scores.length > 0;
  el('grid').replaceChildren(...scores.map(card));
}

function card(score) {
  const node = document.createElement('button');
  node.className = 'card';
  node.innerHTML = `
    <div class="card-page">
      ${score.thumbnail ? `<img alt="" src="${score.thumbnail}">` : ''}
      ${canFollow(score) ? '<span class="card-badge">follows</span>' : ''}
    </div>
    <div>
      <div class="card-title"></div>
      <div class="card-sub"></div>
    </div>
  `;
  node.querySelector('.card-title').textContent = score.title;
  node.querySelector('.card-sub').textContent =
    score.composer || instrument(score.instrument).name;
  node.addEventListener('click', () => openReader(score));
  node.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    showCardMenu(event.clientX, event.clientY, score);
  });

  // Touch has no right-click, and this is meant to live on a tablet — so a
  // long press opens the same menu. Any movement cancels it, otherwise a scroll
  // that starts on a card would fire the menu mid-swipe.
  let pressTimer = null;
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
  node.addEventListener('touchstart', (event) => {
    const touch = event.touches[0];
    pressTimer = setTimeout(() => {
      pressTimer = null;
      showCardMenu(touch.clientX, touch.clientY, score);
    }, 500);
  }, { passive: true });
  node.addEventListener('touchmove', cancelPress, { passive: true });
  node.addEventListener('touchend', cancelPress);
  node.addEventListener('touchcancel', cancelPress);

  return node;
}

// -------------------------------------------------------------- card menu

let menuScore = null;

function showCardMenu(x, y, score) {
  menuScore = score;
  const menu = el('card-menu');
  menu.hidden = false;
  // Place it at the pointer, then nudge back inside the viewport if it would
  // hang off the edge.
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - width - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - height - 8)}px`;
}

function hideCardMenu() {
  el('card-menu').hidden = true;
  menuScore = null;
}

document.addEventListener('pointerdown', (event) => {
  if (!el('card-menu').hidden && !event.target.closest('#card-menu')) hideCardMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') hideCardMenu();
});
window.addEventListener('blur', hideCardMenu);

el('card-menu').addEventListener('click', async (event) => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  const score = menuScore;
  hideCardMenu();
  if (!action || !score) return;

  if (action === 'delete') {
    const taught = canFollow(score) ? '\n\nWhat it learned about this piece will be lost too.' : '';
    if (!confirm(`Delete “${score.title}”?${taught}`)) return;
    await library.remove(score.id);
    renderLibrary();
    return;
  }

  if (action === 'rename') {
    const dialog = el('rename');
    const form = dialog.querySelector('form');
    form.title.value = score.title;
    form.composer.value = score.composer ?? '';
    dialog.showModal();
    dialog.addEventListener('close', async () => {
      if (dialog.returnValue !== 'save') return;
      const title = form.title.value.trim();
      if (!title) return;
      score.title = title;
      score.composer = form.composer.value.trim();
      await library.update(score);
      renderLibrary();
    }, { once: true });
  }
});

// ------------------------------------------------------------------- import

const instrumentSelect = el('instrument');
for (const { family, instruments } of byFamily()) {
  const group = document.createElement('optgroup');
  group.label = family;
  for (const item of instruments) {
    const option = document.createElement('option');
    option.value = item.id;
    option.textContent = item.name;
    group.append(option);
  }
  instrumentSelect.append(group);
}

function updateInstrumentHint() {
  const chosen = instrument(instrumentSelect.value);
  el('instrument-hint').textContent = chosen.polyphonic
    ? 'Several notes at once — the hardest case to follow, so expect to teach this piece before it can follow you.'
    : 'A single line at a time, which is the easiest case for the app to follow.';
}
instrumentSelect.addEventListener('change', updateInstrumentHint);
updateInstrumentHint();

el('add').addEventListener('click', () => el('file').click());

el('file').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;

  let pageCount;
  let thumbnail = null;
  try {
    const document_ = await ScoreDocument.load(file);
    pageCount = document_.pageCount;
    thumbnail = await document_.thumbnail().catch(() => null);
    document_.destroy();
  } catch (error) {
    // Anything thrown in here used to vanish into an unhandled rejection and
    // the import simply did nothing, with no clue why.
    console.error('Import failed', error);
    alert(`That file could not be opened as a PDF.\n\n${error.message}`);
    return;
  }

  const dialog = el('details');
  const form = dialog.querySelector('form');
  form.title.value = file.name.replace(/\.pdf$/i, '');
  form.composer.value = '';
  el('details-pages').textContent = `${pageCount} page${pageCount === 1 ? '' : 's'}`;

  dialog.showModal();
  dialog.addEventListener('close', async () => {
    if (dialog.returnValue !== 'add') return;
    await library.add({
      title: form.title.value.trim() || file.name,
      composer: form.composer.value.trim(),
      instrument: form.instrument.value,
      file,
      pageCount,
      thumbnail,
    });
    renderLibrary();
  }, { once: true });
});

// ------------------------------------------------------------------- reader

async function openReader(score) {
  openScore = score;
  el('library-view').hidden = true;
  el('reader-view').hidden = false;
  el('reader-instrument').textContent = instrument(score.instrument).name;
  el('reader-follow').textContent = canFollow(score) ? 'Follow' : 'Teach';
  el('reader-follow').disabled = false;
  // A first take is rarely the best one, and a piece learned in one room may
  // need relearning in another — so teaching again is always available.
  el('reader-reteach').hidden = !canFollow(score);

  await reader.open(score.file);
  updatePageLabel();
  showChrome();
}

async function closeReader() {
  // Leaving mid-take would previously save it silently. Ask instead — and if
  // they mean it, discard rather than keep a run-through they walked out on.
  if (session?.mode === 'teach' && session.recorder.seconds > 3
      && !confirm('Leave without saving this recording?')) {
    return;
  }
  // Never leave the microphone open behind a closed reader.
  await stopSession({ save: false });
  reader.close();
  openScore = null;
  el('reader-view').hidden = true;
  el('library-view').hidden = false;
  renderLibrary();
}

function updatePageLabel() {
  const total = openScore?.pageCount ?? 0;
  const first = reader.pageIndex + 1;
  const last = Math.min(total, first + reader.pageStride - 1);
  el('reader-page').textContent =
    last > first ? `Pages ${first}–${last} of ${total}` : `Page ${first} of ${total}`;
}

/** Fades the controls out after a few idle seconds, so they aren't over the music. */
function showChrome() {
  el('reader-chrome').dataset.hidden = 'false';
  clearTimeout(chromeTimer);
  chromeTimer = setTimeout(() => {
    el('reader-chrome').dataset.hidden = 'true';
  }, 4000);
}

reader.addEventListener('pagechange', (event) => {
  updatePageLabel();
  showChrome();
  if (!session) return;

  if (session.mode === 'teach') {
    session.recorder.markTurn(event.detail.index);
    updateSessionLabel();
  } else if (session.mode === 'follow' && !session.turningItself) {
    // The performer just corrected us by hand. Treat it as "I'm here" rather
    // than fighting them — automatic recovery takes seconds we don't have.
    session.follower.relocateTo(event.detail.index);
    el('session-label').textContent = `Re-synced to page ${event.detail.index + 1}`;
  }
});
reader.addEventListener('chrometoggle', () => {
  const chrome = el('reader-chrome');
  if (chrome.dataset.hidden === 'true') showChrome();
  else chrome.dataset.hidden = 'true';
});

el('reader-back').addEventListener('click', closeReader);

// ------------------------------------------------------- teach and follow

/**
 * An open microphone plus whatever is consuming it.
 * @type {{mode: 'teach'|'follow', context: AudioContext, stream: MediaStream,
 *         capture: AudioCapture, extractor: FeatureExtractor,
 *         recorder?: ReferenceRecorder, follower?: Follower,
 *         turningItself?: boolean} | null}
 */
let session = null;

async function startSession(mode) {
  const context = new AudioContext();
  await context.resume();

  let stream;
  let source;
  try {
    ({ stream, source } = await openMicrophone(context));
  } catch (error) {
    context.close();
    alert(
      error.name === 'NotAllowedError'
        ? 'ScoreFlip needs microphone access to hear you play.'
        : `Could not open the microphone.\n\n${error.message}`,
    );
    return;
  }

  const capture = new AudioCapture(context, { targetSampleRate: 24000 });
  const extractor = new FeatureExtractor();
  session = { mode, context, stream, capture, extractor, startPage: reader.pageIndex };

  if (mode === 'teach') {
    session.recorder = new ReferenceRecorder(reader.pageIndex);
  } else {
    session.follower = new Follower(openScore.reference);
    session.follower.addEventListener('turn', (event) => {
      // Flag it so the resulting pagechange isn't mistaken for a correction.
      session.turningItself = true;
      reader.goTo(event.detail.to);
      session.turningItself = false;
    });
  }

  capture.onSamples((samples) => {
    for (const frame of extractor.push(samples)) {
      if (session?.mode === 'teach') session.recorder.addFrame(frame);
      else if (session?.mode === 'follow') {
        const state = session.follower.step(frame);
        el('session-meter-fill').style.width = `${Math.round(state.confidence * 100)}%`;
      }
    }
    updateSessionLabel();
  });

  await capture.connect(source);

  const bar = el('reader-session');
  bar.hidden = false;
  bar.dataset.mode = mode;
  el('session-stop').textContent = mode === 'teach' ? 'Save' : 'Stop';
  el('session-restart').hidden = mode !== 'teach';
  el('session-discard').hidden = mode !== 'teach';
  el('reader-follow').disabled = true;
  el('reader-reteach').hidden = true;
  updateSessionLabel();
  showChrome();
}

/**
 * Throws away the take and begins again, without closing the microphone.
 *
 * Fluffing a run-through is the normal case, not the exception — nobody plays a
 * piece clean first time — so starting over has to be one tap and no ceremony.
 */
function restartTeach() {
  if (session?.mode !== 'teach') return;
  session.extractor.reset();
  session.recorder = new ReferenceRecorder(session.startPage);
  // Back to where the take began, since that is where the new one starts.
  reader.goTo(session.startPage);
  el('session-label').textContent = 'Starting over — play when ready';
  showChrome();
}

function updateSessionLabel() {
  if (!session) return;
  if (session.mode === 'teach') {
    const turns = session.recorder.turnPoints.length - 1;
    el('session-label').textContent =
      `Learning — play through and turn pages as usual · ${session.recorder.seconds.toFixed(0)}s`
      + (turns ? ` · ${turns} turn${turns === 1 ? '' : 's'}` : '');
    el('session-meter-fill').style.width = '0%';
  } else {
    const follower = session.follower;
    const ratio = follower.tempoRatio;
    // Showing the detected tempo is the honest way to answer "is it really
    // listening?" — it moves when you change speed, and a follower that had
    // quietly become a stopwatch would be pinned at 1.00 no matter what.
    const tempo = ratio === null
      ? 'listening…'
      : ratio < 0.05
        ? 'waiting — no sound'
        : `${ratio.toFixed(2)}× your taught tempo`;
    el('session-label').textContent =
      `Following · ${follower.seconds.toFixed(1)}s in · ${tempo}`;
  }
}

/**
 * Closes the microphone and ends the session.
 *
 * Saving is opt-in rather than automatic: a take is only kept when the
 * performer says so. Anything else — backing out, discarding, navigating away —
 * leaves whatever reference was already there untouched.
 */
async function stopSession({ save = false } = {}) {
  if (!session) return;
  const finished = session;
  session = null;

  finished.capture.disconnect();
  finished.stream.getTracks().forEach((track) => track.stop());
  finished.context.close();
  el('reader-session').hidden = true;
  el('reader-follow').disabled = false;

  if (finished.mode === 'teach' && save) {
    const reference = finished.recorder.finish();
    if (!reference) {
      alert(finished.recorder.problem === 'silent'
        ? 'That recording had no sound in it. Check that the right microphone is '
          + 'selected and that nothing else is using it, then try again.'
        : 'That was too short to learn from. Try playing at least a few seconds.');
    } else {
      openScore.reference = reference;
      await library.update(openScore);
      el('reader-follow').textContent = 'Follow';
      // A take can be loud, clean and still impossible to follow, if every
      // moment of it resembles every other. Better to say so now than to let it
      // fail silently in the middle of a performance.
      if (reference.contrast < MIN_USEFUL_CONTRAST) {
        alert(
          'Saved, but this recording may not follow reliably — the app struggles '
          + 'to tell one part of it from another.\n\n'
          + `Distinctiveness: ${reference.contrast.toFixed(2)} `
          + `(${MIN_USEFUL_CONTRAST} or higher works best)\n\n`
          + 'Re-teaching usually helps: play a little closer to the microphone, '
          + 'and keep background noise down.',
        );
      }
    }
  }
  el('reader-follow').disabled = false;
  el('reader-reteach').hidden = !canFollow(openScore);
  showChrome();
}

el('session-stop').addEventListener('click', () => stopSession({ save: true }));
el('session-restart').addEventListener('click', restartTeach);
el('session-discard').addEventListener('click', () => {
  if (session?.recorder?.seconds > 3
      && !confirm('Discard this recording? The piece will keep whatever it already knew.')) {
    return;
  }
  stopSession({ save: false });
});

el('reader-follow').addEventListener('click', () => {
  // While a session is running the session bar owns the controls, so this
  // button steps aside rather than offering a second, ambiguous way to stop.
  if (session) return;
  startSession(canFollow(openScore) ? 'follow' : 'teach');
});

el('reader-reteach').addEventListener('click', () => {
  if (session) return;
  // The existing reference stays until a new take is explicitly saved, so
  // abandoning a re-teach leaves the piece exactly as it was.
  startSession('teach');
});

await renderLibrary();
