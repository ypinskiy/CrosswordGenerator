"use strict";
/* Test harness: loads the site's browser JavaScript into an isolated VM context
 * with minimal DOM stubs, so the pure logic (the lattice generator plus
 * script.js's DOM-free helpers) can be unit-tested in Node.
 *
 * The clue chunks (chunks/def-<letter>.js, ~5.4 MB total) are intentionally
 * NOT loaded — they are only referenced inside generate(), which these tests
 * never invoke.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");

// A permissive fake DOM element: every method the app calls is a no-op that
// returns something benign, so loading script.js's wiring doesn't throw.
function makeEl(id) {
  const el = {
    id: id || "", tagName: "DIV", style: {}, dataset: {},
    hidden: false, value: "", checked: false, disabled: false,
    textContent: "", innerHTML: "", children: [],
    classList: {
      _s: new Set(),
      add(...c) { for (const x of c) this._s.add(x); },
      remove(...c) { for (const x of c) this._s.delete(x); },
      toggle(c, f) {
        if (f === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); }
        else if (f) { this._s.add(c); } else { this._s.delete(c); }
        return this._s.has(c);
      },
      contains(c) { return this._s.has(c); },
    },
    addEventListener() {}, removeEventListener() {},
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    appendChild(c) { this.children.push(c); return c; },
    append(...c) { this.children.push(...c); },
    insertBefore(c) { this.children.push(c); return c; },
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    focus() {}, blur() {}, click() {}, remove() {},
  };
  return el;
}

const DEFAULT_FILES = ["dictionary.js", "abbreviations.js", "difficulty.js", "lattice.js", "script.js"];

function loadSite(files) {
  const elCache = new Map();
  const byId = (id) => { if (!elCache.has(id)) elCache.set(id, makeEl(id)); return elCache.get(id); };

  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    document: {
      getElementById: byId,
      createElement: () => makeEl(),
      createTextNode: (t) => ({ textContent: t }),
      body: makeEl("body"), head: makeEl("head"), documentElement: makeEl("html"),
      addEventListener() {}, removeEventListener() {},
      querySelector: () => makeEl(), querySelectorAll: () => [],
    },
    URL: { createObjectURL: () => "blob:stub", revokeObjectURL() {} },
    AbortController: global.AbortController,
    TextDecoder: global.TextDecoder,
    Blob: function Blob() {},
    Worker: function Worker() { throw new Error("Web Workers are unavailable in the test VM"); },
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    fetch: () => Promise.reject(new Error("network is disabled in tests")),
    performance: { now: () => Date.now() },
    requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    alert() {},
    navigator: { userAgent: "node-test" },
    location: { href: "http://localhost/", protocol: "http:" },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  // window-level event stubs (defensive; script.js may attach listeners).
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  sandbox.dispatchEvent = () => true;
  vm.createContext(sandbox);

  for (const f of (files || DEFAULT_FILES)) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), sandbox, { filename: f });
  }
  return sandbox;
}

// Evaluate an expression inside the loaded context. Reaches const/let globals
// (e.g. DICTIONARY_WORDS) that are lexical bindings, not object properties.
function evalIn(sandbox, expr) { return vm.runInContext(expr, sandbox); }

module.exports = { loadSite, evalIn, makeEl, ROOT };