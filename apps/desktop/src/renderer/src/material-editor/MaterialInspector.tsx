/**
 * EDITOR window (M3c, plan f4-m3-materials.md D9): the Inspector while a material file is selected:
 * the file, its shader, how many meshes use it, one row per value
 * (MaterialRow.tsx) and per texture (TextureRow.tsx). It shows
 * the page's document store (page.ts); the file and its history are the output window's.
 */
import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import {
  MATERIALS_DIR,
  MAX_MATERIAL_FILES,
  entitiesOfMaterial,
  primaryType,
} from '@render-riff/scene';
import type { MaterialGetResult } from '../../../shared/api/methods-material';
import { materialPath } from '../../../shared/project-material-refs';
import type { TextureSnapshot } from '../../../shared/texture-files';
import { subscribeDocEdit, type DocEditState } from '../doc-edit/store';
import type { MaterialsReport } from '../host/protocol/material-report';
import { Note, Readout, Row } from '../inspector/controls';
import { getInspectorStore, isSectionOpen, useInspectorState } from '../inspector/inspector-state';
import { Button, Section, Tooltip } from '../kit';
import { OpenDocButton } from '../scripts/OpenDocButton';
import { useMaterialsReport } from '../scene/editor-materials';
import { useEditorScene } from '../scene/use-editor-scene';
import { StartOutputButton } from '../ui/StartOutputButton';
import { isTimelineHeld, pageMaterialLive, subscribeMaterialLive, type MaterialLive } from './live';
import { MaterialValueRow } from './MaterialRow';
import { liveFieldOf, materialRows, overMaterialLimit, UV_SCALE_ROW } from './model';
import { openMaterialShader } from './open-material';
import { pageMaterialEdit, type MaterialEditStore } from './page';
import { textureRows } from './texture-rows';
import { MaterialTextureRow } from './TextureRow';
import { useTextureFiles } from './use-texture-files';
import './material-editor.css';

/** A collapsible section; its open state is remembered like the other Inspector sections. */
function ScreenSection(p: { id: string; title: string; children: ReactNode }) {
  const open = isSectionOpen(useInspectorState(), p.id);
  return (
    <Section
      title={p.title}
      open={open}
      onOpenChange={(v) => getInspectorStore().setOpen(p.id, v)}
      testId={`inspector-section-${p.id}`}
    >
      {open && p.children}
    </Section>
  );
}

function Name({ text, testId }: { text: string; testId: string }) {
  return (
    <Tooltip text={text} ifTruncated>
      <span className="rr-readout rr-truncate rr-material-name" data-testid={testId}>
        {text}
      </span>
    </Tooltip>
  );
}

function ShaderRow({ shader, report }: { shader: string; report: MaterialsReport | null }) {
  // the editor has a function for the shaders of the materials in use only
  const listed = report?.files.includes(shader) === true;
  return (
    <div className="rr-row">
      <Name text={shader} testId="material-shader" />
      <Button
        data-testid="material-shader-open"
        disabled={!listed}
        tip={
          listed
            ? `Edit ${MATERIALS_DIR}/${shader} in the Code tab`
            : 'The Code tab lists the shaders of materials in use: give this one to a mesh or an SDF object first'
        }
        onClick={() => openMaterialShader(shader)}
      >
        Open
      </Button>
    </div>
  );
}

const countText = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const usersText = (users: number, sdfs: number): string =>
  [
    ...(sdfs === 0 || users > sdfs ? [countText(users - sdfs, 'mesh', 'meshes')] : []),
    ...(sdfs === 0 ? [] : [countText(sdfs, 'SDF object', 'SDF objects')]),
  ].join(', ');

/** What there is instead of values. */
function Status({ st }: { st: DocEditState<MaterialGetResult> }) {
  if (st.status === 'unlinked')
    return (
      <div className="rr-material-empty" data-testid="material-unlinked">
        <Readout>Output not running</Readout>
        <Readout muted>Materials are edited in the output window. Start it to edit.</Readout>
        <StartOutputButton />
      </div>
    );
  if (st.status === 'error')
    return (
      <div className="rr-material-empty" data-testid="material-error">
        <Readout>Cannot open the material</Readout>
        <Readout muted>{st.notice}</Readout>
      </div>
    );
  return (
    <div className="rr-material-empty" data-testid="material-loading">
      <Readout muted>Loading…</Readout>
    </div>
  );
}

const REFUSED = { apply: 'Edit', undo: 'Undo', redo: 'Redo' } as const;

function Problems({ st }: { st: DocEditState<MaterialGetResult> }) {
  const problems = st.copy?.problems ?? [];
  return (
    <>
      {st.notice !== null && st.status !== 'error' && (
        <Note tone="error" testId="material-notice">
          {st.refused ? `${REFUSED[st.refused]} not applied: ${st.notice}` : st.notice}
        </Note>
      )}
      {st.warnings.map((w) => (
        <Note key={w}>{w}</Note>
      ))}
      {problems.length > 0 && (
        <Note tone="error" testId="material-problems">
          {st.status === 'bad' && 'The file is not valid. Fix it to edit the values.'}
          {problems.map((t) => (
            <span key={t} className="rr-material-problem">
              {t}
            </span>
          ))}
        </Note>
      )}
      {st.status === 'bad' && st.name !== null && <OpenDocButton file={materialPath(st.name)} />}
    </>
  );
}

export function MaterialView(p: {
  id: string;
  store: MaterialEditStore;
  live: MaterialLive;
  /** Meshes and SDF objects of the open scene that use it, and how many of them are SDF objects. */
  users: number;
  sdfUsers?: number;
  report: MaterialsReport | null;
  /** The images of `textures/` (null: not known). */
  images?: TextureSnapshot | null;
}) {
  const { id, store, live } = p;
  const st = useSyncExternalStore(
    (cb) => subscribeDocEdit(store, cb),
    () => store.state,
  );
  useSyncExternalStore(
    (cb) => subscribeMaterialLive(live, cb),
    () => live.revision,
  );
  // (the store follows the selection: for one render it can hold the one before)
  const copy = st.name === id ? st.copy : null;
  const rows = useMemo(() => (copy ? materialRows(copy) : []), [copy]);
  const textures = useMemo(() => (copy ? textureRows(copy) : []), [copy]);
  const driven = [...rows, UV_SCALE_ROW]
    .filter((r) => isTimelineHeld(live, id, liveFieldOf(r)))
    .map((r) => r.label);
  const { shader } = (copy?.material ?? {}) as { shader?: string };
  return (
    <div className="bg-vj-panel text-vj-panel-fg min-h-full text-xs" data-slot="inspector">
      <ScreenSection id="material" title="Material">
        <Row label="File" rowKey="material-file">
          <Name text={`${id}.material.json`} testId="material-file" />
        </Row>
        <Row label="Shader" rowKey="material-shader">
          {shader === undefined ? (
            <Readout muted testId="material-shader">
              {copy?.status === 'ok' ? 'None (built-in look)' : '-'}
            </Readout>
          ) : (
            <ShaderRow shader={shader} report={p.report} />
          )}
        </Row>
        <Row
          label="Used by"
          rowKey="material-users"
          title="Objects of the open scene drawn with it. An edit changes all of them."
        >
          <Readout testId="material-users">{usersText(p.users, p.sdfUsers ?? 0)}</Readout>
        </Row>
        <Row label="Driven by timeline" rowKey="material-driven">
          <Readout
            muted
            truncate
            testId="material-driven"
            tip="The timeline drives these values while it plays or previews: read-only here (edit the timeline instead)."
          >
            {driven.join(', ') || 'None'}
          </Readout>
        </Row>
        {overMaterialLimit(id, p.users, p.report) && (
          <Note tone="error" testId="material-over-limit">
            Not drawn: the scene uses more than {MAX_MATERIAL_FILES} material files. An edit is
            saved but does not show until the scene uses fewer.
          </Note>
        )}
        <Problems st={st} />
      </ScreenSection>
      {copy === null ? (
        <Status st={st.name === id ? st : { ...st, status: 'loading' }} />
      ) : (
        copy.status === 'ok' && (
          <>
            <ScreenSection id="material-values" title="Values">
              {rows.map((row) => (
                <MaterialValueRow key={`${id}/${row.name}`} {...{ store, st, live, row }} />
              ))}
            </ScreenSection>
            <ScreenSection id="material-textures" title="Textures">
              {textures.map((row) => (
                <MaterialTextureRow
                  key={`${id}/${row.name}`}
                  {...{ store, st, row, images: p.images ?? null }}
                />
              ))}
              <MaterialValueRow {...{ store, st, live, row: UV_SCALE_ROW }} />
            </ScreenSection>
          </>
        )
      )}
    </div>
  );
}

/** The screen of the selected material `id`. */
export function MaterialInspector({ id }: { id: string }) {
  const scene = useEditorScene();
  const report = useMaterialsReport();
  const images = useTextureFiles();
  const users = useMemo(() => entitiesOfMaterial(scene?.scene.entities ?? [], id), [scene, id]);
  return (
    <MaterialView
      id={id}
      store={pageMaterialEdit()}
      live={pageMaterialLive()}
      users={users.length}
      sdfUsers={users.filter((e) => primaryType(e) === 'sdf').length}
      report={report}
      images={images}
    />
  );
}
