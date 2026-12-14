// verify-definitions.js — sanity checks for the embedded dictionary + definitions.
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, ".."); // site files live in the project root

const load = f => new Function(fs.readFileSync(f, "utf8") + "\n;return {D:typeof DICTIONARY_WORDS!=='undefined'?DICTIONARY_WORDS:null};")();
const d = load(path.join(ROOT, "dictionary.js"));
const WORDS = d.D;

// Merge the per-first-letter clue chunks (chunks/def-<letter>.js) into one map.
const DEFS = {};
const chunksDir = path.join(ROOT, "chunks");
for (const f of fs.readdirSync(chunksDir).filter(f => /^def-[a-z]\.js$/.test(f)).sort()) {
  // Each chunk assigns to globalThis.CW_DEF_CHUNKS; pass a fake globalThis so
  // nothing touches the real process global.
  const scope = {};
  new Function("globalThis", fs.readFileSync(path.join(chunksDir, f), "utf8"))(scope);
  // CW_DEF_CHUNKS is { <letter>: {word: gloss} } — flatten every letter's map.
  for (const letterMap of Object.values(scope.CW_DEF_CHUNKS || {})) Object.assign(DEFS, letterMap);
}
console.log("Dictionary words:", WORDS.length);
console.log("Definition entries:", Object.keys(DEFS).length);

// 1. Coverage: every dictionary word has a definition.
const missing = WORDS.filter(w => !DEFS[w]);
console.log("Words missing definitions:", missing.length, missing.slice(0, 5));

// 2. Leak check: no gloss contains its own answer (word, stem, regular
//    derivative, or irregular inflection from WordNet's exception lists).
const exc = new Map();
for (const f of ["noun.exc", "verb.exc", "adj.exc", "adv.exc"]) {
  const p = "/tmp/wn-raw/WordNet-3.0/dict/" + f;
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const m = line.trim().split(/\s+/);
    if (m.length >= 2) {
      const k = m[0].toLowerCase();
      if (!exc.has(k)) exc.set(k, new Set());
      exc.get(k).add(m[1].toLowerCase());
    }
  }
}
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const leaks = [];
for (const [w, g] of Object.entries(DEFS)) {
  const lower = w.toLowerCase();
  const stem = lower.replace(/(s|es|ed|ing)$/, "");
  const yStem = /[^aeiou]y$/.test(lower) ? lower.slice(0, -1) : null;
  let bad = null;
  const forms = [lower];
  if (stem !== lower && stem.length >= 3) forms.push(stem);
  if (forms.some(t => new RegExp("\\b" + escapeRe(t) + "\\b", "i").test(g))) bad = "word/stem";
  if (!bad) {
    for (const tok of g.toLowerCase().split(/[^a-z]+/)) {
      if (!tok) continue;
      if (tok.length > lower.length &&
          (tok.startsWith(lower) || (yStem && tok.startsWith(yStem) && tok.endsWith("ies")))) { bad = "derivative:" + tok; break; }
      const bases = exc.get(tok);
      if (bases && bases.has(lower)) { bad = "irregular:" + tok; break; }
    }
  }
  if (bad) leaks.push(w + " [" + bad + "] -> " + g.slice(0, 70));
}
console.log("Leaking definitions:", leaks.length);
leaks.slice(0, 10).forEach(l => console.log("   " + l));

// 3. Previously-problematic words (from the screenshot-era puzzles).
console.log("\nPreviously-problematic words:");
for (const w of ["linda", "steve", "milano", "sti", "rio", "vhf", "jsp", "nsf", "upc", "sgt",
                 "matters", "motto", "condoms", "phosphorylation", "sed", "fly", "slogan", "manure"]) {
  const inDict = WORDS.includes(w);
  console.log("  " + (inDict ? "kept" : "gone") + "  " + w + (inDict ? " -> " + DEFS[w].slice(0, 72) : ""));
}

// 4. Length distribution (fill needs a spread of lengths).
const byLen = {};
for (const w of WORDS) byLen[w.length] = (byLen[w.length] || 0) + 1;
console.log("\nLength distribution:", Object.entries(byLen).map(([l, n]) => l + ":" + n).join(" "));