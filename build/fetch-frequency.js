#!/usr/bin/env node
"use strict";
/*
 * fetch-frequency.js — regenerate build/dictionary-frequency.js (the frequency
 * universe) by merging several open word-frequency sources.
 *
 * The universe is the "common words" signal build-definitions.js uses to choose
 * Easy/Harder vocabulary. A word in the universe is "common"; under the
 * HARDEST_MIN_LEN rule a long (>= 10 letter) word needs universe backing to be
 * common at all. The old universe was google-10000 alone, which under-covers
 * common LONG words (adolescence, thermostat, acquaintance, ...), pushing them
 * to Hardest. Merging two more open frequency sources recovers them, while
 * per-source count thresholds + a WordNet-vocabulary check keep obscure words
 * out (a rare long word in the universe would leak into Easy).
 *
 * Sources — all permit redistribution; the generated header carries attribution:
 *   baseline   google-10000-english 20k + usa-no-swears lists
 *              (research/educational use, LDC-derived — the pre-existing base)
 *   + subtlex  words/subtlex-word-frequencies — ISC (c) Zeke Sikelianos
 *              https://github.com/words/subtlex-word-frequencies  (index.json)
 *   + hermitdave/FrequencyWords en_50k — content CC-BY-SA-4.0
 *              (OpenSubtitles 2018) https://github.com/hermitdave/FrequencyWords
 *   vocab      WordNet-derived dictionary (dictionary.js) validates new words.
 *
 * Rule:  universe = baseline
 *                 + { subtlex words with count >= SUBTLEX_MIN }
 *                 + { hermitdave words with count >= HERM_MIN }
 *        kept to MIN_LEN..MAX_LEN alphabetic words; NEW words must be in vocab.
 *
 * Usage:
 *   node build/fetch-frequency.js              regenerate + write
 *   node build/fetch-frequency.js --dry-run    report only, write nothing
 *   node build/fetch-frequency.js --refresh    re-download sources (ignore cache)
 *   SUBTLEX_MIN=40 HERM_MIN=150 node build/fetch-frequency.js
 *
 * The baseline is the existing dictionary-frequency.js, so the google-10000 +
 * fallback words already present are preserved. Delete that file to reset to a
 * fresh google-10000 baseline. Re-running is idempotent (a stable union).
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const CACHE_DIR = path.join(__dirname, "frequency-cache");
const UNIVERSE_FILE = path.join(__dirname, "dictionary-frequency.js");
const DICT_FILE = path.join(ROOT, "dictionary.js");

const MIN_LEN = 3;
const MAX_LEN = 15;
const SUBTLEX_MIN = intEnv("SUBTLEX_MIN", 40); // subtlex: adolescence=44, thermostat=58
const HERM_MIN = intEnv("HERM_MIN", 150); // hermitdave en_50k minimum count is 159
const DRY_RUN = process.argv.includes("--dry-run");
const REFRESH = process.argv.includes("--refresh");

const URLS = {
  subtlex: "https://raw.githubusercontent.com/words/subtlex-word-frequencies/master/index.json",
  herm: "https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/en/en_50k.txt",
  google20k: "https://raw.githubusercontent.com/first20hours/google-10000-english/master/20k.txt",
  google10k: "https://raw.githubusercontent.com/first20hours/google-10000-english/master/google-10000-english-usa-no-swears.txt",
};

function intEnv(name, dflt) {
  const v = process.env[name];
  if (v === undefined || v === "") return dflt;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
}

const isAlphaWord = (w) => w.length >= MIN_LEN && w.length <= MAX_LEN && /^[a-z]+$/.test(w);

/* ------------------------------ downloading ------------------------------ */

async function fetchText(url) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.text();
      lastErr = new Error("HTTP " + res.status + " for " + url);
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  throw lastErr || new Error("fetch failed: " + url);
}

function fetchCached(url, cacheName) {
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  const file = path.join(CACHE_DIR, cacheName);
  if (!REFRESH && fs.existsSync(file)) return Promise.resolve(fs.readFileSync(file, "utf8"));
  return fetchText(url).then((text) => {
    fs.writeFileSync(file, text);
    return text;
  });
}

/* ------------------------------- parsing --------------------------------- */

function parseWordsArray(src, label) {
  const m = src.match(/const DICTIONARY_WORDS = (\[[\s\S]*?\]);/);
  if (!m) throw new Error("Could not find DICTIONARY_WORDS in " + label);
  return JSON.parse(m[1]);
}

function loadBaseline() {
  if (fs.existsSync(UNIVERSE_FILE)) {
    const words = parseWordsArray(fs.readFileSync(UNIVERSE_FILE, "utf8"), UNIVERSE_FILE);
    return { words: new Set(words.map((w) => String(w).toLowerCase())), source: "existing dictionary-frequency.js" };
  }
  return null;
}

async function loadGoogleBaseline() {
  const texts = await Promise.all([
    fetchCached(URLS.google20k, "google-20k.txt"),
    fetchCached(URLS.google10k, "google-10k-usa-no-swears.txt"),
  ]);
  const words = new Set();
  for (const txt of texts) {
    for (const line of txt.split("\n")) {
      const w = line.trim().toLowerCase();
      if (w) words.add(w);
    }
  }
  return { words, source: "google-10000-english (20k + usa-no-swears)" };
}

function loadVocab() {
  if (!fs.existsSync(DICT_FILE)) return null;
  try {
    return new Set(parseWordsArray(fs.readFileSync(DICT_FILE, "utf8"), DICT_FILE).map((w) => String(w).toLowerCase()));
  } catch {
    return null;
  }
}

async function loadSubtlex() {
  const data = JSON.parse(await fetchCached(URLS.subtlex, "subtlex-index.json"));
  const m = new Map();
  for (const e of data) m.set(String(e.word).toLowerCase(), e.count);
  return m;
}

async function loadHermitdave() {
  const txt = await fetchCached(URLS.herm, "hermitdave-en_50k.txt");
  const m = new Map();
  for (const line of txt.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const i = t.lastIndexOf(" ");
    if (i <= 0) continue;
    const c = parseInt(t.slice(i + 1), 10);
    if (Number.isFinite(c)) m.set(t.slice(0, i).toLowerCase(), c);
  }
  return m;
}

/* ------------------------------- merging --------------------------------- */

function mergeSource(map, min, universe, vocab, stats) {
  let added = 0;
  for (const [w, c] of map) {
    if (!(c >= min)) continue;
    const lw = String(w).toLowerCase();
    if (!isAlphaWord(lw)) { stats.lenRejected++; continue; }
    if (vocab && !vocab.has(lw)) { stats.vocabRejected++; continue; }
    if (!universe.has(lw)) { universe.add(lw); added++; }
  }
  return added;
}

/* --------------------------------- main ---------------------------------- */

async function main() {
  let baseline = loadBaseline();
  if (!baseline) {
    console.log("No existing dictionary-frequency.js — fetching a google-10000 baseline.");
    baseline = await loadGoogleBaseline();
  }

  const vocab = loadVocab();
  if (!vocab) console.log("WARNING: dictionary.js not found — new words will NOT be validated against the WordNet vocabulary.");

  const [subtlex, herm] = await Promise.all([loadSubtlex(), loadHermitdave()]);

  const universe = new Set(baseline.words);
  const stats = { lenRejected: 0, vocabRejected: 0 };
  const addedSubtlex = mergeSource(subtlex, SUBTLEX_MIN, universe, vocab, stats);
  const addedHerm = mergeSource(herm, HERM_MIN, universe, vocab, stats);

  const words = [...universe].filter(isAlphaWord).sort();

  console.log("Baseline (" + baseline.source + "): " + baseline.words.size + " words");
  console.log("  + subtlex    (count >= " + SUBTLEX_MIN + "): " + addedSubtlex + " new");
  console.log("  + hermitdave (count >= " + HERM_MIN + "): " + addedHerm + " new");
  console.log("  rejected: " + stats.vocabRejected + " not in WordNet vocab, " + stats.lenRejected + " wrong length / non-alphabetic");
  console.log("New universe: " + words.length + " words");

  const check = ["adolescence", "thermostat", "acquaintance", "correspondingly", "comprehensively", "rhinotracheitis", "hemiascomycetes", "academicianship"];
  console.log("\nSanity check (want: common long words IN, obscure OUT):");
  for (const w of check) console.log("  " + w.padEnd(18) + (universe.has(w) ? "IN" : "out"));

  if (DRY_RUN) {
    console.log("\n--dry-run: nothing written.");
    return;
  }

  const header = [
    "// Embedded crossword dictionary (v2 lattice generator) — frequency universe.",
    "// Baseline: google-10000-english 20k + usa-no-swears lists (research/educational use; LDC-derived).",
    "// Merged open-licensed frequency sources to recover common long words:",
    "//   words/subtlex-word-frequencies — ISC (c) Zeke Sikelianos — count >= " + SUBTLEX_MIN + ".",
    "//   hermitdave/FrequencyWords en_50k — CC-BY-SA-4.0 (OpenSubtitles 2018) — count >= " + HERM_MIN + ".",
    "// New words validated against the WordNet-derived vocabulary. Filtered to " + MIN_LEN + "-" + MAX_LEN +
      "-letter alphabetic words, lowercased, deduped, sorted.",
    "// Regenerate: node build/fetch-frequency.js",
  ].join("\n");
  fs.writeFileSync(UNIVERSE_FILE, header + "\n" + "const DICTIONARY_WORDS = " + JSON.stringify(words) + ";\n");
  console.log("\nWrote " + path.relative(ROOT, UNIVERSE_FILE).replace(/\\/g, "/") + " (" + words.length + " words).");
  console.log("Next: npm run build && npm run bundle && npm test");
}

main().catch((e) => {
  console.error("fetch-frequency failed:", e);
  process.exit(1);
});