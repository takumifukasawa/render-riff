/** render-riff's catalogue, notes and hints as MCP tools (`app-mcp-bridge/mcp` has the mechanics). */
import { buildTools, formatError, isReadOnlyMethod } from 'app-mcp-bridge/mcp';
import { describe, expect, it } from 'vitest';
import { API_METHODS } from '../../../apps/desktop/src/shared/api/methods';
import { RENDER_RIFF_MCP, timelineDrivenHint } from './app';

describe('buildTools', () => {
  it('one tool per method of the list, none for rr.hello', () => {
    const names = API_METHODS.map((m) => m.name);
    const tools = buildTools(RENDER_RIFF_MCP, ['rr.hello', ...names]);
    expect(tools.map((t) => t.method)).toEqual(names.filter((n) => n !== 'rr.hello'));
    expect(names).toContain('capture');
    expect(tools.every((t) => /^[a-zA-Z0-9_-]{1,64}$/.test(t.name))).toBe(true);
  });

  it('takes schema and summary from the catalogue', () => {
    const t = buildTools(RENDER_RIFF_MCP, ['capture']).find((x) => x.method === 'capture')!;
    expect(t.inputSchema.type).toBe('object');
    expect(t.inputSchema['required']).toEqual(['target']);
    expect(t.description).toContain('capture');
  });

  it('AT6: timeline_apply explains clipless tracks, commands_run the panel-only add commands', () => {
    const tools = buildTools(RENDER_RIFF_MCP, ['timeline.apply', 'commands.run']);
    expect(tools[0]!.description).toContain('nothing animated yet');
    expect(tools[1]!.description).toContain('timeline.addTrackToRow');
  });

  it('CA7: timeline_apply states the marker shape and firing rules, commands_run the marker commands', () => {
    const tools = buildTools(RENDER_RIFF_MCP, ['timeline.apply', 'commands.run']);
    expect(tools[0]!.description).toContain('Markers never fire on seek or scrub');
    expect(tools[0]!.description).toContain('{kind: "event", binding, markers: []}');
    expect(tools[1]!.description).toContain('timeline.addMarker');
  });

  it('TB5: timeline_apply / timeline_create are tools and say to use them, not file writes', () => {
    const tools = buildTools(RENDER_RIFF_MCP, ['timeline.apply', 'timeline.create']);
    expect(tools.map((t) => t.name)).toEqual(['timeline_apply', 'timeline_create']);
    const apply = tools[0]!;
    expect(apply.inputSchema['required']).toEqual(['name', 'ops']);
    expect(apply.description).toContain('not direct file writes');
    expect(tools[1]!.inputSchema['required']).toEqual(['name']);
    expect(tools[1]!.description).toContain('not direct file writes');
  });

  it('S1a: annotations come from the traits', () => {
    const of = (method: string) => buildTools(RENDER_RIFF_MCP, [method])[0]!.annotations;
    const hints = (readOnlyHint: boolean, destructiveHint: boolean) => ({
      readOnlyHint,
      destructiveHint,
      openWorldHint: false,
    });
    expect(of('scene.get')).toEqual(hints(true, false));
    expect(of('scene.apply')).toEqual(hints(false, false)); // the editor's undo
    expect(of('vfx.apply')).toEqual(hints(false, false)); // its own undo
    expect(of('params.set')).toEqual(hints(false, true));
  });
});

describe('formatError', () => {
  it('D24: a timeline-driven refusal names the tool that keys the field', () => {
    const text = formatError(
      'invalid',
      'not applied',
      {
        path: ['ops', 0],
        refusal: 'timeline-driven',
        hint: 'timeline.apply',
      },
      timelineDrivenHint,
    );
    expect(text.split('\n').at(-1)).toBe(
      'hint: the timeline holds this field; key it with the timeline_apply tool (timeline.apply) on the timeline that drives it',
    );
  });

  it('0032 D13: with a command, timeline.keyField through commands_run comes first', () => {
    const text = formatError(
      'invalid',
      'not applied',
      {
        path: ['ops', 0],
        refusal: 'timeline-driven',
        hint: 'timeline.apply',
        command: 'timeline.keyField',
        commandArgs: { entity: 'a', path: ['transform', 't'] },
      },
      timelineDrivenHint,
    );
    expect(text.split('\n').at(-1)).toBe(
      'hint: the timeline holds this field; key it with the commands_run tool ({"id":"timeline.keyField","args":{"entity":"a","path":["transform","t"]}}; add "value" / "frame" as needed), or with the timeline_apply tool (timeline.apply) on the timeline that drives it',
    );
  });
});

describe('isReadOnlyMethod', () => {
  it('classifies the catalogue', () => {
    const ro = API_METHODS.filter((m) => isReadOnlyMethod(API_METHODS, m.name)).map((m) => m.name);
    expect(ro.sort()).toEqual(
      [
        'capture',
        'commands.list',
        'console.read',
        'diagnostics.get',
        'export.check',
        'graph.get',
        'material.check',
        'material.get',
        'material.list',
        'modules.list',
        'params.list',
        'post.blocks',
        'post.check',
        'post.get',
        'post.list',
        'project.listAudio',
        'remote.get',
        'rr.hello',
        'rr.status',
        'scene.get',
        'scripts.status',
        'selection.get',
        'timeline.get',
        'timeline.list',
        'timeline.state',
        'vfx.blocks',
        'vfx.check',
        'vfx.get',
        'vfx.list',
        'vfx.sample',
      ].sort(),
    );
    expect(isReadOnlyMethod(API_METHODS, 'scene.apply')).toBe(false);
    expect(isReadOnlyMethod(API_METHODS, 'commands.run')).toBe(false);
    // not in the catalogue: never resent, whatever its name says
    expect(isReadOnlyMethod(API_METHODS, 'future.get')).toBe(false);
  });
});
