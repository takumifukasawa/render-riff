// UI07: opens the design reference page (renderer/src/design-ref, `?kit=1#<section>`) in its own
// hidden window of the shared app and pins everything a screenshot depends on: a fixed window and
// viewport at device scale factor 1 (no retina / non-retina difference), the bundled fonts loaded,
// no animation / transition / caret blink. The window is closed afterwards: the shared app instance
// stays as it was. UI08 builds its layout-stability checks on the same helper.
import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import type { Hook } from './fixtures';

export const DESIGN_REF_SIZE = { width: 1500, height: 1000 } as const;
export type DesignRefSection = 'tokens' | 'parts' | 'states' | 'screens' | 'stability' | 'usage';

const FREEZE = `*, *::before, *::after {
  animation: none !important; transition: none !important; caret-color: transparent !important;
  scroll-behavior: auto !important;
}`;

export async function openDesignRef(
  hook: Hook,
  section: DesignRefSection = 'parts',
): Promise<Page> {
  const base = hook.editor.url().split('?')[0]!;
  const opened = hook.app.waitForEvent('window');
  await hook.app.evaluate(
    ({ BrowserWindow }, o) => {
      const w = new BrowserWindow({
        show: false,
        width: o.width,
        height: o.height,
        useContentSize: true,
        webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
      });
      void w.loadURL(o.url);
    },
    { url: `${base}?kit=1#${section}`, ...DESIGN_REF_SIZE },
  );
  const page = await opened;
  await page.setViewportSize(DESIGN_REF_SIZE);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    ...DESIGN_REF_SIZE,
    deviceScaleFactor: 1,
    mobile: false,
  });
  // times (the Console lines) print in one zone on every machine
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
  await page.addStyleTag({ content: FREEZE });
  await expect(page.getByTestId('kit-gallery')).toBeVisible();
  await expect(page.getByTestId('kit-gallery')).toHaveAttribute('data-section', section);
  await page.evaluate(async () => {
    await document.fonts.load('12px RenderRiffSans');
    await document.fonts.ready;
  });
  return page;
}

/**
 * Takes the keyboard focus off whatever the page focused on its own (a dialog's first field): a
 * focus ring that depends on the window's focus state must not be part of a baseline.
 */
export async function blurPage(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
}

/** Another section of an open page (the tabs are the page's own navigation). */
export async function gotoSection(page: Page, section: DesignRefSection): Promise<void> {
  await page.getByTestId(`design-ref-tab-${section}`).click();
  await expect(page.getByTestId('kit-gallery')).toHaveAttribute('data-section', section);
}

export async function closeDesignRef(page: Page): Promise<void> {
  await page.close();
}
