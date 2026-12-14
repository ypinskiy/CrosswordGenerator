# Crossword Generator

A fully client-side American-style crossword generator. It designs a symmetric
black/white skeleton, then backtracking-fills every slot from an embedded,
**offline 76,974-word dictionary** (WordNet 3.0 + curated supplements). Every
answer carries a real, **leak-free** definition stored alongside the site, so
generating a puzzle needs **no external network**: over HTTP the app slices just
the ~70 exact glosses a puzzle uses (~100 KB) out of `definitions.bin` with
byte-range requests; over `file://` it loads the needed per-letter clue chunks
from disk.

The deep design write-up (generator internals, curation rules, difficulty
tiers, history) lives in [`build/PLAN.md`](build/PLAN.md). This README covers
the practical bits: running the site, rebuilding the data, and running tests.

## Quick start

The site is plain static files — no server or install required.

- **Simplest:** open `index.html` in a browser. Over `file://` the app falls back
  to a self-contained Blob worker, so it works with no server.
- **Recommended (dev):** serve the folder over HTTP so the file-based worker and
  `importScripts()` behave like production:

  ```sh
  npx serve .            # or: python3 -m http.server
  ```

Then pick a grid size (11/13/15), difficulty, and build timeout, and click
**Generate**.

## Project layout

The project root holds only what the site loads; all tooling lives in `build/`.

```
index.html  style.css  script.js  lattice.js  worker-lattice.js   # site source
dictionary.js  abbreviations.js  difficulty.js                    # generated data
chunks/def-<letter>.js   definitions.bin   definitions-index.bin  # generated clues
worker-bundle.js                                                  # generated worker
build/          offline build tooling + WordNet inputs (data gitignored)
test/           node:test unit suite
package.json    npm scripts
```

| File | Role |
|---|---|
| `script.js` | App logic: settings → word pool → worker → numbering → clues → render → self-check |
| `lattice.js` | The generator (`window.Lattice`): pattern design + backtracking fill |
| `worker-lattice.js` | Runs the fill off the main thread (HTTP) |
| `worker-bundle.js` | Blob-worker fallback for `file://` — dictionary + difficulty + generator inlined, lazy-loaded (generated) |
| `dictionary.js` | `DICTIONARY_WORDS`, families, preferred subset (generated) |
| `chunks/def-<letter>.js` | Word → gloss clues by first letter — the `file://` fallback, loaded on demand (generated) |
| `definitions.bin` + `definitions-index.bin` | The same clues as offset-indexed lines; over HTTP a puzzle fetches just its ~70 exact glosses with `Range` requests (~100 KB, generated) |
| `abbreviations.js` | Words tagged `abbr.` (generated) |
| `difficulty.js` | Easy/Harder/Hardest word pools (generated) |

The four `dictionary*/definitions/abbreviations/difficulty` files and
`worker-bundle.js` are **generated** — edit the `build/` scripts, not these.

## Development

Requires [Node.js](https://nodejs.org) 18+. There are **no dependencies** — the
test runner is Node's built-in `node:test`.

```sh
npm test        # run the unit suite (generator + pure logic)
npm run verify  # QA: every word has a definition, none leaks its answer
npm run bundle  # regenerate worker-bundle.js from lattice/dictionary/difficulty
npm run build   # rebuild the dictionary (needs WordNet data, see below)
```

### Rebuilding the dictionary

`npm run build` wraps `build/build-definitions.js`, which needs a WordNet 3.0
source. Point it at a distribution or an archive:

```sh
# from a WordNet 3.0 directory (raw dict/ or the CSVs)
npm run build -- --wn build/WordNet-3.0

# or from the tarball (extracted automatically)
npm run build -- --wn path/to/WordNet-3.0.tar.gz
```

Other flags: `--dry` (stats only, writes nothing), `--force`. You can also set
`WN_CSV_DIR` instead of passing `--wn`. Download WordNet 3.0 from
<https://wordnetcode.princeton.edu/3.0/WordNet-3.0.tar.gz>.

The build writes `dictionary.js`, `chunks/`, `definitions.bin` + `definitions-index.bin`, `abbreviations.js`, and
`difficulty.js` to the project root. Re-run `npm run verify` afterwards.

### After editing `lattice.js`

`worker-bundle.js` inlines `lattice.js`, `dictionary.js`, and `difficulty.js`,
so regenerate it whenever any of those change: `npm run bundle`.

## Testing

`npm test` runs the suite in `test/`. It loads the site's browser JavaScript into
an isolated VM with DOM stubs (`test/helpers.js`), so the pure logic — the lattice
generator and `script.js`'s DOM-free helpers — is unit-testable in Node without a
browser. Coverage includes the worker message contract (workers receive only
`{size, budgetMs, level}` and compute their own difficulty pool), the byte-range
clue fetcher against the real `definitions.bin`/`definitions-index.bin` (with a
mocked `fetch`), a staleness guard for the generated `worker-bundle.js`, and a
WCAG contrast check on `style.css`. The clue chunks under `chunks/` are
deliberately not loaded (only the generate path uses them).

To run a single file: `node --test test/lattice.test.js`.