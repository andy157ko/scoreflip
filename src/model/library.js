/**
 * The user's collection of scores, in IndexedDB.
 *
 * The PDF itself is stored as a Blob alongside its metadata, so a score is one
 * self-contained record and there is no filesystem to keep in sync.
 *
 * A note on durability: Safari evicts IndexedDB from origins it considers
 * inactive, which for an app whose entire value is "my music is in here" is the
 * one genuinely alarming difference from a native app. `requestPersistence`
 * asks the browser not to, and `exportScore` exists so there is always a way
 * out that does not depend on the browser's good behaviour.
 */

const DB_NAME = 'scoreflip';
const DB_VERSION = 1;
const STORE = 'scores';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('addedAt', 'addedAt');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transact(db, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    const result = run(store);
    tx.oncomplete = () => resolve(result instanceof IDBRequest ? result.result : result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export class Library {
  #db;

  static async open() {
    const library = new Library();
    library.#db = await openDatabase();
    return library;
  }

  /**
   * Asks the browser to stop treating our storage as disposable.
   *
   * Granted silently on most desktop browsers once the site has been used a
   * little; on iOS it is best-effort. Worth calling, never worth relying on.
   */
  static async requestPersistence() {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return navigator.storage.persist();
  }

  async all() {
    const scores = await transact(this.#db, 'readonly', (store) => store.getAll());
    return scores.sort((a, b) => b.addedAt - a.addedAt);
  }

  async get(id) {
    return transact(this.#db, 'readonly', (store) => store.get(id));
  }

  /**
   * @param {object} details
   * @param {string} details.title
   * @param {string} [details.composer]
   * @param {string} details.instrument
   * @param {Blob} details.file The PDF.
   * @param {number} details.pageCount
   * @param {string} [details.thumbnail] Data URL of page one, rendered at import
   *   so the library grid never has to open a PDF to draw itself.
   */
  async add({ title, composer = '', instrument, file, pageCount, thumbnail = null }) {
    const score = {
      id: crypto.randomUUID(),
      title,
      composer,
      instrument,
      pageCount,
      file,
      thumbnail,
      addedAt: Date.now(),
      // Populated by a practice pass, or by synthesizing from a read score.
      reference: null,
    };
    await transact(this.#db, 'readwrite', (store) => store.add(score));
    return score;
  }

  async update(score) {
    await transact(this.#db, 'readwrite', (store) => store.put(score));
    return score;
  }

  async remove(id) {
    await transact(this.#db, 'readwrite', (store) => store.delete(id));
  }

  /** Everything needed to reconstruct this score elsewhere. */
  async exportScore(id) {
    const score = await this.get(id);
    if (!score) throw new Error('No such score.');
    return new File([score.file], `${score.title}.pdf`, { type: 'application/pdf' });
  }
}

/** Whether a score has been taught well enough to follow. */
export function canFollow(score) {
  return Boolean(score?.reference?.frameCount);
}
