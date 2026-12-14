// Benchmark with correct opts forwarding: random pool vs common-word pool.
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
const start = src.indexOf('const FALLBACK_WORDS');
const end = src.indexOf('END PURE LOGIC');
let code = src.slice(start, src.indexOf('*/', end) + 2);
code += ';\nglobalThis.FB = FALLBACK_WORDS;';
eval(code);

function stats(pz) {
  let filled = 0, vp = 0, vp2 = 0, interior = 0;
  for (let y = 0; y < pz.height; y++) for (let x = 0; x < pz.width; x++)
    if (pz.cells.has(x + ',' + y)) {
      filled++;
      let n = 0;
      if (pz.cells.has((x - 1) + ',' + y)) n++;
      if (pz.cells.has((x + 1) + ',' + y)) n++;
      if (pz.cells.has(x + ',' + (y - 1))) n++;
      if (pz.cells.has(x + ',' + (y + 1))) n++;
      if (n >= 2) interior++;
      if (y + 1 < pz.height) { vp++; if (pz.cells.has(x + ',' + (y + 1))) vp2++; }
    }
  return {
    density: filled / (pz.width * pz.height),
    pairRate: vp2 / vp,
    interior: interior / filled,
    words: pz.placed.length,
    aspect: Math.max(pz.width / pz.height, pz.height / pz.width),
  };
}

const RAW_COMMON = ('ace act add age ago air arm art ask bad bag ban bar bat bay bed bet big bit bow box bus buy ' +
'cab can cap car cat cry cup cut dad dam day den dip dot dry dye eat egg fix fly fur gap gas gel god gum ' +
'hat hay hen hop hot hub hug ice ink jam jar jaw jet keg key kid lab law lay leg lid lip log lot low man ' +
'map mat mix mud nap net owl paw pay pen pin pot ram rat raw rib rob rod row rub rug sad sea sit six sun ' +
'tap tar tax tea ten tie tip tow toy tub van vet war wax way web win wit yes yak zip zone ' +
'ant bee bird boat bone book boot bread bridge brook bug cake calf card cart cave chair cheese chick cloud ' +
'corn cow crow deer dock door drain drift drop drum dust farm fern field fish frog garden gate goat grain ' +
'grass hill honey horse house ice island jet juice lake leaf lemon light lion meal milk mint moon mouse mud ' +
'net night nose oat ocean oil park path pepper pine plant rain rice ring river road rock rose salt sand seed ' +
'ship shoe shore snow soap star stone storm sun table tide time top tree valley vase water wave wheat wind ' +
'yard yellow').split(/\s+/);
const commonPool = parseWords(RAW_COMMON, 3, 8);
const randomPool = parseWords(globalThis.FB, 3, 10); // fallback list stands in for API words

console.log('REFERENCE (SVG): density 85.8%  adjacencyRate 85.6%');
console.log('pools: random/fallback', randomPool.length, ' common', commonPool.length);

function trial(pool, cap, opts, n, attempts) {
  let d = 0, p = 0, it = 0, a = 0, w = 0;
  const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    const pz = generateBestPuzzle(pool, cap, attempts, opts);
    const s = stats(pz);
    d += s.density; p += s.pairRate; it += s.interior; a += s.aspect; w += s.words;
  }
  const f = v => (v * 100).toFixed(1);
  return `density ${f(d / n)}%  pairRate ${f(p / n)}%  interior ${f(it / n)}%  words ${(w / n).toFixed(0)}  aspect ${(a / n).toFixed(2)}  [${Date.now() - t0}ms]`;
}

const touch = { allowTouching: true, crossingWeight: 25, touchBonus: 60, snugWeight: 20, compactWeight: 0.3, jitter: 4, retryPasses: 5 };
const classic = { allowTouching: false, crossingWeight: 60, touchBonus: 0, snugWeight: 0, compactWeight: 0.3, jitter: 6, retryPasses: 5 };

for (const cap of [30, 60]) {
  console.log('\ncap=' + cap);
  console.log('  random + touch: ', trial(randomPool, cap, touch, 3, 5));
  console.log('  common + touch: ', trial(commonPool, cap, touch, 3, 5));
  console.log('  random + classic:', trial(randomPool, cap, classic, 3, 5));
}
// more attempts on common pool
console.log('\ncap=60 common touch attempts=10:', trial(commonPool, 60, touch, 2, 10));
console.log('cap=60 common touch attempts=20:', trial(commonPool, 60, touch, 2, 20));