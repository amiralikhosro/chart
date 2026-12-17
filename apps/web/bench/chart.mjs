// Chart engine benchmark in a real browser: `pnpm --filter @repo/web bench`.
// Times are main-thread milliseconds per frame (script only, without GPU raster).
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const here = import.meta.dirname;
// Vite comes with vitest; no dependency of its own.
const { build } = await import(
  createRequire(createRequire(import.meta.url).resolve('vitest/package.json')).resolve('vite')
);
const dir = await mkdtemp(path.join(tmpdir(), 'chart-bench-'));
try {
  await build({
    configFile: false,
    logLevel: 'error',
    root: here,
    build: {
      outDir: dir,
      lib: {
        entry: path.join(here, 'page.ts'),
        formats: ['iife'],
        name: 'b',
        fileName: () => 'b.js',
      },
    },
  });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  page.on('pageerror', (e) => console.error(e));
  await page.setContent(
    '<body style="margin:0"><div id="chart" style="width:1400px;height:800px"></div>',
  );
  await page.addScriptTag({ content: await readFile(path.join(dir, 'b.js'), 'utf8') });
  const result = await page.evaluate(() => window.bench());
  console.log(JSON.stringify(result, null, 2));
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2));
  await browser.close();
} finally {
  await rm(dir, { recursive: true, force: true });
}
