import { describe, expect, it } from 'vitest';
import {
  BESIDE_GAP,
  besideBounds,
  createPortLinker,
  createReloadGuard,
  linkDownNotified,
  mayNavigateSelf,
  outputWindowMenuAction,
  quitsWithoutEditor,
  showOutputWindow,
} from './app-windows';

function linker(sendOk = () => true, down?: (r: string) => void) {
  let n = 0;
  const sent: string[] = [];
  const closed: string[] = [];
  const l = createPortLinker<string>({
    makeChannel: () => {
      n++;
      return { port1: `a${n}`, port2: `b${n}` };
    },
    send: (role, p) => {
      sent.push(`${role}:${p}`);
      return sendOk();
    },
    close: (p) => void closed.push(p),
    down,
  });
  return { l, sent, closed };
}

describe('engine port linker (T411)', () => {
  it('links only once both pages loaded; again on every reload of either', () => {
    const { l, sent } = linker();
    expect(l.loaded('output')).toBe(false);
    expect(sent).toEqual([]);
    expect(l.loaded('editor')).toBe(true);
    expect(sent).toEqual(['output:a1', 'editor:b1']);
    // editor reload
    expect(l.loaded('editor')).toBe(true);
    // output reload
    expect(l.loaded('output')).toBe(true);
    expect(sent.slice(2)).toEqual(['output:a2', 'editor:b2', 'output:a3', 'editor:b3']);
    expect(l.links()).toBe(3);
  });

  it('tells the other window when a page goes away', () => {
    const downs: string[] = [];
    const { l } = linker(
      () => true,
      (r) => downs.push(r),
    );
    l.loaded('output');
    l.loaded('editor');
    l.gone('output');
    expect(downs).toEqual(['output']);
    l.gone('output'); // already gone (crash, then the reload starts loading): not told twice
    expect(downs).toEqual(['output']);
    const first = linker(
      () => true,
      (r) => downs.push(`first:${r}`),
    );
    first.l.gone('output'); // a page that never loaded has no link to lose
    expect(downs).toEqual(['output']);
  });

  it('a page that went away is told to the OTHER window, both ways (R413, review 4b F3)', () => {
    expect(linkDownNotified('output')).toBe('editor');
    expect(linkDownNotified('editor')).toBe('output');
  });

  it('a gone page (crash) gets no link until it loaded again', () => {
    const { l, sent } = linker();
    l.loaded('output');
    l.loaded('editor');
    l.gone('editor');
    expect(l.loaded('output')).toBe(false);
    expect(sent.length).toBe(2);
    expect(l.loaded('editor')).toBe(true);
  });

  it('a link that cannot be delivered is closed on both ends', () => {
    const { l, closed } = linker(() => false);
    l.loaded('output');
    expect(l.loaded('editor')).toBe(false);
    expect(closed).toEqual(['a1', 'b1']);
    expect(l.links()).toBe(0);
  });
});

describe('besideBounds (foreground: output next to the editor)', () => {
  const LAPTOP = { x: 0, y: 25, width: 1512, height: 957 };
  const RIGHT = { x: 1512, y: 0, width: 2560, height: 1415 };
  const size = { width: 1280, height: 800 };
  it('to the right when it fits on the editor display', () => {
    const e = { x: 1600, y: 50, width: 1000, height: 700 };
    expect(besideBounds(e, size, [LAPTOP, RIGHT])).toEqual({
      x: 1600 + 1000 + BESIDE_GAP,
      y: 50,
      width: 1280,
      height: 800,
    });
  });
  it('to the left, else over the right part of the display, clamped to it', () => {
    const e = { x: 3000, y: 100, width: 1000, height: 700 };
    expect(besideBounds(e, size, [RIGHT]).x).toBe(3000 - BESIDE_GAP - 1280);
    const small = besideBounds({ x: 100, y: 500, width: 1280, height: 800 }, size, [LAPTOP]);
    expect(small.x + small.width).toBe(1512);
    expect(small.y + small.height).toBeLessThanOrEqual(25 + 957);
  });
});

describe('reload guard', () => {
  it('allows max reloads per window', () => {
    let t = 0;
    const ok = createReloadGuard(2, 1000, () => t);
    expect([ok(), ok(), ok()]).toEqual([true, true, false]);
    t = 1500;
    expect(ok()).toBe(true);
  });
});

describe('mayNavigateSelf (R703)', () => {
  it('lets a page reload itself, blocks every other navigation', () => {
    const page = 'file:///app/index.html?role=editor&titlebar=none';
    expect(mayNavigateSelf(page, page)).toBe(true);
    expect(mayNavigateSelf(page, 'https://example.com/')).toBe(false);
    expect(mayNavigateSelf(page, 'file:///app/index.html?role=output')).toBe(false);
    expect(mayNavigateSelf('', '')).toBe(false);
  });
});

describe('Window > Output Window (OUT1)', () => {
  it('re-creates a closed output window instead of doing nothing', () => {
    expect(outputWindowMenuAction(null)).toBe('create');
  });
  it('toggles a live output window', () => {
    expect(outputWindowMenuAction({ visible: true })).toBe('hide');
    expect(outputWindowMenuAction({ visible: false })).toBe('show');
  });
});

describe('OUT2: showOutputWindow', () => {
  function fixture(live: boolean) {
    const calls: string[] = [];
    let ready: (() => void) | null = null;
    let exists = live;
    const deps = {
      live: () => exists,
      create: () => {
        calls.push('create');
        exists = true;
      },
      whenReady: (cb: () => void) => void (ready = cb),
      show: () => void calls.push('show'),
    };
    return { deps, calls, fire: () => ready?.() };
  }

  it('shows a live output window at once', () => {
    const f = fixture(true);
    showOutputWindow(f.deps);
    expect(f.calls).toEqual(['show']);
  });

  it('creates a closed one and shows it once it is ready (after the placer placed it)', () => {
    const f = fixture(false);
    showOutputWindow(f.deps);
    expect(f.calls).toEqual(['create']);
    f.fire();
    expect(f.calls).toEqual(['create', 'show']);
  });
});

describe('SH1: quitsWithoutEditor', () => {
  it('Windows / Linux: quits once the editor is closed and nothing is shown', () => {
    for (const platform of ['win32', 'linux'] as const) {
      expect(quitsWithoutEditor(platform, { editorOpen: false, anyShown: false })).toBe(true);
      // a shown output window keeps the app
      expect(quitsWithoutEditor(platform, { editorOpen: false, anyShown: true })).toBe(false);
      expect(quitsWithoutEditor(platform, { editorOpen: true, anyShown: false })).toBe(false);
    }
  });
  it('macOS: the app stays (the Dock icon opens the editor again)', () => {
    expect(quitsWithoutEditor('darwin', { editorOpen: false, anyShown: false })).toBe(false);
  });
});
