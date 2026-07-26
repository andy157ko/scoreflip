/**
 * The performance view: a score on a music stand.
 *
 * Deliberately spare. While playing, the performer should see the music and
 * essentially nothing else, and every control has to be hittable without
 * looking — so the outer quarters of the display are page-turn targets large
 * enough to hit with an elbow, and the chrome fades itself out.
 */

import * as pdfjs from '../../vendor/pdf.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdf.worker.mjs', import.meta.url).href;

/** A loaded PDF, rendered on demand. */
export class ScoreDocument {
  #doc;
  #task;

  static async load(blob) {
    const document = new ScoreDocument();
    const data = new Uint8Array(await blob.arrayBuffer());
    // Keep the loading task: it owns teardown. The resolved document proxy does
    // not expose destroy(), so releasing the worker has to go through here.
    document.#task = pdfjs.getDocument({ data });
    document.#doc = await document.#task.promise;
    return document;
  }

  get pageCount() {
    return this.#doc.numPages;
  }

  /**
   * Draws a page into a canvas, sized to fill `box` without distortion.
   * @returns {{task: object}} the render task, so a fast page turn can cancel it
   */
  async render(index, canvas, box) {
    const page = await this.#doc.getPage(index + 1);
    const natural = page.getViewport({ scale: 1 });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const fit = Math.min(box.width / natural.width, box.height / natural.height);
    const viewport = page.getViewport({ scale: fit * dpr });

    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

    const task = page.render({
      canvasContext: canvas.getContext('2d', { alpha: false }),
      viewport,
    });
    await task.promise;
    return task;
  }

  /** First page, small, for the library grid. */
  async thumbnail(width = 320) {
    const page = await this.#doc.getPage(1);
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / natural.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({
      canvasContext: canvas.getContext('2d', { alpha: false }),
      viewport,
    }).promise;
    return canvas.toDataURL('image/jpeg', 0.8);
  }

  destroy() {
    this.#task?.destroy();
    this.#task = null;
    this.#doc = null;
  }
}

export class Reader extends EventTarget {
  /**
   * @param {HTMLElement} container
   */
  constructor(container) {
    super();
    this.container = container;
    this.document = null;
    this.pageIndex = 0;
    this.renderToken = 0;
    this.wakeLock = null;

    container.innerHTML = `
      <div class="reader-pages"></div>
      <div class="reader-zones">
        <button class="reader-zone" data-zone="previous" aria-label="Previous page"></button>
        <button class="reader-zone reader-zone--centre" data-zone="chrome" aria-label="Show controls"></button>
        <button class="reader-zone" data-zone="next" aria-label="Next page"></button>
      </div>
    `;
    this.pagesEl = container.querySelector('.reader-pages');

    container.querySelector('.reader-zones').addEventListener('click', (event) => {
      const zone = event.target.closest('[data-zone]')?.dataset.zone;
      if (zone === 'next') this.next();
      else if (zone === 'previous') this.previous();
      else if (zone === 'chrome') this.dispatchEvent(new Event('chrometoggle'));
    });

    // Page-turn pedals are Bluetooth HID keyboards — they arrive as ordinary
    // key events, so supporting them costs nothing and gives the follower a
    // floor it can never be worse than.
    this.onKeyDown = (event) => {
      if (['ArrowRight', 'PageDown', 'ArrowDown', ' '].includes(event.key)) {
        event.preventDefault();
        this.next();
      } else if (['ArrowLeft', 'PageUp', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        this.previous();
      }
    };

    this.onResize = () => this.#draw();
    this.resizeObserver = new ResizeObserver(() => this.#draw());
  }

  /** A spread is the point of a tablet on a stand — but only if it still reads. */
  get spread() {
    const { width, height } = this.container.getBoundingClientRect();
    return width > height && width >= 900;
  }

  get pageStride() {
    return this.spread ? 2 : 1;
  }

  async open(blob) {
    this.document?.destroy();
    this.document = await ScoreDocument.load(blob);
    this.pageIndex = 0;
    window.addEventListener('keydown', this.onKeyDown);
    this.resizeObserver.observe(this.container);
    await this.#draw();
    this.#acquireWakeLock();
    return this.document.pageCount;
  }

  goTo(index) {
    if (!this.document) return;
    const clamped = Math.max(0, Math.min(this.document.pageCount - 1, index));
    if (clamped === this.pageIndex) return;
    this.pageIndex = clamped;
    this.dispatchEvent(new CustomEvent('pagechange', { detail: { index: clamped } }));
    this.#draw();
  }

  next() {
    this.goTo(this.pageIndex + this.pageStride);
  }

  previous() {
    this.goTo(this.pageIndex - this.pageStride);
  }

  async #draw() {
    if (!this.document) return;
    const token = ++this.renderToken;

    const indices = [this.pageIndex];
    if (this.spread && this.pageIndex + 1 < this.document.pageCount) {
      indices.push(this.pageIndex + 1);
    }

    const bounds = this.container.getBoundingClientRect();
    const box = {
      width: (bounds.width - 8 * indices.length) / indices.length,
      height: bounds.height - 8,
    };
    if (box.width <= 0 || box.height <= 0) return;

    const canvases = indices.map(() => document.createElement('canvas'));
    await Promise.all(
      indices.map((index, i) => this.document.render(index, canvases[i], box).catch(() => {})),
    );
    // A newer draw started while this one was rendering; discard ours.
    if (token !== this.renderToken) return;

    this.pagesEl.replaceChildren(...canvases);
  }

  /** Music stands do not have a "keep awake" setting. */
  async #acquireWakeLock() {
    try {
      this.wakeLock = await navigator.wakeLock?.request('screen');
      // iOS drops the lock whenever the tab is backgrounded; take it again.
      document.addEventListener('visibilitychange', this.onVisibility ??= async () => {
        if (document.visibilityState === 'visible' && !this.wakeLock) {
          this.wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);
        }
      });
      this.wakeLock?.addEventListener('release', () => { this.wakeLock = null; });
    } catch {
      // Unsupported or refused — the screen will dim, which is a nuisance
      // rather than a failure.
    }
  }

  close() {
    window.removeEventListener('keydown', this.onKeyDown);
    if (this.onVisibility) document.removeEventListener('visibilitychange', this.onVisibility);
    this.resizeObserver.disconnect();
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
    this.document?.destroy();
    this.document = null;
    this.pagesEl.replaceChildren();
  }
}
