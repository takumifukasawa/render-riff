/** What the output has of a project document that names a shader (`post/`, `materials/`). */
export type ShaderDocState = {
  /**
   * `pending`: a change of its files is not in the picture yet; `waiting`: over the limit;
   * `unused`: nothing draws with it; `failed`: its file, its shader or its draw fails (`errors`;
   * what drew before may still draw).
   */
  state: 'pending' | 'waiting' | 'unused' | 'failed' | 'ready';
  /** Of its shader's live pipeline (null: none yet). */
  revision: number | null;
  errors: string[];
  /** Values that are ignored, params that cannot be live. */
  warnings: string[];
};
