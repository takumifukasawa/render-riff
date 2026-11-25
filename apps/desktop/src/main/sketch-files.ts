import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const SKETCH_FILE = 'acceleration.glsl';

/** Valid default for the template signature `vec3 acceleration(vec3, vec3, float)`. */
export const DEFAULT_ACCELERATION = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    // Swirl around the Y axis with a little drag.
    vec3 swirl = vec3(-position.z, 0.0, position.x) * 0.5;
    return swirl - velocity * 0.1;
}
`;

const NAME_RE = /^[A-Za-z0-9_-]+$/;

export interface SketchChange {
  name: string;
  text: string;
}

/**
 * Reads/writes `<root>/<name>/acceleration.glsl` and reports external edits.
 * Echo suppression: a change event is reported only if the file content differs from the
 * last content this service loaded or wrote.
 */
export class SketchFiles {
  private readonly lastKnown = new Map<string, string>();
  private readonly watchers = new Map<string, { watcher: FSWatcher; timer?: NodeJS.Timeout }>();

  constructor(
    private readonly root: string,
    private readonly debounceMs = 100,
  ) {}

  private dir(name: string): string {
    if (!NAME_RE.test(name)) throw new Error(`invalid sketch name: ${name}`);
    return join(this.root, name);
  }

  private file(name: string): string {
    return join(this.dir(name), SKETCH_FILE);
  }

  /** Load the sketch; the default sketch is created if it does not exist yet. */
  async load(name: string): Promise<string> {
    let text: string;
    try {
      text = await readFile(this.file(name), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || name !== 'default') throw e;
      text = DEFAULT_ACCELERATION;
      await this.writeAtomic(name, text);
    }
    this.lastKnown.set(name, text);
    return text;
  }

  async save(name: string, text: string): Promise<void> {
    // Record before writing so the watcher echo is recognised.
    this.lastKnown.set(name, text);
    await this.writeAtomic(name, text);
  }

  private async writeAtomic(name: string, text: string): Promise<void> {
    await mkdir(this.dir(name), { recursive: true });
    const tmp = `${this.file(name)}.${process.pid}.tmp`;
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, this.file(name));
  }

  /** Watch the sketch directory (survives editors that save via rename). Returns a disposer. */
  async watch(name: string, onChange: (change: SketchChange) => void): Promise<() => void> {
    const dir = this.dir(name);
    await mkdir(dir, { recursive: true });
    this.unwatch(name);
    const entry: { watcher: FSWatcher; timer?: NodeJS.Timeout } = {
      watcher: watch(dir, (_event, filename) => {
        if (filename && filename !== SKETCH_FILE) return;
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => void this.check(name, onChange), this.debounceMs);
      }),
    };
    this.watchers.set(name, entry);
    return () => this.unwatch(name);
  }

  private async check(name: string, onChange: (change: SketchChange) => void): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.file(name), 'utf8');
    } catch {
      return; // mid-rename or deleted: wait for the next event
    }
    if (this.lastKnown.get(name) === text) return;
    this.lastKnown.set(name, text);
    onChange({ name, text });
  }

  private unwatch(name: string): void {
    const entry = this.watchers.get(name);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.watcher.close();
    this.watchers.delete(name);
  }

  dispose(): void {
    for (const name of [...this.watchers.keys()]) this.unwatch(name);
  }
}
