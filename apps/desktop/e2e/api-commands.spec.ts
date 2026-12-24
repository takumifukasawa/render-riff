// AI02 (decision 0021 C / D / G): the command methods of the external API, on an app that opts in
// to the endpoint (as api.spec.ts): commands.list shows both windows' commands with effects and
// args schemas (a scene command of the editor, an output-window command); commands.run of a scene
// command changes the scene (the output's mirror sees the new entity); invalid args answer
// `invalid` + path; an output-effect command and an unasked relaunch are refused (`disabled`);
// an unknown id answers `unknownCommand`.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { discoveryFile, type ApiInstance } from 'app-mcp-bridge/host';
import type { ApiCommandInfo, CommandsListResult } from '../src/shared/api/methods-commands';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';

type Reply = {
  result?: unknown;
  error?: { code: number; message: string; data?: Record<string, unknown> };
};

type Client = { socket: Socket; call(method: string, params?: unknown): Promise<Reply> };

function rawClient(path: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const waiting = new Map<number, (v: Reply) => void>();
    let buf = '';
    let next = 1;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i)) as Reply & { id: number };
        buf = buf.slice(i + 1);
        waiting.get(msg.id)?.(msg);
        waiting.delete(msg.id);
      }
    });
    socket.once('error', reject);
    socket.once('connect', () =>
      resolve({
        socket,
        call: (method, params) =>
          new Promise((r) => {
            const id = next++;
            waiting.set(id, r);
            socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
          }),
      }),
    );
  });
}

const EXPECTED_EFFECTS: Record<string, string> = {
  'editor:camera.live': '',
  'editor:camera.next': '',
  'editor:camera.previous': '',
  'editor:captureDebug.toggle': 'output',
  'editor:editor.apply': '',
  'editor:editor.save': '',
  'editor:export.webPlayer': 'dialog',
  'editor:function.next': '',
  'editor:function.previous': '',
  'editor:layout.set': '',
  'editor:layout.toggle': '',
  'editor:layout.toggleShowProduction': '',
  'editor:material.redo': '',
  'editor:material.undo': '',
  'editor:palette.toggle': '',
  'editor:output.start': 'output',
  'editor:panel.show': '',
  'editor:panic.blackout': 'output',
  'editor:panic.bypass': 'output',
  'editor:panic.set': 'output',
  'editor:particles.reset': '',
  'editor:play.standalone': 'output',
  'editor:play.stop': '',
  'editor:play.toggle': '',
  'editor:project.new': 'dialog,relaunch',
  'editor:project.open': 'dialog,relaunch',
  'editor:project.openRecent': 'relaunch',
  'editor:project.sample': 'relaunch',
  'editor:renderGraph.openInFrameDebugger': '',
  'editor:renderGraph.selectPass': '',
  'editor:scene.add': '',
  'editor:scene.addCube': '',
  'editor:scene.addCubeChild': '',
  'editor:scene.addSdf': '',
  'editor:scene.delete': 'destructive',
  'editor:scene.deselect': '',
  'editor:scene.duplicate': '',
  'editor:scene.keepAfterStop': '',
  'editor:scene.new': 'dialog',
  'editor:scene.open': 'dialog',
  'editor:scene.redo': '',
  'editor:scene.rename': '',
  'editor:scene.restart': '',
  'editor:scene.undo': '',
  'editor:sceneView.alignToView': '',
  'editor:sceneView.moveTool': '',
  'editor:sceneView.pilot': '',
  'editor:sceneView.rotateTool': '',
  'editor:sceneView.scaleTool': '',
  'editor:stage3.toggle': '',
  'editor:timeline.addClip': '',
  'editor:timeline.addEasingKey': '',
  'editor:timeline.addEventTrack': '',
  'editor:timeline.addKey': '',
  'editor:timeline.addMarker': '',
  'editor:timeline.addTrack': '',
  'editor:timeline.addTrackToRow': '',
  'editor:timeline.assignEasing': '',
  'editor:timeline.copyClip': '',
  'editor:timeline.copyKeys': '',
  'editor:timeline.copyMarkers': '',
  'editor:timeline.createEasing': '',
  'editor:timeline.deleteEasing': '',
  'editor:timeline.deleteEasingKey': '',
  'editor:timeline.duplicateClip': '',
  'editor:timeline.duplicateKeys': '',
  'editor:timeline.editMarker': '',
  'editor:timeline.deleteSelection': 'destructive',
  'editor:timeline.frameAll': '',
  'editor:timeline.frameAllCurves': '',
  'editor:timeline.frameSelection': '',
  'editor:timeline.goToKey': '',
  'editor:timeline.goToEnd': '',
  'editor:timeline.goToStart': '',
  'editor:timeline.keyField': '',
  'editor:timeline.pasteClip': '',
  'editor:timeline.pasteKeys': '',
  'editor:timeline.pasteMarkers': '',
  'editor:timeline.pause': '',
  'editor:timeline.play': '',
  'editor:timeline.playPause': '',
  'editor:timeline.preview': '',
  'editor:timeline.redo': '',
  'editor:timeline.removeFieldKey': 'destructive',
  'editor:timeline.renameEasing': '',
  'editor:timeline.seek': '',
  'editor:timeline.setAudio': '',
  'editor:timeline.setAudioOffset': '',
  'editor:timeline.setAudioVolume': '',
  'editor:timeline.setClipLoop': '',
  'editor:timeline.setClipSpeed': '',
  'editor:timeline.setEasingKey': '',
  'editor:timeline.setInterpolation': '',
  'editor:timeline.setTangentMode': '',
  'editor:timeline.setTempo': '',
  'editor:timeline.setTimeUnit': '',
  'editor:timeline.splitClip': '',
  'editor:timeline.stepFrame': '',
  'editor:timeline.stop': '',
  'editor:timeline.tangentMenu': '',
  'editor:timeline.toggleMute': '',
  'editor:timeline.tempoAtPlayhead': '',
  'editor:timeline.toggleCurves': '',
  'editor:timeline.toggleRecord': '',
  'editor:timeline.trimClipEnd': '',
  'editor:timeline.trimClipStart': '',
  'editor:timeline.undo': '',
  'editor:vfx.duplicate': '',
  'editor:vfx.moveDown': '',
  'editor:vfx.moveUp': '',
  'editor:vfx.redo': '',
  'editor:vfx.remove': 'destructive',
  'editor:vfx.toggleEnabled': '',
  'editor:vfx.undo': '',
  'output:captureDebug.toggle': 'output',
  'output:output.toggleFullscreen': 'output',
  'output:panic.blackout': 'output',
  'output:panic.bypass': 'output',
  'output:panic.set': 'output',
  'output:play.standalone': 'output',
  'output:play.stop': '',
  'output:play.toggle': '',
  'output:scene.restart': '',
  'output:stage3.toggle': '',
  'output:timeline.pause': '',
  'output:timeline.play': '',
  'output:timeline.preview': '',
  'output:timeline.seek': '',
  'output:timeline.stop': '',
};

const outputEntityIds = async (p: Page): Promise<string[]> => {
  const s = (await p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  )) as SceneStateView | null;
  return s?.scene.entities.map((e) => e.id) ?? [];
};

test('commands.list / commands.run over the external API (opt-in app)', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-api-cmd-'));
  const app = await launchApp({ env: { RENDER_RIFF_API_ENDPOINT: '1', RENDER_RIFF_API: dir } });
  let client: Client | null = null;
  try {
    const pid = app.hook.app.process().pid!;
    await expect.poll(() => readdirSync(dir), { timeout: 30_000 }).toContain(`${pid}.json`);
    const inst = JSON.parse(readFileSync(discoveryFile(dir, pid), 'utf8')) as ApiInstance;
    client = await rawClient(inst.socket);
    const c = client;
    expect((await c.call('rr.hello', { token: inst.token })).result).toBeTruthy();
    // the scene is loaded and both windows answer
    await expect
      .poll(
        async () => {
          const r = (await c.call('rr.status', {})).result as {
            windows: { editor: string; output: string };
            scene: unknown;
          };
          return [r.windows.editor, r.windows.output, r.scene !== null];
        },
        { timeout: 30_000 },
      )
      .toEqual(['up', 'up', true]);

    // ---- commands.list: both windows, effects, args schema
    const list = (await c.call('commands.list', {})).result as CommandsListResult;
    expect(list.windows).toEqual({ editor: 'up', output: 'up' });
    const find = (window: string, id: string): ApiCommandInfo | undefined =>
      list.commands.find((x) => x.window === window && x.id === id);
    expect(find('editor', 'scene.addCube')).toMatchObject({
      enabled: true,
      effects: [],
      args: null,
      refused: null,
    });
    expect(find('editor', 'scene.add')?.args).toMatchObject({
      type: 'object',
      required: ['kind'],
    });
    expect(find('editor', 'scene.addCube')?.checked).toBeNull();
    expect(find('editor', 'timeline.toggleRecord')?.checked).toBe(false);
    expect(find('editor', 'scene.delete')?.effects).toEqual(['destructive']);
    expect(find('editor', 'project.open')?.effects).toEqual(['dialog', 'relaunch']);
    expect(find('output', 'output.toggleFullscreen')).toMatchObject({
      effects: ['output'],
      refused: expect.stringMatching(/refused from the API/),
    });
    expect(find('output', 'play.toggle')).toBeTruthy();

    // R704 (A3): EVERY command's effects, as a table: a new command (or a missing `output` tag on
    // one that draws on / changes the live output) fails here until someone decides its effects.
    // particles.reset / stage3.toggle stay untagged on purpose (editing / preview actions, 0021 G).
    expect(
      Object.fromEntries(list.commands.map((x) => [`${x.window}:${x.id}`, x.effects.join(',')])),
    ).toEqual(EXPECTED_EFFECTS);
    // ---- commands.run of a scene command changes the scene
    const before = await outputEntityIds(app.hook.page);
    const ran = await c.call('commands.run', { id: 'scene.addCube' });
    expect(ran.error).toBeUndefined();
    const res = ran.result as { id: string; window: string; result: { id: string } };
    expect(res).toMatchObject({ id: 'scene.addCube', window: 'editor' });
    expect(before).not.toContain(res.result.id);
    await expect
      .poll(() => outputEntityIds(app.hook.page), { timeout: 10_000 })
      .toContain(res.result.id);

    // ---- refusals
    expect(
      await c.call('commands.run', { id: 'scene.add', args: { kind: 'no-such-preset' } }),
    ).toMatchObject({
      error: { data: { code: 'invalid', path: ['args', 'kind'] } },
    });
    const fullscreen = await c.call('commands.run', { id: 'output.toggleFullscreen' });
    expect(fullscreen).toMatchObject({ error: { data: { code: 'disabled' } } });
    expect(String(fullscreen.error?.data?.['reason'])).toMatch(/refused from the API/);
    expect(await c.call('commands.run', { id: 'panic.blackout' })).toMatchObject({
      error: { data: { code: 'disabled' } },
    });
    // refused, and its state stays readable (and unchanged)
    expect(((await c.call('rr.status', {})).result as { panic: string }).panic).toBe('off');
    expect(await c.call('commands.run', { id: 'project.sample' })).toMatchObject({
      error: { data: { code: 'disabled' } },
    });
    expect(await c.call('commands.run', { id: 'no.such.command' })).toMatchObject({
      error: { data: { code: 'unknownCommand' } },
    });
    expect(await c.call('commands.run', { args: 1 })).toMatchObject({
      error: { data: { code: 'invalid', path: ['id'] } },
    });
  } finally {
    client?.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
