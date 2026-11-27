import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
/** A sketch directory holds one file per editable function (T309); this is what a file may be named. */
export const SKETCH_FILE_RE = /^[A-Za-z0-9_-]{1,64}\.(glsl|cube)$/;

interface WatchEntry {
  watcher: FSWatcher;
  listeners: Set<(change: SketchChange) => void>;
  timer?: NodeJS.Timeout;
}

export interface SketchChange {
  name: string;
  /** Absent for the default file (`acceleration.glsl`). */
  file?: string;
  text: string;
}

/**
 * Reads/writes `<root>/<name>/<file>` (default file `acceleration.glsl`; a sketch directory may hold
 * one file per editable function, e.g. `vfx-pointcloud/update.glsl`) and reports external edits.
 * Echo suppression: a change event is reported only if the file content differs from the
 * last content this service loaded or wrote.
 */
export class SketchFiles {
  private readonly lastKnown = new Map<string, string>();
  private readonly watchers = new Map<string, WatchEntry>();
  private readonly writeQueue = new Map<string, Promise<void>>();
  private tmpSeq = 0;

  constructor(
    private readonly root: string,
    private readonly debounceMs = 100,
  ) {}

  private dir(name: string): string {
    if (!NAME_RE.test(name)) throw new Error(`invalid sketch name: ${name}`);
    return join(this.root, name);
  }

  private file(name: string, file: string): string {
    if (file !== SKETCH_FILE && !SKETCH_FILE_RE.test(file))
      throw new Error(`invalid sketch file: ${file}`);
    return join(this.dir(name), file);
  }

  /** Bookkeeping key: the plain name for the default file (as before T309), else `name/file`. */
  private key(name: string, file: string): string {
    this.file(name, file); // validates
    return file === SKETCH_FILE ? name : `${name}/${file}`;
  }

  /**
   * Load a sketch file. The default sketch is created with the template default when missing; any
   * other file is created from `fallback` when given (the renderer knows the function's default
   * text), else the ENOENT error is thrown.
   */
  async load(name: string, file: string = SKETCH_FILE, fallback?: string): Promise<string> {
    let text: string;
    try {
      text = await readFile(this.file(name, file), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      if (name === 'default' && file === SKETCH_FILE) text = DEFAULT_ACCELERATION;
      else if (fallback !== undefined) text = fallback;
      else throw e;
      await this.writeAtomic(name, file, text);
    }
    this.lastKnown.set(this.key(name, file), text);
    return text;
  }

  /** Writes to the same file are serialized so concurrent saves cannot interleave. */
  save(name: string, text: string, file: string = SKETCH_FILE): Promise<void> {
    let key: string;
    try {
      key = this.key(name, file);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    const prev = this.writeQueue.get(key) ?? Promise.resolve();
    const run = prev
      .catch(() => undefined)
      .then(async () => {
        await this.writeAtomic(name, file, text);
        // Only after the rename: the watcher echo of this write is then recognised.
        this.lastKnown.set(key, text);
      });
    this.writeQueue.set(key, run);
    void run.then(
      () => this.clearQueue(key, run),
      () => this.clearQueue(key, run),
    );
    return run;
  }

  private clearQueue(key: string, run: Promise<void>): void {
    if (this.writeQueue.get(key) === run) this.writeQueue.delete(key);
  }

  private async writeAtomic(name: string, file: string, text: string): Promise<void> {
    await mkdir(this.dir(name), { recursive: true });
    const target = this.file(name, file);
    const tmp = `${target}.${process.pid}.${++this.tmpSeq}.tmp`;
    try {
      await writeFile(tmp, text, 'utf8');
      await rename(tmp, target);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }

  /**
   * Watch a sketch file's directory (survives editors that save via rename). One OS watcher per
   * file; every listener is notified. Returns a disposer that removes only this listener.
   */
  async watch(
    name: string,
    onChange: (change: SketchChange) => void,
    file: string = SKETCH_FILE,
  ): Promise<() => void> {
    const dir = this.dir(name);
    const key = this.key(name, file);
    await mkdir(dir, { recursive: true });
    let entry = this.watchers.get(key);
    if (!entry) {
      const created: WatchEntry = {
        listeners: new Set(),
        watcher: watch(dir, (_event, filename) => {
          if (filename && filename !== file) return;
          clearTimeout(created.timer);
          created.timer = setTimeout(() => void this.check(name, file), this.debounceMs);
        }),
      };
      this.watchers.set(key, created);
      entry = created;
    }
    entry.listeners.add(onChange);
    return () => {
      const cur = this.watchers.get(key);
      if (!cur) return;
      cur.listeners.delete(onChange);
      if (cur.listeners.size === 0) this.unwatch(key);
    };
  }

  private async check(name: string, file: string): Promise<void> {
    const key = this.key(name, file);
    let text: string;
    try {
      text = await readFile(this.file(name, file), 'utf8');
    } catch {
      return; // mid-rename or deleted: wait for the next event
    }
    if (this.lastKnown.get(key) === text) return;
    this.lastKnown.set(key, text);
    const change: SketchChange = file === SKETCH_FILE ? { name, text } : { name, file, text };
    for (const l of [...(this.watchers.get(key)?.listeners ?? [])]) l(change);
  }

  private unwatch(key: string): void {
    const entry = this.watchers.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.watcher.close();
    this.watchers.delete(key);
  }

  dispose(): void {
    for (const name of [...this.watchers.keys()]) this.unwatch(name);
  }
}
