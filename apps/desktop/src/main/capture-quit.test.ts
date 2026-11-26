import { describe, expect, it } from 'vitest';
import { installQuitFinalizer, type QuitApp, type QuitHost } from './capture-quit';

function rig(request: QuitHost['request']) {
  let handler: (e: { preventDefault(): void }) => void = () => {};
  const log: string[] = [];
  let timer: (() => void) | null = null;
  const app: QuitApp = {
    on: (_ev, cb) => {
      handler = cb;
    },
    quit: () => {
      log.push('quit');
      fire(); // app.quit() raises before-quit again
    },
  };
  const host: QuitHost = {
    request: (b) => {
      log.push(`request:${b.type}`);
      return request(b);
    },
    dispose: () => log.push('dispose'),
  };
  function fire(): boolean {
    let prevented = false;
    handler({ preventDefault: () => (prevented = true) });
    log.push(prevented ? 'prevented' : 'allowed');
    return prevented;
  }
  installQuitFinalizer(app, host, {
    timeoutMs: 2000,
    setTimer: (fn) => {
      timer = fn;
      return 1;
    },
    clearTimer: () => {
      timer = null;
    },
  });
  return { fire, log, expire: () => timer?.() };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('installQuitFinalizer', () => {
  it('holds the quit, awaits record-stop, then disposes and quits once', async () => {
    let done!: () => void;
    const r = rig(() => new Promise((res) => (done = () => res(null))));
    expect(r.fire()).toBe(true);
    expect(r.fire()).toBe(true); // re-entrant before-quit while finalizing
    await flush();
    expect(r.log).toEqual(['request:record-stop', 'prevented', 'prevented']);
    done();
    await flush();
    expect(r.log.slice(3)).toEqual(['dispose', 'quit', 'dispose', 'allowed']);
  });

  it('quits anyway when record-stop hangs past the timeout', async () => {
    const r = rig(() => new Promise(() => {}));
    r.fire();
    await flush();
    expect(r.log).not.toContain('quit');
    r.expire();
    await flush();
    expect(r.log).toContain('quit');
  });

  it('quits when the utility is unavailable (request rejects)', async () => {
    const r = rig(() => Promise.reject(new Error('capture unavailable')));
    r.fire();
    await flush();
    expect(r.log).toContain('quit');
  });
});
