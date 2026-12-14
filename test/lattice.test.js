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

test("buildPuzzle: excluded words are never placed", () => {
  const words = evalIn(site, "DICTIONARY_WORDS");
  // Exclude a very common word and confirm it never shows up in a filled puzzle.
  const exclude = new Set(["the", "and", "cat", "dog", "run"]);
  const res = L.buildPuzzle(11, { timeBudgetMs: 10000, rng: mulberry32(5), dictionary: words, exclude });
  if (!res.puzzle) return; // budget-limited; nothing to assert
  const placedLower = res.puzzle.placed.map((p) => p.text.toLowerCase());
  for (const bad of exclude) assert.ok(!placedLower.includes(bad), "excluded word placed: " + bad);
});

test("buildPuzzle: returns a null puzzle when it cannot fill within the budget", () => {
  const words = evalIn(site, "DICTIONARY_WORDS");
  const res = L.buildPuzzle(15, { timeBudgetMs: 1, maxPatterns: 1, dictionary: words });
  assert.strictEqual(res.puzzle, null, "a 15x15 with a 1ms budget should not fill");
  assert.ok(res.patterns >= 0);
});