import { chromium } from '@playwright/test';
export const OUT = '/tmp/claude-1000/-home-ali-Desktop-personal-tradingview-clone/45b3fca8-13dc-42c6-92b9-7b36e9cf0bab/scratchpad/qa/';
export async function start(vp = { width: 1440, height: 900 }) {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: vp });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERR ' + e.message.slice(0, 300)));
  page.on('console', m => m.type() === 'error' && errs.push('CONSOLE ' + m.text().slice(0, 300)));
  page.on('response', r => r.status() >= 400 && errs.push('HTTP ' + r.status() + ' ' + r.url()));
  return { b, page, errs };
}
export async function step(name, errs, fn) {
  const n0 = errs.length;
  try { await fn(); console.log('OK  ', name); }
  catch (e) { console.log('FAIL', name, String(e.message).split('\n')[0].slice(0, 250)); }
  if (errs.length > n0) console.log('   errs:', errs.slice(n0).join('\n        '));
}
export async function bad(page) {
  const t = await page.locator('body').innerText();
  const hits = t.match(/.{0,30}(NaN|undefined|Invalid Date|Infinity|null).{0,30}/g);
  return hits ? hits.slice(0, 5) : [];
}
