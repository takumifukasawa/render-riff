// The browser version's main side (host.ts) on a temp project, without a browser.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { listApiInstances } from 'app-mcp-bridge/host';
import { RENDER_RIFF_API_IDENTITY } from '../main/api/app-identity';
import { CHANNELS } from '../shared/channels';
import { decodeIpc, encodeIpc } from './codec';
import { handledChannels } from './electron-node';
import { createWebHost, UNSUPPORTED, uploadFile, type WebClient, type WebHost } from './host';
import { UPLOAD_PATH, WEB_EVENTS, type WebReply } from './protocol';

vi.mock('electron', () => import('./electron-node'));

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rr-web-host-')));
let host: WebHost;

type Page = WebClient & { events: [string, unknown][] };
const page = (role: 'editor' | 'output'): Page => {
  const events: Page['events'] = [];
  const p: Page = { events, send: (event, data) => void events.push([event, data]) };
  host.hello(p, { role });
  return p;
};
let id = 0;
async function call(p: Page, channel: string, ...args: unknown[]): Promise<unknown> {
  const mine = ++id;
  await host.invoke(p, { id: mine, channel, args: encodeIpc(args) });
  const r = p.events
    .filter(([e]) => e === WEB_EVENTS.reply)
    .map(([, d]) => d as WebReply)
    .find((x) => x.id === mine)!;
  if ('error' in r) throw new Error(r.error);
  return decodeIpc(r.value);
}

beforeAll(() => {
  cpSync(resolve(import.meta.dirname, '../../../../sketches'), join(dir, 'project'), {
    recursive: true,
  });
  mkdirSync(join(dir, 'user-data'));
  const trusted = { [join(dir, 'project')]: { decision: 'allow', at: '2027-01-01' } };
  writeFileSync(
    join(dir, 'user-data/script-trust.json'),
    JSON.stringify({ version: 1, projects: trusted }),
  );
  vi.stubEnv('RENDER_RIFF_SKETCH_ROOT', join(dir, 'project'));
  vi.stubEnv('RENDER_RIFF_WEB_USER_DATA', join(dir, 'user-data'));
  vi.stubEnv('RENDER_RIFF_API', join(dir, 'instances'));
  host = createWebHost();
});
afterAll(async () => {
  await host.dispose();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('answers every call of the preload, or says it is not supported', async () => {
  await call(page('editor'), CHANNELS.sceneList); // everything is registered by now
  const preload = resolve(import.meta.dirname, '../preload');
  const used = new Set(
    readdirSync(preload)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .flatMap((f) => [
        ...readFileSync(join(preload, f), 'utf8').matchAll(/\.invoke\(\s*CHANNELS\.(\w+)/g),
      ])
      .map((m) => CHANNELS[m[1] as keyof typeof CHANNELS] as string),
  );
  expect(used.size).toBeGreaterThan(0);
  const handled = new Set(handledChannels());
  // a new channel: register its IPC module in host.ts, or add it to UNSUPPORTED there
  expect([...used].filter((c) => !handled.has(c) && !(c in UNSUPPORTED))).toEqual([]);
  expect(Object.keys(UNSUPPORTED).filter((c) => handled.has(c))).toEqual([]);
});

it('reads the project and keeps the window roles of the app', async () => {
  const editor = page('editor');
  const output = page('output');
  expect(await call(output, CHANNELS.sketchLoad, 'default')).toContain('vec');
  expect(await call(editor, CHANNELS.sceneList)).toContain('f1-demo');
  await expect(call(output, CHANNELS.sceneList)).rejects.toThrow('not available to this window');
  await expect(call(editor, CHANNELS.placementSet)).rejects.toThrow(
    'Output window placement is not available in the browser version',
  );
});

it('hands the editor to the tab that opened it last', async () => {
  const first = page('editor');
  const second = page('editor');
  expect(first.events).toContainEqual([WEB_EVENTS.replaced, {}]);
  await expect(call(first, CHANNELS.sceneList)).rejects.toThrow('replaced by another tab');
  expect(await call(second, CHANNELS.sceneList)).toContain('f1-demo');
});

it('opens the external API, older than any app for the bridge', async () => {
  const list = () => listApiInstances(RENDER_RIFF_API_IDENTITY, join(dir, 'instances'));
  await vi.waitFor(() => expect(list()[0]?.startedAt).toBeLessThan(Date.now() / 1000 + 1));
  expect(list()).toMatchObject([
    { pid: process.pid, projectRoot: join(dir, 'project'), mode: 'dev' },
  ]);
});

it('serves the scripts of the generation the output asked for', async () => {
  const begun = await call(page('output'), CHANNELS.scriptsBegin, {
    active: { 'render-riff': ['defineComponent'], 'render-riff/midi': ['midi'] },
    inactive: {},
  });
  const { gen } = begun as { gen: number };
  const res = await host.scheme(`rr-script://g${gen}/scripts/f1-demo/midi-mover.ts`);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("'rr-script://api/render-riff.js'");
});

it('takes a dropped file only into its own folder', () => {
  const id = '00000000-0000-4000-8000-000000000000';
  expect(uploadFile(`${UPLOAD_PATH}${id}/a%20b.wav`)).toBe(
    join(dir, 'user-data/uploads', id, 'a b.wav'),
  );
  for (const bad of ['..%2Fa.wav', '..', '', 'a/b.wav', '%E0%A4%A'])
    expect(uploadFile(`${UPLOAD_PATH}${id}/${bad}`)).toBeNull();
  expect(uploadFile(`${UPLOAD_PATH}../a.wav`)).toBeNull();
});

it('imports dropped files only, not any path of the computer', async () => {
  const outside = join(dir, 'outside.png');
  writeFileSync(outside, 'x');
  for (const channel of [CHANNELS.texturesImport, CHANNELS.audioImport])
    await expect(call(page('editor'), channel, [outside])).rejects.toThrow('only dropped files');
});
