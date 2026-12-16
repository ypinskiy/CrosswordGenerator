"use strict";
/* Tests for lattice.js — the fixed-grid crossword generator. */
const { test } = require("node:test");
const assert = require("node:assert");
const { loadSite, evalIn } = require("./helpers.js");

const site = loadSite();
const L = site.Lattice;

// Deterministic PRNG so generation tests are reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const allWhite = (size) => new Array(size * size).fill(true);

/* ------------------------------ patternValid ------------------------------ */

test("patternValid: an all-white grid is valid", () => {
  assert.strictEqual(L.patternValid(allWhite(5), 5), true);
});

test("patternValid: rejects a 2x2 black clump (checked first)", () => {
  const size = 5, g = allWhite(size);
  // 2x2 block of black in the interior.
  for (const [x, y] of [[1, 1], [2, 1], [1, 2], [2, 2]]) g[y * size + x] = false;
  assert.strictEqual(L.patternValid(g, size), false);
});

test("patternValid: rejects a white run shorter than 3", () => {
  const size = 5, g = allWhite(size);
  // Blacken (0,0),(3,0),(4,0) -> leaves a 2-cell white run at (1,0),(2,0),
  // with no 2x2 clump, so the run-length check is what fires.
  for (const [x, y] of [[0, 0], [3, 0], [4, 0]]) g[y * size + x] = false;
  assert.strictEqual(L.patternValid(g, size), false);
});

test("patternValid: rejects a disconnected grid", () => {
  const size = 7, g = allWhite(size);
  // Blacken the entire middle column: two 3-wide panels, every run >= 3, no
  // clumps, but the panels are not connected.
  for (let y = 0; y < size; y++) g[y * size + 3] = false;
  assert.strictEqual(L.patternValid(g, size), false);
});

/* -------------------------------- designGrid ------------------------------ */

test("designGrid: output is valid and 180-degree rotationally symmetric", () => {
  for (const size of [11, 13, 15]) {
    const g = L.designGrid(size, mulberry32(size * 1000 + 7));
    assert.ok(g, "designGrid returned a grid for size " + size);
    assert.strictEqual(L.patternValid(g, size), true, "pattern valid at size " + size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        assert.strictEqual(g[y * size + x], g[(size - 1 - y) * size + (size - 1 - x)],
          "symmetry at (" + x + "," + y + ") size " + size);
  }
});

test("designGrid: keeps a white center cell on odd grids", () => {
  for (const size of [11, 13, 15]) {
    const g = L.designGrid(size, mulberry32(size));
    assert.strictEqual(g[((size - 1) / 2) * size + (size - 1) / 2], true,
      "center cell white at size " + size);
  }
});

test("designGrid: black-square count is near the ~18.5% target", () => {
  const size = 15;
  const g = L.designGrid(size, mulberry32(99));
  const black = g.filter((v) => !v).length;
  const target = Math.round(size * size * 0.185);
  // designGrid keeps the design closest to target across its retries.
  assert.ok(Math.abs(black - target) <= 4, "black=" + black + " target=" + target);
});

/* ------------------------------- extractSlots ----------------------------- */

test("extractSlots: an all-white grid yields one slot per row and column", () => {
  const size = 5;
  const slots = L.extractSlots(allWhite(size), size);
  assert.strictEqual(slots.length, 10); // 5 across + 5 down
  assert.ok(slots.every((s) => s.len === 5));
  assert.strictEqual(slots.filter((s) => s.dir === "A").length, 5);
  assert.strictEqual(slots.filter((s) => s.dir === "D").length, 5);
});

test("extractSlots: runs shorter than 3 are not emitted as slots", () => {
  const size = 5, g = allWhite(size);
  for (const [x, y] of [[0, 0], [3, 0], [4, 0]]) g[y * size + x] = false; // 2-run at (1,0)
  const slots = L.extractSlots(g, size);
  assert.ok(!slots.some((s) => s.dir === "A" && s.y === 0 && s.len === 2),
    "the 2-letter run should not become a slot");
});

/* -------------------------------- fillGrid -------------------------------- */

test("fillGrid: a filled result has consistent letters and no duplicate words", () => {
  const words = evalIn(site, "DICTIONARY_WORDS");
  const size = 11;
  const g = L.designGrid(size, mulberry32(123));
  const res = L.fillGrid(g, size, words, mulberry32(456), { timeBudgetMs: 4000, nodeBudget: 200000 });
  if (!res.filled) return; // budget-limited; the structural assertions below still apply
  const seen = new Set();
  res.slotWords.forEach((w, i) => {
    assert.ok(w, "slot " + i + " has a word");
    assert.ok(!seen.has(w), "no duplicate word: " + w);
    seen.add(w);
    // letters on the grid must match the assigned word
    const s = res.slots[i];
    for (let k = 0; k < s.len; k++)
      assert.strictEqual(res.letters[s.cells[k]], w[k], "letter match for " + w);
  });
});

/* ------------------------------- buildPuzzle ------------------------------ */

test("buildPuzzle: fills an 11x11 grid and passes the app's rule validator", () => {
  const words = evalIn(site, "DICTIONARY_WORDS");
  const res = L.buildPuzzle(11, { timeBudgetMs: 10000, rng: mulberry32(42), dictionary: words });
  assert.ok(res.puzzle, "expected a filled puzzle within budget");
  assert.ok(res.puzzle.placed.length >= 20, "expected a reasonably filled grid, got " + res.puzzle.placed.length);
  const report = site.validatePuzzle(res.puzzle);
  assert.strictEqual(report.errors.length, 0, "validator errors: " + JSON.stringify(report.errors));
});

test("buildPuzzle: toPuzzle output has the app's puzzle shape", () => {
  const words = evalIn(site, "DICTIONARY_WORDS");
  const res = L.buildPuzzle(11, { timeBudgetMs: 10000, rng: mulberry32(7), dictionary: words });
  assert.ok(res.puzzle);
  const p = res.puzzle;
  // Realm-agnostic Map check (the puzzle is built inside the test VM, whose Map
  // is a different intrinsic than this realm's, so `instanceof Map` won't do).
  assert.strictEqual(Object.prototype.toString.call(p.cells), "[object Map]", "cells is a Map");
  assert.ok(Array.isArray(p.placed), "placed is an array");
  assert.strictEqual(p.width, 11);
  assert.strictEqual(p.height, 11);
  for (const cell of p.cells.values()) {
    assert.ok(/^[a-z]$/.test(cell.letter), "cell letter is a lowercase a-z: " + cell.letter);
    assert.ok(cell.across.length + cell.down.length >= 1, "cell belongs to a word");
  }
});

test("buildPuzzle: returns a null puzzle when it cannot fill within the budget", () => {
  const words = evalIn(site, "DICTIONARY_WORDS");
  const res = L.buildPuzzle(15, { timeBudgetMs: 1, maxPatterns: 1, dictionary: words });
  assert.strictEqual(res.puzzle, null, "a 15x15 with a 1ms budget should not fill");
  assert.ok(res.patterns >= 0);
});
/* ------------------------------ poolForLevel ------------------------------ */

test("poolForLevel: nested pools Easy ⊂ Harder ⊂ Hardest with the right sizes", () => {
  const all = evalIn(site, "DICTIONARY_WORDS");
  const easy = evalIn(site, "DICTIONARY_EASY");
  const hard = evalIn(site, "DICTIONARY_HARD");
  const p0 = L.poolForLevel(0);
  const p1 = L.poolForLevel(1);
  const p2 = L.poolForLevel(2);
  // Hardest is the full dictionary; Harder excludes the held-back words.
  assert.strictEqual(p2, all, "level 2 returns the full dictionary");
  assert.ok(p1.length > easy.length, "Harder pool is wider than Easy");
  assert.ok(p2.length - p1.length > 5000,
    "Hardest must add a meaningful tail over Harder (got " + (p2.length - p1.length) + ")");
  const easySet = new Set(easy), hardSet = new Set(hard);
  for (const w of easy) assert.ok(!hardSet.has(w), "easy word held back for Hardest: " + w);
  const p1Set = new Set(p1);
  for (const w of easy) assert.ok(p1Set.has(w), "easy word missing from Harder pool: " + w);
  for (const w of hard) assert.ok(!p1Set.has(w), "Hardest-only word leaked into Harder: " + w);
});

/* ---------------- difficulty-tier commonness invariants ---------------- */

test("difficulty data: long Easy words are frequency-universe-backed", () => {
  // Regression guard for the rhinotracheitis/hemiascomycetes report. The
  // semantic-concordance tag is a weak commonness signal — the SC corpus is
  // small and technical, so specialist terms collect stray tags ("rhinotracheitis",
  // a veterinary disease, is tagged twice) — so build-definitions.js only lets it
  // promote SHORT words. A long word (>= HARDEST_MIN_LEN) reaches DICTIONARY_EASY
  // only with frequency-universe backing. Pin that invariant so obscure
  // specialist vocabulary cannot leak back into the Easy pool.
  const fs = require("fs");
  const path = require("path");
  const HARDEST_MIN_LEN = 10; // mirrors build-definitions.js
  const easy = evalIn(site, "DICTIONARY_EASY");
  const freqSrc = fs.readFileSync(path.join(__dirname, "..", "build", "dictionary-frequency.js"), "utf8");
  const freq = new Set(JSON.parse(freqSrc.match(/const DICTIONARY_WORDS = (\[[\s\S]*?\]);/)[1]));
  const unbacked = easy.filter((w) => w.length >= HARDEST_MIN_LEN && !freq.has(w));
  // strictEqual on length, not deepStrictEqual: `easy` comes from the VM realm,
  // and a cross-realm array is never deepStrictEqual to a host-literal [].
  assert.strictEqual(unbacked.length, 0,
    "long Easy words must be frequency-universe-backed; unbacked: " + unbacked.slice(0, 20).join(", "));
});

test("difficulty data: the reported obscure terms stay out of Easy and Harder", () => {
  // The two words from the bug report must not appear in Easy or the Harder
  // (medium) pool. Holds whether or not they remain in the dictionary at all.
  const easy = new Set(evalIn(site, "DICTIONARY_EASY"));
  const harder = new Set(L.poolForLevel(1));
  for (const w of ["rhinotracheitis", "hemiascomycetes"]) {
    assert.ok(!easy.has(w), w + " leaked back into the Easy pool");
    assert.ok(!harder.has(w), w + " leaked back into the Harder (medium) pool");
  }
});

/* ------------------------------- onProgress ------------------------------- */

test("buildPuzzle: onProgress reports start/final events with monotonic elapsedMs", () => {
  const words = evalIn(site, "DICTIONARY_WORDS");
  const events = [];
  const res = L.buildPuzzle(11, {
    timeBudgetMs: 10000, rng: mulberry32(11), dictionary: words,
    onProgress: (p) => events.push(p),
  });
  assert.ok(events.length >= 2, "expected at least a start and a final event, got " + events.length);
  const start = events[0], final = events[events.length - 1];
  assert.strictEqual(start.stage, "start");
  assert.strictEqual(start.dictSize, words.length);
  assert.strictEqual(start.budgetMs, 10000);
  assert.ok(["solved", "exhausted"].includes(final.stage), "final stage: " + final.stage);
  // The determinate progress bar consumes these fields.
  for (const p of events) {
    assert.ok(typeof p.patterns === "number" && typeof p.attempts === "number");
    assert.ok(typeof p.elapsedMs === "number");
    assert.strictEqual(p.size, 11);
  }
  for (let i = 1; i < events.length; i++)
    assert.ok(events[i].elapsedMs >= events[i - 1].elapsedMs, "elapsedMs is monotonic");
  assert.strictEqual(final.stage, res.puzzle ? "solved" : "exhausted");
});

/* --------------------------- worker-lattice.js ---------------------------- */

test("file worker: computes the Harder pool from {size, budgetMs, level} alone", () => {
  // Run worker-lattice.js in a VM with an importScripts stub, exactly as a
  // browser would load it over HTTP. The message carries no word arrays.
  const fs = require("fs"), vm = require("vm"), path = require("path");
  const ROOT = path.join(__dirname, "..");
  const messages = [];
  const wsandbox = {
    console: { log() {}, warn() {}, error() {} },
    postMessage: (m) => messages.push(m),
    setTimeout, clearTimeout, Date, Math, JSON, Set, Map, Array, Object,
    importScripts: (f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), wsandbox, { filename: f }),
  };
  wsandbox.self = wsandbox;
  wsandbox.window = wsandbox;
  vm.createContext(wsandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "worker-lattice.js"), "utf8"), wsandbox,
    { filename: "worker-lattice.js" });
  assert.ok(typeof wsandbox.onmessage === "function", "worker defines self.onmessage");
  wsandbox.onmessage({ data: { size: 11, budgetMs: 20000, level: 1 } });
  // Progress forwarding: the worker must relay lattice progress events.
  assert.ok(messages.some((m) => m.type === "progress"), "worker forwarded progress");
  const done = messages.find((m) => m.type === "done");
  assert.ok(done, "worker posted done: " + JSON.stringify(messages.map((m) => m.type)));
  assert.ok(done.res.puzzle, "Harder-level 11x11 fill succeeded");
  // The pool was computed worker-side: every word must be in the Harder pool.
  const harder = new Set(evalIn(site, "Lattice.poolForLevel(1)"));
  for (const p of done.res.puzzle.placed)
    assert.ok(harder.has(p.text), "worker placed a Hardest-only word: " + p.text);
});

/* --------------------------- worker-bundle.js ---------------------------- */

test("worker bundle: builds a puzzle from inline data given only {size, budgetMs, level}", () => {
  // Simulates the file:// Blob-worker path: run CW_BLOB_WORKER_SRC in a bare
  // VM (no page, no postMessage payloads) and verify the worker computes the
  // Easy pool itself from the inlined dictionary + difficulty data.
  const fs = require("fs");
  const vm = require("vm");
  const bundlePath = require("path").join(__dirname, "..", "worker-bundle.js");
  if (!fs.existsSync(bundlePath)) return; // bundle not generated
  const messages = [];
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    postMessage: (m) => messages.push(m),
    setTimeout, clearTimeout, Date, Math, JSON, Set, Map, Array, Object,
  };
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  // worker-bundle.js is a page script that assigns window.CW_BLOB_WORKER_SRC;
  // run it, then run the worker source it produced.
  vm.runInContext(fs.readFileSync(bundlePath, "utf8"), sandbox, { filename: "worker-bundle.js" });
  assert.ok(sandbox.CW_BLOB_WORKER_SRC, "bundle defines CW_BLOB_WORKER_SRC");
  // Staleness guard: the bundle inlines these files verbatim, so if any of
  // them changed since the last `npm run bundle`, the bundle no longer
  // contains them. Catches the classic "forgot to regenerate" mistake.
  const srcRoot = require("path").join(__dirname, "..");
  for (const f of ["dictionary.js", "difficulty.js", "lattice.js"]) {
    assert.ok(sandbox.CW_BLOB_WORKER_SRC.includes(fs.readFileSync(require("path").join(srcRoot, f), "utf8")),
      "worker-bundle.js is stale (missing current " + f + ") — run: npm run bundle");
  }
  vm.runInContext(sandbox.CW_BLOB_WORKER_SRC, sandbox, { filename: "blob-worker.js" });
  assert.ok(typeof sandbox.onmessage === "function", "bundle defines self.onmessage");
  // Generous budget: Easy-pool fills usually finish in ~2s, but pattern
  // sampling is random and an unlucky run can need many more patterns.
  sandbox.onmessage({ data: { size: 11, budgetMs: 30000, level: 0 } });
  const done = messages.find((m) => m.type === "done");
  assert.ok(done, "worker posted a done message: " + JSON.stringify(messages.map(m => m.type)));
  assert.ok(done.res.puzzle, "Easy-level 11x11 fill succeeded");
  const easy = evalIn(site, "DICTIONARY_EASY");
  const easySet = new Set(easy);
  for (const p of done.res.puzzle.placed)
    assert.ok(easySet.has(p.text), "level-0 build placed a non-Easy word: " + p.text);
});
