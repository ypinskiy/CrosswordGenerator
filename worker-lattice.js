/* worker-lattice.js — runs the fixed-grid lattice generator off the main
 * thread so the UI (spinner, controls) stays responsive during long fills.
 * Loads the pure-logic dictionary + lattice scripts and posts back the result.
 */
importScripts("dictionary.js", "lattice.js");

self.onmessage = function (e) {
  const size = e.data.size;
  const budgetMs = e.data.budgetMs;
  // exclude: array of lowercase words known to have no usable clue — the fill
  // skips them so every placed word gets a real definition.
  const exclude = new Set(e.data.exclude || []);
  try {
    const families = (typeof DICTIONARY_FAMILIES !== "undefined" && DICTIONARY_FAMILIES) || null;
    const preferred = (typeof DICTIONARY_PREFERRED !== "undefined" && DICTIONARY_PREFERRED) || null;
    // Difficulty slider: script.js may send a filtered word pool (Easy/Harder);
    // otherwise fall back to the full embedded dictionary.
    const dictionary = (e.data.words && e.data.words.length) ? e.data.words
      : (typeof DICTIONARY_WORDS !== "undefined" ? DICTIONARY_WORDS : null);
    // Forward lattice progress to the main thread so the console shows where a
    // long fill is spending time (and whether it is stuck) instead of going dark.
    const res = Lattice.buildPuzzle(size, {
      timeBudgetMs: budgetMs, exclude: exclude, families: families, preferred: preferred,
      dictionary: dictionary,
      onProgress: (p) => self.postMessage({ type: "progress", p: p }),
    });
    // res.puzzle.cells is a Map — structured clone handles it.
    self.postMessage({ type: "done", res: res });
  } catch (err) {
    self.postMessage({ type: "error", message: (err && err.message) || String(err) });
  }
};