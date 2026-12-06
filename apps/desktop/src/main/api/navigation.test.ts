import { describe, expect, it } from 'vitest';
import { createNavigationTracker } from './navigation';

function make(loading = false) {
  const log: string[] = [];
  const queue: (() => void)[] = [];
  const t = createNavigationTracker({
    gone: () => log.push('gone'),
    restore: () => log.push('restore'),
    isLoading: () => loading,
    later: (fn) => queue.push(fn),
  });
  const flush = () => queue.splice(0).forEach((fn) => fn());
  return { t, log, flush, setLoading: (v: boolean) => (loading = v) };
}

describe('navigation tracker (R704)', () => {
  it('a real load: gone, then nothing to restore', () => {
    const { t, log, flush } = make();
    t.start();
    t.finished();
    t.stop();
    flush();
    expect(log).toEqual(['gone']);
  });

  it('a blocked navigation: gone, then the page comes back once loading stopped', () => {
    const { t, log, flush } = make(false);
    t.start();
    t.blocked();
    t.stop();
    flush();
    expect(log).toEqual(['gone', 'restore']);
  });

  it('restores once even when both the stop and the later check run', () => {
    const { t, log, flush } = make(false);
    t.start();
    t.blocked();
    flush(); // the check restores
    t.stop();
    expect(log).toEqual(['gone', 'restore']);
  });

  it('waits while the page is still loading (a stop settles it)', () => {
    const { t, log, flush, setLoading } = make(true);
    t.start();
    t.blocked();
    flush();
    expect(log).toEqual(['gone']);
    setLoading(false);
    t.stop();
    expect(log).toEqual(['gone', 'restore']);
  });

  it('blocked before start (other order) still restores', () => {
    const { t, log, flush } = make(false);
    t.blocked();
    t.start();
    t.stop();
    flush();
    expect(log).toEqual(['gone', 'restore']);
  });

  it('a stale block does not undo a later real load', () => {
    const { t, log, flush } = make(true);
    t.start();
    t.blocked();
    flush();
    t.start(); // a new, real navigation
    t.finished();
    t.stop();
    expect(log).toEqual(['gone', 'gone']);
  });
});
