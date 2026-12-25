/**
 * EDITOR window (M4R): a new file `materials/<name>.material.json` without values, made by the
 * `material.create` of the API (`doc.call`), so its checks and refusals are the API's. The Project
 * panel's New Material and the Material select of a mesh both use it. Plain functions.
 */
import { uniqueName } from '../../../shared/project-files';
import type { EngineClient } from '../host/transport';

const NEW_MATERIAL_NAME = 'new-material';

/** The first free default name; `taken`: the ids of the project's materials. */
export function freeMaterialName(taken: Iterable<string>): string {
  const used = new Set([...taken].map((x) => x.toLowerCase()));
  return uniqueName(NEW_MATERIAL_NAME, '', (n) => used.has(n));
}

export async function createMaterialFile(
  client: Pick<EngineClient, 'request' | 'connected'>,
  name: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!client.connected())
    return { ok: false, reason: 'the output window is not running: start it to make a material' };
  try {
    const params = { name, values: {} };
    const r = await client.request('doc.call', { api: 'material', method: 'create', params });
    return r.ok ? { ok: true } : { ok: false, reason: r.error.message };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
