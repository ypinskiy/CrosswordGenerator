# Crossword Generator — TODO

- [x] 1. Write PLAN.md (project overview + feature set)
- [x] 2. Write TODO.md (this file)
- [x] 3. Scaffold index.html: settings section at top + generate button + grid/clue areas
- [x] 4. Implement word sourcing: random-word API, themed Datamuse API, offline fallback list
      (verified live: random-word-api, Datamuse, dictionaryapi.dev all reachable)
- [x] 5. Implement crossword placement algorithm (intersection scoring, adjacency rules)
      (added retry passes + word-count cap; Node unit tests pass across 10 seeds,
      all placed words verified in-grid, no illegal adjacency runs)
- [x] 6. Implement cell numbering (row-major) and Across/Down clue derivation
      (clue counts verified equal to placed Across/Down word counts)
- [x] 7. Fetch dictionary definitions for clues with graceful fallback
      (404s on rare words fall back to "N-letter word starting with X" clues)
- [x] 8. Render puzzle grid + clues in the DOM; answers show/hide toggle
      (verified in headless browser: grid, letters, numbers, 14 clues;
      Hide/Show Answers toggle flips letter visibility correctly)
- [x] 9. Printer-friendly button: blank fillable grid, clue lists, optional answer key, @media print CSS
      (verified: print-mode toggles, print view renders with answer key + 14 clues,
      Back to Editor returns correctly)
- [x] 10. Unit-test pure logic (parseWords, buildPuzzle, numberGrid) with Node
- [x] 11. Verify full file loads without JS errors and review error handling
      (only console noise: favicon 404 and expected dictionary 404s, both handled)

## Round 2 (complete)

- [x] 12. Denser grids: centroid-pull compactness scoring, stronger crossing weight
      (25/crossing), 5 retry passes, 3x candidate fetch, best-of-N layout attempts
      (verified: 22% smaller area, density 24%→31%, 100 words in 35ms)
- [x] 13. Default "Show answers" and "Answer key" checkboxes to unchecked (verified in browser)
- [x] 14. Loading spinner + progress bar during generation
      (fixed `[hidden]` vs `display:flex` CSS override; verified visible during,
      hidden after generation)
- [x] 15. Split CSS/JS into style.css and script.js (verified external loading)

## Round 3 (complete)

- [x] 16. Increase multi-crossing weight (25 → 60 pts/crossing)
      (verified: density 30.7% → 32.1%, avg area 374 → 358)
- [x] 17. Remove "— a N-letter word" suffix from fallback clues; keep the
      parenthesized letter count (verified in browser: fallback clues now
      show just the word + "(N)")

## Round 4 (complete)

- [x] 18. Fix clue numbering: Across and Down lists each restarted at 1 because
      they used browser-auto-numbered `<ol>`s. Now both render the shared grid
      numbers explicitly (a cell starting both an Across and Down word gets one
      number with two clues, as in real crosswords).
      (verified in browser + print view: every clue number matches a grid number
      and vice versa)

## Round 5 (complete)

- [x] 19. Console debug API for algorithm tuning (`window.crossword`)
      - `tuning` object: crossingWeight, jitter, compactWeight, retryPasses,
        candidateMultiplier, attempts — buildPuzzle/generateBestPuzzle/fetchWords
        all read from it
      - `rebuild()`: re-runs placement + render from the cached word pool
        (verified: 0 word-API requests during rebuild)
      - per-call `opts` overrides on buildPuzzle; `words`/`puzzle` state getters;
        `help()` prints usage; console banner on load
      - verified in browser: weight changes change the resulting grid; restored
        defaults produce different layouts; help() output correct

## Round 6 (complete)

- [x] 20. Controllable parallel-row touching (solid 2D blocks)
      - New `allowTouching` + `touchBonus` tuning keys (UI checkbox + slider in
        settings; also in crossword.tuning and buildPuzzle opts)
      - evaluate() now counts adjacent parallel cells and only rejects them when
        allowTouching is off; score gains touchBonus per adjacent cell
      - Note: adjacent Across words sharing one crossing Down word remain legal
        in default mode (standard crossword config, verified as such)
      - verified: default = 0 free adjacencies & all runs valid entries;
        touching mode ~14-18 adjacent pairs with valid letters; UI checkbox
        syncs to tuning and produces adjacent rows in browser

## Round 7 (complete) — dense blocks like the reference examples

References analyzed: CrosswordUSA.svg (parsed via parse-svg.js: 15x15, 85.8%
density, 85.6% adjacency) and screenshot.png (Boatload-style, ~74 entries).

- [x] 21. Parsed the SVG reference and built benchmark tooling (bench-tuning.js)
- [x] 22. Found + fixed critical bug: generateBestPuzzle dropped opts, so all
      touch-mode benchmarks silently ran in classic mode
- [x] 23. Touch-anchored placements: in dense mode a word may be placed with no
      crossings as long as it touches existing letters (adjacency-candidate
      enumeration added) — enables brick-like row stacking
- [x] 24. snugWeight scoring (filled orthogonal neighbors) — kills spiky
      dangling branches; interior cells now ~100%
- [x] 25. Best-of-N scorer now weights word count, area, and 1:1 aspect ratio
      (per generator best-practice tips)
- [x] 26. Dense mode is now the default (checkbox checked, touchBonus 60,
      snugWeight 20); classic mode still available by unchecking
- [x] 27. Fixed numberGrid for dense grids: numbering now derives from placed
      word starts, so every word gets a number + clue (was: 16 clues for 30
      words in dense mode)
- [x] 28. Validation: classic mode keeps strict run validity (every maximal run
      is a clued entry) and run-start rules; dense mode letters + clue coverage
      verified across seeds; browser E2E: 14 words / 14 clues / 88.2% density
      on a 12x12 grid (reference: 85.8%)

## Round 8 (complete) — crossword rules compliance

- [x] 29. Rules validator `validatePuzzle()` (pure, testable): min length,
      duplicates, ghost runs (classic), unchecked letters, connectivity via
      word-graph union-find, 180° symmetry, odd-dimension parity
- [x] 30. Auto-validation after every generation: status line reports
      "Rules: ..."; errors logged to console; `crossword.validate()` in debug API
- [x] 31. Build-time enforcement: min entry length clamped to 3; duplicates
      already deduped; connectivity guaranteed by construction (crossing/touch
      anchoring) and verified by validator
- [x] 32. Scoring for soft rules in generateBestPuzzle: unchecked-letter
      penalty (classic mode) + odd-dimension bonus
- [x] 33. Clue no-giveaway filter: definitions containing the answer/stem dropped
- [x] 34. Verified: 0 validator errors across 5 seeds in both modes; synthetic
      2-letter-entry violation caught; browser E2E status line + validate() +
      giveaway audit (only intended self-fallback clues flagged)
- Note: strict 180° symmetry & 0-unchecked (American style) are lattice-generator
  properties — documented as limitations in PLAN.md; validator reports them

## Round 9 (complete) — search budget, intersection scoring, letter weighting

- [x] 35. `timeBudgetMs` candidate-search budget: generateBestPuzzle keeps
      building scored layouts until the budget elapses, then returns the best
      (UI: "Search budget (ms)" input; verified 600ms→616ms, 800ms→814ms)
- [x] 36. Intersection-richness scoring: crossCells (letter in both an Across
      and a Down word) × 100 added to the best-of-N grid score
- [x] 37. Letter weighting: LETTER_FREQ English-frequency table; noisy word
      ordering biases toward common-letter words within length groups (baseline
      avg letter freq 6.5 → 7.1); grid-level `letterWeight` bonus in scoring
- [x] 38. Fixed during testing: per-placement letter score was a constant per
      word (cancelled in argmax) — moved to word ordering + grid scoring;
      deterministic sort had killed attempt diversity — restored with noise
- Note: validator still reports 0 errors in both modes after all changes

## Round 10 (complete) — article review: pruning index, fill scoring, substitution audit

- [x] 39. Letter-index candidate generation (byLetter + coords list): O(word ×
      occurrences) instead of O(placed × len²); 100-word builds ~87ms each
- [x] 40. Fill-ratio scoring term in generateBestPuzzle (cells/area × 400)
- [x] 41. Substitution prototype built, measured (never fired: alternatives are
      always already attempted on the same grid), and removed with rationale
      comment — dead code not kept
- [x] 42. Confirmed article's core placement rules already enforced (checked
      against evaluate(): clearance, perpendicular crossings, letter matching,
      parallel rules) and validator still clean in both modes
- Note: full backtracking (ejecting placed words) and fixed-grid/theme-first
  filling remain documented future work (lattice generator)

## Round 11 (complete) — validity fix: every traversable run is clued

User report: a cell (16 in screenshot.png) had a Down clue but its traversable
Across run had no clue — a ghost run, inherent to dense-block mode.

- [x] 43. Placement-time enforcement: new cells may not have filled
      perpendicular neighbours (no ghost runs); crossings only with cells of
      perpendicular words (no collinear overlap/fusion); head/tail clearance
      and letter matching retained
- [x] 44. Removed dense-block mode entirely (allowTouching, touchBonus,
      snugWeight, adjacency-anchored candidates, UI checkbox/slider): solid
      blocks necessarily contain unclued 2-letter runs → invalid by definition
- [x] 45. validatePuzzle ghost-run check now runs unconditionally (both
      directions, every grid); unchecked-letter penalty always applied
- [x] 46. compactWeight default 0.3 → 2 (swept 0.3-8: +3% density, aspect
      ~1.06); default word count 14 → 30
- [x] 47. Verified: independent audit of 30 generated grids — every maximal
      run of 2+ letters is a placed word AND present in the clue lists
      (30/30 pass, 0 validator errors); browser E2E runClueProblems = []
- Note: density ceiling ~30% is structural for placement-based generation
      (words connect only at crossings). Real 80%-fill crosswords require a
      fixed-grid lattice generator — documented as future work.

All steps complete. Fixed during testing:
- Retry passes in placement raised placement rate from ~75% to ~100% of candidates.
- Word-count cap now stops placement at the requested number (un-attempted words
  no longer reported as "skipped").
- `currentPuzzle.source` was referenced by the print view but never set — fixed.
---

# v2 — Fixed-Grid Lattice Generator — Steps

- [x] 48. Source and embed a large fill dictionary: downloaded Google-10000/20k
      frequency lists, merged with the app's fallback words → dictionary.js
      (19,441 words, lengths 3–15, ~188KB) for "real, fair fill"
- [x] 49. Implement lattice.js designGrid(): random black-square placement with
      180° rotational symmetry, ~18.5% black target (NYT-like), no 2×2 black
      blocks, every run ≥ 3 letters, connectivity flood-fill (no isolated sections)
- [x] 50. Implement lattice.js fillGrid(): backtracking DFS over all slots,
      most-constrained-first, per-attempt node (25k) + time (2.5s) caps
- [x] 51. Implement lattice.js buildPuzzle(): sample many symmetric patterns,
      backtrack-fill each, keep the first complete fill; capped fast attempts +
      broad sampling (diagnosed: one deep search wanders/fails; many cheap
      attempts succeed). Raised fill success 11×11 from 1/8 → 5/5
- [x] 52. Measured fill success across sizes: 15×15 ~100% (within 60s, ~78
      words/~47 black), 11×11 ~100% (<2s), 13×13 ~30-50% (hardest; documented)
- [x] 53. Integrate into the app: index.html settings (grid size 11/13/15, fill
      budget, answer toggles), script.js generate() → Lattice.buildPuzzle,
      numbering, dictionaryapi.dev definitions (concurrency-limited), render,
      validatePuzzle self-check. Legacy placement builder kept console-only
- [x] 54. Run the generator in a Web Worker (worker-lattice.js) so the UI stays
      responsive during multi-second fills; synchronous fallback if workers fail
- [x] 55. Browser E2E verified: 15×15 generated 78 words, 0 asymmetric cells,
      0 validator errors/warnings, 0 unchecked letters; worker kept UI live
- [x] 56. Updated PLAN.md (v2 overview/architecture/results) and TODO.md (this
      section); crossword.help() documents the new lattice API
- [ ] 57. 17×17 / 21×21 grids: needs a 16–21-letter dictionary (rare words) or a
      designGrid constraint that avoids runs longer than the dictionary max
- [ ] 58. Improve 13×13 reliability (weakest size): larger dictionary or
      pattern-level repair heuristics
- [ ] 59. Themed entries: seed the fill with a themed word list (force-place
      themed words, fill remaining slots from the general dictionary)
- [ ] 60. Difficulty scoring: rank candidate fills by solver-estimated difficulty
