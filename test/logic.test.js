"use strict";
/* Tests for script.js's DOM-free pure logic: the rule validator, numbering,
 * clue-text/leak handling, and clue tags. */
const { test } = require("node:test");
const assert = require("node:assert");
const { loadSite, evalIn } = require("./helpers.js");

const site = loadSite();

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Build a puzzle object (the shape validatePuzzle/numberGrid consume) from a
// list of {text, x, y, dir} words.
function puzzleFromWords(words, width, height) {
  const cells = new Map();
  const placed = [];
  for (const w of words) {
    placed.push({ text: w.text, x: w.x, y: w.y, dir: w.dir });
    for (let i = 0; i < w.text.length; i++) {
      const x = w.dir === "A" ? w.x + i : w.x;
      const y = w.dir === "A" ? w.y : w.y + i;
      const k = x + "," + y;
      let c = cells.get(k);
      if (!c) { c = { letter: w.text[i], across: [], down: [] }; cells.set(k, c); }
      c[w.dir === "A" ? "across" : "down"].push(placed.length - 1);
    }
  }
  return { cells, placed, skipped: [], width, height };
}

/* ------------------------------ validatePuzzle ---------------------------- */

test("validatePuzzle: a real generated puzzle has zero errors", () => {
  const words = evalIn(site, "DICTIONARY_WORDS");
  const res = site.Lattice.buildPuzzle(11, { timeBudgetMs: 10000, rng: mulberry32(2024), dictionary: words });
  assert.ok(res.puzzle, "generated a puzzle");
  const report = site.validatePuzzle(res.puzzle);
  assert.strictEqual(report.errors.length, 0, "errors: " + JSON.stringify(report.errors));
});

test("validatePuzzle: flags duplicate words", () => {
  const p = puzzleFromWords([
    { text: "CAT", x: 0, y: 0, dir: "A" },
    { text: "DOG", x: 0, y: 2, dir: "A" },
    { text: "CAT", x: 0, y: 4, dir: "A" }, // duplicate of the first
  ], 3, 5);
  const report = site.validatePuzzle(p);
  assert.ok(report.errors.some((e) => e.rule === "duplicate"), "expected a duplicate error");
});

test("validatePuzzle: flags entries shorter than 3 letters", () => {
  const p = puzzleFromWords([
    { text: "CAT", x: 0, y: 0, dir: "A" },
    { text: "AB", x: 0, y: 2, dir: "A" }, // 2-letter entry
  ], 3, 5);
  const report = site.validatePuzzle(p);
  assert.ok(report.errors.some((e) => e.rule === "minLength"), "expected a minLength error");
});

test("validatePuzzle: flags disconnected sections", () => {
  const p = puzzleFromWords([
    { text: "CAT", x: 0, y: 0, dir: "A" },
    { text: "DOG", x: 0, y: 4, dir: "A" }, // isolated from CAT
  ], 3, 5);
  const report = site.validatePuzzle(p);
  assert.ok(report.errors.some((e) => e.rule === "disconnected"), "expected a disconnected error");
});

test("validatePuzzle: warns (not errors) on unchecked letters", () => {
  const p = puzzleFromWords([{ text: "CAT", x: 0, y: 0, dir: "A" }], 3, 3);
  const report = site.validatePuzzle(p);
  assert.strictEqual(report.errors.length, 0, "a lone word should not be an error");
  assert.ok(report.warnings.some((w) => w.rule === "uncheckedLetters"), "expected an uncheckedLetters warning");
});

/* -------------------------------- numberGrid ------------------------------ */

test("numberGrid: numbers row-major and shares a number across+down starts", () => {
  const p = puzzleFromWords([
    { text: "CAT", x: 0, y: 0, dir: "A" },
    { text: "COW", x: 0, y: 0, dir: "D" }, // shares start cell (0,0) with CAT
    { text: "TUG", x: 2, y: 0, dir: "D" }, // starts at (2,0)
  ], 3, 3);
  const { numbers, acrossClues, downClues } = site.numberGrid(p);
  assert.strictEqual(numbers.get("0,0"), 1, "shared start gets number 1");
  assert.strictEqual(numbers.get("2,0"), 2, "next start in row-major order is 2");
  assert.strictEqual(acrossClues.length, 1);
  assert.strictEqual(downClues.length, 2);
  assert.strictEqual(acrossClues[0].num, 1);
  assert.ok(downClues.some((c) => c.num === 1), "COW shares start number 1");
  assert.ok(downClues.some((c) => c.num === 2), "TUG gets number 2");
});

/* ----------------------------- usableDefinition --------------------------- */

test("usableDefinition: returns the clue when it does not leak the answer", () => {
  assert.strictEqual(site.usableDefinition({ text: "cat" }, "a small domestic feline"), "a small domestic feline");
});

test("usableDefinition: rejects a clue containing the answer as a whole word", () => {
  assert.strictEqual(site.usableDefinition({ text: "cat" }, "a pet cat"), null);
  assert.strictEqual(site.usableDefinition({ text: "cat" }, "A CAT is a feline"), null, "case-insensitive");
});

test("usableDefinition: rejects morphological leaks (running for run)", () => {
  assert.strictEqual(site.usableDefinition({ text: "run" }, "running quickly"), null);
});

test("usableDefinition: passes through a null/empty clue", () => {
  assert.strictEqual(site.usableDefinition({ text: "cat" }, null), null);
});

/* --------------------------------- clueTags ------------------------------- */

test("clueTags: tags multi-word answers", () => {
  const tags = site.clueTags({ text: "new york" });
  assert.ok(tags.includes("multiple words"), "expected a 'multiple words' tag, got " + JSON.stringify(tags));
});

test("clueTags: tags known abbreviations", () => {
  const abbrs = evalIn(site, "DICTIONARY_ABBREVIATIONS");
  const sample = abbrs.find((w) => typeof w === "string" && w.length >= 2);
  assert.ok(sample, "dictionary has at least one abbreviation");
  const tags = site.clueTags({ text: sample });
  assert.ok(tags.includes("abbr."), "expected an 'abbr.' tag for " + sample + ", got " + JSON.stringify(tags));
});

test("clueTags: leaves ordinary single words untagged", () => {
  assert.strictEqual(site.clueTags({ text: "elephant" }).length, 0);
});

/* --------------------------------- clueText ------------------------------- */

test("clueText: returns a short, non-leaking clue as-is", () => {
  assert.strictEqual(site.clueText({ text: "cat" }, "a feline"), "a feline");
});

test("clueText: truncates long clues at a boundary and marks the cut", () => {
  const long = "lorem ipsum dolor sit amet ".repeat(10); // ~240 chars, no leak
  const out = site.clueText({ text: "cat" }, long);
  assert.ok(out.endsWith("…"), "truncated clue ends with an ellipsis");
  assert.ok(out.length <= 110, "truncated clue stays within the display limit, got " + out.length);
});

test("clueText: falls back when the only clue would leak the answer", () => {
  assert.strictEqual(site.clueText({ text: "cat" }, "a pet cat"), "Clue unavailable");
});
/* --------------------- byte-range clue helpers --------------------- */

test("dictIndex: binary search finds dictionary words and rejects others", () => {
  const words = evalIn(site, "DICTIONARY_WORDS");
  const dictIndex = evalIn(site, "dictIndex");
  assert.ok(dictIndex("house") >= 0, "'house' should be in the dictionary");
  // A known sorted position: the first dictionary word.
  assert.strictEqual(dictIndex(words[0]), 0);
  assert.strictEqual(dictIndex(words[words.length - 1]), words.length - 1);
  assert.strictEqual(dictIndex("zzzznotaword"), -1);
  // Spot-check monotonic ordering assumptions on a sample.
  for (let i = 0; i < words.length; i += 5000)
    assert.strictEqual(dictIndex(words[i]), i, "position of " + words[i]);
});

test("parseGlossLines: parses word/gloss lines and honors the wanted filter", () => {
  const parseGlossLines = evalIn(site, "parseGlossLines");
  const rangeClues = evalIn(site, "rangeClues");
  rangeClues.glosses.clear();
  const text = '"aaa":"an aneurysm of the abdominal aorta"\n"ab":"above"\n';
  parseGlossLines(text, new Set(["ab"]));
  assert.strictEqual(rangeClues.glosses.get("ab"), "above");
  assert.strictEqual(rangeClues.glosses.has("aaa"), false, "unwanted word skipped");
  parseGlossLines(text, null);
  assert.strictEqual(rangeClues.glosses.get("aaa"), "an aneurysm of the abdominal aorta");
  // Malformed lines are skipped, not thrown on.
  parseGlossLines('garbage\n"ok":"fine"\n', null);
  assert.strictEqual(rangeClues.glosses.get("ok"), "fine");
  rangeClues.glosses.clear();
});

test("fetchGlossesByRange: degrades silently when the index is unreachable", async () => {
  // The test sandbox's fetch always rejects; the range path must not throw —
  // missing words simply fall through to the chunks/API paths.
  const fetchGlossesByRange = evalIn(site, "fetchGlossesByRange");
  const rangeClues = evalIn(site, "rangeClues");
  rangeClues.indexPromise = null;
  await fetchGlossesByRange(["house", "cat"]);
  assert.strictEqual(rangeClues.glosses.size, 0);
});

/* --------------------------- style.css contrast --------------------------- */

test("style.css: --muted meets WCAG AA on both page backgrounds", () => {
  const fs = require("fs"), path = require("path");
  const css = fs.readFileSync(path.join(__dirname, "..", "style.css"), "utf8");
  const hex = (name) => {
    const m = css.match(new RegExp("--" + name + ":\\s*(#[0-9a-fA-F]{6})"));
    assert.ok(m, "--" + name + " defined in style.css");
    return m[1];
  };
  const lum = (h) => {
    const c = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
      .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const muted = hex("muted");
  for (const bg of ["panel", "bg"]) {
    const r = ratio(muted, hex(bg));
    assert.ok(r >= 4.5, "--muted on --" + bg + " is " + r.toFixed(2) + ":1 (need 4.5:1)");
  }
  // The clue tags must not wash themselves out with opacity.
  assert.ok(!/#clues \.tag[^}]*opacity/.test(css), ".tag should not use opacity");
});
