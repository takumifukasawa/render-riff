/** S1a: what every method of the catalogue declares it does (`ApiMethodSpec.traits`). */
import { describe, expect, it } from 'vitest';
import { API_METHODS } from './methods';
import { API_METHOD_EFFECTS, type ApiMethodSpec, type ApiMethodTraits } from './protocol';

/** One line per method, so a changed declaration is one changed line in a diff. */
function traitsLine(t: ApiMethodTraits): string {
  const effects = (t.effects ?? []).join('+') || '-';
  if (t.access === 'read') return `read ${effects}`;
  return `write undo:${t.undo} ${effects}${t.dynamic ? ' dynamic' : ''}`;
}

describe('method traits (S1a)', () => {
  it('pins the declaration of every method', () => {
    const table = Object.fromEntries(API_METHODS.map((m) => [m.name, traitsLine(m.traits)]));
    expect(table).toEqual({
      'rr.hello': 'read -',
      'rr.status': 'read -',
      'commands.list': 'read -',
      'commands.run': 'write undo:none live+file dynamic',
      'scene.get': 'read -',
      'scene.apply': 'write undo:app live',
      'scene.keep': 'write undo:app -',
      'selection.get': 'read -',
      'console.read': 'read -',
      'diagnostics.get': 'read -',
      capture: 'read -',
      'project.writeTypes': 'write undo:none file',
      'project.listAudio': 'read -',
      'scripts.status': 'read -',
      'timeline.state': 'read -',
      'timeline.list': 'read -',
      'timeline.get': 'read -',
      'timeline.apply': 'write undo:own live',
      'timeline.create': 'write undo:none file',
      'timeline.seek': 'write undo:none live',
      'timeline.play': 'write undo:none live',
      'timeline.pause': 'write undo:none live',
      'timeline.stop': 'write undo:none live',
      'timeline.preview': 'write undo:none live',
      'graph.get': 'read -',
      'vfx.list': 'read -',
      'vfx.get': 'read -',
      'vfx.create': 'write undo:none live+file',
      'vfx.apply': 'write undo:own live+file',
      'vfx.undo': 'write undo:own live+file',
      'vfx.redo': 'write undo:own live+file',
      'vfx.check': 'read -',
      'vfx.sample': 'read -',
      'vfx.blocks': 'read -',
      'post.list': 'read -',
      'post.get': 'read -',
      'post.create': 'write undo:none live+file',
      'post.apply': 'write undo:own live+file',
      'post.undo': 'write undo:own live+file',
      'post.redo': 'write undo:own live+file',
      'post.check': 'read -',
      'post.blocks': 'read -',
      'material.list': 'read -',
      'material.get': 'read -',
      'material.create': 'write undo:none live+file',
      'material.apply': 'write undo:own live+file',
      'material.undo': 'write undo:own live+file',
      'material.redo': 'write undo:own live+file',
      'material.check': 'read -',
      'export.check': 'read -',
      'export.run': 'write undo:none live+file',
      'modules.list': 'read -',
      'modules.set': 'write undo:none writesProject+live',
      'params.list': 'read -',
      'params.set': 'write undo:none live dynamic',
      'remote.get': 'read -',
      'remote.preset': 'write undo:none live dynamic',
    });
  });

  it('names only known effects, each once', () => {
    for (const { name, traits } of API_METHODS) {
      const effects = traits.effects ?? [];
      expect(new Set(effects).size, name).toBe(effects.length);
      for (const e of effects) expect(API_METHOD_EFFECTS, name).toContain(e);
    }
  });

  it('types: traits are required, and undo + effects on a write', () => {
    const base = { name: 'x', target: 'main', summary: '', params: {}, result: {} } as const;
    const read: ApiMethodSpec = { ...base, traits: { access: 'read' } };
    const write: ApiMethodSpec = {
      ...base,
      traits: { access: 'write', undo: 'none', effects: [] },
    };
    // @ts-expect-error a method without traits
    const noTraits: ApiMethodSpec = { ...base };
    // @ts-expect-error a write without undo
    const noUndo: ApiMethodTraits = { access: 'write', effects: [] };
    // @ts-expect-error a write without effects
    const noEffects: ApiMethodTraits = { access: 'write', undo: 'none' };
    // @ts-expect-error an unknown effect
    const badEffect: ApiMethodTraits = { access: 'write', undo: 'none', effects: ['nope'] };
    expect([read, write, noTraits, noUndo, noEffects, badEffect]).toHaveLength(6);
  });
});
