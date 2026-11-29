import { start, step, OUT, bad } from './qa-lib.mjs';
const { b, page, errs } = await start();
page.setDefaultTimeout(8000);
await page.goto('http://localhost:3000/', { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
const box = await page.getByTestId('chart').boundingBox();
const P = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
const groups = ['lines','pitchforks','shapes','fibonacci','gann','patterns','measure','positions','annotation'];
let k = 0;
const objCount = async () => {
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.waitForTimeout(400);
  return page.locator('[aria-label=Drawings] li').count();
};
for (const g of groups) {
  let items = [];
  await step('group ' + g, errs, async () => {
    await page.getByRole('button', { name: `More ${g} tools` }).click();
    items = await page.getByRole('menu', { name: new RegExp(g, 'i') }).getByRole('menuitem').allInnerTexts();
    console.log('   items:', JSON.stringify(items.map(s=>s.trim())));
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 880);
  });
  const picks = [items[0], items[Math.min(items.length - 1, 2)], items[items.length - 1]].filter((v, i, a) => v && a.indexOf(v) === i);
  for (const t of picks) {
    await step(`draw ${g}/${t.trim()}`, errs, async () => {
      const before = await objCount();
      await page.getByRole('button', { name: `More ${g} tools` }).click();
      await page.getByRole('menu', { name: new RegExp(g, 'i') }).getByRole('menuitem', { name: t.trim(), exact: true }).click();
      const ox = 0.15 + (k % 4) * 0.2, oy = 0.2 + Math.floor(k / 4) * 0.15; k++;
      const pts = [[ox, oy], [ox + 0.08, oy + 0.1], [ox + 0.12, oy], [ox + 0.15, oy + 0.08], [ox + 0.18, oy + 0.02]];
      if (/brush|path|polyline|curve/i.test(t)) {
        await page.mouse.move(...P(ox, oy)); await page.mouse.down();
        for (const p of pts) await page.mouse.move(...P(...p), { steps: 4 });
        await page.mouse.up();
      } else {
        for (const p of pts) { await page.mouse.click(...P(...p)); await page.waitForTimeout(120); }
      }
      if (/text|note|callout|comment|label/i.test(t)) { await page.keyboard.type('hello'); }
      await page.keyboard.press('Escape'); await page.waitForTimeout(300);
      const after = await objCount();
      console.log(`   objects ${before} -> ${after}`);
    });
  }
}
await page.screenshot({ path: OUT + '22-drawings.png' });
await step('objects tab', errs, async () => {
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  console.log('   list:', JSON.stringify((await page.locator('[aria-label=Drawings] li').allInnerTexts()).map(s=>s.replace(/\n/g,' '))));
  await page.screenshot({ path: OUT + '23-objects.png' });
});
await step('hide all', errs, async () => {
  await page.getByRole('button', { name: 'Hide all drawings' }).click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: OUT + '24-hidden.png' });
  await page.getByRole('button', { name: 'Show all drawings' }).click();
});
await step('reload persists', errs, async () => {
  await page.reload({ waitUntil: 'networkidle' }); await page.waitForTimeout(2500);
  console.log('   after reload objects:', await objCount());
  await page.screenshot({ path: OUT + '25-reload.png' });
});
console.log('BAD TEXT', await bad(page));
await b.close();
