const fs = require('fs');
const svg = fs.readFileSync('CrosswordUSA.svg', 'utf8');
const tagRe = /<path[^>]*\/>/g;
const paths = svg.match(tagRe) || [];
console.error('path tags found:', paths.length);
const cells = [];
for (const p of paths) {
  const white = /fill="#FFFFFF"/.test(p);
  const dm = p.match(/d="([^"]+)"/);
  if (!dm) continue;
  const d = dm[1];
  const start = d.match(/^M(-?\d+),(-?\d+)/);
  if (!start) continue;
  let x = +start[1], y = +start[2];
  const minX = [x], minY = [y];
  const cmds = d.slice(start[0].length).match(/[hHvV][\-0-9.]+/g) || [];
  for (const c of cmds) {
    const v = parseFloat(c.slice(1));
    const up = c[0];
    if (up === 'h' || up === 'H') x = up === 'h' ? x + v : v;
    else y = up === 'v' ? y + v : v;
    minX.push(x); minY.push(y);
  }
  const bx = Math.min(...minX), by = Math.min(...minY);
  const w = Math.max(...minX) - bx, h = Math.max(...minY) - by;
  if (Math.abs(w - 36) > 2 || Math.abs(h - 36) > 2) continue;
  cells.push({ col: Math.round((bx - 3) / 36), row: Math.round((by - 3) / 36), white });
}
console.error('cell paths:', cells.length, 'white:', cells.filter(c => c.white).length, 'dark:', cells.filter(c => !c.white).length);
const grid = Array.from({ length: 15 }, () => Array(15).fill('?'));
for (const c of cells) {
  if (c.col >= 0 && c.col < 15 && c.row >= 0 && c.row < 15)
    grid[c.row][c.col] = c.white ? '.' : '#';
}
for (const row of grid) console.log(row.join(''));