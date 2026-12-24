/**
 * Engine-side SDF map files (T416, decision 0014 Q20: entities reference shader files). One slot
 * per `sketches/sdf/<file>` the scene references (file-slots.ts: load, last good, retries, limit,
 * crash-loop guard), built by `buildSdfPipeline` (the G-buffer pipeline + its depth-only shadow
 * twin; function id `sdf.<name>`, fragment id `map`, template `fragmentSdf`). Until a file compiled
 * once, its objects are not drawn. A missing file is created from the default sphere, so a scene
 * opened in a fresh session draws its SDF objects without an edit.
 * At most MAX_SDF_MAP_FILES slots (the scene validation cap). When they are full, a file the scene
 * names newly takes the slot of one that neither layer names and whose text is on disk (RD1,
 * file-slots-room.ts); one with an unsaved text keeps its slot.
 */
import { buildSdfPipeline, DEFAULT_SDF_MAP_GLSL } from '@render-riff/render-graph/standard';
import { isSdfMapFile, MAX_SDF_MAP_FILES, SDF_MAP_SKETCH } from '@render-riff/scene';
import { SDF_MAP_FRAGMENT_ID } from '../../../shared/compiler-protocol';
import { sdfMapFileOf, sdfMapFunctionId } from '../functions/function-table';
import {
  createFileSlots,
  type FileSlotFamily,
  type FileSlots,
  type FileSlotsDeps,
  type FileSlotsStats,
} from './file-slots';

export {
  applyFileSlot as applySdfMaps,
  disposeFileSlots as disposeSdfMaps,
  pendingFileSlots as pendingSdfMaps,
  pipelineFileSlot as pipelineSdfMaps,
  releaseFileSlot as releaseSdfMap,
  statsFileSlots as statsSdfMaps,
  swapFileSlots as swapSdfMaps,
  syncFileSlots as syncSdfMaps,
} from './file-slots';

export type SdfMaps = FileSlots;
export type SdfMapsDeps = FileSlotsDeps;
export type SdfMapsStats = FileSlotsStats;

const SDF_MAPS: FileSlotFamily = {
  tag: 'sdf',
  label: 'sdf map',
  folder: SDF_MAP_SKETCH,
  limit: MAX_SDF_MAP_FILES,
  isFile: isSdfMapFile,
  idOf: sdfMapFunctionId,
  fileOf: sdfMapFileOf,
  fragmentIdOf: () => SDF_MAP_FRAGMENT_ID,
  displayPath: (file) => `sketches/${SDF_MAP_SKETCH}/${file}`,
  overLimitMessage: (file) =>
    `too many SDF map files: ${file} is not loaded (limit ${MAX_SDF_MAP_FILES} distinct files)`,
  build: buildSdfPipeline,
  fallback: DEFAULT_SDF_MAP_GLSL,
  fileFirst: false,
  reuseSlots: 'saved',
};

export const createSdfMaps = (d: SdfMapsDeps): SdfMaps => createFileSlots(SDF_MAPS, d);
