import { describe, expect, it } from 'vitest';
import { API_METHODS } from '../../../apps/desktop/src/shared/api/methods';
import { RENDER_RIFF_MCP, timelineDrivenHint } from './app';
import { buildTools, formatError, formatResult, listedTool, methodOfTool, toolName } from './tools';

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

  it('a method the repo does not know yet still becomes a pass-through tool', () => {
    const [t] = buildTools(RENDER_RIFF_MCP, ['future.thing']);
    expect(t).toMatchObject({ name: 'future_thing', method: 'future.thing' });
    expect(t!.inputSchema).toMatchObject({ type: 'object', additionalProperties: true });
    expect(t).not.toHaveProperty('annotations');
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
    const spec = { name: 'x.send', summary: '', params: {} };
    const [read] = buildTools(
      {
        ...RENDER_RIFF_MCP,
        catalogue: [{ ...spec, traits: { access: 'read', effects: ['external'] } }],
      },
      ['x.send'],
    );
    expect(read!.annotations).toEqual({ ...hints(true, false), openWorldHint: true });
  });

  it('S1a: tools/list gets everything but the method', () => {
    const [t] = buildTools(RENDER_RIFF_MCP, ['scene.get']);
    expect(Object.keys(listedTool(t!)).sort()).toEqual([
      'annotations',
      'description',
      'inputSchema',
      'name',
    ]);
  });

  it('maps tool names back to methods', () => {
    const tools = buildTools(RENDER_RIFF_MCP, ['scene.apply', 'rr.status']);
    expect(toolName('scene.apply')).toBe('scene_apply');
    expect(methodOfTool(tools, 'scene_apply')).toBe('scene.apply');
    expect(methodOfTool(tools, 'nope')).toBeNull();
  });
});

describe('formatResult', () => {
  it('plain methods: JSON text', () => {
    expect(formatResult(undefined, { a: 1 })).toEqual([
      { type: 'text', text: JSON.stringify({ a: 1 }, null, 2) },
    ]);
  });

  it('capture: image content read from the path, plus the path as text', () => {
    const out = formatResult('image', { path: '/tmp/x.png', width: 2, height: 2, seq: 1 }, (p) => {
      expect(p).toBe('/tmp/x.png');
      return Buffer.from([1, 2, 3]);
    });
    expect(out[0]).toEqual({
      type: 'image',
      data: Buffer.from([1, 2, 3]).toString('base64'),
      mimeType: 'image/png',
    });
    expect(out[1]!.type === 'text' && JSON.parse(out[1]!.text).path).toBe('/tmp/x.png');
  });

  it('capture with inline png: uses it, does not repeat it in the text', () => {
    const out = formatResult('image', { path: '/p.png', png: 'QUJD' }, () => {
      throw new Error('should not read');
    });
    expect(out[0]).toMatchObject({ type: 'image', data: 'QUJD' });
    expect(out[1]!.type === 'text' && out[1]!.text).not.toContain('QUJD');
  });

  it('capture whose file cannot be read: text only', () => {
    const out = formatResult('image', { path: '/gone.png' }, () => {
      throw new Error('ENOENT');
    });
    expect(out.map((c) => c.type)).toEqual(['text']);
  });
});

describe('formatError', () => {
  it('shows the code first', () => {
    expect(formatError('invalid', 'bad', { path: ['ops', 0] })).toBe(
      'error invalid: bad\n{"path":["ops",0]}',
    );
    expect(formatError('busy', 'drag', {})).toBe('error busy: drag');
  });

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
