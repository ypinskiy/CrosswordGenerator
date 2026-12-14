/* lattice.js — fixed-grid crossword generator (v2).
 *
 * Pipeline:
 *   1. designGrid()  — random 180°-rotationally-symmetric black-square pattern
 *                      built by inserting mirrored pairs into an all-white grid,
 *                      keeping only patterns that satisfy American-style
 *                      constraints: every white run >= 3 letters, no 2x2 black
 *                      clumps, all white cells connected, white center cell.
 *   2. fillGrid()    — backtracking fill of every slot from the embedded
 *                      dictionary: fail-first slot ordering (fewest candidates),
 *                      incremental candidate filtering on placement, undo log,
 *                      no duplicate words, time/node budgets.
 *   3. buildPuzzle() — design + fill (retrying fresh patterns within a total
 *                      budget) and convert to the app's puzzle shape so the
 *                      existing numbering/validator/renderer work unchanged.
 *
 * Dictionary: DICTIONARY_WORDS (dictionary.js).
 */
(function (global) {
  "use strict";

  /* ---------------------------- grid design ---------------------------- */

  function patternValid(grid, size) {
    const at = (x, y) => grid[y * size + x];

    // No 2x2 black clumps.
    for (let y = 0; y < size - 1; y++)
      for (let x = 0; x < size - 1; x++)
        if (!at(x, y) && !at(x + 1, y) && !at(x, y + 1) && !at(x + 1, y + 1)) return false;

    // Every white run must be at least 3 letters (no 1- or 2-letter entries).
    const runsOk = (horizontal) => {
      for (let a = 0; a < size; a++) {
        let run = 0;
        for (let b = 0; b <= size; b++) {
          const on = b < size && (horizontal ? at(b, a) : at(a, b));
          if (on) run++;
          else { if (run > 0 && run < 3) return false; run = 0; }
        }
      }
      return true;
    };
    if (!runsOk(true) || !runsOk(false)) return false;

    // All white cells must be connected (4-neighborhood).
    let start = -1, white = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i]) { white++; if (start < 0) start = i; }
    const seen = new Uint8Array(grid.length);
    const stack = [start];
    seen[start] = 1;
    let vis = 1;
    while (stack.length) {
      const c = stack.pop();
      const cx = c % size, cy = (c / size) | 0;
      for (let k = 0; k < 4; k++) {
        const nx = cx + (k === 0 ? 1 : k === 1 ? -1 : 0);
        const ny = cy + (k === 2 ? 1 : k === 3 ? -1 : 0);
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const ni = ny * size + nx;
        if (grid[ni] && !seen[ni]) { seen[ni] = 1; vis++; stack.push(ni); }
      }
    }
    return vis === white;
  }

  // Random symmetric pattern. Mirrored pairs are inserted in random order while
  // constraints hold; up to `retries` full designs are attempted and the one
  // closest to the target black count is kept.
  function designGrid(size, rng, opts) {
    rng = rng || Math.random;
    opts = opts || {};
    const retries = opts.designRetries || 12;
    const targetBlack = opts.blackTarget != null
      ? opts.blackTarget
      : Math.round(size * size * 0.185); // ~42 for 15x15, ~31 for 13x13

    // Mirror-pair representatives (each pair listed once; center excluded).
    const pairs = [];
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const mx = size - 1 - x, my = size - 1 - y;
        if (y < my || (y === my && x < mx)) pairs.push([x, y, mx, my]);
      }

    let best = null, bestDiff = Infinity;
    for (let attempt = 0; attempt < retries; attempt++) {
      const grid = new Array(size * size).fill(true);
      // Fisher-Yates on a copy of the pair list.
      const order = pairs.slice();
      for (let i = order.length - 1; i > 0; i--) {
        const j = (rng() * (i + 1)) | 0;
        const t = order[i]; order[i] = order[j]; order[j] = t;
      }
      let black = 0;
      for (const [x, y, mx, my] of order) {
        if (black + 2 > targetBlack) break;
        grid[y * size + x] = false;
        grid[my * size + mx] = false;
        if (!patternValid(grid, size)) {
          grid[y * size + x] = true;
          grid[my * size + mx] = true;
        } else black += 2;
      }
      const diff = Math.abs(black - targetBlack);
      if (!best || diff < bestDiff) { best = grid; bestDiff = diff; }
      if (diff === 0) break;
    }
    return best;
  }

  /* ---------------------------- slot extraction ---------------------------- */

  function extractSlots(grid, size) {
    const slots = [];
    const addRun = (dir, x, y, len) => {
      const cells = [];
      for (let i = 0; i < len; i++)
        cells.push(dir === "A" ? y * size + x + i : (y + i) * size + x);
      slots.push({ dir, x, y, len, cells });
    };
    for (let y = 0; y < size; y++) {
      let x = 0;
      while (x < size) {
        if (grid[y * size + x]) {
          let len = 0;
          while (x + len < size && grid[y * size + x + len]) len++;
          if (len >= 3) addRun("A", x, y, len);
          x += len;
        } else x++;
      }
    }
    for (let x = 0; x < size; x++) {
      let y = 0;
      while (y < size) {
        if (grid[y * size + x]) {
          let len = 0;
          while (y + len < size && grid[(y + len) * size + x]) len++;
          if (len >= 3) addRun("D", x, y, len);
          y += len;
        } else y++;
      }
    }
    return slots;
  }

  /* ---------------------------- backtracking fill ---------------------------- */

  function fillGrid(grid, size, words, rng, opts) {
    rng = rng || Math.random;
    opts = opts || {};
    const timeBudget = opts.timeBudgetMs != null ? opts.timeBudgetMs : 15000;
    const nodeBudget = opts.nodeBudget != null ? opts.nodeBudget : 400000;
    // opts.families: word -> lemma for non-self morphological relationships
    // (inflections recovered from the frequency universe). Two words sharing a
    // family are treated as duplicates so a puzzle never contains e.g. RUN and
    // RAN. Omitted entries mean "family = self".
    const families = opts.families || null;
    const famOf = w => (families && families[w]) || w;
    const t0 = Date.now();

    const slots = extractSlots(grid, size);
    // cell -> [[slotIdx, positionWithinSlot], ...]
    const cellSlots = new Map();
    slots.forEach((s, si) => {
      s.cells.forEach((c, pos) => {
        if (!cellSlots.has(c)) cellSlots.set(c, []);
        cellSlots.get(c).push([si, pos]);
      });
    });

    // Dictionary grouped by length; shuffled once per fill for diversity.
    const byLen = new Map();
    for (const w of words) {
      if (w.length > size) continue;
      if (!byLen.has(w.length)) byLen.set(w.length, []);
      byLen.get(w.length).push(w);
    }
    // opts.preferred: object of common words the fill should try first. After
    // shuffling for diversity, a stable partition puts the preferred tier ahead
    // of rarer fallbacks (random order is preserved within each tier).
    const preferred = opts.preferred || null;
    for (const list of byLen.values()) {
      for (let i = list.length - 1; i > 0; i--) {
        const j = (rng() * (i + 1)) | 0;
        const t = list[i]; list[i] = list[j]; list[j] = t;
      }
      if (preferred) list.sort((a, b) => (preferred[b] ? 1 : 0) - (preferred[a] ? 1 : 0));
    }

    const letters = new Array(size * size).fill(null);
    const filled = new Array(slots.length).fill(false);
    const slotWordsArr = new Array(slots.length).fill(null);
    const used = new Set(); // no duplicate words
    const usedFamilies = new Set(); // no two words from one family (no RUN + RAN)
    const candidates = slots.map(s => (byLen.get(s.len) || []).slice());

    let nodes = 0;
    let aborted = false;
    let filledCount = 0;
    let maxFilled = 0;

    function place(si, word) {
      const s = slots[si];
      const undoLetters = [];
      for (let i = 0; i < s.len; i++) {
        const c = s.cells[i];
        if (letters[c] !== null) undoLetters.push([c, letters[c]]);
        letters[c] = word[i];
      }
      const undoCands = [];
      for (let i = 0; i < s.len; i++) {
        const others = cellSlots.get(s.cells[i]);
        for (const [osi, pos] of others) {
          if (osi === si || filled[osi]) continue;
          const old = candidates[osi];
          const next = [];
          for (let k = 0; k < old.length; k++) if (old[k][pos] === word[i]) next.push(old[k]);
          if (next.length !== old.length) {
            undoCands.push([osi, old]);
            candidates[osi] = next;
          }
        }
      }
      filled[si] = true;
      slotWordsArr[si] = word;
      used.add(word);
      usedFamilies.add(famOf(word));
      filledCount++;
      if (filledCount > maxFilled) maxFilled = filledCount;
      return { si, undoLetters, undoCands, word };
    }

    function undo(st) {
      filled[st.si] = false;
      slotWordsArr[st.si] = null;
      filledCount--;
      used.delete(st.word);
      usedFamilies.delete(famOf(st.word));
      for (let i = 0; i < st.undoLetters.length; i++) letters[st.undoLetters[i][0]] = st.undoLetters[i][1];
      for (let i = 0; i < st.undoCands.length; i++) candidates[st.undoCands[i][0]] = st.undoCands[i][1];
    }

    function search() {
      if (aborted) return false;
      nodes++;
      if (nodes > nodeBudget || ((nodes & 31) === 0 && Date.now() - t0 > timeBudget)) {
        aborted = true;
        return false;
      }
      // Fail-first: pick the unfilled slot with the fewest candidates.
      let bestSi = -1, bestN = Infinity, bestLen = -1;
      for (let si = 0; si < slots.length; si++) {
        if (filled[si]) continue;
        const n = candidates[si].length;
        if (n === 0) return false; // dead end
        if (n < bestN || (n === bestN && slots[si].len > bestLen)) {
          bestN = n; bestSi = si; bestLen = slots[si].len;
        }
      }
      if (bestSi === -1) return true; // every slot filled — success

      const cands = candidates[bestSi];
      for (let i = 0; i < cands.length; i++) {
        const w = cands[i];
        if (used.has(w) || usedFamilies.has(famOf(w))) continue;
        const st = place(bestSi, w);
        if (search()) return true;
        undo(st);
        if (aborted) return false;
      }
      return false;
    }

    const ok = search();
    return {
      filled: ok && !aborted,
      aborted,
      nodes,
      ms: Date.now() - t0,
      letters: ok && !aborted ? letters.slice() : null,
      slots,
      slotWords: ok && !aborted ? slotWordsArr.slice() : null,
      maxFilled,
    };
  }

  /* ---------------------------- app-shape conversion ---------------------------- */

  // Convert a filled result into the puzzle shape used by the app:
  // {cells: Map "x,y" -> {letter, across:[], down:[]}, placed, width, height, skipped}
  function toPuzzle(result, size) {
    const { letters, slots, slotWords } = result;
    const cells = new Map();
    const placed = [];
    slots.forEach((s, si) => {
      placed.push({ text: slotWords[si], x: s.x, y: s.y, dir: s.dir });
      for (let i = 0; i < s.len; i++) {
        const c = s.cells[i];
        const x = c % size, y = (c / size) | 0;
        const k = x + "," + y;
        let cell = cells.get(k);
        if (!cell) { cell = { letter: letters[c], across: [], down: [] }; cells.set(k, cell); }
        cell[s.dir === "A" ? "across" : "down"].push(placed.length - 1);
      }
    });
    return { cells, placed, skipped: [], width: size, height: size };
  }

  // Full pipeline: sample many symmetric patterns, each filled with a cheap
  // capped backtracking attempt (fresh dictionary shuffle per attempt), and
  // keep the first fully-filled grid. This is the "generate many candidates,
  // keep the best" strategy: a single deep search either wanders or proves an
  // infeasible pattern slowly, but many cheap samples find fillable patterns
  // fast. Restarts cannot change feasibility (the candidate sets are fixed by
  // the dictionary + pattern), so diversity comes from new patterns/shuffles.
  function buildPuzzle(size, opts) {
    opts = opts || {};
    const rng = opts.rng || Math.random;
    const dict = opts.dictionary || (typeof DICTIONARY_WORDS !== "undefined" ? DICTIONARY_WORDS : null);
    if (!dict || !dict.length) throw new Error("No dictionary available for lattice generation.");
    const totalBudget = opts.timeBudgetMs != null ? opts.timeBudgetMs : 30000;
    const nodeCap = opts.nodeCap != null ? opts.nodeCap : 25000;       // nodes per fill attempt
    const attemptMs = opts.attemptMs != null ? opts.attemptMs : 2500;  // ms per fill attempt
    const attemptsPerPattern = opts.attemptsPerPattern != null ? opts.attemptsPerPattern : 3;
    const maxPatterns = opts.maxPatterns != null ? opts.maxPatterns : 100000;
    const t0 = Date.now();

    // Progress logging so a long or stuck build is observable. Callers may pass
    // opts.onProgress (the workers forward it to the main thread, which logs it);
    // otherwise we fall back to console.log. Throttled so a 100k-pattern search
    // stays quiet while still showing where time is going.
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
    let patterns = 0, attempts = 0, totalNodes = 0;
    let lastReport = null;
    let lastLogAt = t0;
    const emit = (stage, extra) => {
      const msg = Object.assign({
        stage, size, patterns, attempts,
        elapsedMs: Date.now() - t0,
        best: lastReport ? lastReport.maxFilled + "/" + lastReport.totalSlots : null,
      }, extra || {});
      if (onProgress) onProgress(msg);
      else if (typeof console !== "undefined" && console.log) console.log("[lattice] " + JSON.stringify(msg));
    };
    emit("start", { dictSize: dict.length, budgetMs: totalBudget });

    while (patterns < maxPatterns && Date.now() - t0 < totalBudget) {
      patterns++;
      if (Date.now() - lastLogAt >= 2000) { lastLogAt = Date.now(); emit("progress"); }
      const grid = designGrid(size, rng, opts);
      let patternExhausted = false;
      for (let a = 0; a < attemptsPerPattern && !patternExhausted; a++) {
        if (Date.now() - t0 >= totalBudget) break;
        const res = fillGrid(grid, size, dict, rng, { timeBudgetMs: attemptMs, nodeBudget: nodeCap, preferred: opts.preferred, families: opts.families });
        attempts++; totalNodes += res.nodes;
        if (res.filled) {
          emit("solved", { nodes: totalNodes });
          return {
            puzzle: toPuzzle(res, size), grid, patterns, attempts,
            nodes: totalNodes, ms: Date.now() - t0, report: lastReport,
          };
        }
        // If the search fully exhausted (not capped), this pattern's candidate
        // sets admit no solution — no point re-trying it with another shuffle.
        if (!res.aborted) patternExhausted = true;
        lastReport = { patterns, attempts, maxFilled: res.maxFilled, totalSlots: res.slots.length, nodes: res.nodes };
      }
    }
    emit("exhausted", { nodes: totalNodes });
    return { puzzle: null, patterns, attempts, nodes: totalNodes, report: lastReport };
  }

  /* ---------------------------- difficulty word pools ---------------------------- */

  // Word pool for the selected difficulty (0=Easy, 1=Harder, 2=Hardest). The
  // pools are nested: Easy ⊂ Harder ⊂ Hardest.
  //   Easy    — common everyday words (DICTIONARY_EASY).
  //   Harder  — everything except the words held back for Hardest (adds
  //             countries, celebrities, capitals, holidays, historical
  //             figures and mid-rarity uncommon words).
  //   Hardest — the full dictionary (adds scientific/technical terms and the
  //             long, obscure vocabulary).
  // Lives here (not script.js) so the workers can compute the pool from just
  // a level number instead of receiving a 76k-word array via postMessage —
  // they importScripts dictionary.js + difficulty.js themselves.
  // Falls back to the full dictionary if difficulty.js is missing.
  function poolForLevel(level) {
    const all = (typeof DICTIONARY_WORDS !== "undefined" && DICTIONARY_WORDS) || null;
    if (!all) return null;
    if (!level) {
      const easy = (typeof DICTIONARY_EASY !== "undefined" && DICTIONARY_EASY) || null;
      return (easy && easy.length) ? easy : all;
    }
    if (level >= 2) return all;
    const hard = (typeof DICTIONARY_HARD !== "undefined" && DICTIONARY_HARD) || null;
    if (!hard || !hard.length) return all;
    const hardSet = new Set(hard);
    return all.filter(w => !hardSet.has(w));
  }

  global.Lattice = { designGrid, patternValid, extractSlots, fillGrid, buildPuzzle, toPuzzle, poolForLevel };
})(typeof window !== "undefined" ? window : globalThis);