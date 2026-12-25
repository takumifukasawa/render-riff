/**
 * M4R: a material or post file renamed in the Project panel: the output window alone knows its undo
 * steps and the live values that are not saved, so it is asked to carry them over (`doc.rename`,
 * host/doc-rename.ts). Without an output there are none. Plain function.
 */
import { renamedParams } from '../../../shared/project-doc-folders';
import type { RenamedItem } from '../../../shared/project-rename-refs';
import type { EngineClient } from '../host/transport';

export async function moveRenamedDoc(
  item: RenamedItem,
  client: Pick<EngineClient, 'request' | 'connected'>,
  failed: (message: string) => void,
): Promise<void> {
  if (!renamedParams(item) || !client.connected()) return;
  await client
    .request('doc.rename', item)
    .catch((e: unknown) =>
      failed(
        `${item.to}: its undo steps and unsaved live values were not carried over (${String(e)})`,
      ),
    );
}
