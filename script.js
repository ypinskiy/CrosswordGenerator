"use strict";
/* ============================ PURE LOGIC (DOM-free, testable) ============================ */

const FALLBACK_WORDS = [
  "apple","bridge","candle","dragon","eagle","flower","garden","hammer",
  "island","jungle","kettle","ladder","market","needle","ocean","pencil",
  "quartz","ribbon","silver","tunnel","umbrella","valley","window","xylophone",
  "yellow","zebra","anchor","basket","cloud","desert","engine","forest",
  "guitar","helmet","ivory","jacket","kernel","lemon","marble","notebook",
  "orchard","pepper","rocket","saddle","timber","violet","walnut","zephyr",
  "compass","lantern","meadow","pigeon","thistle","whisper","cricket","harbor",
  "autumn","breeze","canyon","dolphin","ember","falcon","glacier","harvest",
  "igloo","jasmine","koala","lavender","maple","nectar","opal","pebble",
  "quail","rainbow","sandals","thunder","village","willow","yonder","acorn",
  "beaver","cobweb","dazzle","elbow","feather","garlic","hollow","ingot",
  "journal","kindle","lobster","magnet","napkin","oyster","parrot","puzzle",
  "quiver","radius","shovel","temple","urchin","velvet","walrus","yacht",
  "blossom","cactus","daisy","estuary","fossil","granite","husky","indigo",
  "juniper","kitten","lotus","mossy","nutmeg","oatmeal","petal","quiche",
  "ranger","trout","velour","waffle","yogurt","brazier","citrus","dapple",
  "enchanted","fennel","gazelle","hedgehog","imitate","javelin","kestrel",
  "lagoon","marmot","nomad","osprey","puffin","quarry","raccoon","sable",
  "truffle","turnstile","algae","bonnet","coral","dune","fjord","grotto",
  "heather","icicle","jigsaw","knoll","lilac","mineral","noodle","oasis",
  "prairie","quilt","rustic","stallion","trellis","xenon","yearn","zinnia",
  "amber","basil","copper","dapper","elixir","fiddle","grove","harp"
];

// Tunable algorithm parameters. Exposed on window.crossword.tuning for console
// debugging: change any value, then call crossword.rebuild() to re-run placement
// on the already-fetched word pool (no network needed).
const TUNING = {
  crossingWeight: 60,      // score awarded per intersection with an existing word
  jitter: 6,               // random score noise, adds variety between layouts
  compactWeight: 2,        // pull toward the cluster centroid, per unit distance
                           //   (higher = tighter grid; swept 0.3-8, ~2-4 is best)
  retryPasses: 5,          // extra placement passes for words that failed initially
  candidateMultiplier: 3,  // candidate words fetched per requested word
  attempts: 0,             // layout attempts (0 = auto: 3 for >40 words, else 5)
  timeBudgetMs: 0,         // candidate-layout time budget in ms (0 = attempts only).
                           //   Generation keeps trying layouts until the budget runs out
                           //   and picks the best-scoring grid.
  letterWeight: 2,         // score per point of English letter frequency in a candidate
                           //   word (0-13 per letter); favors common letters and clean
                           //   crossings over awkward letter combinations
};

// Approximate English letter frequencies (percent of typical text), used to
// favor words built from common letters. Missing letters score ~0.
const LETTER_FREQ = {
  e: 12.7, t: 9.1, a: 8.2, o: 7.5, i: 7.0, n: 6.7, s: 6.3, h: 6.1, r: 6.0,
  d: 4.3, l: 4.0, c: 2.8, u: 2.8, m: 2.4, w: 2.4, f: 2.2, g: 2.0, y: 2.0,
  p: 1.9, b: 1.5, v: 1.0, k: 0.8, x: 0.15, j: 0.15, q: 0.1, z: 0.07,
};

// Parse raw API responses into {text, len} word objects, filtered + deduped.
function parseWords(rawWords, minLen, maxLen) {
  const seen = new Set();
  const out = [];
  for (const w of rawWords) {
    const text = String(w.word || w).toLowerCase().replace(/[^a-z]/g, "");
    if (!text || text.length < minLen || text.length > maxLen) continue;
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ text, len: text.length });
  }
  return out;
}

// Core crossword builder. words: [{text,len}], cap = max words to place (0/undefined = all).
// Returns {cells, placed, skipped, width, height, minX, minY}.
function buildPuzzle(words, rng, cap, opts) {
  rng = rng || Math.random;
  opts = Object.assign({}, TUNING, opts || {});
  const cells = new Map();           // "x,y" -> {letter, across:[], down:[]}
  const placed = [];                 // {text, x, y, dir}
  const skipped = [];
  const key = (x, y) => x + "," + y;
  const DIRS = { A: [1, 0], D: [0, 1] };
  const centroid = { x: 0, y: 0, n: 0 }; // running center of mass of placed words
  // Indexes for fast candidate generation (pruning data structures, in the
  // spirit of tries/DAWGs): letter -> cells holding it, and a flat coordinate
  // list so adjacency scans avoid re-parsing map keys.
  const byLetter = new Map(); // letter -> [{x, y, dir}]
  const coords = [];          // [x, y] for every filled cell

  function evaluate(text, x, y, dir) {
    const [dx, dy] = DIRS[dir];
    // Cells immediately before start / after end must be empty (no accidental extension).
    if (cells.has(key(x - dx, y - dy))) return null;
    if (cells.has(key(x + dx * text.length, y + dy * text.length))) return null;
    let crossings = 0;
    for (let i = 0; i < text.length; i++) {
      const cx = x + dx * i, cy = y + dy * i;
      const c = cells.get(key(cx, cy));
      if (c) {
        if (c.letter !== text[i]) return null;
        // Crossings must be with perpendicular words only: a cell already
        // belonging to a word in THIS word's direction would fuse the two
        // words into one collinear run and orphan the overlapped word's clue.
        if ((dir === "A" ? c.across : c.down).length) return null;
        crossings++;
      } else {
        // VALIDITY RULE: every maximal run of 2+ letters must be a clued word.
        // A new cell with a filled PERPENDICULAR neighbour would create a run
        // that is not a placed word — a ghost run with no clue. Forbid it.
        // (Parallel neighbours are already excluded by the head/tail clearance
        // above plus the collinear-overlap ban in the crossing branch.)
        if (dir === "A") {
          if (cells.has(key(cx, cy - 1)) || cells.has(key(cx, cy + 1))) return null;
        } else {
          if (cells.has(key(cx - 1, cy)) || cells.has(key(cx + 1, cy))) return null;
        }
      }
    }
    return { crossings };
  }

  function commit(text, x, y, dir) {
    const [dx, dy] = DIRS[dir];
    centroid.x += x + dx * (text.length - 1) / 2;
    centroid.y += y + dy * (text.length - 1) / 2;
    centroid.n++;
    for (let i = 0; i < text.length; i++) {
      const cx = x + dx * i, cy = y + dy * i;
      const k = key(cx, cy);
      let c = cells.get(k);
      if (!c) { c = { letter: text[i], across: [], down: [] }; cells.set(k, c); coords.push([cx, cy]); }
      c[dir === "A" ? "across" : "down"].push(placed.length);
      let spots = byLetter.get(text[i]);
      if (!spots) { spots = []; byLetter.set(text[i], spots); }
      spots.push({ x: cx, y: cy, dir });
    }
    placed.push({ text, x, y, dir });
  }

  // Longest first; within a length group, bias toward common-letter words
  // (favored by the placement scorer) while keeping randomness so different
  // attempts explore different word sets.
  const letterSum = (t) => { let s = 0; for (const ch of t) s += LETTER_FREQ[ch] || 0; return s; };
  const noisy = words.map(w => ({ w, key: letterSum(w.text) + rng() * 6 }));
  noisy.sort((a, b) => b.w.len - a.w.len || b.key - a.key);
  const sorted = noisy.map(n => n.w);

  function tryPlace(w) {
    if (cap && placed.length >= cap) return false;
    if (placed.length === 0) { commit(w.text, 0, 0, "A"); return true; }
    // Find best placement: try every letter of the word against every matching placed cell.
    let best = null;
    const consider = (x, y, dir) => {
      const ev = evaluate(w.text, x, y, dir);
      if (ev === null) return;
      // Every word must cross the existing structure at matching letters.
      if (ev.crossings === 0) return;
      // Prefer multi-crossings strongly, then pull new words toward the existing
      // cluster. The compactness pull keeps the grid tight, reduces blank space,
      // and makes parallel words share crossings with the same neighbors.
      const [ddx2, ddy2] = DIRS[dir];
      const ccx = centroid.n ? centroid.x / centroid.n : x;
      const ccy = centroid.n ? centroid.y / centroid.n : y;
      const cx = x + ddx2 * (w.text.length - 1) / 2;
      const cy = y + ddy2 * (w.text.length - 1) / 2;
      const dist = centroid.n ? Math.hypot(cx - ccx, cy - ccy) : 0;
      const score = ev.crossings * opts.crossingWeight + rng() * opts.jitter - dist * opts.compactWeight;
      if (!best || score > best.score) best = { x, y, dir, score };
    };
    // Crossing candidates via the letter index: for each letter of the word,
    // look up every filled cell holding that letter and align the word
    // perpendicularly over it. O(word length × occurrences) instead of
    // O(placed words × length²).
    for (let j = 0; j < w.text.length; j++) {
      const spots = byLetter.get(w.text[j]);
      if (!spots) continue;
      for (const s of spots) {
        const dir = s.dir === "A" ? "D" : "A"; // cross perpendicularly
        const [ddx, ddy] = DIRS[dir];
        consider(s.x - ddx * j, s.y - ddy * j, dir);
      }
    }
    if (best) { commit(w.text, best.x, best.y, best.dir); return true; }
    return false;
  }

  cap = cap || 0;
  let pending = [];
  for (const w of sorted) {
    if (cap && placed.length >= cap) break; // not attempted — not "skipped"
    if (!tryPlace(w)) pending.push(w);
  }
  // Retry passes: as the grid fills differently each time, more slots open up.
  for (let pass = 0; pass < opts.retryPasses && pending.length; pass++) {
    const stillPending = [];
    for (const w of pending) {
      if (!tryPlace(w)) stillPending.push(w);
    }
    if (stillPending.length === pending.length) break; // no progress
    pending = stillPending;
  }
  // Note: post-failure "substitution" (swapping a blocked word for another
  // pool word) was evaluated and removed as dead code: every same-length
  // alternative is already attempted by the main pass and retry passes on
  // this exact grid, so re-trying it here cannot change the outcome. Greedy
  // dead-ends are instead mitigated by the retry passes, the multi-attempt
  // best-of-N search, and the candidate scoring.
  for (const w of pending) skipped.push(w.text);

  // Normalize coordinates so the grid starts at 0,0.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const k of cells.keys()) {
    const [x, y] = k.split(",").map(Number);
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  const normCells = new Map();
  for (const [k, v] of cells) {
    const [x, y] = k.split(",").map(Number);
    normCells.set((x - minX) + "," + (y - minY), v);
  }
  for (const p of placed) { p.x -= minX; p.y -= minY; }

  return {
    cells: normCells, placed, skipped,
    width: maxX - minX + 1, height: maxY - minY + 1,
    minX, minY
  };
}

function shuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Build several layouts from shuffled candidate order and keep the best one.
// Scoring heuristics: most words placed first, then compactness (small area),
// then aspect ratio close to 1:1. Slower but much better grids.
// Candidate scoring + best-of-N search. Scores each layout on word count,
// compact dimensions (close to 1:1 aspect), rich intersections, odd parity,
// and (classic mode) few unchecked letters. Keeps generating candidate grids
// until `attempts` layouts are built OR opts.timeBudgetMs elapses (0 = off),
// then returns the best-scoring one.
function generateBestPuzzle(words, cap, attempts, opts) {
  attempts = attempts || TUNING.attempts || 3;
  const o = Object.assign({}, TUNING, opts || {});
  const t0 = Date.now();
  let best = null;
  for (let i = 0; i < attempts; i++) {
    const pz = buildPuzzle(shuffle(words, Math.random), Math.random, cap, o);
    if (!pz.placed.length) continue;
    const area = pz.width * pz.height;
    const aspect = Math.max(pz.width / pz.height, pz.height / pz.width); // 1.0 = square
    let score = pz.placed.length * 1000000 - area * aspect;
    // Intersection richness + unchecked letters (American style).
    let crossCells = 0, unchecked = 0;
    for (const c of pz.cells.values()) {
      if (c.across.length && c.down.length) crossCells++;
      else unchecked++;
    }
    score += crossCells * 100; // reward grids where letters interlock in both directions
    score += (pz.cells.size / area) * 400; // reward fill ratio (dense grids)
    // Letter commonality: reward grids built from frequent English letters
    // (clean crossings) over awkward letter combinations.
    let letterTotal = 0;
    for (const p of pz.placed) for (const ch of p.text) letterTotal += LETTER_FREQ[ch] || 0;
    score += o.letterWeight * letterTotal * 0.1;
    score -= unchecked * 200; // American style: prefer fully interlocked grids
    if (pz.width % 2 && pz.height % 2) score += 3000; // prefer odd grid dimensions
    if (!best || score > best.score) best = { pz, score };
    // Time budget: stop once the budget is spent, keeping the best grid found.
    if (o.timeBudgetMs > 0 && Date.now() - t0 >= o.timeBudgetMs) break;
  }
  return best ? best.pz : null;
}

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

async function fetchWords({ count, minLen, maxLen, theme }) {
  // Themed words via Datamuse, else random words via random-word-api.
  try {
    if (theme && theme.trim()) {
      const url = "https://api.datamuse.com/words?ml=" + encodeURIComponent(theme.trim()) +
                  "&max=" + Math.min(count * TUNING.candidateMultiplier * 2, 1000);
      const res = await fetch(url);
      if (!res.ok) throw new Error("Datamuse HTTP " + res.status);
      const data = await res.json();
      const words = parseWords(data.map(d => d.word), minLen, maxLen);
      if (words.length >= Math.min(count, 4)) {
        return { words: words.slice(0, count * TUNING.candidateMultiplier), source: "theme:" + theme.trim() };
      }
    }
    const url = "https://random-word-api.herokuapp.com/word?number=" + Math.min(count * TUNING.candidateMultiplier, 1000);
    const res = await fetch(url);
    if (!res.ok) throw new Error("Random-word API HTTP " + res.status);
    const data = await res.json();
    const words = parseWords(data, minLen, maxLen);
    if (words.length) return { words: words.slice(0, count * TUNING.candidateMultiplier), source: "random" };
    throw new Error("no usable words returned");
  } catch (err) {
    console.warn("Word API unavailable, using fallback list:", err);
    const words = parseWords(FALLBACK_WORDS, minLen, maxLen)
      .sort(() => Math.random() - 0.5).slice(0, count * TUNING.candidateMultiplier);
    return { words, source: "offline fallback list", warning: String(err.message || err) };
  }
}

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
let lastFetch = null;     // {words, count, source, warning} — most recent word pool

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

// Family map (word -> lemma) for the fill, when the embedded dictionary
// provides one. Two words sharing a family are never placed together.
function latticeFamilies() {
  return (typeof DICTIONARY_FAMILIES !== "undefined" && DICTIONARY_FAMILIES) || null;
}
function latticePreferred() {
  return (typeof DICTIONARY_PREFERRED !== "undefined" && DICTIONARY_PREFERRED) || null;
}

// Word pool for the selected difficulty (0=Easy, 1=Harder, 2=Hardest). The
// pools are nested: Easy ⊂ Harder ⊂ Hardest.
//   Easy    — common everyday words (DICTIONARY_EASY).
//   Harder  — everything except the scientific/technical terms (adds countries,
//             celebrities, capitals, holidays, historical figures, uncommon words).
//   Hardest — the full dictionary (adds scientific terms).
// Falls back to the full dictionary if difficulty.js is missing.
function difficultyPool(level) {
  const all = (typeof DICTIONARY_WORDS !== "undefined" && DICTIONARY_WORDS) || [];
  if (level === 0) {
    const easy = (typeof DICTIONARY_EASY !== "undefined" && DICTIONARY_EASY) || null;
    return (easy && easy.length) ? easy : all;
  }
  if (level >= 2) return all;
  const hard = (typeof DICTIONARY_HARD !== "undefined" && DICTIONARY_HARD) || null;
  if (!hard || !hard.length) return all;
  const hardSet = new Set(hard);
  return all.filter(w => !hardSet.has(w));
}

// Run the lattice generator off the main thread so the UI stays responsive
// during long fills. Three strategies, tried in order:
//   1. worker-lattice.js — a file-based Web Worker. Works over HTTP; over
//      file:// its constructor throws (null origin), so we fall through.
//   2. Blob worker — a self-contained worker built at runtime from
//      window.CW_BLOB_WORKER_SRC (worker-bundle.js, generated by
//      build-worker-bundle.js). A Blob worker whose code is fully inline is the
//      one worker form that still runs over file://. The dictionary is passed
//      via postMessage because importScripts()/fetch() are blocked there.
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
}

function buildLatticeAsync(size, budgetMs, exclude, words) {
  const excludeArr = exclude ? Array.from(exclude) : [];
  return new Promise((resolve, reject) => {
    let settled = false;
    const ok = (v) => { if (!settled) { settled = true; resolve(v); } };
    const fail = (e) => { if (!settled) { settled = true; reject(e); } };

    const syncBuild = () => {
      try {
        ok(Lattice.buildPuzzle(size, {
          timeBudgetMs: budgetMs,
          exclude: exclude || undefined,
          families: latticeFamilies(),
          preferred: latticePreferred(),
          dictionary: (words && words.length) ? words : undefined,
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
      if (typeof CW_BLOB_WORKER_SRC === "undefined" || !CW_BLOB_WORKER_SRC) {
        console.log("[crossword] Blob worker source missing — building synchronously on the main thread");
        syncBuild(); return;
      }
      let bw, url;
      try {
        url = URL.createObjectURL(new Blob([CW_BLOB_WORKER_SRC], { type: "application/javascript" }));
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
      runWorker(bw, {
        size,
        budgetMs,
        exclude: excludeArr,
        words: (words && words.length) ? words
          : ((typeof DICTIONARY_WORDS !== "undefined" && DICTIONARY_WORDS) || null),
        families: latticeFamilies(),
        preferred: latticePreferred(),
      }, syncBuild, () => URL.revokeObjectURL(url));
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
    runWorker(worker, { size, budgetMs, exclude: excludeArr, words: (words && words.length) ? words : null }, startBlobWorker);
  });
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
    const pool = difficultyPool(difficulty);
    const difficultyNames = ["Easy", "Harder", "Hardest"];
    console.log("[crossword] generating " + size + "×" + size + " | difficulty " +
      (difficultyNames[difficulty] || difficulty) + " | pool " + pool.length +
      " words | build timeout " + budgetSec + "s");

    status.textContent = "Designing " + size + "×" + size + " symmetric grid and backtracking fill…";
    const res = await buildLatticeAsync(size, budgetMs, null, pool);
    console.log("[crossword] build finished: " + (res.puzzle ? "grid filled" : "NO FILL") +
      " — " + (res.patterns || 0) + " patterns, " + (res.attempts || 0) + " attempts" +
      (res.ms != null ? ", " + res.ms + "ms" : ""));
    if (!res.puzzle) {
      throw new Error("Could not fill the grid after " + (res.patterns || 0) + " symmetric " +
        "pattern(s) within the " + budgetSec + "s build timeout — try a larger timeout or a smaller grid.");
    }

    // Clues: with the embedded WordNet definition file (definitions.js, built
    // by build-definitions.js) every dictionary word already has a usable
    // gloss — lookup is instant and makes zero network calls. The
    // dictionaryapi.dev path below remains only for the pre-build state (no
    // definitions.js yet); it is rate-limited and unreliable.
    const placedTexts = [...new Set(res.puzzle.placed.map(p => p.text))];
    let definitions;
    if (typeof DICTIONARY_DEFINITIONS !== "undefined" && DICTIONARY_DEFINITIONS) {
      definitions = new Map(placedTexts.map(w => [w, DICTIONARY_DEFINITIONS[w.toLowerCase()] || null]));
    } else {
      status.textContent = "Looking up clues for " + placedTexts.length + " word(s)…";
      // Low concurrency on purpose: dictionaryapi.dev's edge resets connections
      // when a browser fires many simultaneous requests (they surface as CORS /
      // net::ERR_FAILED). Sequential-ish fetching is slower but reliable.
      const defs = await mapLimit(placedTexts, 2, fetchDefinition);
      definitions = new Map(placedTexts.map((w, i) => [w, defs[i]]));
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

// Numbering + render + rules validation. Definitions are fetched by the caller
// (generate() needs them to decide which words to exclude and retry). The
// detailed "Done" report goes to the console, not the page.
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
  tuning: TUNING,                 // legacy placement-builder parameters
  rebuild,                        // regenerate a fresh lattice puzzle
  lattice: Lattice,               // v2 fixed-grid generator (designGrid, fillGrid, buildPuzzle)
  dictionary: DICTIONARY_WORDS,   // embedded fill dictionary
  // Legacy placement builder (kept for experiments; the UI no longer uses it):
  buildPuzzle, generateBestPuzzle, numberGrid, parseWords, validatePuzzle,
  get puzzle() { return currentPuzzle; },   // {puzzle, numbering, definitions, source}
  get words() { return lastFetch ? lastFetch.words : null; },
  validate() {
    if (!currentPuzzle) { console.warn("crossword.validate(): generate a puzzle first."); return null; }
    const report = validatePuzzle(currentPuzzle.puzzle);
    console.log("Rules report:", report);
    return report;
  },
  help() {
    console.log(`Crossword debug API

  V2 — fixed-grid lattice generator (the UI builder):
    crossword.lattice.buildPuzzle(size, opts)
      designs a 180°-symmetric grid, backtrack-fills every slot from the
      embedded dictionary; samples many patterns within opts.timeBudgetMs.
      opts: {timeBudgetMs, nodeCap, attemptMs, attemptsPerPattern, maxPatterns,
             blackTarget, designRetries, rng, dictionary}
    crossword.lattice.designGrid(size, rng, opts)  symmetric pattern only
    crossword.lattice.fillGrid(grid, size, words, rng, opts)  fill one pattern
    crossword.dictionary    the embedded fill dictionary (window.DICTIONARY_WORDS)
    crossword.rebuild()     generate a fresh puzzle with current UI settings

  Legacy placement builder (crossword.tuning — not used by the UI):
    .crossingWeight = 60    score per intersection with an existing word
    .jitter = 6             random score noise between layouts
    .compactWeight = 2      pull toward cluster centroid (per unit distance)
    .retryPasses = 5        extra placement passes for failed words
    .candidateMultiplier = 3  candidates fetched per requested word
    .attempts = 0           layout attempts, 0 = auto (3 for >40 words, else 5)
    .timeBudgetMs = 0       candidate-layout time budget in ms (0 = attempts only)
    .letterWeight = 2       grid-level bonus per point of English letter frequency

  Shared:
  crossword.rebuild()       generate a fresh lattice puzzle (current UI settings)
  crossword.puzzle          current {puzzle, numbering, definitions, source}
  crossword.words           legacy placement word pool [{text, len}, ...]

  crossword.numberGrid(puzzle)   numbering + across/down clue lists
  crossword.parseWords(raw, min, max)
  crossword.validate()           check the current puzzle against crossword rules:
                                 min length, duplicates, ghost runs, unchecked
                                 letters, connectivity, symmetry, grid parity

  Legacy placement builder (experiments only):
  crossword.buildPuzzle(words, rng, cap, opts)   single layout
  crossword.generateBestPuzzle(words, cap, attempts, opts)   best-of-N layouts

Examples:
  crossword.lattice.buildPuzzle(15, {timeBudgetMs: 60000})
  crossword.lattice.designGrid(15, Math.random, {blackTarget: 40})
  crossword.validate()`);
  },
};

console.info("%cCrossword debug API ready — type crossword.help() for usage.",
  "font-weight:bold;color:#2563eb");
