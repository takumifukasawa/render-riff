/**
 * Shared GPU resources between passes (decision 0009 "shared-buffer contract"; reused for the
 * 0007 skeleton buffers later). One pass **provides** a named buffer (e.g. the 3D grid's
 * `field.density`); other passes **use** it. Both sides state the layout they were written
 * against: element size in bytes, a layout tag (the element's meaning, e.g.
 * `u32 fixed-point density x256`), a version and the buffer kind. The registry compares every
 * user's expectation with the provider's declaration **when the second of the two registers**
 * and throws `SharedResourceMismatchError` naming both sides. A silent stride mismatch (LiMixer's
 * skeleton buffer, the counter-example) can therefore never reach a draw.
 *
 * The declaration is CPU-side and registered up front (constructor time); the GPU buffer is
 * attached later (`provide`, on the provider's first `prepare` with the host's device) and may
 * be replaced (device loss, resize): users read `get(name)` each frame and rebuild bind groups
 * when `generation` changes. No WebGPU calls here (pure, testable in Node).
 */

export type SharedBufferKind = 'storage' | 'uniform';
export type SharedAccess = 'read' | 'write' | 'read-write';

/** What both sides agree on. All four fields must match exactly. */
export interface SharedBufferLayout {
  /** Bytes per element (array stride for storage, struct size for a uniform). */
  elementBytes: number;
  /** Meaning of one element (free text compared exactly, e.g. `u32 fixed-point density x256`). */
  layout: string;
  /** Bumped by the provider whenever the meaning or packing changes. */
  version: number;
  kind: SharedBufferKind;
}

export interface SharedBufferDecl extends SharedBufferLayout {
  /** Global name, `<owner>.<resource>` (`field.density`, `field.grid`, `skeleton.joints`). */
  name: string;
  /** Who provides it (pass / package name), for error messages. */
  provider: string;
  /** Element count the provider allocates (may change with `provide`). */
  elements: number;
  /** Free-text description (docs / debug listing). */
  description?: string;
}

export interface SharedBufferExpect extends SharedBufferLayout {
  name: string;
  access: SharedAccess;
  /** The user needs at least this many elements (checked at `provide` time too). */
  minElements?: number;
}

export interface SharedBufferState {
  decl: SharedBufferDecl;
  /** null until the provider attached a GPU buffer (first prepare). */
  buffer: GPUBuffer | null;
  elements: number;
  /** Bumped on every `provide` (rebuild bind groups when it changes). */
  generation: number;
}

export interface SharedUse {
  readonly user: string;
  readonly expect: SharedBufferExpect;
  /** Current state; null when nobody declared the resource (yet). */
  get(): SharedBufferState | null;
  /** Unregisters this use. */
  release(): void;
}

export type SharedResourceMismatchError = Error & {
  name: 'SharedResourceMismatchError';
  readonly resource: string;
  readonly problems: readonly string[];
};

export function createSharedResourceMismatchError(
  resource: string,
  problems: readonly string[],
): SharedResourceMismatchError {
  const e = new Error(
    `shared resource "${resource}": ${problems.join('; ')}`,
  ) as unknown as SharedResourceMismatchError & { resource: string; problems: readonly string[] };
  e.name = 'SharedResourceMismatchError';
  e.resource = resource;
  e.problems = problems;
  return e;
}

export function isSharedResourceMismatchError(e: unknown): e is SharedResourceMismatchError {
  return e instanceof Error && e.name === 'SharedResourceMismatchError' && 'resource' in e;
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

function checkLayout(where: string, l: SharedBufferLayout): string[] {
  const p: string[] = [];
  if (!Number.isInteger(l.elementBytes) || l.elementBytes <= 0 || l.elementBytes % 4 !== 0)
    p.push(`${where}: elementBytes must be a positive multiple of 4 (got ${l.elementBytes})`);
  if (typeof l.layout !== 'string' || l.layout.length === 0)
    p.push(`${where}: layout must be a non-empty string`);
  if (!Number.isInteger(l.version) || l.version < 1)
    p.push(`${where}: version must be an integer >= 1 (got ${l.version})`);
  if (l.kind !== 'storage' && l.kind !== 'uniform')
    p.push(`${where}: kind must be "storage" or "uniform"`);
  return p;
}

/** Differences between a provider's declaration and a user's expectation (empty = compatible). */
export function compareShared(
  decl: SharedBufferDecl,
  user: string,
  e: SharedBufferExpect,
): string[] {
  const p: string[] = [];
  const who = `${decl.provider} provides`;
  const exp = `${user} expects`;
  if (decl.version !== e.version) p.push(`version: ${who} v${decl.version}, ${exp} v${e.version}`);
  if (decl.elementBytes !== e.elementBytes)
    p.push(`elementBytes: ${who} ${decl.elementBytes}, ${exp} ${e.elementBytes}`);
  if (decl.layout !== e.layout) p.push(`layout: ${who} "${decl.layout}", ${exp} "${e.layout}"`);
  if (decl.kind !== e.kind) p.push(`kind: ${who} ${decl.kind}, ${exp} ${e.kind}`);
  if (decl.kind === 'uniform' && e.access !== 'read')
    p.push(`access: ${user} wants ${e.access} on a uniform (read only)`);
  if (e.minElements !== undefined && decl.elements < e.minElements)
    p.push(`elements: ${who} ${decl.elements}, ${exp} at least ${e.minElements}`);
  return p;
}

interface Entry {
  state: SharedBufferState | null;
  uses: Set<SharedUse>;
}

/**
 * Host-owned registry of shared buffers (one per render host, like the `PassRegistry`).
 * Providers `declareSharedResource` + `provideSharedResource`; users `acquireSharedResource`. Every
 * mismatch throws at registration.
 */
export type SharedResourceRegistry = {
  readonly entries: Map<string, Entry>;
};

export function createSharedResourceRegistry(): SharedResourceRegistry {
  return { entries: new Map() };
}

function entryOf(reg: SharedResourceRegistry, name: string): Entry {
  let e = reg.entries.get(name);
  if (!e) {
    e = { state: null, uses: new Set() };
    reg.entries.set(name, e);
  }
  return e;
}

/**
 * Declare a provided resource. Throws when the name is taken, the declaration is malformed, or
 * an already registered user expects something else. Returns the undeclare function.
 */
export function declareSharedResource(
  reg: SharedResourceRegistry,
  decl: SharedBufferDecl,
): () => void {
  const problems = checkLayout(`${decl.provider} declaration`, decl);
  if (!NAME_RE.test(decl.name))
    problems.push(`name must be "<owner>.<resource>" identifiers (got "${decl.name}")`);
  if (!Number.isInteger(decl.elements) || decl.elements < 1)
    problems.push(`elements must be an integer >= 1 (got ${decl.elements})`);
  if (problems.length) throw createSharedResourceMismatchError(decl.name, problems);
  const e = entryOf(reg, decl.name);
  if (e.state)
    throw createSharedResourceMismatchError(decl.name, [
      `already provided by ${e.state.decl.provider}; ${decl.provider} cannot provide it too`,
    ]);
  for (const u of e.uses) problems.push(...compareShared(decl, u.user, u.expect));
  if (problems.length) throw createSharedResourceMismatchError(decl.name, problems);
  e.state = { decl: { ...decl }, buffer: null, elements: decl.elements, generation: 0 };
  return () => undeclare(reg, decl.name, decl.provider);
}

function undeclare(reg: SharedResourceRegistry, name: string, provider: string): void {
  const e = reg.entries.get(name);
  if (e?.state?.decl.provider === provider) e.state = null;
}

/**
 * Attach (or replace) the GPU buffer of a declared resource. `elements` may change (resize);
 * users with `minElements` above it make this throw.
 */
export function provideSharedResource(
  reg: SharedResourceRegistry,
  name: string,
  buffer: GPUBuffer | null,
  elements?: number,
): SharedBufferState {
  const e = reg.entries.get(name);
  if (!e?.state)
    throw createSharedResourceMismatchError(name, ['provide() before declare() (not declared)']);
  const n = elements ?? e.state.elements;
  const problems: string[] = [];
  const next = { ...e.state.decl, elements: n };
  for (const u of e.uses) problems.push(...compareShared(next, u.user, u.expect));
  if (problems.length) throw createSharedResourceMismatchError(name, problems);
  e.state = {
    decl: next,
    buffer,
    elements: n,
    generation: e.state.generation + 1,
  };
  return e.state;
}

/**
 * Register a user. Throws when the provider is already declared and differs, or when the
 * expectation is malformed. A use registered before the provider is checked at `declare`.
 */
export function acquireSharedResource(
  reg: SharedResourceRegistry,
  user: string,
  expect: SharedBufferExpect,
): SharedUse {
  const problems = checkLayout(`${user} expectation`, expect);
  if (!['read', 'write', 'read-write'].includes(expect.access))
    problems.push(`${user} expectation: access must be read | write | read-write`);
  if (problems.length) throw createSharedResourceMismatchError(expect.name, problems);
  const e = entryOf(reg, expect.name);
  if (e.state) {
    const p = compareShared(e.state.decl, user, expect);
    if (p.length) throw createSharedResourceMismatchError(expect.name, p);
  }
  const frozen = { ...expect };
  const u: SharedUse = {
    user,
    expect: frozen,
    get: () => getSharedResource(reg, frozen.name),
    release: () => releaseSharedUse(reg, u),
  };
  e.uses.add(u);
  return u;
}

/** @internal */
export function releaseSharedUse(reg: SharedResourceRegistry, u: SharedUse): void {
  reg.entries.get(u.expect.name)?.uses.delete(u);
}

export function getSharedResource(
  reg: SharedResourceRegistry,
  name: string,
): SharedBufferState | null {
  return reg.entries.get(name)?.state ?? null;
}

/** Every declared resource with its users (debug listing / docs). */
export function listSharedResources(
  reg: SharedResourceRegistry,
): { decl: SharedBufferDecl; users: { user: string; access: SharedAccess }[] }[] {
  const out = [];
  for (const e of reg.entries.values()) {
    if (!e.state) continue;
    out.push({
      decl: { ...e.state.decl },
      users: [...e.uses].map((u) => ({ user: u.user, access: u.expect.access })),
    });
  }
  return out;
}
