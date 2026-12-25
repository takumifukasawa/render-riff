// Render the app icons from apps/desktop/resources/icon/render-riff.svg (`npm run gen:icons`, macOS:
// it needs iconutil and Google Chrome, which runs headless). The outputs are committed, so a build does not run this.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'apps/desktop/resources/icon');
const source = join(dir, 'render-riff.svg');
const svg = readFileSync(source, 'utf8');
const square = svg.replace(' rx="222"', '');
if (square === svg) throw new Error('render-riff.svg: no rx="222" to remove for the iOS icon');

const browser = await chromium.launch({ channel: 'chrome' });

/** `inset`: the empty border as a part of the side. */
async function render(text, size, { inset = 0, opaque = false } = {}) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const side = size * (1 - 2 * inset);
  const src = `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`;
  await page.setContent(
    `<body style="margin:0;background:${opaque ? '#101010' : 'transparent'}"><img src="${src}" style="position:absolute;left:${size * inset}px;top:${size * inset}px;width:${side}px;height:${side}px">`,
  );
  await page.locator('img').evaluate((img) => img.decode());
  const png = await page.screenshot({ omitBackground: !opaque });
  await page.close();
  return png;
}

const temp = mkdtempSync(join(tmpdir(), 'render-riff-icon-'));
try {
  // macOS draws the .icns as it is: Apple's template has an 824 px tile on a 1024 px canvas
  const inset = 100 / 1024;
  const set = join(temp, 'icon.iconset');
  mkdirSync(set);
  for (const pt of [16, 32, 128, 256, 512]) {
    writeFileSync(join(set, `icon_${pt}x${pt}.png`), await render(svg, pt, { inset }));
    writeFileSync(join(set, `icon_${pt}x${pt}@2x.png`), await render(svg, pt * 2, { inset }));
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', join(dir, 'icon.icns')]);
  // Windows / Linux: to the edge (electron-builder makes the .ico from it)
  writeFileSync(join(dir, 'icon.png'), await render(svg, 1024));
  // iOS cuts the corners itself and takes no alpha
  writeFileSync(
    join(root, 'apps/ios/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'),
    await render(square, 1024, { opaque: true }),
  );
  copyFileSync(source, join(root, 'apps/player/public/favicon.svg'));
} finally {
  await browser.close();
  rmSync(temp, { recursive: true, force: true });
}
