/**
 * The scripts methods of the external API (SB06, decision 0022 E): `scripts.status` says where the
 * project's scripts stand (trust, the safety gate, the loaded generation and component types,
 * unapplied edits, problem counts). Answered by the editor window (the output's `scripts.state`
 * event plus main's trust / gate).
 */
import type { ApiMethodSpec } from './protocol';

export type ScriptsStatusResult = {
  /** The project has `scripts/**\/*.ts` files. */
  hasScripts: boolean;
  /** `allowed` / `denied` (remembered), `unasked`, `asking` (the prompt is open), `env` (no prompt in this build). */
  trust: 'allowed' | 'denied' | 'unasked' | 'asking' | 'env';
  gate: { stopped: boolean; reason: string | null; until: 'play' | 'resume' | null };
  /** The output's last loaded generation (0 = none yet). */
  generation: number;
  loading: boolean;
  /** A file was saved since the load (Play: Restart applies it). */
  changed: boolean;
  /** The component types the last load defined. */
  components: { id: string; file: string }[];
  /** `load` = problems of the last load (syntax, imports, top-level throws); `runtime` = hook exceptions of the current run. */
  diagnostics: { load: number; runtime: number };
};

export const SCRIPTS_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'scripts.status',
    target: 'editor',
    traits: { access: 'read' },
    summary:
      'Where the project scripts (scripts/**/*.ts) stand: hasScripts, trust (allowed / denied / unasked / asking / env), gate (stopped + reason: a hang or crash loop stopped them), generation, loading, changed (saved since the load: Restart applies), components ({id, file}) and diagnostics counts ({load, runtime}; read them with diagnostics.get stage Script).',
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: [
        'hasScripts',
        'trust',
        'gate',
        'generation',
        'loading',
        'changed',
        'components',
        'diagnostics',
      ],
      properties: {
        hasScripts: { type: 'boolean' },
        trust: { enum: ['allowed', 'denied', 'unasked', 'asking', 'env'] },
        gate: {
          type: 'object',
          required: ['stopped', 'reason', 'until'],
          properties: {
            stopped: { type: 'boolean' },
            reason: { type: ['string', 'null'] },
            until: { enum: ['play', 'resume', null] },
          },
        },
        generation: { type: 'integer' },
        loading: { type: 'boolean' },
        changed: { type: 'boolean' },
        components: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'file'],
            properties: { id: { type: 'string' }, file: { type: 'string' } },
          },
        },
        diagnostics: {
          type: 'object',
          required: ['load', 'runtime'],
          properties: { load: { type: 'integer' }, runtime: { type: 'integer' } },
        },
      },
    },
  },
];
