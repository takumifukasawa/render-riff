// e2e-lock.sh (CS01): one e2e at a time across worktrees. Runs bash child processes; no Electron.
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const lockSh = join(dirname(fileURLToPath(import.meta.url)), 'e2e-lock.sh');
let root;
let lockDir;
const env = (extra = {}) => ({
  ...process.env,
  RENDER_RIFF_E2E_LOCK_DIR: lockDir,
  RENDER_RIFF_E2E_LOCK_POLL: '0.1',
  ...extra,
});
// A shell that takes the lock, runs `body`, and releases it on exit (as run-check.sh does).
const script = (body) =>
  `source '${lockSh}'; trap e2e_lock_release EXIT; e2e_lock_acquire || exit 7; ${body}`;
const run = (body, extra) =>
  spawnSync('bash', ['-c', script(body)], { env: env(extra), encoding: 'utf8' });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-e2e-lock-'));
  lockDir = join(root, 'l', 'lock');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('e2e-lock.sh', () => {
  it('takes and releases the lock on normal exit and on failure', () => {
    expect(run(`test -d '${lockDir}'`).status).toBe(0);
    expect(existsSync(lockDir)).toBe(false);
    expect(run('exit 3').status).toBe(3);
    expect(existsSync(lockDir)).toBe(false);
  });

  it('releases the lock on SIGTERM', async () => {
    const child = spawn('bash', ['-c', script('sleep 30')], { env: env() });
    await waitFor(() => existsSync(join(lockDir, 'pid')));
    child.kill('SIGTERM');
    await new Promise((r) => child.on('exit', r));
    expect(existsSync(lockDir)).toBe(false);
  });

  it('the second run waits (one message) until the first finishes', async () => {
    const first = spawn('bash', ['-c', script('sleep 1')], { env: env() });
    const firstDone = new Promise((r) => first.on('exit', r));
    await waitFor(() => existsSync(join(lockDir, 'pid')));
    const t0 = Date.now();
    const second = spawn('bash', ['-c', script('echo got')], {
      env: env(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    second.stdout.on('data', (d) => (out += d));
    await new Promise((r) => second.on('exit', r));
    await firstDone;
    expect(Date.now() - t0).toBeGreaterThan(400);
    expect(out.match(/別の e2e が走っている/g)).toHaveLength(1);
    expect(out).toContain('got');
    expect(existsSync(lockDir)).toBe(false);
  });

  it('takes over a lock whose owner is dead', () => {
    mkdirSync(lockDir, { recursive: true });
    const dead = spawnSync('bash', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(lockDir, 'pid'), dead);
    const r = run('echo ok');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('ok');
    expect(r.stdout).not.toContain('別の e2e');
  });

  it('fails with a repair message when the wait exceeds the timeout', () => {
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, 'pid'), String(process.pid)); // alive
    const r = run('echo never', { RENDER_RIFF_E2E_LOCK_TIMEOUT: '1' });
    expect(r.status).toBe(7);
    expect(r.stdout).toContain('RENDER_RIFF_E2E_LOCK=0');
    expect(r.stdout).toContain('rm -rf');
    expect(r.stdout).not.toContain('never');
    expect(existsSync(lockDir)).toBe(true); // not ours: untouched
  });

  it('RENDER_RIFF_E2E_LOCK=0 skips the lock', () => {
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, 'pid'), String(process.pid));
    const r = run('echo skipped', { RENDER_RIFF_E2E_LOCK: '0' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('skipped');
    expect(existsSync(lockDir)).toBe(true);
  });
});

async function waitFor(cond, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}
