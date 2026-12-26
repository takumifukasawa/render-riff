/**
 * EDITOR window (M4U): one texture of a material file: which image of `textures/` it is, or none.
 * The columns are those of a value (MaterialRow.tsx); an image dragged from the Project panel onto
 * the row is taken too.
 */
import type { MaterialGetResult } from '../../../shared/api/methods-material';
import type { TextureSnapshot } from '../../../shared/texture-files';
import { applyDocEdit, type DocEditState } from '../doc-edit/store';
import { Readout, Row } from '../inspector/controls';
import { DropdownMenu, Select } from '../kit';
import { textureDropProps } from '../project/project-dnd';
import type { MaterialEditStore } from './page';
import { NO_TEXTURE, textureEdit, textureView, type TextureRow } from './texture-rows';

export function MaterialTextureRow(p: {
  store: MaterialEditStore;
  st: DocEditState<MaterialGetResult>;
  images: TextureSnapshot | null;
  row: TextureRow;
}) {
  const { store, st, row } = p;
  const { file, options, problem } = textureView(st, p.images, row.name);
  const disabled = st.status !== 'ready';
  const testId = `material-texture-${row.name}`;
  const source = file === '' ? 'none (not in the file)' : 'set in the file';
  const choose = (v: string) => {
    if (v !== file) void applyDocEdit(store, textureEdit(row.name, v));
  };
  const drop = textureDropProps(disabled || row.undeclared ? null : choose);
  return (
    <Row label={row.label} title={row.tip} rowKey={testId}>
      <div className="rr-override rr-material-value" data-default={file === '' || undefined}>
        <span className="rr-override-live" />
        <div className="rr-override-field" data-testid={`${testId}-field`} {...drop}>
          {row.undeclared ? (
            <Readout
              muted
              truncate
              testId={testId}
              tip={
                st.copy?.params
                  ? 'The shader declares no such texture: not used'
                  : 'The shader does not compile: its textures are not known'
              }
            >
              {file}
            </Readout>
          ) : (
            <Select
              testId={testId}
              aria-label={`${row.label} texture`}
              options={options}
              value={file === '' ? NO_TEXTURE : file}
              invalid={problem !== null}
              tip={problem ?? row.tip}
              disabled={disabled}
              onChange={(v) => choose(v === NO_TEXTURE ? '' : v)}
            />
          )}
        </div>
        <DropdownMenu
          variant="ghost"
          className="rr-override-menu"
          data-testid={`${testId}-menu`}
          aria-label={`${row.label} texture: ${source}`}
          tip={source}
          disabled={disabled}
          menuLabel={`${row.label} texture actions`}
          items={[
            {
              id: 'reset',
              label: row.undeclared ? 'Remove from the file' : 'Reset to default',
              testId: 'material-texture-reset',
              ...(file === ''
                ? { enabled: false, reason: 'The file does not set this texture' }
                : { tip: 'Remove the texture from the file; the image stays' }),
            },
          ]}
          onRun={() => choose('')}
        >
          ⋯
        </DropdownMenu>
      </div>
    </Row>
  );
}
