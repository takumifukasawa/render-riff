/**
 * UL1: the pure part of the NumberField prototype (NumberFieldNext.tsx). The behaviour follows the
 * Play mock of docs/plans/active/ui-design-research.md (section 7): a bar from 0 for a ranged
 * value, a drag speed that changes continuously with the pointer's height above (faster) or below
 * (slower) the press (UL1e; it was 3 tiers), jump-to-pointer when the press is away from the value
 * line, typed expressions in `x`.
 */

/** A field's value range and steps. A bar is drawn when both `min` and `max` are given. */
export type NumberSpec = {
  min?: number;
  max?: number;
  /** Value change per dragged pixel (no bar) and the base of the ◂ ▸ step. */
  step: number;
  /** Snap interval (snap button / Q). */
  snap: number;
  /** Decimals shown. */
  precision: number;
  /** Shown after the value in a dim grey ("°", "EV"). */
  unit?: string;
};

export type PressMode = 'relative' | 'absolute';
export type BarGeometry = {
  valuePct: number;
  zeroPct: number;
  left: number;
  width: number;
  /** 0 lies inside the range (not at an end): a thin zero line is drawn. */
  showZero: boolean;
};

/** Vertical travel (px) around the press that keeps the speed at x1 (a sideways drag wobbles). */
export const SPEED_DEAD_PX = 6;
/** Vertical travel (px) beyond the dead zone per decade of speed (x10 / x0.1). */
export const SPEED_DECADE_PX = 40;
/** The vertical part of the speed stays within x0.01..x100 (Shift / Alt multiply on top). */
export const SPEED_MAX_EXP = 2;
/** A press within this distance (px) of the value line moves from the current value. */
export const LINE_GRAB_PX = 8;

export const hasRange = (s: NumberSpec): s is NumberSpec & { min: number; max: number } =>
  s.min !== undefined && s.max !== undefined && s.max > s.min;

export function clampValue(s: NumberSpec, v: number): number {
  let r = v;
  if (s.min !== undefined) r = Math.max(s.min, r);
  if (s.max !== undefined) r = Math.min(s.max, r);
  return r;
}

const pctOf = (s: NumberSpec & { min: number; max: number }, v: number) =>
  ((v - s.min) / (s.max - s.min)) * 100;

/** Where the bar and the lines go, in % of the field width; null when the field has no range. */
export function barGeometry(s: NumberSpec, v: number): BarGeometry | null {
  if (!hasRange(s)) return null;
  const valuePct = Math.min(100, Math.max(0, pctOf(s, v)));
  const zeroPct = Math.min(100, Math.max(0, pctOf(s, 0)));
  return {
    valuePct,
    zeroPct,
    left: Math.min(valuePct, zeroPct),
    width: Math.abs(valuePct - zeroPct),
    showZero: zeroPct > 0 && zeroPct < 100,
  };
}

type SpeedMods = { shift?: boolean; alt?: boolean };

/**
 * log10 of the drag speed from the pointer's vertical offset since the press (up = negative dy =
 * faster): 0 within SPEED_DEAD_PX, then one decade per SPEED_DECADE_PX, clamped to ±SPEED_MAX_EXP;
 * Shift adds 1 (x10), Alt subtracts 1 (x0.1).
 */
export function speedExp(dy: number, mods: SpeedMods): number {
  const beyond = Math.max(0, Math.abs(dy) - SPEED_DEAD_PX);
  const v = (-Math.sign(dy) * beyond) / SPEED_DECADE_PX;
  const e = Math.max(-SPEED_MAX_EXP, Math.min(SPEED_MAX_EXP, v));
  const total = e + (mods.shift ? 1 : 0) - (mods.alt ? 1 : 0);
  return total === 0 ? 0 : total; // no -0
}

/**
 * The drag speed with the Shift / Alt part (`keyExp`: +1, -1 or 0). While a scale key is held the
 * speed is exactly that key's factor and the pointer's vertical offset is ignored; with no key it
 * is the vertical rule (`speedExp`).
 */
export function dragExp(dy: number, keyExp: number): number {
  return keyExp !== 0 ? keyExp : speedExp(dy, {});
}

/** The key was just released: the vertical origin moves to the pointer, so the speed starts at x1
 * again instead of jumping to what the pointer's distance from the press would give. */
export const rebasesVertical = (prevKeyExp: number, keyExp: number): boolean =>
  prevKeyExp !== 0 && keyExp === 0;

/** The vertical offset whose vertical rule gives `exp` (inverse of speedExp's vertical part). */
export const dyForSpeedExp = (exp: number): number =>
  exp === 0 ? 0 : -Math.sign(exp) * (SPEED_DEAD_PX + Math.abs(exp) * SPEED_DECADE_PX);

/**
 * The speed of a drag, with its vertical origin (`y0`), the key part last applied and, while Ctrl
 * is held, the vertical speed frozen at the moment Ctrl went down (UL2d3).
 */
export type SpeedState = { y0: number; keyExp: number; frozen: number | null };
export const newSpeedState = (y0: number): SpeedState => ({ y0, keyExp: 0, frozen: null });

/**
 * One step of the speed rule at pointer height `y`. `keyExp` is the Shift / Alt part (+1 / -1 / 0).
 * - Ctrl down (pressed after the drag started): the vertical speed freezes at its current value and
 *   `y` is ignored; Shift / Alt multiply on top of it. Ctrl up: `y0` moves so the vertical rule
 *   yields the frozen speed at `y`, so the speed continues without a jump.
 * - otherwise a scale key alone fixes the speed at its factor (release re-bases to x1), and with no
 *   key the vertical rule applies.
 */
export function speedAt(
  st: SpeedState,
  y: number,
  keyExp: number,
  ctrl: boolean,
): { st: SpeedState; exp: number; frozen: boolean } {
  let { y0, frozen } = st;
  if (ctrl && frozen === null) frozen = speedExp(y - y0, {});
  else if (!ctrl && frozen !== null) {
    y0 = y - dyForSpeedExp(frozen);
    frozen = null;
  } else if (frozen === null && rebasesVertical(st.keyExp, keyExp)) y0 = y;
  const exp = frozen !== null ? frozen + keyExp : dragExp(y - y0, keyExp);
  return { st: { y0, keyExp, frozen }, exp: exp === 0 ? 0 : exp, frozen: frozen !== null };
}

export const speedFactor = (dy: number, mods: SpeedMods): number => 10 ** speedExp(dy, mods);

/** Value change per horizontal pixel at `factor`: a ranged field crosses its range over its width
 * at x1, a free one moves by its step per pixel. */
export function dragRate(s: NumberSpec, widthPx: number, factor: number): number {
  const base = hasRange(s) ? (s.max - s.min) / Math.max(1, widthPx) : s.step;
  return base * factor;
}

/** The drag feedback's tick spacing (px): 8 at x1, half per decade faster, double per decade
 * slower, kept within 3..32 px so the strip stays readable. */
export const tickGap = (exp: number): number => Math.max(3, Math.min(32, 8 * 2 ** -exp));

/** The gauge's range: the vertical speed plus one decade for Shift / Alt (UL2a5), x0.001..x1000. */
export const GAUGE_MAX_EXP = SPEED_MAX_EXP + 1;

/** Where the speed gauge's marker sits on its track: 0 = top (x1000), 0.5 = x1, 1 = bottom
 * (x0.001). */
export const gaugePos = (exp: number): number =>
  (GAUGE_MAX_EXP - Math.max(-GAUGE_MAX_EXP, Math.min(GAUGE_MAX_EXP, exp))) / (2 * GAUGE_MAX_EXP);

/** A press near the value line drags from the value; elsewhere on a bar it jumps to the pointer. */
export function pressMode(
  s: NumberSpec,
  v: number,
  clientX: number,
  rect: { left: number; width: number },
): PressMode {
  if (!hasRange(s)) return 'relative';
  const lineX = rect.left + (pctOf(s, clampValue(s, v)) / 100) * rect.width;
  return Math.abs(clientX - lineX) > LINE_GRAB_PX ? 'absolute' : 'relative';
}

/** The value under the pointer on a ranged field. */
export function valueAtX(s: NumberSpec, clientX: number, rect: { left: number; width: number }) {
  if (!hasRange(s)) return null;
  const f = (clientX - rect.left) / Math.max(1, rect.width);
  return clampValue(s, s.min + f * (s.max - s.min));
}

export const snapTo = (v: number, snap: number): number =>
  snap > 0 ? Math.round(v / snap) * snap : v;

/** Round away float noise (0.1 + 0.2) without losing the shown precision. */
export const tidy = (v: number): number => Math.round(v * 1e6) / 1e6;

/** One ◂ ▸ / ↑↓ step: 1 % of a range, else the step (at least 0.1 for fine steps). */
export function stepSize(s: NumberSpec): number {
  return hasRange(s) ? (s.max - s.min) / 100 : s.step >= 1 ? s.step : 0.1;
}

export function stepValue(s: NumberSpec, v: number, n: number): number {
  return clampValue(s, tidy(v + n * stepSize(s)));
}

/** A focused ↑ ↓ (UL2a5, Tweeq): `step` = ±1 step, `snap` (Shift) = ± the snap interval,
 * `fine` (Alt / Option) = ±0.1 step. */
export function keyStepValue(
  s: NumberSpec,
  v: number,
  dir: 1 | -1,
  size: 'step' | 'snap' | 'fine',
): number {
  if (size === 'snap') return clampValue(s, tidy(v + dir * s.snap));
  return stepValue(s, v, dir * (size === 'fine' ? 0.1 : 1));
}

// --- typed expressions: + - * / % ^ ( ) , numbers, x, pi, e and a few Math functions ---

const FUNCS: Record<string, (...a: number[]) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  abs: Math.abs,
  sqrt: Math.sqrt,
  min: Math.min,
  max: Math.max,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  pow: Math.pow,
  log: Math.log,
  exp: Math.exp,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

type Token = { kind: 'num'; v: number } | { kind: 'id'; v: string } | { kind: 'op'; v: string };

function tokenize(text: string): Token[] | null {
  const out: Token[] = [];
  const re =
    /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)|([a-z_]\w*)|(\*\*|[-+*/%^(),]))/iy;
  let i = 0;
  const t = text.trim();
  while (i < t.length) {
    re.lastIndex = i;
    const m = re.exec(t);
    if (!m) return null;
    i = re.lastIndex;
    if (m[1] !== undefined) out.push({ kind: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ kind: 'id', v: m[2].toLowerCase() });
    else if (m[3] !== undefined) out.push({ kind: 'op', v: m[3] === '**' ? '^' : m[3] });
  }
  return out;
}

type Parser = { toks: Token[]; i: number; x: number };

const peekOp = (p: Parser, ...ops: string[]) => {
  const t = p.toks[p.i];
  return t?.kind === 'op' && ops.includes(t.v) ? t.v : null;
};

function parseExpr(p: Parser): number {
  let v = parseTerm(p);
  for (let op = peekOp(p, '+', '-'); op; op = peekOp(p, '+', '-')) {
    p.i++;
    const r = parseTerm(p);
    v = op === '+' ? v + r : v - r;
  }
  return v;
}

function parseTerm(p: Parser): number {
  let v = parseUnary(p);
  for (let op = peekOp(p, '*', '/', '%'); op; op = peekOp(p, '*', '/', '%')) {
    p.i++;
    const r = parseUnary(p);
    v = op === '*' ? v * r : op === '/' ? v / r : v % r;
  }
  return v;
}

function parseUnary(p: Parser): number {
  const op = peekOp(p, '+', '-');
  if (op) {
    p.i++;
    const v = parseUnary(p);
    return op === '-' ? -v : v;
  }
  const base = parsePrimary(p);
  if (peekOp(p, '^')) {
    p.i++;
    return base ** parseUnary(p);
  }
  return base;
}

function expectOp(p: Parser, op: string) {
  if (!peekOp(p, op)) throw new Error(`expected ${op}`);
  p.i++;
}

function parsePrimary(p: Parser): number {
  const t = p.toks[p.i++];
  if (!t) throw new Error('unexpected end');
  if (t.kind === 'num') return t.v;
  if (t.kind === 'op') {
    if (t.v !== '(') throw new Error(`unexpected ${t.v}`);
    const v = parseExpr(p);
    expectOp(p, ')');
    return v;
  }
  if (t.v === 'x') return p.x;
  const c = CONSTS[t.v];
  if (c !== undefined) return c;
  const f = FUNCS[t.v];
  if (!f) throw new Error(`unknown ${t.v}`);
  expectOp(p, '(');
  const args = [parseExpr(p)];
  while (peekOp(p, ',')) {
    p.i++;
    args.push(parseExpr(p));
  }
  expectOp(p, ')');
  return f(...args);
}

/** The typed text as a finite number (`x` = the current value), or null when it cannot be read. */
export function evalExpression(text: string, x: number): number | null {
  const toks = tokenize(text);
  if (!toks || toks.length === 0) return null;
  const p: Parser = { toks, i: 0, x };
  try {
    const v = parseExpr(p);
    return p.i === toks.length && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}
