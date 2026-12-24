/**
 * F6-6: the web player's compiler. The player ships no shader compiler: every compile request the
 * output side sends is answered from the export's shader table (`shaders.json`, F6-3), looked up
 * by `shaderKey(req)`. A request whose key is not in the table answers with a host error naming the
 * shader (the output's existing hostError path: that function does not run) and is reported to
 * the page (`onMissing`), so a missing entry is never a silent black frame.
 */
import type { CompileRequest, CompileResponse } from '../../desktop/src/shared/compiler-protocol';
import {
  EXPORT_SHADERS_FILE,
  shaderKey,
  shaderTargetOf,
  type ShaderTableEntry,
} from '../../desktop/src/shared/export/shader-table';

export type ShaderTable = Record<string, ShaderTableEntry>;

/** A compile request with no table entry: `shader` = `<kind>/<id>`, `source` = its sketch path. */
export type MissingShader = { shader: string; source: string };

export type TableCompiler = {
  compile(req: CompileRequest): Promise<CompileResponse>;
  restart(): Promise<void>;
};

const NO_TIMING = { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 };

export function createTableCompiler(
  table: ShaderTable,
  onMissing: (m: MissingShader) => void,
): TableCompiler {
  return {
    async compile(req) {
      const base = {
        sketchPath: req.sketchPath,
        fragmentId: req.fragmentId,
        revision: req.revision,
      };
      const entry = table[await shaderKey(req)];
      if (!entry) {
        const { kind, id } = shaderTargetOf(req.fragmentId);
        const shader = `${kind}/${id}`;
        onMissing({ shader, source: req.sketchPath });
        return {
          ...base,
          result: null,
          hostError: `shader ${shader} (${req.sketchPath}) is not in the export's ${EXPORT_SHADERS_FILE}: export the scene again`,
          timing: NO_TIMING,
          wasmLoads: 0,
        };
      }
      return {
        ...base,
        result: {
          ok: true,
          wgsl: entry.text,
          map: [...entry.map],
          diagnostics: [],
          assembledGlsl: '',
          fragments: [],
          ...(entry.material ? { material: entry.material } : {}),
          ...(entry.post ? { post: entry.post } : {}),
        },
        hostError: null,
        timing: NO_TIMING,
        wasmLoads: 0,
        ...(entry.vfxModule ? { vfxModule: entry.vfxModule } : {}),
      };
    },
    async restart() {},
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The table of a `shaders.json` body (the `export.shaders` result); null when it is not one. */
export function parseShaderTable(raw: unknown): ShaderTable | null {
  if (!isRecord(raw) || !isRecord(raw['table'])) return null;
  return raw['table'] as ShaderTable;
}
