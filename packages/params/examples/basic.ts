/**
 * Standalone params example (no app, no DOM): `npm run example -w @render-riff/params`.
 * Declares a small set, drives it like a MIDI knob, saves / applies presets and round-trips JSON.
 */
import { ControlBindings, defineParams, ParamRegistry, ParamSet, PresetBank } from '../src';

export const BLOOM = defineParams('post.bloom', [
  { id: 'intensity', label: 'Intensity', type: 'float', default: 0.8, min: 0, max: 4, midi: true },
  {
    id: 'threshold',
    label: 'Threshold',
    type: 'float',
    default: 1,
    min: 0,
    max: 8,
    step: 0.05,
    midi: true,
  },
  {
    id: 'quality',
    label: 'Quality',
    type: 'enum',
    default: 'high',
    options: ['low', 'high'],
    liveSafe: false,
  },
  { id: 'tint', label: 'Tint', type: 'color', default: [1, 1, 1], group: 'look' },
]);

export function runExample(
  log: (line: string) => void = console.log,
): ParamSet<typeof BLOOM.params> {
  const bloom = new ParamSet(BLOOM);
  bloom.subscribe((c) =>
    log(`changed ${c.id}: ${JSON.stringify(c.previous)} -> ${JSON.stringify(c.value)}`),
  );

  const registry = new ParamRegistry();
  registry.register(bloom);
  const knobs = new Float32Array(2);
  const bindings = new ControlBindings(
    registry,
    ['post.bloom.intensity', 'post.bloom.threshold'],
    knobs,
  );
  knobs[0] = 0.5; // knob 0 moved to the middle -> intensity 2
  bindings.apply(knobs);

  const bank = new PresetBank(BLOOM.id);
  bank.save(bloom, 'bright');
  bloom.reset();
  bank.apply(bloom, 'bright', { liveOnly: true });
  log(`presets: ${JSON.stringify(bank)}`);
  log(`values: ${JSON.stringify(bloom)}`);
  return bloom;
}

const isMain = typeof process !== 'undefined' && process.argv[1]?.endsWith('basic.ts');
if (isMain) runExample();
