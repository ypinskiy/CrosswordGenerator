# Crossword Generator — Project Overview

A client-side web application that generates authentic American-style crossword
puzzles. The builder is a **fixed-grid lattice generator**: it first designs a
complete black/white skeleton (180° rotational symmetry, NYT-like black-square
density), then backtracking-fills every slot from an embedded **76,974-word
dictionary** derived from WordNet 3.0. Every word carries a real, **leak-free**
definition stored alongside the site, so puzzle generation needs **no external
network**: over HTTP the app byte-range-slices just the ~70 exact glosses a
puzzle uses (~100 KB) out of `definitions.bin`; over `file://` it loads the
needed per-letter clue chunks from disk.

> The original greedy word-placement builder (v1) has been removed. The app uses
> the lattice generator exclusively. See **History** at the end; the full
> development log is in `TODO.md`.

## At a glance

| | |
|---|---|
| Dictionary | 76,974 words (3–15 letters) — WordNet 3.0 + curated supplements |
| Clues | 76,974 embedded definitions (WordNet glosses), leak-free by construction |
| Generator | Lattice: symmetric pattern design + backtracking fill |
| Grid sizes | 11×11, 13×13, 15×15 (default) |
| Difficulty | Easy / Harder / Hardest — nested word pools (21,523 / 53,490 / 76,974) |
| Clue tags | Answers flagged `abbr.` (408 acronym-sense words) or `multiple words` |
| Network at generation | Just the clue payload — ~70 exact glosses via HTTP byte-range slices (`definitions.bin`) |
| Dictionary build | `node build/build-definitions.js --wn <WordNet>` (fully offline) |

## Features

- Settings: grid size (11/13/15), build timeout (seconds), difficulty (Easy /
  Harder / Hardest), show-answers and answer-key toggles.
- On-screen solve mode (hide/reveal answers) and an optional print answer key.
- Printer-friendly output: blank fillable grid + clue lists via `@media print`.
- Automatic row-major cell numbering; Across/Down clue lists with definitions.
- Clue annotations: abbreviation/acronym answers and multi-word answers are
  tagged (`abbr.` / `multiple words`) after the clue text.
- Rules self-check (`validatePuzzle`) after every build — errors/warnings go to
  the console; the page status line stays minimal (the detailed "Done" report is
  console-only).
- Determinate progress bar during multi-second fills (driven by the build's
  elapsed-vs-budget); generation runs in a Web Worker (file-based over HTTP,
  Blob-based over `file://`) so the UI never blocks.

## Architecture

### Runtime (loaded by `index.html`, in order)

- **`dictionary.js`** — `DICTIONARY_WORDS` (76,974), `DICTIONARY_FAMILIES`
  (9,541 word→lemma), `DICTIONARY_PREFERRED` (21,581). Generated.
- **`chunks/def-<letter>.js`** — clue definitions (word → gloss; 76,974 entries,
  ~5.4 MB total) split into 26 per-first-letter chunk files. Generated; each
  chunk registers its slice on `globalThis.CW_DEF_CHUNKS`. The **`file://`
  fallback**: `script.js` injects only the chunks for letters the puzzle
  contains, cached for the page lifetime.
- **`definitions.bin` + `definitions-index.bin`** — the same clues as one
  `"word":"gloss"` line per entry (dictionary order) plus a sparse Uint32
  offset index (every 16th entry; ~19 KB). The **HTTP fast path**:
  `fetchGlossesByRange()` binary-searches each placed word in the sorted
  dictionary already in memory, groups words into ~1 KB windows between
  consecutive samples, and pulls them with `Range` requests — a whole puzzle's
  clues in one batch of small reads (~100 KB), cached for the session. Servers
  that ignore `Range` (200 responses) get the whole body parsed once, which
  caches everything.
- **`abbreviations.js`** — `DICTIONARY_ABBREVIATIONS` (408 words: the 394 whose
  WordNet gloss is an ALL-CAPS acronym sense, plus 14 hand-curated mixed-case
  abbreviations WordNet stores lowercase-looking — `jan`, `nov`, `mon`, `esq`,
  see `CURATED_ABBREVIATIONS`). Drives the `abbr.` clue tag. Generated.
- **`difficulty.js`** — `DICTIONARY_EASY` (21,523 common words) and
  `DICTIONARY_HARD` (23,484 words held back for Hardest: obscure
  scientific/technical terms plus every uncommon word of ≥ 10 letters). Drives
  the Difficulty slider's word pools via `Lattice.poolForLevel`. Generated.
- **`lattice.js`** — the generator (`window.Lattice`): `designGrid`, `fillGrid`,
  `buildPuzzle`, `toPuzzle`, `patternValid`, `extractSlots`, `poolForLevel`.
- **`worker-lattice.js`** — runs `buildPuzzle` off the main thread (HTTP) so the
  UI stays responsive. It `importScripts` the dictionary + difficulty data and
  receives only `{size, budgetMs, level}` — the word pool is computed worker-side
  (`Lattice.poolForLevel`), so no word arrays cross `postMessage`.
- **`worker-bundle.js`** — `window.CW_BLOB_WORKER_SRC`: a self-contained worker
  (message bootstrap + `dictionary.js` + `difficulty.js` + `lattice.js`
  inlined) used as a Blob-worker fallback when a file-based worker cannot run —
  most importantly over `file://`, where browsers block
  `new Worker("worker-lattice.js")` (null origin) and `importScripts()`. The
  data is baked in for the same reason (no `postMessage` payloads), which also
  makes `script.js` **lazy-load** this ~2.3 MB file only when the Blob path is
  taken. Generated by `build-worker-bundle.js`; a synchronous build remains
  only as a last resort.
- **`script.js`** — app logic: settings (grid size, build timeout, difficulty) →
  `generate()` → worker (the difficulty pool is computed worker-side from the
  level) → determinate progress bar → numbering → clues → clue tags → render →
  `validatePuzzle()`. Logs lattice build progress to the console and resolves
  clues via `fetchGlossesByRange()` (HTTP) / `loadDefinitionChunks()`
  (`file://`), with `dictionaryapi.dev` as the last resort.
- **`index.html` / `style.css`** — UI and print styles.

### Offline build pipeline (Node)

All build tooling and its input data live in the **`build/`** folder — the project
root holds only the files the site loads. Run these from the project root.

- **`build-definitions.js`** — the dictionary builder. Loads WordNet 3.0 (raw
  distribution `dict/` or WNcsv CSVs; `--wn <dir|zip|tar.gz>`, archives are
  extracted automatically), curates it, merges supplements, and writes
  `dictionary.js`, `chunks/def-<letter>.js`, `definitions.bin` +
  `definitions-index.bin`, `abbreviations.js`, and `difficulty.js`.
  Flags: `--dry` (stats only), `--force`.
- **`build-worker-bundle.js`** — regenerates `worker-bundle.js` (the Blob-worker
  fallback source) from `lattice.js` + `dictionary.js` + `difficulty.js`. Re-run
  after editing any of them: `node build/build-worker-bundle.js` (or
  `npm run bundle`). A unit test fails if the bundle is stale.
- **`supplemental-words.js`** — 58 hand-written entries for categories WordNet
  lacks or mis-clues (countries, capitals, holidays, historical figures,
  celebrities). See *Dictionary & clues* below.
- **`verify-definitions.js`** — QA: confirms every dictionary word has a
  definition, that no gloss leaks its own answer, and that the byte-range
  index/sample offsets and range slicing agree with the dictionary.
- **`dictionary-frequency.js`** — a 32,310-word frequency universe: the
  google-10000 baseline merged with two open-licensed frequency sources
  (`words/subtlex-word-frequencies`, ISC; `hermitdave/FrequencyWords` en_50k,
  CC-BY-SA-4.0). Defines the `DICTIONARY_PREFERRED` "common words" subset; it
  is not loaded by the page.
- **`fetch-frequency.js`** — regenerates `dictionary-frequency.js` by merging
  the google-10000 baseline with subtlex + hermitdave. New words are kept to
  3–15 letters and validated against the WordNet vocabulary; per-source count
  thresholds keep rare words out. Flags `--dry-run` / `--refresh`; thresholds
  via `SUBTLEX_MIN` / `HERM_MIN` env vars; downloads cache in `frequency-cache/`.
- **`wn-test/`** — WordNet CSV fallback data (noun/verb/adj/adv.csv) for builds
  without the raw distribution.
- **Legacy/tools**: `fetch-definitions.js` + `definitions-cache.json` (an older
  dictionaryapi.dev fetch job, superseded by the WordNet build); `parse-svg.js`
  (reference-SVG analysis). (`bench-tuning.js`, the v1 tuning benchmark, was
  removed along with the v1 builder.)

## Dictionary & clues

**Curation (`build-definitions.js`).** Keep every WordNet word that is
(a) 3–15 alphabetic characters, (b) contains a vowel (drops initialisms like
"ngb"), and (c) has a usable, leak-free gloss → 73,138 curated words. Recover
inflected forms (+3,780, recorded in the family map), then merge supplements
(+56 gap-filled). Total: **76,974 words** (73,138 + 3,780 + 56).

**Leak-free by construction.** `isUsableGloss` rejects any gloss containing the
answer — the whole word, its stem, regular derivatives (runs / jumping / flies),
or irregular inflections (ran / mice, via WordNet's exception lists). A clue can
never give away its solution. `verify-definitions.js` re-checks this on every
build (currently **0 missing definitions, 0 leaking clues**).

**Preferred bias.** The fill tries `DICTIONARY_PREFERRED` words first (21,581:
frequency-universe members, semantic-concordance-tagged *short* words, and all
supplements) and falls back to the full dictionary only when letter constraints
demand it. This keeps answers recognizable (~60% of placed words are preferred).
The semantic-concordance tag is a weak commonness signal — the SC corpus is small
and technical, so specialist terms collect stray tags (`rhinotracheitis`, a
veterinary disease, is tagged twice) and tag counts do not rank commonness (the
common `correspondingly` is tagged once, the obscure `academicianship` also once)
— so it promotes only words under 10 letters; a long word needs
frequency-universe backing to count as common. This keeps obscure long technical
vocabulary out of the Easy/Harder pools.

**Family map.** `DICTIONARY_FAMILIES` (word→lemma, 9,541 entries) lets the fill
avoid morphological duplicates — it will never place both RUN and RAN, for
example.

**Difficulty tiers (`difficulty.js`).** The Difficulty slider picks a nested word
pool: **Easy** uses `DICTIONARY_EASY` (21,523 common everyday words); **Harder**
uses the full dictionary minus `DICTIONARY_HARD` (53,490 — everything except the
Hardest hold-backs); **Hardest** uses all 76,974. `DICTIONARY_HARD` (23,484)
holds back, for Hardest only: uncommon scientific/technical terms (WordNet
domain-tagged glosses) **plus** every uncommon word of ≥ 10 letters — outside
the common set, length is the only reliable obscurity signal in WordNet data,
and long entries are overwhelmingly specialist vocabulary (`keratoscopy`,
`scatophagy`, `themistocles`), while short uncommon words (`darter`,
`moldovan`) stay at Harder as solvable trivia. (An earlier split held back only
the 337 domain-tagged terms, putting the top two tiers 0.44% apart.) The pools
are nested (Easy ⊂ Harder ⊂ Hardest), so raising the difficulty only ever widens
the vocabulary.

**Why only *long* words are held back.** The obscure tail doubles as the fill's
scaffolding: long words fill long runs, and short obscure words carry rare-letter
coverage (q/x/z/j crossings). Measured on 13×13 fills at a 30s budget, holding
back short obscure words collapsed reliability (0–1 of 8 trials); holding back
only the long ones costs a little (≈5 of 8), which the default 120s budget
absorbs (3/3 measured, 9–33s). See the tier comment in `build-definitions.js`.

**Clue tags (`abbreviations.js`).** 408 dictionary words are tagged `abbr.`
after the clue: 394 are ALL-CAPS acronyms/initialisms (e.g. `abc`, `abs`,
`adhd`) whose WordNet gloss verifies the acronym sense, plus 14 hand-curated
mixed-case abbreviations WordNet stores lowercase-looking — the month and
weekday clippings (`jan`, `feb`, `apr`, `aug`, `sep`, `sept`, `oct`, `nov`,
`dec`, `mon`, `tues`, `fri`, `sat`) and `esq`. (Reported bug: the clue "the
month following October and preceding December" with answer NOV carried no tag,
because WordNet spells the form "Nov", not "NOV", so the all-caps detector
missed it.) Tags apply only when the shown clue is the abbreviation sense, so
look-alikes and gloss collisions stay untagged — `cat`/`ice`, and `mar`
("make imperfect"), `wed` ("take in marriage"), `sun` ("the star") keep their
everyday senses. Answers containing a space are tagged `multiple words`.

**Supplements (`supplemental-words.js`).** WordNet's proper-noun glosses often
self-reference and are dropped by the leak check ("…split into East *Germany* and
West Germany…"), and WordNet 3.0 predates many modern celebrities. The
supplement hand-writes leak-free definitions for five categories: **countries
(20), capitals (8), holidays (11), historical figures (4), celebrities (15)**.
Entries gap-fill (added only when the word is missing) so a good WordNet gloss is
never downgraded — except two deliberate overrides where WordNet picked the wrong
sense of a famous person (EINSTEIN → theoretical physicist, not "a genius";
MADONNA → queen of pop, not "the mother of Jesus"). Extend by appending entries
and re-running the build; the build reports any definition that accidentally
leaks.

## The generator (lattice)

- **`designGrid(size, rng, opts)`** — a random 180°-rotationally-symmetric
  black-square pattern (~18.5% black, NYT-like) that enforces: every white run
  ≥ 3 letters, no 2×2 black clumps, all white cells connected (flood-fill), and
  a white center cell.
- **`fillGrid(grid, size, words, rng, opts)`** — depth-first backtracking over
  all slots: fail-first slot ordering (fewest candidates first), incremental
  candidate filtering on placement, an undo log, no duplicate words, no
  same-family words, preferred-first candidate ordering, and per-attempt node +
  time caps.
- **`buildPuzzle(size, opts)`** — the full pipeline: sample many symmetric
  patterns, backtrack-fill each (a few shuffles per pattern), and keep the first
  that fills completely. Broad pattern sampling with capped per-attempt work is
  what makes it reliable: an infeasible pattern fails fast, so the budget goes to
  *new* patterns instead of wandering.

## How it works (generate flow)

1. The user picks a grid size, difficulty, and build timeout, then clicks
   **Generate**.
2. `buildLatticeAsync` runs `Lattice.buildPuzzle(size, { timeBudgetMs,
   preferred, families, dictionary })` off the main thread, sending only
   `{size, budgetMs, level}` — each worker computes its own difficulty pool via
   `Lattice.poolForLevel`. Three strategies in order: the file-based
   `worker-lattice.js` (HTTP), a self-contained Blob worker from
   `worker-bundle.js` (works over `file://`; the bundle is lazy-loaded), and a
   synchronous build only as a last resort.
3. `buildPuzzle` returns a fully filled puzzle (or `null` if the budget ran out —
   the UI then suggests a larger build timeout or a smaller grid).
4. Clues come from the embedded glosses: over HTTP, `fetchGlossesByRange()`
   slices just the ~70 needed entries out of `definitions.bin` with `Range`
   requests (~100 KB in one batch); over `file://` (or on failure) the needed
   per-letter chunks under `chunks/` load instead. The `dictionaryapi.dev`
   path remains only as a per-word last resort.
5. `numberGrid` assigns row-major numbers; the grid and Across/Down clue lists
   render; `validatePuzzle()` self-checks the result.

## Results (measured at a 30 s build budget, full/Hardest pool)

| Grid | Fill success | Words | Black squares | Notes |
|------|--------------|-------|---------------|-------|
| 11×11 | ~100% (<2s) | ~39 | ~22 | quick puzzles |
| 13×13 | variable — hardest | ~56 | ~30 | run-to-run variance; use a larger budget |
| 15×15 | ~90% (~12–20s) | ~73 | ~42 | standard daily size |

The thinner Harder pool (53,490 words) makes 13×13 fills a little slower —
≈5 of 8 succeed within 30 s — but the default 120 s UI budget absorbs it
(3/3 measured, 9–33 s). See *Why only long words are held back* above.

Every generated puzzle passes `validatePuzzle()` with **0 errors / 0 warnings**:
perfect 180° symmetry, all letters checked (every white cell belongs to both an
across and a down word), no duplicate or same-family words, no ghost runs, fully
connected, minimum entry length 3.

## Settings

- **Grid size**: 11×11 / 13×13 / 15×15 (default 15). Capped at 15 because the
  dictionary tops out at 15-letter words — a larger grid would contain runs
  longer than any entry.
- **Build Timeout** (seconds, default 120, range 5–600): maximum time for pattern
  sampling + backtracking fill. Easy sizes return in ~1–2s; hard 13×13/15×15
  runs may use the full budget.
- **Difficulty** (Easy / Harder / Hardest, default Harder): selects the word
  pool — Easy is common everyday words only, Harder adds uncommon words,
  celebrities, places, and holidays, Hardest adds scientific/technical terms.

## Future work

- **13×13 reliability**: the weakest size (high run-to-run variance even with
  76,974 words). Pattern-level repair heuristics or size-specific tuning would
  help.
- **`file://` clue payload**: the HTTP path fetches only the exact ~70 glosses
  a puzzle uses (~100 KB). Over `file://` the per-letter chunks still apply, so
  the first puzzle there loads most of the ~5.4 MB. A future option: serve
  puzzles from a tiny localhost server, or accept the chunk cost offline.
- **17×17 / 21×21 grids**: require 16–21-letter entries (rare), or a
  `designGrid` constraint that avoids runs longer than the dictionary maximum.
- **Themed entries**: seed the fill with a themed word list (force-place themed
  words, fill the rest from the general dictionary).
- **Solver-estimated difficulty**: rank candidate fills by how hard they are to
  solve — distinct from the vocabulary-difficulty slider, which only changes the
  word pool.
- **More curated categories**: extend `supplemental-words.js` (more celebrities,
  holidays, place names) as needs arise.

---

# History — v1 greedy word-placement builder

> Retained for context. The v1 builder and its supporting code
> (`FALLBACK_WORDS`, `TUNING`, `LETTER_FREQ`, `buildPuzzle`,
> `generateBestPuzzle`, `fetchWords` — ~350 lines) were **removed** from
> `script.js`; `window.crossword` now exposes only the lattice generator and
> its debug utilities (`crossword.rebuild()`, `crossword.help()`,
> `crossword.validate()`, …). `fetchDefinition`/`mapLimit` survive, repurposed
> as the last-resort `dictionaryapi.dev` clue path for words missing from the
> embedded clue data.

The first generator connected words only at letter crossings: it fetched a word
pool from free APIs (Datamuse for themes, random-word-api otherwise), sorted
words longest-first, and placed each at the best-scoring intersection with
already-placed words (interlock rules: letter matches required, no illegal
adjacencies, no touching parallel runs). Layouts were scored best-of-N on word
count, compactness, and crossing richness. Later refinements added a letter-index
candidate structure (`byLetter`), English letter-frequency weighting, and a
fill-ratio scoring term.

**Why it was replaced.** Greedy placement can never produce a true crossword:
measured ~30% grid density, ~80% unchecked letters, and no guarantee of 180°
symmetry — words only connect at crossings, and the skeleton is never designed up
front. (A "dense blocks" mode that allowed adjacent parallel words was built,
then removed: it made unclued ghost runs unavoidable, and validity took
precedence.) The lattice generator fixes all of these by construction — design
the skeleton first, then fill.

**What remains.** The v1 builder, its live-tuning object, and the API
word-sourcing helper (`fetchWords`) were deleted once the UI moved to the
lattice generator exclusively. `fetchDefinition`/`mapLimit` remain, now serving
only the clue ladder's last resort (`dictionaryapi.dev`, for words missing from
the embedded data). The console debug API (`window.crossword`) wraps the
lattice generator instead.