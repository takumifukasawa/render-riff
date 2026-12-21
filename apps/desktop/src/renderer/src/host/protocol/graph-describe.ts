/**
 * F3 `graph.describe` reply as a plain DTO (decision 0030 §4 C4: the protocol imports no renderer
 * types). The output side's `HostGraphJSON` (`host/graph-describe.ts`, `GraphJSON` of
 * `@render-riff/render-graph` + host fields) and the panel's (`render-graph-view/model.ts`) have
 * this shape except `passes[].source`: here the shader files are tagged with their language (C5: no
 * shader-language identifiers in editor-visible code); `graphDescribeOf` converts.
 * `graph-describe.test.ts` checks the rest both ways at the type level.
 */

/** Shader source the host knows of a pass. */
export type GraphDescribeSource = {
  /** Built-in shader files (repo-relative) with their shader language. */
  shaders?: Array<{ language: string; path: string }>;
  /** Editable user functions the pass runs (ids of the editor's function registry). */
  functions?: string[];
};

export type GraphDescribeRect = { x: number; y: number; width: number; height: number };
export type GraphDescribeSize = { width: number; height: number };

export type GraphDescribeResource =
  | {
      kind: 'texture';
      name: string;
      format: string;
      /** `{scale}` = relative to the view's render size; else fixed pixels. */
      size: { scale: number } | { width: number; height: number };
      mips: number | 'full';
      usage: string[];
      scope: 'view' | 'global';
      external: boolean;
    }
  | { kind: 'buffer'; name: string; size: number; usage: string[]; scope: 'view' | 'global' };

export type GraphDescribePass = {
  name: string;
  queue: string;
  reads: string[];
  writes: string[];
  /** The views the pass is limited to; null = every view. */
  views: string[] | null;
  enabled: boolean;
  /** Disabled after an encode failure. */
  failed: boolean;
  phases?: Array<'compute' | 'encode'>;
  error?: {
    phase: 'prepareFrame' | 'compute' | 'prepare' | 'encode' | 'afterSubmit';
    message: string;
    count: number;
  };
  /** Absent = not described. */
  source?: GraphDescribeSource;
};

export type GraphDescribeView = {
  name: string;
  resolution: GraphDescribeSize;
  scale: number;
  renderSize: GraphDescribeSize;
  queues: string[] | null;
  exclude: string[];
  /** Passes the view ran last, in order (empty for a view that never ran). */
  passes: string[];
  activeScale?: number;
  active?: GraphDescribeRect;
  /** The view was in the host's last rendered frame. */
  ranLastFrame: boolean;
  /** Renders on every n-th host frame. */
  divisor: number;
  /** Takes part in dynamic resolution now. */
  dynamic: boolean;
};

export type GraphDescribe = {
  version: 1;
  queues: string[];
  resources: GraphDescribeResource[];
  passes: GraphDescribePass[];
  /** Every registered view, in registration order. */
  views: GraphDescribeView[];
  issues?: { errors: string[]; warnings: string[] };
};
