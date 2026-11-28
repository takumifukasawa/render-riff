import { describe, expect, it, vi } from 'vitest';
import { createEditorLink } from './editor-link';

const port = () => ({ close: vi.fn() });
const frames = () => ({ close: vi.fn() }) as unknown as MessagePort;

describe('output side of the editor link (R413, review 4b F3)', () => {
  function setup() {
    const detach = vi.fn();
    const connect = vi.fn(() => detach);
    const linkSceneTab = vi.fn();
    const link = createEditorLink({ connect, linkSceneTab, log: () => {} });
    return { link, connect, detach, linkSceneTab };
  }

  it('a new link replaces the previous one (its port closed, its tab stream replaced)', () => {
    const s = setup();
    const one = port();
    const f1 = frames();
    s.link.link(one, f1);
    expect(s.connect).toHaveBeenCalledWith(one);
    expect(s.linkSceneTab).toHaveBeenLastCalledWith(f1);
    const two = port();
    const f2 = frames();
    s.link.link(two, f2);
    expect(s.detach).toHaveBeenCalledTimes(1);
    expect(one.close).toHaveBeenCalled();
    expect(s.linkSceneTab).toHaveBeenLastCalledWith(f2);
    expect(s.link.linked()).toBe(true);
  });

  it('link-down (editor crashed / closed / reloading): disconnects and closes the Scene view tab', () => {
    const s = setup();
    const one = port();
    s.link.link(one, frames());
    s.link.down();
    expect(s.detach).toHaveBeenCalledTimes(1);
    expect(one.close).toHaveBeenCalled();
    // no frame port: the tab counts as closed, nothing is rendered for it or sent
    expect(s.linkSceneTab).toHaveBeenLastCalledWith(null);
    expect(s.link.linked()).toBe(false);
    // a second notice (crash, then the reload starts loading) changes nothing
    s.link.down();
    expect(s.detach).toHaveBeenCalledTimes(1);
    // the next link works as before
    const two = port();
    s.link.link(two, null);
    expect(s.connect).toHaveBeenLastCalledWith(two);
    expect(s.link.linked()).toBe(true);
  });
});
