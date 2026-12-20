import { describe, expect, it } from 'vitest';
import { argsProblem } from './args-schema';
import { createCommandRegistry, execCommand, findCommand } from './registry';
import { runCommandFromApi, listCommandInfos } from '../api/commands-api';
import { clientTransport, timelineCommands } from './timeline-commands';
import { registerCommands } from './registry';
import type { EngineClient } from '../host/transport';

function fixture(sendOk = true) {
  const sent: unknown[] = [];
  const requests: [string, unknown][] = [];
  let state = {
    director: { entity: 'e', component: 'c', timeline: 'intro' },
    tick: 0,
    frame: 0,
    seconds: 0,
    playing: false,
    previewing: false,
    seq: 1,
  };
  const client = {
    send: (c: { type: string; action?: string; on?: boolean }) => {
      sent.push(c);
      if (c.type === 'timeline.transport') state = { ...state, playing: c.action === 'play' };
      if (c.type === 'timeline.preview') state = { ...state, previewing: c.on === true };
      return sendOk;
    },
    request: (type: string, req: unknown) => {
      requests.push([type, req]);
      // TL17: a director other than e/c is not in the scene
      const d = (req as { director?: { entity: string; component: string } }).director;
      if (type === 'timeline.state' && d && (d.entity !== 'e' || d.component !== 'c'))
        return Promise.resolve({ ...state, director: null });
      if (type === 'timeline.seek')
        state = { ...state, tick: (req as { tick?: number }).tick ?? 99, seq: state.seq + 1 };
      return Promise.resolve(state);
    },
  } as unknown as Pick<EngineClient, 'send' | 'request'>;
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    timelineCommands(() => clientTransport(client)),
  );
  return { reg, sent, requests };
}

describe('timeline commands', () => {
  it('are the five ids, listed with args', () => {
    const { reg } = fixture();
    const infos = listCommandInfos(reg, 'editor');
    expect(infos.map((i) => i.id).sort()).toEqual(
      ['pause', 'play', 'preview', 'seek', 'stop'].map((n) => `timeline.${n}`),
    );
    expect(infos.find((i) => i.id === 'timeline.seek')).toMatchObject({ argsOptional: false });
    expect(infos.find((i) => i.id === 'timeline.preview')).toMatchObject({ argsOptional: true });
    expect(infos.find((i) => i.id === 'timeline.play')).toMatchObject({ argsOptional: true });
    for (const i of infos) expect(i.effects).toEqual([]); // not refused from the API
  });

  it('commands.run: play sends the transport command and answers the state', async () => {
    const f = fixture();
    const r = await runCommandFromApi(f.reg, { id: 'timeline.play', allowRelaunch: false });
    expect(r).toMatchObject({ result: { playing: true } });
    expect(f.sent).toEqual([{ type: 'timeline.transport', action: 'play' }]);
  });

  it('commands.run: seek validates its args (schema + exactly one)', async () => {
    const f = fixture();
    const r = await runCommandFromApi(f.reg, {
      id: 'timeline.seek',
      args: { tick: 480 },
      allowRelaunch: false,
    });
    expect(r).toMatchObject({ result: { tick: 480, seq: 2 } });
    expect(f.requests).toEqual([
      ['timeline.state', {}],
      ['timeline.seek', { tick: 480 }],
    ]);
    const cmd = findCommand(f.reg, 'timeline.seek')!;
    expect(argsProblem(cmd.args, { tick: 1, frame: 2 })).not.toBeNull();
    expect(argsProblem(cmd.args, { frame: -1 })).not.toBeNull();
    await expect(
      runCommandFromApi(f.reg, { id: 'timeline.seek', args: { x: 1 }, allowRelaunch: false }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
  });

  it('commands.run: stop = pause then seek 0; preview toggles', async () => {
    const f = fixture();
    await runCommandFromApi(f.reg, { id: 'timeline.stop', allowRelaunch: false });
    expect(f.sent).toEqual([{ type: 'timeline.transport', action: 'pause' }]);
    expect(f.requests.at(-1)).toEqual(['timeline.seek', { tick: 0 }]);
    const r = await runCommandFromApi(f.reg, { id: 'timeline.preview', allowRelaunch: false });
    expect(r).toMatchObject({ result: { previewing: true } });
  });

  it('a palette run (execCommand) works; a down link rejects with noOutput', async () => {
    const f = fixture();
    expect(execCommand(f.reg, 'timeline.pause')).toBe(true);
    const down = fixture(false);
    await expect(
      runCommandFromApi(down.reg, { id: 'timeline.play', allowRelaunch: false }),
    ).rejects.toMatchObject({ apiError: { code: 'noOutput' } });
  });

  it('TL17: a director param goes to the engine; an unknown one is invalid', async () => {
    const f = fixture();
    const director = { entity: 'e', component: 'c' };
    const r = await runCommandFromApi(f.reg, {
      id: 'timeline.play',
      args: { director: { ...director, timeline: 'intro' } }, // a state.director passed back
      allowRelaunch: false,
    });
    expect(r).toMatchObject({ result: { playing: true } });
    expect(f.sent).toEqual([{ type: 'timeline.transport', action: 'play', director }]);
    await runCommandFromApi(f.reg, {
      id: 'timeline.seek',
      args: { frame: 3, director },
      allowRelaunch: false,
    });
    expect(f.requests.at(-1)).toEqual(['timeline.seek', { frame: 3, director }]);
    await expect(
      runCommandFromApi(f.reg, {
        id: 'timeline.pause',
        args: { director: { entity: 'e', component: 'nope' } },
        allowRelaunch: false,
      }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid', data: { path: ['director'] } } });
    await expect(
      runCommandFromApi(f.reg, {
        id: 'timeline.stop',
        args: { director: { entity: 'e' } },
        allowRelaunch: false,
      }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
  });
});
