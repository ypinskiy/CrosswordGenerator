#!/usr/bin/env node
/* build-definitions.js — generate the embedded crossword dictionary +
 * definitions from WordNet 3.0 data. Runs fully offline; the app then needs
 * zero network calls at generation time.
 *
 * The app's contract: every placed word must get a real, fair clue. This
 * script builds that guarantee offline:
 *   1. Load WordNet 3.0 data — either the raw distribution (WordNet-3.0.tar.gz
 *      -> dict/ with index.sense + data.noun/verb/adj/adv) or WNcsv CSVs.
 *      Point --wn at the directory (zip/tar.gz are extracted automatically).
 *      Download: https://wordnetcode.princeton.edu/3.0/WordNet-3.0.tar.gz
 *   2. Keep only words from the frequency universe (dictionary-frequency.js,
 *      snapshotted from the original dictionary.js on first run) that are
 *      3-15 letter alphabetic words with at least one USABLE gloss — usable
 *      means it does not contain the answer word itself (same whole-word
 *      check the app's usableDefinition uses), so a clue can never leak.
 *   3. Write:
 *        dictionary.js   — DICTIONARY_WORDS, the curated list the fill may
 *                          place (every word is cluable by construction)
 *        chunks/def-<letter>.js — clue definitions (word -> gloss) split by
 *                          first letter; the file:// fallback path
 *        definitions.bin + definitions-index.bin — the same glosses as
 *                          "word":"gloss" lines plus a sparse byte-offset
 *                          index, so the HTTP path can fetch just the exact
 *                          entries a puzzle uses with Range requests
 *        abbreviations.js — DICTIONARY_ABBREVIATIONS, words whose clue is an
 *                          acronym sense (SSA, NASA, ...), used to tag clues
 *        difficulty.js    — DICTIONARY_EASY / DICTIONARY_HARD, the word pools
 *                          behind the generator's Easy/Harder/Hardest slider
 *
 * Usage:
 *   node build-definitions.js [--wn <dir|zip|tar.gz>] [--dry] [--force]
 *     --dry    parse + curate + print stats, write nothing
 *     --force  write even if the curated list looks suspiciously small
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { SUPPLEMENTAL_WORDS } = require("./supplemental-words.js");

// This script lives in build/. Build inputs (WordNet data, the frequency
// snapshot, supplemental words) sit next to it; the generated site files
// (dictionary.js, chunks/, abbreviations.js, difficulty.js) are written to the
// project root, one level up.
const BUILD_DIR = __dirname;
const ROOT_DIR = path.resolve(__dirname, "..");

const MIN_GLOSS_LEN = 12;   // shorter glosses are fragments, not clues
const CLUE_MAX_LEN = 110;   // clueText truncates beyond this; prefer fits
const MIN_KEEP = 6000;      // sanity floor — refuse to write a tiny dict
// Uncommon words at least this long are held back for Hardest (see the
// difficulty-tier comment in main() for why length is the obscurity signal).
const HARDEST_MIN_LEN = 10;

// WordNet stores some abbreviation forms in MIXED case — Jan, Nov, Mon, Esq —
// so the all-caps detector (which tags SSA/NASA-style initialisms) cannot see
// them. Reported bug: the clue "the month following October and preceding
// December" with answer NOV carried no "abbr." tag. The forms below are
// hand-curated (WordNet 3.0 is frozen; a generic mixed-case-prefix detector
// was evaluated and rejected — it yields ~220 candidates, most of them
// coincidental prefixes like hero→heron, moon→moonlight, set→Seth).
// Each entry was verified to be a kept dictionary word whose SELECTED gloss
// is the abbreviation sense. Deliberately excluded, gloss collisions: mar
// ("make imperfect"), wed ("take in marriage"), sun ("the star...") keep
// their everyday senses. (jun/jul/may have no WordNet short form; Thursday's
// form "Th" is 2 letters, below the dictionary's 3-letter minimum.)
const CURATED_ABBREVIATIONS = new Set([
  "jan", "feb", "apr", "aug", "sep", "sept", "oct", "nov", "dec", // months
  "mon", "tues", "fri", "sat",                                       // weekdays
  "esq",                                                             // Esquire
]);

/* ------------------------------ CSV parsing ------------------------------ */

// Minimal RFC-4180-style parser (glosses contain commas and quotes).
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// Schema-driven: locate the word/gloss columns by header name, so column
// order differences between noun.csv/verb.csv/adj.csv don't matter.
function buildWordGlossMapCsv(csvPath) {
  const rows = parseCSV(fs.readFileSync(csvPath, "utf8"));
  const header = rows[0].map(h => h.trim().toLowerCase());
  const wi = header.indexOf("word");
  if (wi < 0) {
    throw new Error(csvPath + ": expected a 'word' column, got: " + header.join(", "));
  }
  const gi = header.indexOf("gloss");
  if (gi < 0) return new Map(); // e.g. adv.csv — some CSV releases omit glosses
  const map = new Map(); // lowercase word -> [{sense, tag, gloss}]
  for (let r = 1; r < rows.length; r++) {
    const word = (rows[r][wi] || "").trim().toLowerCase();
    const gloss = cleanGloss((rows[r][gi] || "").trim());
    if (!word || !gloss) continue;
    if (!map.has(word)) map.set(word, []);
    // CSVs carry no sense ranking and no ALL-CAPS signal, so abbr stays false.
    map.get(word).push({ sense: 1, tag: 0, gloss, abbr: false });
  }
  return map;
}

/* --------------------------- raw WordNet parsing -------------------------- */

// WordNet offsets are only unique per part of speech (00001740 is entity-n,
// breathe-v, able-a AND a_cappella-r), so glosses must be routed through
// index.sense, whose sense keys carry the lex filenum: 1=noun 2=verb
// 3=adjective 4=adverb 5=adjective satellite (glosses live in data.adj).
const RAW_POS_FILE = { "1": "data.noun", "2": "data.verb", "3": "data.adj", "4": "data.adv", "5": "data.adj" };

// Data-file line: "OFFSET ...fields... | definition; \"example\"; ..."
// We need the offset (first field), the definition (after " | ", with quoted
// example sentences stripped), and — for abbreviation detection — the set of
// ALL-CAPS word forms in the synset. WordNet stores acronyms/initialisms in
// caps (SSA, NASA, FBI) while ordinary lemmas are lowercase (feline, stocker),
// so a form like "SSA" that lowercases to the lemma means that lemma's gloss is
// an abbreviation sense. The data-file word group is `form lex_id` pairs right
// after the 4-field header (offset lexfilenum pos word_count).
function parseDataFileGlosses(filePath) {
  const map = new Map(); // offset -> { gloss, caps:Set<lowercased all-caps forms> }
  const text = fs.readFileSync(filePath, "utf8");
  for (const line of text.split("\n")) {
    if (!/^[0-9]{8} /.test(line)) continue; // skips license header + blanks
    const pipe = line.indexOf(" | ");
    if (pipe < 0) continue;
    let gloss = cleanGloss(line.slice(pipe + 3).trim());
    // Drop example sentences: definitions end before the first `; "` quote.
    const ex = gloss.search(/;\s*"/);
    if (ex > 0) gloss = gloss.slice(0, ex).trim();
    gloss = gloss.replace(/;\s*$/, "").trim();
    if (!gloss) continue;
    const fields = line.trim().split(/\s+/);
    const wc = parseInt(fields[3], 10) || 0;
    const caps = new Set();
    let i = 4;
    for (let w = 0; w < wc && i + 1 < fields.length; w++) {
      const form = fields[i]; i += 2;
      if (/^[A-Z][A-Z0-9]*$/.test(form)) caps.add(form.toLowerCase());
    }
    map.set(line.slice(0, 8), { gloss, caps });
  }
  return map;
}

function buildWordGlossMapRaw(dir) {
  const glossByPos = {};
  for (const f of new Set(Object.values(RAW_POS_FILE))) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) glossByPos[f] = parseDataFileGlosses(p);
  }
  const map = new Map(); // lowercase word -> [{sense, tag, gloss}]
  for (const line of fs.readFileSync(path.join(dir, "index.sense"), "utf8").split("\n")) {
    if (!line.trim()) continue;
    const fields = line.trim().split(/\s+/);
    if (fields.length < 2) continue;
    const key = fields[0];
    const offset = fields[1];
    // sense_number: WordNet ranks senses most->least frequent (1 = primary);
    // tag_cnt: semantic-concordance tag count, used as a tie-break.
    const sense = parseInt(fields[2], 10) || 99;
    const tag = parseInt(fields[3], 10) || 0;
    const pct = key.indexOf("%");
    if (pct < 0) continue;
    const word = key.slice(0, pct).toLowerCase();
    const lexFileNum = key.slice(pct + 1).split(":")[0];
    const file = RAW_POS_FILE[lexFileNum];
    if (!file || !glossByPos[file]) continue;
    const info = glossByPos[file].get(offset);
    if (!info) continue;
    // This entry is an abbreviation sense only when the word ITSELF is one of
    // the synset's ALL-CAPS forms (so "SSA"->SSA is tagged, but "oxygen" whose
    // synset also holds the symbol "O" is not).
    const abbr = info.caps.has(word);
    if (!map.has(word)) map.set(word, []);
    map.get(word).push({ sense, tag, gloss: info.gloss, abbr });
  }
  return map;
}

// Morphological exception map: inflected form -> base forms (WordNet *.exc
// files), used to catch irregular leaks like "ran" in a clue for GO.
function loadExceptions(dir) {
  const map = new Map(); // token -> Set of base forms
  for (const f of ["noun.exc", "verb.exc", "adj.exc", "adv.exc"]) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, "utf8").split("\n")) {
      const m = line.trim().split(/\s+/);
      if (m.length < 2) continue;
      const infl = m[0].toLowerCase(), base = m[1].toLowerCase();
      if (!map.has(infl)) map.set(infl, new Set());
      map.get(infl).add(base);
    }
  }
  // WordNet's exception files omit a few common irregular forms; supplement
  // them so inflection recovery and leak-checking see the full morphology.
  for (const [infl, base] of [["women", "woman"]]) {
    if (!map.has(infl)) map.set(infl, new Set());
    map.get(infl).add(base);
  }
  return map;
}

/* ------------------------------ gloss utils ------------------------------- */

// Light normalization. WordNet glosses are prose; collapse stray whitespace.
// (If placeholder tokens like "%1$n" show up in the data they are stripped —
// the count is reported so we can notice.)
let placeholderHits = 0;
function cleanGloss(g) {
  if (/%\d/.test(g)) { placeholderHits++; g = g.replace(/%\d+\$?[a-z:]*/gi, " "); }
  return g.replace(/\s+/g, " ").trim();
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// Mirrors script.js usableDefinition: a gloss is unusable if it contains the
// answer word, its stem, or an inflected/derived form of it — that would give
// the answer away ("running" for RUN, "flies" for FLY, "ran" for GO).
function isUsableGloss(word, gloss, excMap) {
  if (!gloss || gloss.length < MIN_GLOSS_LEN) return false;
  const lower = word.toLowerCase();
  const forms = [lower];
  const stem = lower.replace(/(s|es|ed|ing)$/, "");
  if (stem !== lower && stem.length >= 3) forms.push(stem);
  if (forms.some(t => new RegExp("\\b" + escapeRe(t) + "\\b", "i").test(gloss))) return false;
  const yStem = /[^aeiou]y$/.test(lower) ? lower.slice(0, -1) : null;
  for (const tok of gloss.toLowerCase().split(/[^a-z]+/)) {
    if (!tok) continue;
    if (tok.length > lower.length &&
        (tok.startsWith(lower) || (yStem && tok.startsWith(yStem) && tok.endsWith("ies")))) {
      return false; // regular derivative (runs, jumping, flies, ...)
    }
    if (excMap) {
      const bases = excMap.get(tok);
      if (bases && bases.has(lower)) return false; // irregular inflection (ran, mice, ...)
    }
  }
  return true;
}

// Take the highest-ranked usable gloss (WordNet's sense_number = frequency
// rank, tag_cnt as tie-break). Sense rank beats length: a truncated primary
// sense is a better clue than a complete obscure one. clueText truncates at
// clause boundaries for readability.
// Returns the winning entry {sense, tag, gloss, abbr} (or null). The abbr flag
// rides along so the caller can record which kept words are abbreviation senses.
function pickGloss(word, entries, excMap) {
  const sorted = entries.slice().sort((a, b) => a.sense - b.sense || b.tag - a.tag);
  return sorted.find(e => isUsableGloss(word, e.gloss, excMap)) || null;
}

/* ---------------------------- input resolution ---------------------------- */

function resolveWnDir(arg) {
  let p = arg || process.env.WN_CSV_DIR || path.join(BUILD_DIR, "wn-csv");
  if (/\.(zip|tar\.gz)$/i.test(p)) {
    const outDir = path.join(BUILD_DIR, "wn-csv");
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    const cmd = /\.zip$/i.test(p)
      ? "Expand-Archive -Force -LiteralPath '" + path.resolve(p) + "' -DestinationPath '" + outDir + "'"
      : "tar -xzf \"" + path.resolve(p) + "\" -C \"" + outDir + "\"";
    const tool = /\.zip$/i.test(p) ? "powershell" : "tar";
    const r = spawnSync(tool, tool === "powershell"
      ? ["-NoProfile", "-Command", cmd]
      : cmd.split(" ").filter(Boolean), { stdio: "inherit" });
    if (r.status !== 0) throw new Error("Extraction failed for " + p);
    p = outDir;
  }
  // Tarballs extract to nested folders (WordNet-3.0/dict/); find the level
  // that actually holds index.sense (raw) or the CSVs.
  const hasData = d => fs.existsSync(path.join(d, "index.sense")) ||
    ["noun.csv", "verb.csv", "adj.csv"].some(f => fs.existsSync(path.join(d, f)));
  if (hasData(p)) return p;
  for (const d of fs.readdirSync(p)) {
    const sub = path.join(p, d);
    let st; try { st = fs.statSync(sub); } catch { continue; }
    if (!st.isDirectory()) continue;
    if (hasData(sub)) return sub;
    for (const d2 of fs.readdirSync(sub)) {
      const sub2 = path.join(sub, d2);
      let st2; try { st2 = fs.statSync(sub2); } catch { continue; }
      if (st2.isDirectory() && hasData(sub2)) return sub2;
    }
  }
  return p; // let the caller report what's missing
}

// Frequency universe: dictionary-frequency.js is a snapshot of the original
// (noisy but frequency-ordered) list, taken on first run so re-runs are
// idempotent even though dictionary.js gets overwritten with the curated list.
function loadUniverse() {
  // The frequency-universe snapshot lives in build/; on a very first run (before
  // it exists) fall back to the curated site dictionary in the project root and
  // snapshot it into build/ so re-runs are idempotent.
  const freqPath = path.join(BUILD_DIR, "dictionary-frequency.js");
  const dictPath = path.join(ROOT_DIR, "dictionary.js");
  const src = fs.existsSync(freqPath) ? freqPath : dictPath;
  const m = fs.readFileSync(src, "utf8").match(/const DICTIONARY_WORDS = (\[[\s\S]*?\]);/);
  if (!m) throw new Error("Could not find DICTIONARY_WORDS in " + src);
  if (src === dictPath && !fs.existsSync(freqPath)) {
    fs.copyFileSync(dictPath, freqPath);
    console.log("Snapshot: dictionary.js -> dictionary-frequency.js (frequency universe)");
  }
  return { words: JSON.parse(m[1]), src };
}

/* --------------------- inflection recovery (v2) --------------------------- */

// The curated WordNet list drops ~7k frequency-universe words: proper nouns,
// abbreviations, misspellings — but also common inflections (ran, flies,
// accounts) that are valuable fill candidates. We recover the inflections by
// FORWARD matching: generate the expected inflection set for every curated
// lemma (regular rules + WordNet's irregular exception lists) and keep a
// universe word only if it exactly matches a generated form. Generated forms
// are used for matching only — never added to the dictionary — so a wrongly
// generated form can only cause a miss, never a made-up word. Multiple lemma
// matches resolve to the longest lemma (most specific).
function inflectionsOf(L, baseToDerived) {
  const regular = new Set(), irregular = new Set();
  const add = (s, set) => { if (s && s.length >= 3 && s !== L) set.add(s); };
  add(L + "s", regular);
  if (/(s|x|z|ch|sh|o)$/.test(L)) add(L + "es", regular);
  if (/[^aeiou]y$/.test(L)) {
    add(L.slice(0, -1) + "ies", regular);
    add(L.slice(0, -1) + "ied", regular);
    add(L.slice(0, -1) + "ier", regular);
    add(L.slice(0, -1) + "iest", regular);
  }
  if (/e$/.test(L)) add(L + "d", regular); else add(L + "ed", regular);
  add(L + "ing", regular);
  add(L + "er", regular); add(L + "est", regular);
  // CVC doubling (run -> running, stop -> stopped): double the FINAL consonant
  // when the word ends consonant-vowel-consonant (w/x/y excluded). Over-generates
  // for unstressed CVC words (visit -> "visitting") — harmless for matching.
  if (/[^aeiou][aeiou][^aeiouwxy]$/.test(L)) {
    const lastC = L[L.length - 1];
    add(L + lastC + "ed", regular);
    add(L + lastC + "ing", regular);
    add(L + lastC + "er", regular);
    add(L + lastC + "est", regular);
  }
  const irr = baseToDerived.get(L);
  if (irr) for (const d of irr) add(d, irregular);
  return { regular, irregular };
}

// Recover inflected forms of curated lemmas that appear in the frequency
// universe. Each recovered form inherits its lemma's definition (after its own
// leak check). Returns {count, families} where families maps word -> lemma for
// every non-self morphological relationship, so the fill can refuse to place
// two words from the same family (no RUN + RAN in one puzzle).
function recoverInflections(kept, universe, excMap) {
  const baseToDerived = new Map(); // lemma -> [irregular inflections]
  for (const [infl, bases] of excMap)
    for (const b of bases) {
      if (!baseToDerived.has(b)) baseToDerived.set(b, []);
      baseToDerived.get(b).push(infl);
    }

  // inflection -> best (longest) lemma, and the regular-rule inflection set.
  const lemmaByInflection = new Map();
  const regularSet = new Set();
  for (const lemma of kept.keys()) {
    const { regular, irregular } = inflectionsOf(lemma, baseToDerived);
    for (const inf of regular) regularSet.add(inf);
    for (const inf of [...irregular, ...regular]) {
      const cur = lemmaByInflection.get(inf);
      if (!cur || lemma.length > cur.length) lemmaByInflection.set(inf, lemma);
    }
  }

  const families = new Map();
  let recovered = 0;
  // 1. Universe words that are inflections of a curated lemma.
  for (const w of universe) {
    if (kept.has(w)) continue;
    const lemma = lemmaByInflection.get(w);
    if (!lemma) continue;
    const gloss = kept.get(lemma);
    if (!isUsableGloss(w, gloss, excMap)) continue; // the form itself must not leak
    kept.set(w, gloss);
    families.set(w, lemma);
    recovered++;
  }
  // 2. Curated lemmas that are themselves regular inflections of another
  //    curated lemma (running <- run, flying <- fly) join the base family, so
  //    the fill won't place both. Irregular forms (saw <- see) are excluded:
  //    those are genuinely different words (a saw is not "to see").
  for (const w of kept.keys()) {
    if (families.has(w)) continue;
    const m = lemmaByInflection.get(w);
    if (m && m !== w && regularSet.has(w)) families.set(w, m);
  }
  return { recovered, families };
}

// Scientific / technical domain keywords. A word whose chosen WordNet gloss
// carries one of these domain tags is specialized vocabulary; uncommon ones are
// held back for the "Hardest" difficulty tier. Common words are never gated (a
// solver expects "energy" in an easy puzzle even though it can be a science
// term), so this only affects words outside the preferred/common set.
const SCI_DOMAIN_KEYWORDS = new Set([
  "biology", "biochemistry", "chemistry", "physics", "medicine", "anatomy",
  "genetics", "botany", "zoology", "astronomy", "cosmology", "geology",
  "ecology", "microbiology", "virology", "cytology", "histology", "embryology",
  "physiology", "pharmacology", "pathology", "immunology", "endocrinology",
  "oncology", "cardiology", "neurology", "neuroscience", "neurophysiology",
  "thermodynamics", "mineralogy", "meteorology", "ornithology", "paleontology",
  "radiology", "surgery", "dentistry", "obstetrics", "ophthalmology",
  "psychiatry", "psychology", "veterinary", "electronics", "computer science",
  "computer graphics", "telecommunication", "communication theory",
  "digital communication", "plate tectonics", "geometry", "mathematics",
  "logic", "statistics", "mechanics", "optics", "ethology", "ichthyology",
  "entomology", "herpetology", "phycology", "mycology", "parasitology",
  "taxonomy", "genomics", "proteomics", "epidemiology", "hematology",
  "gastroenterology", "neonatology", "anthropology", "archeology",
  "archaeology", "economics", "sociology", "linguistics", "phonology",
]);

// True when the gloss carries a scientific/technical domain tag, e.g.
// "(chemistry) a process in which...". CSV-sourced glosses have no domain tag,
// so they are never classified scientific.
function isScientific(gloss) {
  const m = String(gloss).match(/^\(([^)]+)\)\s/);
  if (!m) return false;
  const dom = m[1].toLowerCase();
  for (const k of SCI_DOMAIN_KEYWORDS) if (dom.includes(k)) return true;
  return false;
}

/* -------------------------------- main ----------------------------------- */

function main() {
  const args = process.argv.slice(2);
  const getArg = name => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : null;
  };
  const dry = args.includes("--dry");
  const force = args.includes("--force");

  const wnDir = resolveWnDir(getArg("--wn"));
  const excMap = loadExceptions(wnDir);

  // Load WordNet glosses — raw distribution preferred, CSVs as fallback.
  let glossesByWord;
  if (fs.existsSync(path.join(wnDir, "index.sense"))) {
    console.log("WordNet raw format:", wnDir);
    glossesByWord = buildWordGlossMapRaw(wnDir);
    console.log("  " + glossesByWord.size + " distinct words with glosses");
  } else {
    const posFiles = ["noun.csv", "verb.csv", "adj.csv", "adv.csv"]
      .filter(f => fs.existsSync(path.join(wnDir, f)));
    if (!posFiles.length) {
      console.error("No WordNet data found in " + wnDir + ".");
      console.error("Expected index.sense + data.* (WordNet-3.0.tar.gz) or noun.csv/verb.csv/adj.csv.");
      console.error("Download: https://wordnetcode.princeton.edu/3.0/WordNet-3.0.tar.gz");
      process.exit(1);
    }
    console.log("WordNet CSVs:", posFiles.join(", "), "in", wnDir);
    glossesByWord = new Map();
    for (const f of posFiles) {
      const m = buildWordGlossMapCsv(path.join(wnDir, f));
      for (const [w, gs] of m) {
        if (!glossesByWord.has(w)) glossesByWord.set(w, []);
        glossesByWord.get(w).push(...gs);
      }
      console.log("  " + f + ": " + m.size + " distinct words");
    }
  }
  if (placeholderHits) console.log("  (stripped " + placeholderHits + " placeholder tokens from glosses)");

  const { words: universe, src } = loadUniverse();
  console.log("Frequency universe:", universe.length, "words (from " + src + ")");

  // Curation: keep EVERY WordNet word that has a usable (leak-free) gloss and
  // contains a vowel (drops initialisms like "ngb" and fragments). The fill
  // needs a rich vocabulary at every length — a small curated list cannot
  // reliably fill a 15×15 grid. Commonness is handled separately: the fill
  // prefers DICTIONARY_PREFERRED words (frequency-universe members or
  // semantic-concordance tagged) and only falls back to rarer words when the
  // grid's letter constraints demand it.
  const kept = new Map(); // word -> chosen gloss
  const abbreviations = new Set(); // kept words whose clue is an acronym sense
  let noVowel = 0, noUsableGloss = 0;
  for (const [w, glosses] of glossesByWord) {
    if (!/^[a-z]{3,15}$/.test(w)) continue;
    if (!/[aeiouy]/.test(w)) { noVowel++; continue; }
    const e = pickGloss(w, glosses, excMap);
    if (!e) { noUsableGloss++; continue; }
    kept.set(w, e.gloss);
    if (e.abbr) abbreviations.add(w);
  }

  // Mixed-case abbreviation forms (months, weekdays, Esq) — see
  // CURATED_ABBREVIATIONS. Added before the supplement merge so a future
  // supplement override can still clear the tag; warn if a curated word is
  // no longer kept (gloss selection could shift in a future data change).
  for (const w of CURATED_ABBREVIATIONS) {
    if (kept.has(w)) abbreviations.add(w);
    else console.warn("  [curated abbr] " + w + " is no longer a kept word — not tagged");
  }

  const curatedCount = kept.size;
  const { recovered, families } = recoverInflections(kept, universe, excMap);

  const preferred = new Set();

  // Merge hand-curated supplements (countries, capitals, holidays, historical
  // figures, celebrities) that WordNet lacks or mis-clues. Definitions are
  // written to be leak-free. override=true replaces a wrong WordNet sense
  // (e.g. EINSTEIN -> "a genius"); otherwise a supplement only fills a gap, so
  // a good WordNet gloss is never downgraded. Every supplement counts as a
  // preferred (common) word.
  let suppAdded = 0, suppOverridden = 0, suppSkipped = 0;
  const suppRejects = [];
  const suppByCat = new Map();
  for (const s of SUPPLEMENTAL_WORDS) {
    if (!/^[a-z]{3,15}$/.test(s.w)) { suppRejects.push(s.w + " (not a single 3-15 letter word)"); continue; }
    if (!isUsableGloss(s.w, s.d, excMap)) { suppRejects.push(s.w + " (definition leaks the answer)"); continue; }
    const exists = kept.has(s.w);
    if (s.override === true) {
      kept.set(s.w, s.d);
      abbreviations.delete(s.w); // the shown clue is now the supplement's, not an acronym sense
      if (exists) suppOverridden++; else suppAdded++; // absent + override == add
    } else if (!exists) {
      kept.set(s.w, s.d);
      suppAdded++;
    } else {
      suppSkipped++; // already has a good WordNet gloss and we don't override
      continue;
    }
    preferred.add(s.w);
    suppByCat.set(s.cat, (suppByCat.get(s.cat) || 0) + 1);
  }

  // Preferred (common) words: supplements, frequency-universe members, or
  // semantic-concordance-tagged words. The fill tries these first.
  //
  // The semantic-concordance tag is a WEAK commonness signal and must not
  // promote a long word. The SC corpus is small and technical, so obscure
  // specialist vocabulary collects stray tags ("rhinotracheitis", a veterinary
  // disease, is tagged twice) — and tag counts do not rank commonness (the
  // common "correspondingly" is tagged once, the obscure "academicianship"
  // also once), so no threshold separates them. Length IS this build's reliable
  // obscurity signal, and long entries are overwhelmingly technical. So a stray
  // tag may only make a SHORT word (< HARDEST_MIN_LEN) common; a long word needs
  // frequency-universe backing to reach Easy. Short obscure words are solvable
  // trivia (they stay at Harder); long ones are the specialist vocabulary the
  // Hardest tier exists to hold back. Without this cap, terms like
  // rhinotracheitis/hemiascomycetes leak into Easy/Harder.
  const universeSet = new Set(universe);
  for (const w of kept.keys()) {
    if (preferred.has(w)) continue;
    if (universeSet.has(w)) { preferred.add(w); continue; }
    if (w.length >= HARDEST_MIN_LEN) continue; // long: frequency universe only
    const glosses = glossesByWord.get(w);
    if (glosses && glosses.some(e => (e.tag || 0) > 0)) preferred.add(w);
  }

  console.log("");
  console.log("Kept:            " + kept.size + " (" + curatedCount + " WordNet words + " + recovered + " inflections)");
  const suppTotal = suppAdded + suppOverridden;
  console.log("Supplements:     " + suppTotal + " added" +
    (suppOverridden ? " (" + suppOverridden + " overriding a WordNet sense)" : "") +
    (suppSkipped ? ", " + suppSkipped + " already present" : "") +
    (suppByCat.size ? " — " + [...suppByCat].map(([c, n]) => c + " " + n).join(", ") : ""));
  for (const r of suppRejects) console.log("  [supplement rejected] " + r);
  console.log("  preferred (common) subset: " + preferred.size);
  console.log("Dropped (no vowel):       " + noVowel);
  console.log("Dropped (no usable gloss): " + noUsableGloss);
  console.log("Clue coverage of kept list: 100% (by construction)");
  console.log("Abbreviations:         " + abbreviations.size + " acronym-sense words tagged");

  const lens = [...kept.values()].map(g => g.length);
  const avg = Math.round(lens.reduce((a, b) => a + b, 0) / (lens.length || 1));
  console.log("Gloss length: avg " + avg + ", max " + Math.max(...lens) +
    " (>" + CLUE_MAX_LEN + ": " + lens.filter(l => l > CLUE_MAX_LEN).length + ", will be truncated)");

  if (!dry) {
    if (kept.size < MIN_KEEP && !force) {
      console.error("Refusing to write: curated list (" + kept.size + ") < " + MIN_KEEP +
        ". Is the WordNet data correct? Re-run with --force to override.");
      process.exit(1);
    }
    const sortedWords = [...kept.keys()].sort();
    // Family map: word -> lemma for non-self morphological relationships
    // (inflections, and gerund-style lemmas like running <- run). The fill
    // refuses to place two words from the same family. Omitted entries mean
    // "family = self".
    const familyEntries = [...families.entries()]
      .map(([w, lemma]) => JSON.stringify(w) + ":" + JSON.stringify(lemma));
    familyEntries.sort();
    const preferredEntries = [...preferred].map(w => JSON.stringify(w) + ":1");
    preferredEntries.sort();
    const dictOut =
      "// Embedded crossword dictionary — every word has a real WordNet definition.\n" +
      "// Generated by build-definitions.js from WordNet 3.0. Every word here has a\n" +
      "// usable definition in chunks/ (inflected forms inherit their lemma's\n" +
      "// definition), so the fill can only place words that get a real clue. Words\n" +
      "// are 3-15 letters, contain a vowel, lowercased, deduped, sorted. The fill\n" +
      "// prefers DICTIONARY_PREFERRED (common) words and falls back to rarer ones\n" +
      "// only when the grid's letter constraints demand it.\n" +
      "const DICTIONARY_WORDS = " + JSON.stringify(sortedWords) + ";\n" +
      "// Family map: word -> lemma for non-self morphological relationships\n" +
      "// (inflections, and gerund-style lemmas like running <- run). The fill\n" +
      "// refuses to place two words from the same family. Omitted = family is self.\n" +
      "const DICTIONARY_FAMILIES = {" + familyEntries.join(",") + "};\n" +
      "// Preferred (common) words the fill tries first: frequency-universe members\n" +
      "// and semantic-concordance-tagged words. Rarer words are fallbacks.\n" +
      "const DICTIONARY_PREFERRED = {" + preferredEntries.join(",") + "};\n";
    // Clue definitions, chunked by first letter. A puzzle uses only ~40–77
    // words, but they can span most of the alphabet — still, loading just the
    // needed letter chunks (cached for the page lifetime) beats parsing one
    // ~5.5 MB map on every page view. Each chunk is a plain script that
    // registers its slice on globalThis.CW_DEF_CHUNKS, so it loads over both
    // HTTP and file:// (script tags, no fetch/CORS involved).
    const chunksDir = path.join(ROOT_DIR, "chunks");
    fs.rmSync(chunksDir, { recursive: true, force: true }); // drop stale letters
    fs.mkdirSync(chunksDir);
    const byLetter = new Map();
    for (const w of sortedWords) {
      const ch = w[0];
      if (!byLetter.has(ch)) byLetter.set(ch, []);
      byLetter.get(ch).push(w);
    }
    let chunkBytes = 0;
    for (const [ch, words] of byLetter) {
      const entries = words.map(w => JSON.stringify(w) + ":" + JSON.stringify(kept.get(w)));
      const out =
        "/* AUTO-GENERATED by build/build-definitions.js from WordNet 3.0 — do not edit.\n" +
        " * Clue definitions (word -> gloss) for dictionary words starting with \"" + ch + "\".\n" +
        " * Loaded on demand by script.js; each chunk registers itself on\n" +
        " * globalThis.CW_DEF_CHUNKS. Every word here has a leak-free gloss by\n" +
        " * construction (isUsableGloss). */\n" +
        "(globalThis.CW_DEF_CHUNKS = globalThis.CW_DEF_CHUNKS || {})[" +
        JSON.stringify(ch) + "] = {" + entries.join(",") + "};\n";
      fs.writeFileSync(path.join(chunksDir, "def-" + ch + ".js"), out);
      chunkBytes += out.length;
    }

    // Byte-range clue store (the HTTP fast path). definitions.bin holds one
    // "word":"gloss" line per entry, in DICTIONARY_WORDS order; the fill's word
    // lookups can therefore map a word to its byte window via the sorted
    // dictionary. definitions-index.bin is a sparse Uint32-LE index:
    // [sampleEvery, offset0, offset1, ...] where offsets[k] is the byte offset
    // of entry k*sampleEvery (~19 KB instead of a ~1.7 MB full offset table).
    // script.js fetches the index, groups a puzzle's words into the small
    // windows between consecutive samples, and pulls just those with HTTP
    // Range requests. The per-letter chunks remain the file:// fallback.
    const SAMPLE_EVERY = 16;
    const entryParts = [];
    const sampleOffsets = [];
    let byteOff = 0;
    for (let i = 0; i < sortedWords.length; i++) {
      if (i % SAMPLE_EVERY === 0) sampleOffsets.push(byteOff);
      const line = JSON.stringify(sortedWords[i]) + ":" + JSON.stringify(kept.get(sortedWords[i])) + "\n";
      entryParts.push(line);
      byteOff += Buffer.byteLength(line); // byte offsets: windows align to line starts
    }
    const binBuf = Buffer.from(entryParts.join(""), "utf8");
    const idxBuf = Buffer.alloc((sampleOffsets.length + 1) * 4);
    idxBuf.writeUInt32LE(SAMPLE_EVERY, 0);
    sampleOffsets.forEach((o, k) => idxBuf.writeUInt32LE(o, (k + 1) * 4));
    fs.writeFileSync(path.join(ROOT_DIR, "definitions.bin"), binBuf);
    fs.writeFileSync(path.join(ROOT_DIR, "definitions-index.bin"), idxBuf);
    const abbrWords = [...abbreviations].sort();
    const abbrOut =
      "// Generated from WordNet 3.0 by build-definitions.js. Lowercased dictionary\n" +
      "// words that are themselves spelled in ALL CAPS in WordNet (acronyms and\n" +
      "// initialisms, e.g. SSA, NASA, FBI) AND whose embedded clue is that acronym\n" +
      "// sense, plus hand-curated mixed-case abbreviation forms WordNet stores\n" +
      "// lowercase-looking (jan, nov, mon, esq — see CURATED_ABBREVIATIONS).\n" +
      "// Used to tag those clues as abbreviations. Related symbols sharing a\n" +
      "// synset (chemical O/H2O, compass E/N, postal AL/TX) and look-alike common\n" +
      "// words (cat, ice, pie) are intentionally excluded.\n" +
      "const DICTIONARY_ABBREVIATIONS = " + JSON.stringify(abbrWords) + ";\n";

    // Difficulty tiers (generator "Difficulty" slider). Three nested pools:
    //   Easy    = DICTIONARY_EASY            (common everyday words)
    //   Harder  = every word EXCEPT DICTIONARY_HARD below (adds countries,
    //             celebrities, capitals, holidays, historical figures and
    //             mid-rarity uncommon words) — the default.
    //   Hardest = the full dictionary (adds scientific/technical terms AND the
    //             long, obscure vocabulary).
    // A word is "scientific" when its chosen gloss carries a science/medicine/
    // formal-science domain tag. Hardest additionally holds back every
    // uncommon word of HARDEST_MIN_LEN+ letters: outside the common set, the
    // only reliable obscurity signal in WordNet data is length — long entries
    // are overwhelmingly technical/specialist vocabulary ("obstipation",
    // "peristyle"), while short uncommon words ("darter", "moldovan") stay at
    // Harder as solvable trivia. A previous tier split held back only the 337
    // domain-tagged scientific terms, making Hardest ≈ Harder (0.44% apart).
    //
    // Measured before settling on this split (13×13 fills, 30s budget): the
    // obscure tail of the dictionary is the fill's scaffolding — long words
    // fill long runs, and SHORT obscure words carry rare-letter coverage
    // (q/x/z/j crossings). Holding back short obscure words tanked fill
    // reliability (0-1 of 8 trials); holding back only the long ones costs a
    // little (≈5 of 8 at 30s; the default 120s budget absorbs it — 3/3
    // measured, 9-33s). Do not "extend" the Hardest hold-back to short words.
    // Only UNCOMMON words are ever held back (common words stay accessible at
    // every level). Proper-noun supplements are kept out of Easy so
    // countries/celebrities first appear at Harder.
    const properSupp = new Set(SUPPLEMENTAL_WORDS.map(s => s.w));
    const easyWords = [];
    const hardWords = [];
    for (const w of kept.keys()) {
      const sci = isScientific(kept.get(w) || "");
      const common = preferred.has(w);
      if (sci && !common) { hardWords.push(w); continue; }  // uncommon scientific -> Hardest
      if (properSupp.has(w)) continue;                       // proper noun -> Harder (not Easy)
      if (common) { easyWords.push(w); continue; }           // common -> Easy
      if (w.length >= HARDEST_MIN_LEN) { hardWords.push(w); continue; } // long + uncommon -> Hardest
    }
    easyWords.sort();
    hardWords.sort();
    const diffOut =
      "// Generated from WordNet 3.0 by build-definitions.js. Difficulty tiers for the\n" +
      "// generator's Difficulty slider (Easy / Harder / Hardest).\n" +
      "// DICTIONARY_EASY: common everyday words (Easy pool).\n" +
      "// DICTIONARY_HARD: held back for Hardest only — uncommon scientific/technical\n" +
      "// terms plus long (>= " + HARDEST_MIN_LEN + " letters), obscure vocabulary.\n" +
      "const DICTIONARY_EASY = " + JSON.stringify(easyWords) + ";\n" +
      "const DICTIONARY_HARD = " + JSON.stringify(hardWords) + ";\n";
    fs.writeFileSync(path.join(ROOT_DIR, "dictionary.js"), dictOut);
    fs.writeFileSync(path.join(ROOT_DIR, "abbreviations.js"), abbrOut);
    fs.writeFileSync(path.join(ROOT_DIR, "difficulty.js"), diffOut);
    console.log("");
    console.log("Wrote dictionary.js (" + (dictOut.length / 1024).toFixed(0) + " KB), chunks/ (" +
      byLetter.size + " letter files, " + (chunkBytes / 1024).toFixed(0) + " KB total), definitions.bin (" +
      (binBuf.length / 1024).toFixed(0) + " KB) + definitions-index.bin (" + idxBuf.length + " B), abbreviations.js (" +
      (abbrOut.length / 1024).toFixed(0) + " KB, " + abbrWords.length + " words) and difficulty.js (" +
      (diffOut.length / 1024).toFixed(0) + " KB, " + easyWords.length + " easy / " + hardWords.length + " hard)");
  } else {
    console.log("");
    console.log("--dry: nothing written.");
  }

  // Sample for eyeballing clue quality.
  const sample = ["house", "matter", "water", "fly", "run", "blue", "city", "apple",
    "ran", "flies", "running", "accounts", "achieved", "children", "women", "made", "saw"]
    .filter(w => kept.has(w));
  if (sample.length) {
    console.log("");
    console.log("Sample clues:");
    for (const w of sample) console.log("  " + w.toUpperCase() + " — " + kept.get(w));
  }
}

main();