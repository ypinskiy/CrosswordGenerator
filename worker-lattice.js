/* worker-lattice.js — runs the fixed-grid lattice generator off the main
 * thread so the UI (spinner, controls) stays responsive during long fills.
 * Loads the pure-logic dictionary + difficulty + lattice scripts and posts
 * back the result. The message carries only {size, budgetMs, level} — the
 * difficulty pool is computed here (Lattice.poolForLevel) so no word arrays
 * cross postMessage.
 */
importScripts("dictionary.js");
// difficulty.js drives the Easy/Harder/Hardest pools; tolerate its absence
// (poolForLevel then falls back to the full dictionary).
try { importScripts("difficulty.js"); } catch (e) { /* full dictionary fallback */ }
importScripts("lattice.js");

self.onmessage = function (e) {
  const size = e.data.size;
  const budgetMs = e.data.budgetMs;
  try {
    const families = (typeof DICTIONARY_FAMILIES !== "undefined" && DICTIONARY_FAMILIES) || null;
    const preferred = (typeof DICTIONARY_PREFERRED !== "undefined" && DICTIONARY_PREFERRED) || null;
    // Difficulty slider: the main thread sends the level (0/1/2); the pool is
    // derived locally from dictionary.js + difficulty.js.
    const dictionary = Lattice.poolForLevel(e.data.level || 0);
    // Forward lattice progress to the main thread so the console shows where a
    // long fill is spending time (and whether it is stuck) instead of going dark.
    const res = Lattice.buildPuzzle(size, {
      timeBudgetMs: budgetMs, families: families, preferred: preferred,
      dictionary: dictionary,
      onProgress: (p) => self.postMessage({ type: "progress", p: p }),
    });
    // res.puzzle.cells is a Map — structured clone handles it.
    self.postMessage({ type: "done", res: res });
  } catch (err) {
    self.postMessage({ type: "error", message: (err && err.message) || String(err) });
  }
};