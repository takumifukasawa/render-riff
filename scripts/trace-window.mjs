#!/usr/bin/env node
// CS06: what ran in each process around a dropped frame, from a Chromium trace written by the e2e
// helper `cdpTraceStop` (apps/desktop/e2e/frame-attribution.ts; `CS06_CDP_TRACE=1`).
//   node scripts/trace-window.mjs <file.trace.json> <wallStart> <wallEnd> [minMs=1]
// wallStart / wallEnd: the output page's wall clock (ms since the epoch), as the frame trace logs
// them. Prints, per thread that had anything, the trace events of at least minMs overlapping the
// window (offset from wallStart, duration, name, function / url / GC type when present), nested by
// depth, with the thread's CPU time (`cpu`) where the trace has it: wall >> cpu = the thread was not
// running (descheduled by the OS). The `cs06-sync` TimeStamp event maps the trace clock to the wall clock and names the
// output page's main thread.
import { readFileSync } from 'node:fs';
import process from 'node:process';

const out = (line) => process.stdout.write(`${line}\n`);

const [file, ws, we, minArg] = process.argv.slice(2);
if (!file || !ws || !we) {
  process.stderr.write(
    'usage: node scripts/trace-window.mjs <file.trace.json> <wallStart> <wallEnd> [minMs]\n',
  );
  process.exit(2);
}
const minMs = Number(minArg ?? 1);
const { meta, trace } = JSON.parse(readFileSync(file, 'utf8'));
const events = Array.isArray(trace) ? trace : trace.traceEvents;
const sync = events.find((e) => e.name === 'TimeStamp' && e.args?.data?.message === 'cs06-sync');
if (!sync) throw new Error('no cs06-sync TimeStamp event in the trace');
const toWall = (ts) => meta.syncWall + (ts - sync.ts) / 1000;
const w0 = Number(ws);
const w1 = Number(we);
const names = new Map();
for (const e of events)
  if (e.ph === 'M' && (e.name === 'thread_name' || e.name === 'process_name'))
    names.set(`${e.name}:${e.pid}:${e.name === 'thread_name' ? e.tid : ''}`, e.args?.name);
const label = (e) =>
  `${names.get(`process_name:${e.pid}:`) ?? e.pid}${e.pid === sync.pid ? ' (output)' : ''} / ${names.get(`thread_name:${e.pid}:${e.tid}`) ?? e.tid}`;

// complete events from X and B/E pairs
const spans = [];
const open = new Map();
for (const e of events) {
  if (e.ph === 'X') spans.push({ e, s: e.ts, d: e.dur ?? 0 });
  else if (e.ph === 'B') {
    const k = `${e.pid}:${e.tid}`;
    if (!open.has(k)) open.set(k, []);
    open.get(k).push(e);
  } else if (e.ph === 'E') {
    const b = open.get(`${e.pid}:${e.tid}`)?.pop();
    if (b) spans.push({ e: b, s: b.ts, d: e.ts - b.ts });
  }
}
const detail = (e) => {
  const d = e.args?.data ?? e.args ?? {};
  const bits = [
    d.functionName,
    d.url && String(d.url).split('/').pop(),
    d.type,
    d.message,
    e.args?.type,
  ]
    .filter((x) => x !== undefined && x !== '')
    .map(String);
  return bits.length ? ` [${bits.join(' ')}]` : '';
};
const byThread = new Map();
for (const sp of spans) {
  const a = toWall(sp.s);
  const b = a + sp.d / 1000;
  if (!(a < w1 && b > w0) || sp.d / 1000 < minMs) continue;
  const k = label(sp.e);
  if (!byThread.has(k)) byThread.set(k, []);
  byThread.get(k).push({ a, b, sp });
}
out(`window ${(w1 - w0).toFixed(1)} ms; events >= ${minMs} ms`);
for (const [k, xs] of byThread) {
  out(`\n== ${k}`);
  xs.sort((x, y) => x.a - y.a || y.b - x.b);
  const stack = [];
  for (const x of xs) {
    while (stack.length && stack.at(-1).b <= x.a) stack.pop();
    out(
      `${'  '.repeat(stack.length)}${(x.a - w0).toFixed(1).padStart(7)} +${(x.sp.d / 1000).toFixed(1).padStart(6)}${x.sp.e.tdur === undefined ? '' : ` (cpu ${(x.sp.e.tdur / 1000).toFixed(1)})`}  ${x.sp.e.name}${detail(x.sp.e)}`,
    );
    stack.push(x);
  }
}
