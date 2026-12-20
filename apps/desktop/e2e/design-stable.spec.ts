// UI08 (decision 0017 "Implemented (UI08)"): layout stability. For every block of the design
// reference page's Stability section (every kit part and every real screen), vary the text (empty /
// short / very long / unbroken / Japanese) and the state (hover / focus / pressed / selected /
// disabled / error / loading) and assert that the other elements of the block do not move or resize
// (0.5 px). One test per block, so a failure names the part or screen.
import { expect, test } from './fixtures';
import { closeDesignRef, openDesignRef } from './design-ref-page';
import { stableMeta, stableOffenders } from './design-stable';

test.describe('layout stability', () => {
  test('every kit part and screen has a stability block', async ({ hook }) => {
    const g = await openDesignRef(hook, 'stability');
    try {
      await expect(g.getByTestId('stability')).toHaveAttribute('data-ready', 'true');
      const ids = (await stableMeta(g)).map((m) => m.id);
      // the kit parts of the Parts section and the screens of the Screens section
      for (const part of [
        'button',
        'textfield',
        'select',
        'checkbox',
        'slider',
        'tabs',
        'section',
        'chip',
        'notice',
        'tabs-strip',
        'listrow',
        'numberfield',
        'button-variants',
        'treepicker',
      ])
        expect(ids, `kit part ${part}`).toContain(part);
      expect(ids.filter((i) => i.startsWith('screen-')).length).toBeGreaterThanOrEqual(10);
    } finally {
      await closeDesignRef(g);
    }
  });

  test('no element moves or resizes when another one changes', async ({ hook }) => {
    test.setTimeout(240_000);
    const g = await openDesignRef(hook, 'stability');
    try {
      await expect(g.getByTestId('stability')).toHaveAttribute('data-ready', 'true');
      const offenders: string[] = [];
      for (const meta of await stableMeta(g)) offenders.push(...(await stableOffenders(g, meta)));
      expect(offenders, offenders.join('\n')).toEqual([]);
    } finally {
      await closeDesignRef(g);
    }
  });
});
