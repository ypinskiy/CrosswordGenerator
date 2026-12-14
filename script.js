"use strict";
/* ============================ PURE LOGIC (DOM-free, testable) ============================ */

// Row-major numbering; returns {numbers: Map "x,y"->n, acrossClues, downClues}
function numberGrid(puzzle) {
  const { placed } = puzzle;
  const numbers = new Map();
  const acrossClues = [], downClues = [];

  // Number every placed word's start cell, row-major. (Deriving starts from the
  // cells instead would miss words in dense/touching mode that begin directly
  // beside another letter.) A cell starting both an Across and a Down word gets
  // one shared number with two clues, as in real crosswords.
  const starts = new Map(); // "x,y" -> [placed indices]
  placed.forEach((p, i) => {
    const k = p.x + "," + p.y;
    if (!starts.has(k)) starts.set(k, []);
    starts.get(k).push(i);
  });
  const sortedStarts = [...starts.keys()]
    .map(k => k.split(",").map(Number))
    .sort((a, b) => a[1] - b[1] || a[0] - b[0]);

  let n = 0;
  for (const [x, y] of sortedStarts) {
    n++;
    numbers.set(x + "," + y, n);
    for (const idx of starts.get(x + "," + y)) {
      (placed[idx].dir === "A" ? acrossClues : downClues).push({ num: n, wordIdx: idx });
    }
  }
  acrossClues.sort((a, b) => a.num - b.num);
  downClues.sort((a, b) => a.num - b.num);
  return { numbers, acrossClues, downClues };
}

// Rules validator. Checks a built puzzle against standard crossword rules and
// splits findings into errors (rule violations) and warnings (style notes).
function validatePuzzle(puzzle, opts) {
  opts = opts || {};
  const { cells, placed, width, height } = puzzle;
  const key = (x, y) => x + "," + y;
  const errors = [], warnings = [];

  // 1. Minimum entry length: no 1- or 2-letter entries.
  for (const p of placed)
    if (p.text.length < 3) errors.push({ rule: "minLength", detail: p.text });

  // 2. No duplicate words.
  const seen = new Set();
  for (const p of placed) {
    const w = p.text.toLowerCase();
    if (seen.has(w)) errors.push({ rule: "duplicate", detail: w });
    seen.add(w);
  }

  // 3. No ghost runs: every maximal run of 2+ letters in either direction
  //    must be exactly one placed, clued word. (The builder enforces this at
  //    placement time; this is the independent post-build verification.)
  {
    const checkRuns = (horizontal) => {
      const outer = horizontal ? height : width, inner = horizontal ? width : height;
      for (let a = 0; a < outer; a++) {
        let run = [];
        const flush = () => {
          if (run.length >= 2) {
            const [x0, y0] = run[0];
            const dir = horizontal ? "A" : "D";
            const ok = placed.some(p => p.dir === dir && p.x === x0 && p.y === y0 && p.text.length === run.length);
            if (!ok) errors.push({
              rule: "ghostRun",
              detail: run.map(([x, y]) => cells.get(key(x, y)).letter).join(""),
            });
          }
          run = [];
        };
        for (let b = 0; b <= inner; b++) {
          const x = horizontal ? b : a, y = horizontal ? a : b;
          if (cells.has(key(x, y))) run.push([x, y]); else flush();
        }
      }
    };
    checkRuns(true);
    checkRuns(false);
  }

  // 4. Unchecked letters (American style): every letter should belong to both
  //    an Across and a Down word.
  let unchecked = 0;
  for (const c of cells.values())
    if (!c.across.length || !c.down.length) unchecked++;
  if (unchecked)
    warnings.push({ rule: "uncheckedLetters", detail: unchecked + " letters appear in only one direction" });

  // 5. All-over interlock: the puzzle must be one connected piece (words linked
  //    by shared cells or, in dense mode, by touching).
  const parent = placed.map((_, i) => i);
  const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const union = (a, b) => { parent[find(a)] = find(b); };
  for (const [k, c] of cells) {
    const [x, y] = k.split(",").map(Number);
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const nb = cells.get((x + dx) + "," + (y + dy));
      if (!nb) continue;
      for (const i of c.across.concat(c.down))
        for (const j of nb.across.concat(nb.down)) union(i, j);
    }
  }
  const components = new Set(placed.map((_, i) => find(i))).size;
  if (components > 1)
    errors.push({ rule: "disconnected", detail: components + " isolated sections" });

  // 6. Rotational symmetry: 180-degree rotation should reproduce the same
  //    black/white layout (style note — placement generators rarely achieve it).
  let asym = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < Math.ceil(width / 2); x++) {
      const a = cells.has(key(x, y));
      const b = cells.has(key(width - 1 - x, height - 1 - y));
      if (a !== b) asym++;
    }
  if (asym) warnings.push({ rule: "asymmetry", detail: asym + " asymmetric cell positions under 180-degree rotation" });

  // 7. Odd grid dimensions (style note).
  if (width % 2 === 0 || height % 2 === 0)
    warnings.push({ rule: "evenGrid", detail: width + "x" + height + " (standard grids are odd-sized)" });

  return {
    errors, warnings,
    stats: {
      grid: width + "x" + height, words: placed.length,
      unchecked, asymmetricCells: asym, components,
    },
  };
}
/* ============================ END PURE LOGIC ============================ */

/* ---------------------------- Word fetching ---------------------------- */


const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Fetch a definition for `word`. Transient failures (network/CORS/rate-limit/
// 5xx) are retried with backoff so a momentary API hiccup doesn't cost us a
// real clue. A 404 (the word genuinely has no entry — an abbreviation or
// proper noun) is definitive and returns null without retrying.
async function fetchDefinition(word, retries = 2) {
  const url = "https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word);
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url);
      if (res.status === 404) return null; // genuinely no entry — definitive
      if (!res.ok) {                       // 429/5xx — transient, retry
        if (attempt < retries) await sleep(250 * (attempt + 1));
        continue;
      }
      const data = await res.json();
      for (const entry of data) {
        for (const meaning of entry.meanings || []) {
          const def = (meaning.definitions || []).find(d => d.definition);
          if (def) return def.definition;
        }
      }
      return null; // 200 but no definition found
    } catch (e) {
      // Network/CORS error — transient, retry with backoff.
      if (attempt < retries) await sleep(250 * (attempt + 1));
    }
  }
  return null; // gave up after retries
}

// Map with bounded concurrency (avoids hammering the dictionary API for 100 words).
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

/* ---------------------------- Puzzle state ---------------------------- */

let currentPuzzle = null; // {puzzle, numbering, definitions: Map, source}

// Escape a string for safe use inside a RegExp.
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// Return the definition only if it does not give the answer away. Drops a
// definition that contains the answer or its stem as a WHOLE word — but not
// when the answer merely happens to be a substring of another word in the
// definition (e.g. "a brother" is a fine clue for BRO even though "brother"
// contains "bro").
function usableDefinition(word, def) {
  if (!def) return null;
  const lower = word.text.toLowerCase();
  const forms = [lower];
  const stem = lower.replace(/(s|es|ed|ing)$/, "");
  if (stem !== lower && stem.length >= 3) forms.push(stem);
  const leaks = forms.some(t => new RegExp("\\b" + escapeRe(t) + "\\b", "i").test(def));
  if (leaks) return null;
  // Morphological leaks: inflected/derived forms of the answer ("running" for
  // RUN, "flies" for FLY) give it away too. Embedded definitions are
  // pre-filtered for these at build time; this is the runtime safety net.
  const yStem = /[^aeiou]y$/.test(lower) ? lower.slice(0, -1) : null;
  for (const tok of def.toLowerCase().split(/[^a-z]+/)) {
    if (!tok) continue;
    if (tok.length > lower.length &&
        (tok.startsWith(lower) || (yStem && tok.startsWith(yStem) && tok.endsWith("ies")))) {
      return null;
    }
  }
  return def;
}

function clueText(word, def) {
  def = usableDefinition(word, def);
  if (def) {
    if (def.length <= 110) return def;
    // Truncate at a clause boundary (or word boundary) so the clue stays readable.
    const head = def.slice(0, 108);
    let cut = Math.max(head.lastIndexOf(";"), head.lastIndexOf(","));
    if (cut < 40) cut = head.lastIndexOf(" ");
    if (cut < 40) cut = 107;
    return def.slice(0, cut) + "…";
  }
  // No usable definition. With the embedded WordNet definitions this cannot
  // happen (the dictionary only contains cluable words); the fallback exists
  // for the runtime-API path and must never reveal the answer itself.
  return "Clue unavailable";
}

// Tags appended after a clue: abbreviations/acronyms and multi-word answers.
// Abbreviations come from DICTIONARY_ABBREVIATIONS (gloss-verified in WordNet:
// only tagged when the shown clue is the ALL-CAPS acronym sense, so look-alikes
// like "cat"/"ice"/"pie" are not mis-tagged). Multi-word answers contain a space.
function clueTags(word) {
  const tags = [];
  const w = (word.text || "").toLowerCase();
  if (/\s/.test(word.text || "")) tags.push("multiple words");
  if (typeof DICTIONARY_ABBREVIATIONS !== "undefined" &&
      Array.isArray(DICTIONARY_ABBREVIATIONS) && DICTIONARY_ABBREVIATIONS.includes(w)) {
    tags.push("abbr.");
  }
  return tags;
}

/* ---------------------------- Rendering (screen) ---------------------------- */

const $ = id => document.getElementById(id);

function renderPuzzle() {
  const { puzzle, numbering, definitions } = currentPuzzle;
  const grid = $("grid");
  grid.innerHTML = "";
  grid.style.gridTemplateColumns = "repeat(" + puzzle.width + ", var(--cell))";

  for (let y = 0; y < puzzle.height; y++) {
    for (let x = 0; x < puzzle.width; x++) {
      const cell = document.createElement("div");
      const c = puzzle.cells.get(x + "," + y);
      cell.className = "cell" + (c ? "" : " block");
      if (c) {
        const num = numbering.numbers.get(x + "," + y);
        if (num) {
          const numEl = document.createElement("span");
          numEl.className = "num"; numEl.textContent = num;
          cell.appendChild(numEl);
        }
        const letterEl = document.createElement("span");
        letterEl.className = "letter"; letterEl.textContent = c.letter;
        cell.appendChild(letterEl);
      }
      grid.appendChild(cell);
    }
  }

  const clues = $("clues");
  clues.innerHTML = "";
  const buildList = (title, items) => {
    if (!items.length) return;
    const h = document.createElement("h2"); h.textContent = title;
    const ul = document.createElement("ul");
    for (const it of items) {
      const p = puzzle.placed[it.wordIdx];
      const word = { text: p.text, len: p.text.length };
      const li = document.createElement("li");
      const numEl = document.createElement("span");
      numEl.className = "cnum"; numEl.textContent = it.num + ".";
      const txt = document.createElement("span");
      txt.textContent = clueText(word, definitions.get(p.text));
      const len = document.createElement("span");
      len.className = "len"; len.textContent = " (" + p.text.length + ")";
      txt.appendChild(len);
      for (const tag of clueTags(word)) {
        const t = document.createElement("span");
        t.className = "tag"; t.textContent = tag;
        txt.appendChild(t);
      }
      li.append(numEl, txt);
      ul.appendChild(li);
    }
    clues.appendChild(h); clues.appendChild(ul);
  };
  buildList("Across", numbering.acrossClues);
  buildList("Down", numbering.downClues);

  const note = $("skipNote");
  note.textContent = puzzle.skipped.length
    ? "Could not place: " + puzzle.skipped.join(", ") : "";

  $("puzzleArea").hidden = false;
  applyAnswerVisibility();
}

function applyAnswerVisibility() {
  document.body.classList.toggle("hide-answers", !$("showAnswers").checked);
  $("toggleAnswersBtn").textContent =
    document.body.classList.contains("hide-answers") ? "Show Answers" : "Hide Answers";
}

/* ---------------------------- Generate flow ---------------------------- */

let lastLattice = null; // {size, budget} — most recent lattice generation settings

/* ------------------------- Embedded clue definitions ------------------------- */

// Clue definitions (word -> WordNet gloss) are split by first letter into
// chunks/def-<letter>.js files (generated by build/build-definitions.js), each
// registering its slice on globalThis.CW_DEF_CHUNKS. generate() loads only the
// chunks for the letters actually present in the puzzle — a puzzle uses ~40–77
// words but can span most of the alphabet, so this still avoids shipping
// parsing for letters a puzzle never touches, and loaded chunks are cached for
// the page lifetime (later generations load nothing). Chunks are plain
// <script> files injected on demand, so they work over HTTP and file:// alike.
const CW_DEF_CHUNKS = (globalThis.CW_DEF_CHUNKS = globalThis.CW_DEF_CHUNKS || {});
const chunkLoads = {}; // letter -> in-flight/completed load promise (dedupes)

function loadDefinitionChunk(letter) {
  if (CW_DEF_CHUNKS[letter]) return Promise.resolve(true);
  if (!chunkLoads[letter]) {
    chunkLoads[letter] = new Promise((resolve) => {
      const s = document.createElement("script");
      s.src = "chunks/def-" + letter + ".js";
      s.onload = () => resolve(!!CW_DEF_CHUNKS[letter]);
      s.onerror = () => resolve(false); // missing chunk — caller falls back
      document.head.appendChild(s);
    });
  }
  return chunkLoads[letter];
}

// Load every first-letter chunk the given words need. Resolves once all
// requested loads have settled (failures are logged, not thrown — missing
// definitions are handled per-word by the caller).
function loadDefinitionChunks(words) {
  const letters = [...new Set(words.map(w => w[0]))].filter(c => c >= "a" && c <= "z");
  return Promise.all(letters.map(loadDefinitionChunk)).then((results) => {
    const failed = letters.filter((_, i) => !results[i]);
    if (failed.length)
      console.warn("[crossword] clue chunk(s) failed to load:", failed.join(", "));
  });
}

// Look up one word's embedded gloss from the loaded chunks (null if absent).
function embeddedDefinition(word) {
  const chunk = CW_DEF_CHUNKS[word[0]];
  return (chunk && chunk[word]) || null;
}

/* ------------------- Byte-range clue fetching (HTTP fast path) ------------------- */

// definitions.bin holds one "word":"gloss" line per entry, in
// DICTIONARY_WORDS (sorted) order; definitions-index.bin is a sparse
// Uint32-LE index — [sampleEvery, offset0, offset1, ...] where offsets[k] is
// the byte offset of entry k*sampleEvery (~19 KB). resolveDefinitions maps
// each placed word to its dictionary position (binary search over the sorted
// array we already have in memory), groups words into the small windows
// between consecutive sample offsets, and fetches those windows with HTTP
// Range requests — a whole puzzle's clues in one batch of ~1 KB reads instead
// of parsing 5.4 MB. Fetched glosses are cached for the page lifetime.
//
// Degradation is graceful: a server that ignores Range and answers 200 gets
// its (whole) body parsed once, which caches everything; any fetch failure
// (or file://, where fetch of local files is blocked) simply leaves words
// missing, and the caller falls back to the per-letter chunks, then to the
// dictionaryapi.dev path.

const rangeClues = {
  indexPromise: null, // in-flight/completed index load (dedupes + caches)
  glosses: new Map(), // word -> gloss fetched by range (session cache)
};

// Best available embedded gloss for a word: range-fetched first, then the
// per-letter chunk cache. Null if neither has it.
function lookupGloss(word) {
  const g = rangeClues.glosses.get(word);
  if (g) return g;
  return embeddedDefinition(word);
}

function loadRangeIndex() {
  if (!rangeClues.indexPromise) {
    rangeClues.indexPromise = fetch("definitions-index.bin")
      .then((r) => {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.arrayBuffer();
      })
      .then((buf) => {
        const view = new DataView(buf);
        const every = view.getUint32(0, true);
        const offsets = [];
        for (let i = 1; i * 4 + 3 < buf.byteLength; i++) offsets.push(view.getUint32(i * 4, true));
        if (!every || !offsets.length) throw new Error("bad clue index");
        return { every, offsets };
      });
    // Allow a later retry if this load fails.
    rangeClues.indexPromise.catch(() => { rangeClues.indexPromise = null; });
  }
  return rangeClues.indexPromise;
}

// Binary search over the sorted DICTIONARY_WORDS; -1 when absent.
function dictIndex(word) {
  const W = DICTIONARY_WORDS;
  let lo = 0, hi = W.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (W[mid] === word) return mid;
    if (W[mid] < word) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

// Parse "word":"gloss" lines from a byte window; keeps only wanted words when
// given a set, everything when wanted is null (whole-file response).
function parseGlossLines(text, wanted) {
  for (const line of text.split("\n")) {
    if (!line) continue;
    const colon = line.indexOf('\":');
    if (colon < 1) continue;
    let word, gloss;
    try {
      word = JSON.parse(line.slice(0, colon + 1));
      gloss = JSON.parse(line.slice(colon + 2));
    } catch (e) { continue; }
    if (wanted && !wanted.has(word)) continue;
    rangeClues.glosses.set(word, gloss);
  }
}

// Fetch glosses for `words` via byte-range slices. Never throws — words that
// remain unfetched are simply absent from rangeClues.glosses afterwards.
async function fetchGlossesByRange(words) {
  if (typeof location !== "undefined" && location.protocol === "file:") return;
  if (typeof DICTIONARY_WORDS === "undefined") return;
  let index;
  try { index = await loadRangeIndex(); } catch (e) { return; } // chunks fallback

  // Group the wanted words into byte windows between consecutive samples.
  const windows = new Map(); // "start:end" -> Set(words)
  for (const w of words) {
    if (rangeClues.glosses.has(w)) continue;
    const i = dictIndex(w);
    if (i < 0) continue; // not in the dictionary — chunks/API handle it
    const s = Math.floor(i / index.every);
    const start = index.offsets[s];
    const end = s + 1 < index.offsets.length ? index.offsets[s + 1] : null;
    const key = start + ":" + (end == null ? "" : end);
    if (!windows.has(key)) windows.set(key, new Set());
    windows.get(key).add(w);
  }
  if (!windows.size) return;

  // One parallel batch of window fetches. If a server ignores Range and
  // answers 200, the whole file arrives: parse it (caching everything) and
  // abort the still-pending window fetches — no point downloading it again.
  const controllers = new Set();
  let wholeFile = false;
  await Promise.all([...windows].map(async ([key, ws]) => {
    if (wholeFile) return;
    const [a, b] = key.split(":");
    const start = Number(a);
    const end = b === "" ? null : Number(b);
    const headers = { Range: "bytes=" + start + "-" + (end != null ? end - 1 : "") };
    const ac = new AbortController();
    controllers.add(ac);
    try {
      const res = await fetch("definitions.bin", { headers, signal: ac.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const text = await res.text();
      if (res.status === 206) {
        parseGlossLines(text, ws);
      } else {
        wholeFile = true;
        for (const c of controllers) if (c !== ac) c.abort();
        parseGlossLines(text, null);
      }
    } catch (e) {
      if (e.name !== "AbortError")
        console.warn("[crossword] clue range fetch failed (" + key + "): " + (e.message || e));
    } finally {
      controllers.delete(ac);
    }
  }));
}

// Family map (word -> lemma) for the fill, when the embedded dictionary
// provides one. Two words sharing a family are never placed together.
function latticeFamilies() {
  return (typeof DICTIONARY_FAMILIES !== "undefined" && DICTIONARY_FAMILIES) || null;
}
function latticePreferred() {
  return (typeof DICTIONARY_PREFERRED !== "undefined" && DICTIONARY_PREFERRED) || null;
}

// Word pools for the difficulty slider live in Lattice.poolForLevel (shared
// with the workers, which compute the pool from just a level number).

// Run the lattice generator off the main thread so the UI stays responsive
// during long fills. Three strategies, tried in order:
//   1. worker-lattice.js — a file-based Web Worker. Works over HTTP; over
//      file:// its constructor throws (null origin), so we fall through.
//   2. Blob worker — a self-contained worker built at runtime from
//      window.CW_BLOB_WORKER_SRC (worker-bundle.js, generated by
//      build-worker-bundle.js and lazy-loaded only when this path is taken).
//      A Blob worker whose code is fully inline is the one worker form that
//      still runs over file://; the dictionary and difficulty data are baked
//      into the bundle because importScripts()/fetch() are blocked there.
//   3. Synchronous build — last resort if no worker can run; this blocks the
//      main thread for the duration of the fill.
// Console formatting for lattice progress events (emitted by lattice.js
// buildPuzzle and forwarded from the workers). Makes a long or stuck fill
// observable: which stage, pattern/attempt counts, the best fraction of slots
// filled so far, and elapsed time — so you can see where the build is spending
// its budget instead of watching a silent spinner.
function logBuildProgress(p) {
  if (!p) return;
  const best = p.best != null ? "  best " + p.best + " slots" : "";
  console.log("[crossword] " + p.stage + ": " + p.patterns + " pattern(s), " +
    p.attempts + " fill attempt(s)," + best + "  " + p.elapsedMs + "ms elapsed");
  updateBuildProgress(p);
}

// Determinate progress bar: the build budget is known up front and lattice.js
// reports elapsedMs on every progress event, so the bar shows real completion
// (time used vs. budget) instead of an indeterminate slide. Clamped to 2-99%
// so the fill stays visible; generate() hides the bar when the build ends.
let buildBudgetMs = 0;
function updateBuildProgress(p) {
  if (!buildBudgetMs || p.elapsedMs == null) return;
  const fill = $("progressFill");
  if (!fill) return;
  const pct = Math.max(2, Math.min(99, Math.round(100 * p.elapsedMs / buildBudgetMs)));
  fill.style.width = pct + "%";
  const track = fill.parentElement;
  if (track) track.setAttribute("aria-valuenow", pct);
}

// Builds a puzzle for the given difficulty level (0/1/2). The worker receives
// just the level — the workers importScripts dictionary.js + difficulty.js
// (file worker) or carry them inline (Blob worker) and compute the pool
// themselves via Lattice.poolForLevel, so no word arrays cross postMessage.
function buildLatticeAsync(size, budgetMs, level) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ok = (v) => { if (!settled) { settled = true; resolve(v); } };
    const fail = (e) => { if (!settled) { settled = true; reject(e); } };

    const syncBuild = () => {
      try {
        ok(Lattice.buildPuzzle(size, {
          timeBudgetMs: budgetMs,
          families: latticeFamilies(),
          preferred: latticePreferred(),
          dictionary: Lattice.poolForLevel(level) || undefined,
          onProgress: logBuildProgress,
        }));
      } catch (err) { fail(err); }
    };

    // Run one generation request on `worker`. `onFallback` is invoked (without
    // settling) if the worker fails to load/run, degrading to the next strategy.
    // `cleanup` (optional) releases per-worker resources (e.g. a Blob URL) when
    // the worker is terminated. A timeout is treated as fatal — the worker is
    // presumed hung.
    const runWorker = (worker, msg, onFallback, cleanup) => {
      let localDone = false;
      const stop = () => {
        localDone = true;
        clearTimeout(timer);
        worker.terminate();
        if (cleanup) cleanup();
      };
      const timer = setTimeout(() => {
        if (localDone || settled) return;
        stop();
        fail(new Error("Lattice worker timed out — try a larger build timeout."));
      }, budgetMs + 20000);
      worker.onmessage = (e) => {
        if (localDone || settled) return;
        const d = e.data;
        // Progress updates are logged and then we keep waiting for the result.
        if (d && d.type === "progress") { logBuildProgress(d.p); return; }
        stop();
        if (d && d.type === "done") ok(d.res);
        else fail(new Error((d && d.message) || "Lattice worker error"));
      };
      worker.onerror = (e) => {
        if (localDone || settled) return;
        stop();
        onFallback();
      };
      try {
        worker.postMessage(msg);
      } catch (e) {
        if (!localDone && !settled) { stop(); onFallback(); }
      }
    };

    const startBlobWorker = () => {
      if (settled) return;
      // worker-bundle.js (the inline-data Blob worker source) is NOT loaded
      // with the page: it now carries the dictionary + difficulty data inline
      // (~2.3 MB), so it is injected only when the Blob-worker path is needed.
      loadBlobWorkerSrc().then((src) => {
        if (settled) return;
        if (!src) {
          console.log("[crossword] Blob worker source missing — building synchronously on the main thread");
          syncBuild(); return;
        }
        let bw, url;
        try {
          url = URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
          bw = new Worker(url);
          console.log("[crossword] building in Blob worker");
        } catch (e) {
          if (url) URL.revokeObjectURL(url);
          console.log("[crossword] Blob worker failed to start (" + ((e && e.message) || e) + ") — building synchronously on the main thread");
          syncBuild();
          return;
        }
        // Keep the Blob URL alive for the worker's lifetime and revoke it on
        // teardown — revoking immediately can race the worker's async script load.
        // The dictionary/difficulty data is inline in the bundle: only the level
        // crosses postMessage.
        runWorker(bw, { size, budgetMs, level }, syncBuild, () => URL.revokeObjectURL(url));
      }, (e) => {
        if (settled) return;
        console.log("[crossword] could not load worker-bundle.js (" + ((e && e.message) || e) +
          ") — building synchronously on the main thread");
        syncBuild();
      });
    };

    let worker = null;
    try {
      worker = new Worker("worker-lattice.js");
      console.log("[crossword] building in file worker (worker-lattice.js)");
    } catch (e) {
      worker = null; // file:// blocks file-based workers
      console.log("[crossword] file worker unavailable (" + ((e && e.message) || e) + ") — trying Blob worker");
    }
    if (!worker) { startBlobWorker(); return; }
    runWorker(worker, { size, budgetMs, level }, startBlobWorker);
  });
}

// Lazily loads worker-bundle.js (window.CW_BLOB_WORKER_SRC) as a plain script
// tag — works over file:// — and caches the result. Resolves null if the file
// is unavailable; rejects only on load failure, which callers treat as
// "fall back to a synchronous build".
let blobWorkerSrcPromise = null;
function loadBlobWorkerSrc() {
  if (typeof CW_BLOB_WORKER_SRC !== "undefined" && CW_BLOB_WORKER_SRC) {
    return Promise.resolve(CW_BLOB_WORKER_SRC);
  }
  if (!blobWorkerSrcPromise) {
    blobWorkerSrcPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "worker-bundle.js";
      s.onload = () => resolve((typeof CW_BLOB_WORKER_SRC !== "undefined" && CW_BLOB_WORKER_SRC) || null);
      s.onerror = () => { blobWorkerSrcPromise = null; reject(new Error("load failed")); };
      document.head.appendChild(s);
    });
  }
  return blobWorkerSrcPromise;
}

async function generate() {
  const btn = $("generateBtn");
  const status = $("status");
  status.className = "";
  btn.disabled = true;
  $("puzzleArea").hidden = true;
  $("loading").hidden = false;

  try {
    const size = +$("gridSize").value;
    const budgetSec = Math.max(5, +$("timeBudget").value || 120);
    const budgetMs = budgetSec * 1000;
    const difficulty = +($("difficulty") ? $("difficulty").value : 1);
    const pool = Lattice.poolForLevel(difficulty) || [];
    const difficultyNames = ["Easy", "Harder", "Hardest"];
    console.log("[crossword] generating " + size + "×" + size + " | difficulty " +
      (difficultyNames[difficulty] || difficulty) + " | pool " + pool.length +
      " words | build timeout " + budgetSec + "s");

    status.textContent = "Designing " + size + "×" + size + " symmetric grid and backtracking fill…";
    buildBudgetMs = budgetMs;
    const fillEl = $("progressFill");
    if (fillEl) { fillEl.style.width = "2%"; fillEl.parentElement.setAttribute("aria-valuenow", 2); }
    const res = await buildLatticeAsync(size, budgetMs, difficulty);
    console.log("[crossword] build finished: " + (res.puzzle ? "grid filled" : "NO FILL") +
      " — " + (res.patterns || 0) + " patterns, " + (res.attempts || 0) + " attempts" +
      (res.ms != null ? ", " + res.ms + "ms" : ""));
    if (!res.puzzle) {
      throw new Error("Could not fill the grid after " + (res.patterns || 0) + " symmetric " +
        "pattern(s) within the " + budgetSec + "s build timeout — try a larger timeout or a smaller grid.");
    }

    // Clues resolve cheapest-first (every dictionary word has an embedded
    // WordNet gloss by construction, so normally there are zero network calls
    // beyond the clue payload itself):
    //   1. HTTP: byte-range slices of definitions.bin — just the ~70 exact
    //      glosses this puzzle uses (~100 KB in one batch of small reads).
    //   2. file:// or any range-fetch failure: the per-letter chunk files.
    //   3. Still missing (broken deployment): dictionaryapi.dev per word —
    //      rate-limited and unreliable, last resort.
    const placedTexts = [...new Set(res.puzzle.placed.map(p => p.text))];
    await fetchGlossesByRange(placedTexts);
    const chunkMissing = placedTexts.filter(w => !lookupGloss(w));
    if (chunkMissing.length) await loadDefinitionChunks(chunkMissing);
    const definitions = new Map(placedTexts.map(w => [w, lookupGloss(w)]));
    const missingTexts = placedTexts.filter(w => !definitions.get(w));
    if (missingTexts.length) {
      status.textContent = "Looking up clues for " + missingTexts.length + " word(s)…";
      // Low concurrency on purpose: dictionaryapi.dev's edge resets connections
      // when a browser fires many simultaneous requests (they surface as CORS /
      // net::ERR_FAILED). Sequential-ish fetching is slower but reliable.
      const defs = await mapLimit(missingTexts, 2, fetchDefinition);
      missingTexts.forEach((w, i) => definitions.set(w, defs[i]));
    }

    lastLattice = { size, budgetSec };
    await finalizePuzzle(res.puzzle, "lattice " + size + "×" + size, null, res, definitions);
  } catch (err) {
    status.textContent = "Error: " + (err.message || err);
    status.className = "error";
  } finally {
    $("loading").hidden = true;
    btn.disabled = false;
  }
}

// Numbering + render + rules validation. Definitions are resolved by the
// caller (generate()). The detailed "Done" report goes to the console, not
// the page.
async function finalizePuzzle(puzzle, source, warning, latticeInfo, definitions) {
  const status = $("status");
  const numbering = numberGrid(puzzle);
  currentPuzzle = { puzzle, numbering, definitions, source };
  renderPuzzle();

  const report = validatePuzzle(puzzle);
  const rulesNote = report.errors.length
    ? "Rules: " + report.errors.length + " error(s), " + report.warnings.length + " warning(s) — crossword.validate() for details."
    : report.warnings.length
      ? "Rules: core rules pass (" + report.warnings.length + " style note(s) — crossword.validate())."
      : "Rules: all checks pass.";
  if (report.errors.length)
    console.warn("Crossword rules errors:", report.errors, report.stats);

  let genNote = "";
  if (latticeInfo) {
    genNote = "  " + latticeInfo.patterns + " pattern(s), " + latticeInfo.attempts +
      " fill attempt(s), " + (latticeInfo.ms / 1000).toFixed(1) + "s.";
  }
  const doneMsg = "Done: " + puzzle.placed.length + " words (" + source + ")." +
    (warning ? "  Note: " + warning : "") +
    (puzzle.skipped && puzzle.skipped.length ? "  Skipped " + puzzle.skipped.length + " unplaceable word(s)." : "") +
    genNote + "  " + rulesNote;
  console.log(doneMsg);

  // Keep the page clean: the puzzle itself is the feedback. Surface problems
  // only; otherwise clear the status line.
  if (report.errors.length) {
    status.textContent = "Puzzle generated with " + report.errors.length + " rule error(s) — see console.";
    status.className = "error";
  } else {
    status.textContent = "";
    status.className = "";
  }
}

// Regenerate a fresh lattice puzzle with the current settings (grid size,
// fill budget). The lattice generator samples new patterns each run.
async function rebuild() {
  await generate();
}

/* ---------------------------- Printer-friendly ---------------------------- */

function renderPrintView() {
  if (!currentPuzzle) return;
  const { puzzle, numbering, definitions } = currentPuzzle;
  const pv = $("printView");
  pv.innerHTML = "";

  const toolbar = document.createElement("div");
  toolbar.id = "printToolbar";
  const printBtn = document.createElement("button");
  printBtn.textContent = "Print";
  printBtn.onclick = () => window.print();
  const backBtn = document.createElement("button");
  backBtn.className = "secondary";
  backBtn.textContent = "Back to Editor";
  backBtn.onclick = () => document.body.classList.remove("print-mode");
  toolbar.append(printBtn, backBtn);
  pv.appendChild(toolbar);

  const h = document.createElement("h1"); h.textContent = "Crossword Puzzle";
  const meta = document.createElement("div");
  meta.className = "print-meta";
  meta.textContent = puzzle.placed.length + " words · " +
    (currentPuzzle.source || "") + " · " + new Date().toLocaleDateString();
  pv.append(h, meta);

  const table = document.createElement("table");
  table.className = "print-grid";
  for (let y = 0; y < puzzle.height; y++) {
    const tr = document.createElement("tr");
    for (let x = 0; x < puzzle.width; x++) {
      const td = document.createElement("td");
      const c = puzzle.cells.get(x + "," + y);
      if (!c) td.className = "block";
      else {
        const num = numbering.numbers.get(x + "," + y);
        if (num) {
          const s = document.createElement("span");
          s.className = "num"; s.textContent = num;
          td.appendChild(s);
        }
      }
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  pv.appendChild(table);

  const clueWrap = document.createElement("div");
  clueWrap.className = "print-clues";
  const buildList = (title, items) => {
    if (!items.length) return;
    const div = document.createElement("div");
    const h2 = document.createElement("h2"); h2.textContent = title;
    const ul = document.createElement("ul");
    for (const it of items) {
      const p = puzzle.placed[it.wordIdx];
      const li = document.createElement("li");
      const numEl = document.createElement("span");
      numEl.className = "cnum"; numEl.textContent = it.num + ".";
      const txt = document.createElement("span");
      const pword = { text: p.text, len: p.text.length };
      txt.textContent = clueText(pword, definitions.get(p.text));
      const len = document.createElement("span");
      len.className = "len"; len.textContent = " (" + p.text.length + ")";
      txt.appendChild(len);
      for (const tag of clueTags(pword)) {
        const t = document.createElement("span");
        t.className = "tag"; t.textContent = tag;
        txt.appendChild(t);
      }
      li.append(numEl, txt);
      ul.appendChild(li);
    }
    div.append(h2, ul);
    clueWrap.appendChild(div);
  };
  buildList("Across", numbering.acrossClues);
  buildList("Down", numbering.downClues);
  pv.appendChild(clueWrap);

  if ($("answerKey").checked) {
    const key = document.createElement("div");
    key.className = "answer-key";
    const h2 = document.createElement("h2"); h2.textContent = "Answer Key";
    const ul = document.createElement("ul");
    for (const p of [...puzzle.placed].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const li = document.createElement("li");
      li.textContent = p.text.toUpperCase() + " (" + p.dir + " @ " + (numbering.numbers.get(p.x + "," + p.y) || "-") + ")";
      ul.appendChild(li);
    }
    key.append(h2, ul);
    pv.appendChild(key);
  }

  document.body.classList.add("print-mode");
  window.scrollTo(0, 0);
}

/* ---------------------------- Wiring ---------------------------- */

$("generateBtn").addEventListener("click", generate);
$("printBtn").addEventListener("click", renderPrintView);
$("toggleAnswersBtn").addEventListener("click", () => {
  $("showAnswers").checked = !$("showAnswers").checked;
  applyAnswerVisibility();
});
$("showAnswers").addEventListener("change", applyAnswerVisibility);

// Difficulty slider: keep the Easy/Harder/Hardest labels in sync with the
// thumb position and expose the selection to assistive tech.
(function initDifficultySlider() {
  const slider = $("difficulty");
  const scale = $("difficultyScale");
  if (!slider || !scale) return;
  const labels = ["Easy", "Harder", "Hardest"];
  const sync = () => {
    const v = +slider.value;
    slider.setAttribute("aria-valuetext", labels[v] || "Harder");
    for (const span of scale.children) {
      span.classList.toggle("active", +span.getAttribute("data-v") === v);
    }
  };
  slider.addEventListener("input", sync);
  sync();
})();

/* ---------------------------- Console debug API ---------------------------- */

window.crossword = {
  rebuild,                        // regenerate a fresh lattice puzzle
  lattice: Lattice,               // fixed-grid generator (designGrid, fillGrid, buildPuzzle)
  dictionary: DICTIONARY_WORDS,   // embedded fill dictionary
  // Utilities for console debugging:
  numberGrid, validatePuzzle,
  get puzzle() { return currentPuzzle; },   // {puzzle, numbering, definitions, source}
  validate() {
    if (!currentPuzzle) { console.warn("crossword.validate(): generate a puzzle first."); return null; }
    const report = validatePuzzle(currentPuzzle.puzzle);
    console.log("Rules report:", report);
    return report;
  },
  help() {
    console.log(`Crossword debug API

  Fixed-grid lattice generator (the UI builder):
    crossword.lattice.buildPuzzle(size, opts)
      designs a 180°-symmetric grid, backtrack-fills every slot from the
      embedded dictionary; samples many patterns within opts.timeBudgetMs.
      opts: {timeBudgetMs, nodeCap, attemptMs, attemptsPerPattern, maxPatterns,
             blackTarget, designRetries, rng, dictionary}
    crossword.lattice.designGrid(size, rng, opts)  symmetric pattern only
    crossword.lattice.fillGrid(grid, size, words, rng, opts)  fill one pattern
    crossword.dictionary    the embedded fill dictionary (window.DICTIONARY_WORDS)
    crossword.rebuild()     generate a fresh puzzle with current UI settings

  Current puzzle + utilities:
    crossword.puzzle          current {puzzle, numbering, definitions, source}
    crossword.numberGrid(puzzle)       numbering + across/down clue lists
    crossword.validatePuzzle(puzzle)   run the rules self-check on a puzzle
    crossword.validate()               check the current puzzle against crossword rules:
                                       min length, duplicates, ghost runs, unchecked
                                       letters, connectivity, symmetry, grid parity

Examples:
  crossword.lattice.buildPuzzle(15, {timeBudgetMs: 60000})
  crossword.lattice.designGrid(15, Math.random, {blackTarget: 40})
  crossword.validate()`);
  },
};

console.info("%cCrossword debug API ready — type crossword.help() for usage.",
  "font-weight:bold;color:#2563eb");
