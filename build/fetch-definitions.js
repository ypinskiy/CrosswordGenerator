/* fetch-definitions.js — one-time offline job that fetches a definition for
 * every dictionary word from dictionaryapi.dev using Node's fetch (which,
 * unlike a browser fetch, is not subject to CORS/connection-reset failures).
 *
 * Results are cached to definitions-cache.json so the job is resumable.
 *   node fetch-definitions.js            # fetch all uncached words
 *   node fetch-definitions.js 200        # fetch at most 200 (test run)
 *
 * Cache entry: { word: { status: "ok"|"404", def?: string } }
 */
const fs = require("fs");
const path = require("path");

// dictionary.js is a site file in the project root; the cache lives here in build/.
const ROOT = path.join(__dirname, "..");

const DICT = JSON.parse(
  fs.readFileSync(path.join(ROOT, "dictionary.js"), "utf8").match(/const DICTIONARY_WORDS = (\[[\s\S]*\]);/)[1]
);
const CACHE_FILE = __dirname + "/definitions-cache.json";
const CONCURRENCY = +(process.env.CONCURRENCY || 2);
const RETRIES = +(process.env.RETRIES || 4);

let cache = {};
if (fs.existsSync(CACHE_FILE)) {
  try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")); } catch { cache = {}; }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function fetchDef(word) {
  const url = "https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word);
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      const res = await fetch(url);
      if (res.status === 404) return { status: "404" };
      if (!res.ok) { if (attempt < RETRIES) await sleep(300 * (attempt + 1)); continue; }
      const data = await res.json();
      for (const entry of data) {
        for (const meaning of entry.meanings || []) {
          const def = (meaning.definitions || []).find(d => d.definition);
          if (def) return { status: "ok", def: def.definition };
        }
      }
      return { status: "404" }; // 200 but no definition
    } catch (e) {
      if (attempt < RETRIES) await sleep(300 * (attempt + 1));
    }
  }
  return { status: "error" }; // gave up — will be retried on a later run
}

function saveCache() {
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
}

(async () => {
  const limit = process.argv[2] ? +process.argv[2] : Infinity;
  const todo = DICT.filter(w => !cache[w] || cache[w].status === "error").slice(0, limit);
  console.log("Dictionary:", DICT.length, "| cached:", Object.keys(cache).length, "| to fetch:", todo.length);

  let done = 0, ok = 0, nf = 0, err = 0;
  let next = 0;
  const t0 = Date.now();

  async function worker() {
    while (next < todo.length) {
      const w = todo[next++];
      const r = await fetchDef(w);
      cache[w] = r;
      if (r.status === "ok") ok++; else if (r.status === "404") nf++; else err++;
      done++;
      if (done % 500 === 0) {
        saveCache();
        const rate = done / ((Date.now() - t0) / 1000);
        console.log(`  ${done}/${todo.length} fetched (${ok} ok, ${nf} 404, ${err} err) — ${rate.toFixed(1)}/s, eta ${((todo.length - done) / rate / 60).toFixed(1)}min`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  saveCache();
  console.log(`DONE: ${ok} ok, ${nf} no-definition, ${err} errors. Cache saved.`);
})();