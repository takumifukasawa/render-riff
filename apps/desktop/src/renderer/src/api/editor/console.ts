/**
 * The editor window's Console methods of the external API (AI03, decision 0021 C): `console.read`
 * (a monotonic id cursor over the bounded log) and `api.log` (main reports each external call;
 * one Console line, source `api`). Read-only except for that one line.
 */
import type {
  ApiLogParams,
  ConsoleReadParams,
  ConsoleReadResult,
} from '../../../../shared/api/methods-document';
import { createApiError } from '../../../../shared/api/protocol';
import { appendConsoleLog, type ConsoleLevel, type ConsoleLog } from '../../console/console-log';

const RANK: Record<ConsoleLevel, number> = { info: 0, warn: 1, error: 2 };

function parseReadParams(params: unknown): { after: number | null; level: ConsoleLevel | null } {
  const p = (typeof params === 'object' && params !== null ? params : {}) as Record<
    string,
    unknown
  >;
  const after = p['after'];
  if (after !== undefined && (!Number.isInteger(after) || (after as number) < 0))
    throw createApiError('invalid', 'after must be a line id (a non-negative integer)', {
      path: ['after'],
    });
  const level = p['level'];
  if (level !== undefined && !(typeof level === 'string' && level in RANK))
    throw createApiError('invalid', 'level must be info, warn or error', { path: ['level'] });
  return {
    after: (after as number | undefined) ?? null,
    level: (level as ConsoleLevel | undefined) ?? null,
  };
}

/**
 * Lines with `id > after` (all kept lines without a cursor), at least `level` (a minimum
 * severity). `next` is the newest id in the log (also when `level` hides it), so the cursor
 * always moves on. `dropped` = lines the log already forgot after the cursor (0 without one).
 */
export function consoleRead(log: ConsoleLog, params: unknown): ConsoleReadResult {
  const { after, level } = parseReadParams(params as ConsoleReadParams | undefined);
  const next = log.nextId - 1;
  const oldest = log.lines[0]?.id ?? log.nextId;
  const dropped = after === null ? 0 : Math.max(0, oldest - after - 1);
  const lines = log.lines
    .filter(
      (l) => (after === null || l.id > after) && (level === null || RANK[l.level] >= RANK[level]),
    )
    .map((l) => ({ id: l.id, time: l.time, level: l.level, source: l.source, message: l.message }));
  return { lines, next, dropped };
}

/** `api.log`: one Console line for one external call (a failed one is a warning). */
export function apiLog(log: ConsoleLog, params: unknown): null {
  const p = params as Partial<ApiLogParams> | null;
  if (!p || typeof p.method !== 'string' || typeof p.outcome !== 'string')
    throw createApiError('invalid', 'api.log needs method and outcome', { path: ['method'] });
  appendConsoleLog(log, {
    level: p.ok === false ? 'warn' : 'info',
    source: 'api',
    message: `${p.method}: ${p.outcome}`,
  });
  return null;
}
