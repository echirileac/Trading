// Design system check: run `node scripts/ds-check.mjs` before opening a PR that touches site/index.html.
// Fails when a rule uses a value the design system does not define
// (https://claude.ai/artifact/7nV5tKMqVdrdmQLbLiycgf):
//   - a pixel border-radius (use a role: --r-container, --r-control, --r-inner, --r-nested, ... or --radius-pill)
//   - a z-index above 3 written as a number (use a --z-* layer)
//   - a font size under 11px or with half pixels
//   - a hex colour outside the theme token blocks (add a token instead)
// Token definitions (lines that declare --name: value) are allowed to hold raw values.
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
const start = html.indexOf('<style>'), end = html.indexOf('</style>');
const css = html.slice(start, end).split('\n');
const offset = html.slice(0, start).split('\n').length - 1;

// raw values that are not colours or components: mask alpha, the app icon image, the iOS status strip, SVG data URLs
const ALLOW = [/mask-image/, /\.app-hint img/, /html\.is-app body::before/, /--grain/, /--chev/];
const problems = [];
css.forEach((line, i) => {
  if (ALLOW.some((r) => r.test(line))) return;
  const rule = line.replace(/--[\w-]+\s*:[^;]+;/g, ''); // drop token definitions
  const at = `site/index.html:${i + offset + 1}`;
  for (const m of rule.matchAll(/border-radius:\s*([^;}]+)/g)) {
    if (/\b\d+(\.\d+)?px\b/.test(m[1])) problems.push(`${at} pixel border-radius "${m[1].trim()}" - use a radius role`);
  }
  for (const m of rule.matchAll(/z-index:\s*(-?\d+)/g)) {
    if (Number(m[1]) > 3) problems.push(`${at} z-index ${m[1]} - use a --z-* layer`);
  }
  for (const m of rule.matchAll(/font(?:-size)?:\s*(?:\d{3}\s+)?(\d+(?:\.\d+)?)px/g)) {
    const px = Number(m[1]);
    if (px < 11 || !Number.isInteger(px)) problems.push(`${at} font size ${px}px - use the type scale (11px floor, whole pixels)`);
  }
  for (const m of rule.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    if (!/url\(|content:/.test(rule)) problems.push(`${at} hex colour ${m[0]} - use a colour token`);
  }
});

if (problems.length) {
  console.log(problems.join('\n'));
  console.log(`\n${problems.length} value(s) outside the design system.`);
  process.exit(1);
}
console.log('Design system check: every radius, layer, font size and colour comes from the tokens.');
