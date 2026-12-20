import { describe, expect, it } from 'vitest';
import {
  createGameTabOutput,
  linkGameTabOutput,
  offerGameTabOutput,
  parseGameTabRender,
  setGameTabOutput,
  setPreviewGameTabOutput,
  statsGameTabOutput,
} from './game-tab-output';

const tick = () => new Promise((r) => setTimeout(r, 0));

function fakePort() {
  const posted: { msg: unknown; transfer?: Transferable[] }[] = [];
  return {
    posted,
    port: {
      postMessage: (msg: unknown, transfer?: Transferable[]) => void posted.push({ msg, transfer }),
      addEventListener: () => {},
      removeEventListener: () => {},
      close: () => {},
    },
  };
}
const bitmap = () => ({ width: 4, height: 2, close: () => {} }) as unknown as ImageBitmap;
const canvas = { width: 4, height: 2 } as unknown as HTMLCanvasElement;

describe('Game view tab, output side (P404)', () => {
  it('sends the game picture only while the tab is open, with a transfer list', async () => {
    const t = createGameTabOutput({ snapshot: async () => bitmap() });
    const p = fakePort();
    linkGameTabOutput(t, p.port);
    expect(offerGameTabOutput(t, canvas)).toBe('idle'); // closed after a link
    setGameTabOutput(t, true, 800, 450);
    expect(offerGameTabOutput(t, canvas)).toBe('sent');
    await tick();
    expect(p.posted).toHaveLength(1);
    expect(p.posted[0]!.transfer).toHaveLength(1);
    setGameTabOutput(t, false, 1, 1);
    expect(offerGameTabOutput(t, canvas)).toBe('idle');
    expect(statsGameTabOutput(t)).toMatchObject({ open: false, sent: 1 });
    // RV03: the stream's timings are exposed for the budget measurement
    expect(statsGameTabOutput(t).createMs).toHaveLength(1);
    expect(statsGameTabOutput(t).postMs).toHaveLength(1);
  });

  it('an invalid size is ignored; no canvas / an empty one sends nothing; a new link closes it', () => {
    const t = createGameTabOutput({ snapshot: async () => bitmap() });
    linkGameTabOutput(t, fakePort().port);
    setGameTabOutput(t, true, Number.NaN, 2);
    expect(t.open).toBe(false);
    setGameTabOutput(t, true, 10, 10);
    expect(offerGameTabOutput(t, null)).toBe('idle');
    expect(offerGameTabOutput(t, { width: 0, height: 0 } as never)).toBe('idle');
    linkGameTabOutput(t, fakePort().port);
    expect(t.open).toBe(false);
  });
});

describe('Game view tab preview (GV01)', () => {
  const mk = () => {
    const made: HTMLCanvasElement[] = [];
    const t = createGameTabOutput({
      snapshot: async () => bitmap(),
      createCanvas: () => {
        const c = { width: 1, height: 1, dataset: {} } as unknown as HTMLCanvasElement;
        made.push(c);
        return c;
      },
    });
    return { t, made };
  };

  it('the default entry never creates the extra surface (the output canvas is copied)', () => {
    const { t, made } = mk();
    linkGameTabOutput(t, fakePort().port);
    expect(setPreviewGameTabOutput(t, null)).toBe(false);
    expect(setGameTabOutput(t, true, 800, 450)).toBe(false);
    expect(t.surface).toBeNull();
    expect(made).toHaveLength(0);
    expect(offerGameTabOutput(t, canvas)).toBe('sent');
    expect(statsGameTabOutput(t)).toMatchObject({ render: null, preview: false });
  });

  it('another entry: the surface exists only while the tab is visible; released when hidden / switched back / relinked', () => {
    const { t, made } = mk();
    linkGameTabOutput(t, fakePort().port);
    // chosen while hidden: nothing yet
    expect(setPreviewGameTabOutput(t, { width: 1920, height: 1080, exact: true })).toBe(false);
    expect(t.surface).toBeNull();
    // shown: the second render's surface, at the chosen size
    expect(setGameTabOutput(t, true, 800, 450)).toBe(true);
    expect(t.surface).not.toBeNull();
    expect(t.surface!.render()).toEqual({ width: 1920, height: 1080, exact: true });
    expect(made).toHaveLength(1);
    // the output canvas is not snapshotted meanwhile (the preview sends its own frames)
    expect(offerGameTabOutput(t, canvas)).toBe('idle');
    expect(statsGameTabOutput(t)).toMatchObject({ preview: true });
    // hidden: released
    expect(setGameTabOutput(t, false, 1, 1)).toBe(true);
    expect(t.surface).toBeNull();
    // shown again, then switched back to the default entry: released
    expect(setGameTabOutput(t, true, 800, 450)).toBe(true);
    expect(setPreviewGameTabOutput(t, null)).toBe(true);
    expect(t.surface).toBeNull();
    expect(offerGameTabOutput(t, canvas)).toBe('sent');
    // another size again, then a new link (editor reloaded / closed): released
    expect(setPreviewGameTabOutput(t, { width: 16, height: 9 })).toBe(true);
    expect(t.surface!.render().exact).toBe(false);
    expect(linkGameTabOutput(t, fakePort().port)).toBe(true);
    expect(t.surface).toBeNull();
  });

  it('a size change keeps the surface (read every frame); junk sizes = the default entry', () => {
    const { t } = mk();
    linkGameTabOutput(t, fakePort().port);
    setGameTabOutput(t, true, 800, 450);
    setPreviewGameTabOutput(t, { width: 1600, height: 900, exact: false });
    const s = t.surface;
    expect(setPreviewGameTabOutput(t, { width: 900, height: 1600, exact: false })).toBe(false);
    expect(t.surface).toBe(s);
    expect(s!.render()).toEqual({ width: 900, height: 1600, exact: false });
    expect(parseGameTabRender({ width: Number.NaN, height: 2 })).toBeNull();
    expect(parseGameTabRender({ width: 0, height: 2 })).toBeNull();
    expect(parseGameTabRender('16:9')).toBeNull();
  });
});
