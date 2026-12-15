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

test("validatePuzzle: warns on an asymmetric white-cell pattern", () => {
  // A lone across word in row 0 of a 3x3: its 180-degree partners are black.
  const p = puzzleFromWords([{ text: "CAT", x: 0, y: 0, dir: "A" }], 3, 3);
  const report = site.validatePuzzle(p);
  assert.ok(report.warnings.some((w) => w.rule === "asymmetry"),
    "expected an asymmetry warning, got " + JSON.stringify(report.warnings));
});

/* --------------------- byte-range happy paths (mocked fetch) --------------------- */

// Builds a sandbox-realm ArrayBuffer from on-disk bytes (DataView in
// loadRangeIndex requires a same-realm buffer).
function sandboxBuffer(site, filePath) {
  const fs = require("fs"), path = require("path");
  const latin1 = fs.readFileSync(path.join(__dirname, "..", filePath)).toString("latin1");
  return evalIn(site,
    "(s => { const u8 = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i); return u8.buffer; })")(latin1);
}

function resetRangeClues() {
  const rangeClues = evalIn(site, "rangeClues");
  rangeClues.indexPromise = null;
  rangeClues.glosses.clear();
  return rangeClues;
}

test("fetchGlossesByRange: pulls exactly the requested glosses via Range slices", async () => {
  const fs = require("fs"), path = require("path");
  const binBuf = fs.readFileSync(path.join(__dirname, "..", "definitions.bin"));
  const idxBuf = sandboxBuffer(site, "definitions-index.bin");
  const dict = evalIn(site, "DICTIONARY_WORDS");
  const words = [dict[0], dict[5000], dict[dict.length >> 1], dict[dict.length - 2]];
  const calls = [];
  const rangeClues = resetRangeClues();
  site.fetch = async (url, opts) => {
    calls.push(url);
    if (url === "definitions-index.bin")
      return { ok: true, arrayBuffer: async () => idxBuf };
    const m = /^bytes=(\d+)-(\d*)$/.exec((opts && opts.headers && opts.headers.Range) || "");
    assert.ok(m, "expected a Range header, got " + JSON.stringify(opts && opts.headers));
    const a = Number(m[1]), b = m[2] === "" ? binBuf.length : Number(m[2]) + 1;
    return { ok: true, status: 206, text: async () => binBuf.toString("utf8", a, b) };
  };
  try {
    await evalIn(site, "fetchGlossesByRange")([...words, "qqzznotaword"]);
    // Expected glosses straight from the real file.
    const lines = binBuf.toString("utf8").split("\n");
    for (const w of words) {
      const line = lines.find((l) => l.startsWith('"' + w + '":'));
      assert.ok(line, "word present in definitions.bin: " + w);
      const gloss = JSON.parse(line.slice(line.indexOf('":') + 2));
      assert.strictEqual(rangeClues.glosses.get(w), gloss, "gloss for " + w);
    }
    assert.strictEqual(rangeClues.glosses.has("qqzznotaword"), false, "unknown word skipped");
    assert.strictEqual(calls.filter((u) => u === "definitions-index.bin").length, 1, "one index fetch");
    assert.ok(calls.length <= words.length + 1, "window fetches stay small: " + calls.length);
  } finally {
    site.fetch = () => Promise.reject(new Error("network is disabled in tests"));
    resetRangeClues();
  }
});

test("fetchGlossesByRange: a server answering 200 caches the whole file once", async () => {
  const fs = require("fs"), path = require("path");
  const binText = fs.readFileSync(path.join(__dirname, "..", "definitions.bin"), "utf8");
  const idxBuf = sandboxBuffer(site, "definitions-index.bin");
  const dict = evalIn(site, "DICTIONARY_WORDS");
  const rangeClues = resetRangeClues();
  let binFetches = 0;
  site.fetch = async (url) => {
    if (url === "definitions-index.bin")
      return { ok: true, arrayBuffer: async () => idxBuf };
    binFetches++;
    return { ok: true, status: 200, text: async () => binText };
  };
  try {
    await evalIn(site, "fetchGlossesByRange")([dict[0], dict[dict.length >> 1]]);
    assert.ok(rangeClues.glosses.size > 70000, "whole file parsed into cache, got " + rangeClues.glosses.size);
    assert.strictEqual(rangeClues.glosses.get(dict[0]) != null, true);
    assert.ok(binFetches >= 1, "the 200 response was used");
  } finally {
    site.fetch = () => Promise.reject(new Error("network is disabled in tests"));
    resetRangeClues();
  }
});

test("lookupGloss: prefers the range cache, then embedded chunks", () => {
  // Chunks are keyed by first letter: CW_DEF_CHUNKS[z] = { word: gloss, ... }.
  evalIn(site, "CW_DEF_CHUNKS.z = { zzword: 'an embedded chunk gloss' };");
  const lookupGloss = evalIn(site, "lookupGloss");
  assert.strictEqual(lookupGloss("zzword"), "an embedded chunk gloss");
  const rangeClues = evalIn(site, "rangeClues");
  rangeClues.glosses.set("zzword", "a range-fetched gloss");
  assert.strictEqual(lookupGloss("zzword"), "a range-fetched gloss", "range cache wins");
  assert.strictEqual(lookupGloss("neverheardofit"), null);
  rangeClues.glosses.clear();
  evalIn(site, "delete CW_DEF_CHUNKS.z;");
});

/* --------------------------- determinate progress bar --------------------------- */

test("updateBuildProgress: bar width tracks elapsed-vs-budget, clamped to 2-99%", () => {
  const fill = site.document.getElementById("progressFill");
  evalIn(site, "buildBudgetMs = 1000;");
  evalIn(site, "updateBuildProgress({ elapsedMs: 250 });");
  assert.strictEqual(fill.style.width, "25%");
  evalIn(site, "updateBuildProgress({ elapsedMs: 0 });");
  assert.strictEqual(fill.style.width, "2%", "never fully empty");
  evalIn(site, "updateBuildProgress({ elapsedMs: 5000 });");
  assert.strictEqual(fill.style.width, "99%", "never fully full before the result");
  // No budget set (e.g. before the first generate) -> leave the bar alone.
  evalIn(site, "buildBudgetMs = 0; updateBuildProgress({ elapsedMs: 250 });");
  assert.strictEqual(fill.style.width, "99%");
});

/* --------------------------- poolForLevel fallbacks --------------------------- */

test("poolForLevel: falls back to the full dictionary when difficulty data is missing", () => {
  // The file worker tolerates difficulty.js being absent (importScripts in a
  // try/catch); the pools must then all be the full dictionary.
  const bare = loadSite(["dictionary.js", "lattice.js"]);
  const all = evalIn(bare, "DICTIONARY_WORDS");
  const poolForLevel = evalIn(bare, "Lattice.poolForLevel");
  for (const level of [0, 1, 2])
    assert.strictEqual(poolForLevel(level), all, "level " + level);
});

/* ------------------- abbreviation tagging (mixed-case forms) ------------------- */

test("DICTIONARY_ABBREVIATIONS: includes the curated mixed-case abbreviations", () => {
  // WordNet stores month/weekday/Esquire abbreviations in MIXED case (Jan,
  // Nov, Mon), so the all-caps detector missed them. User-reported bug: the
  // clue "the month following October and preceding December" with answer
  // NOV carried no "abbr." tag.
  const abbrs = new Set(evalIn(site, "DICTIONARY_ABBREVIATIONS"));
  for (const w of ["jan", "feb", "apr", "aug", "sep", "sept", "oct", "nov", "dec",
                   "mon", "tues", "fri", "sat", "esq"])
    assert.ok(abbrs.has(w), "curated abbreviation missing: " + w);
});

test("clueTags: tags the NOV clue as an abbreviation", () => {
  const tags = site.clueTags({ text: "nov" });
  assert.ok(tags.includes("abbr."), "expected an abbr. tag for nov, got " + JSON.stringify(tags));
});

test("DICTIONARY_ABBREVIATIONS: everyday-sense collisions stay untagged", () => {
  // These words ARE in the dictionary, but their embedded gloss is an everyday
  // sense (mar = "make imperfect", wed = "take in marriage", sun = "the star"),
  // not the abbreviation sense — tagging them would mis-tag ordinary clues.
  const abbrs = new Set(evalIn(site, "DICTIONARY_ABBREVIATIONS"));
  for (const w of ["mar", "wed", "sun"])
    assert.ok(!abbrs.has(w), "collision word must not be tagged: " + w);
});

test("DICTIONARY_ABBREVIATIONS: every tagged word is a dictionary word", () => {
  const dict = new Set(evalIn(site, "DICTIONARY_WORDS"));
  for (const w of evalIn(site, "DICTIONARY_ABBREVIATIONS"))
    assert.ok(dict.has(w), "abbr.-tagged word not in the dictionary: " + w);
});
