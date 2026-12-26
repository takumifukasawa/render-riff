/**
 * M3b (plan f4-m3-materials.md D9b): the project documents (`material.*`, `post.*`) for the editor window.
 * `doc.call` answers with the functions of the external API, an API error as data; `doc.changed`
 * goes out for every change of a document (`DocCallApis` in host/protocol.ts says when).
 *
 * Changes are heard from three sides: the documents themselves (every call, whoever made it), a
 * watch of their folder (outside edits, also of a file nothing uses), and `material.files` (GLSL
 * applied from the Code tab, which neither of the two sees). Another API = one entry in
 * `DocCallApis`, `DocsOf` and `DOC_APIS`. Plain functions.
 */
import type { PostFile } from '@render-riff/features';
import type { MaterialFile } from '@render-riff/scene';
import { toApiErrorBody } from '../../../../shared/api/protocol';
import type { FolderChange, SketchApi } from '../../../../shared/preload-api';
import type { DocApi, DocCallReply } from '../../host/protocol';
import type { MaterialsReport } from '../../host/protocol/material-report';
import type { EngineClient, EngineEndpoint } from '../../host/transport';
import { bad } from './doc-params';
import {
  followFolderFile,
  subscribeFolderDocs,
  touchFolderDoc,
  type FolderDocs,
} from './folder-docs';
import { MATERIAL_METHODS, type MaterialDocs } from './material';
import { POST_METHODS, type PostDocs } from './post';
import { runDocMethod, type DocMethods } from './shader-docs';

type DocsOf = { material: MaterialDocs; post: PostDocs };
type FileOf = { material: MaterialFile; post: PostFile };

type DocApiEntry<A extends DocApi> = {
  readonly methods: DocMethods<DocsOf[A]>;
  readonly shaderOf: (file: FileOf[A]) => string | undefined;
};
const DOC_APIS: { readonly [A in DocApi]: DocApiEntry<A> } = {
  material: { methods: MATERIAL_METHODS, shaderOf: (f) => f.shader },
  post: { methods: POST_METHODS, shaderOf: (f) => f.shader },
};

/** The documents of each API (null: not available in this window). */
export type DocCallSources = { readonly [A in DocApi]: DocsOf[A] | null };

/** One `doc.call`; never throws, an API error comes back as data. */
export async function runDocCall(
  src: DocCallSources,
  api: string,
  method: string,
  params: unknown,
): Promise<DocCallReply> {
  try {
    if (!Object.hasOwn(DOC_APIS, api))
      throw bad(`unknown document api "${api}" (${Object.keys(DOC_APIS).join(', ')})`, ['api']);
    const run = <A extends DocApi>(a: A) =>
      runDocMethod<DocsOf[A]>(a, DOC_APIS[a].methods, () => src[a], method, params);
    const result = await run(api as DocApi);
    return { ok: true, result: result as never };
  } catch (e) {
    return { ok: false, error: toApiErrorBody(e) };
  }
}

export type DocCallDeps = {
  endpoint: Pick<EngineEndpoint, 'handle' | 'emit'>;
  /** This page's own client: the events of the engine service. */
  events: Pick<EngineClient, 'on'>;
  sketch: Pick<SketchApi, 'watchFolder'> | undefined;
  docs: DocCallSources;
};

/** Answer `doc.call` and send `doc.changed`. Returns the end of the notices. */
export function serveDocCalls(d: DocCallDeps): () => void {
  d.endpoint.handle('doc.call', ({ api, method, params }) =>
    runDocCall(d.docs, api, method, params),
  );
  const offs: (() => void)[] = [];
  const { material, post } = d.docs;
  if (material) {
    offs.push(...followDocs(d, 'material', material, DOC_APIS.material.shaderOf));
    offs.push(followShaders(d.events, material));
  }
  if (post) offs.push(...followDocs(d, 'post', post, DOC_APIS.post.shaderOf));
  return () => {
    for (const off of offs) off();
  };
}

function followDocs<T>(
  d: DocCallDeps,
  api: DocApi,
  docs: FolderDocs<T>,
  shaderOf: (file: T) => string | undefined,
): (() => void)[] {
  const { folder } = docs.family;
  const outside = ({ file }: Pick<FolderChange, 'file'>) =>
    void followFolderFile(docs, file, shaderOf).catch((e: unknown) =>
      console.warn(`[${api}] ${folder}/${file} changed, but cannot be read: ${String(e)}`),
    );
  const offs = [
    subscribeFolderDocs(docs, ({ name, rev }) =>
      d.endpoint.emit({ type: 'doc.changed', api, name, rev }),
    ),
  ];
  // a folder that cannot be watched is reported by the running files' own watch
  if (d.sketch)
    offs.push(
      d.sketch.watchFolder(folder as FolderChange['folder'], {
        onFiles: () => {},
        onChange: outside,
      }),
    );
  return offs;
}

/**
 * The shader of a material in use was applied (saved or not), and `get` answers something else: the
 * declaration is another one, or what is wrong with the shader. M4U: or what is wrong with an image.
 */
function followShaders(events: Pick<EngineClient, 'on'>, docs: MaterialDocs): () => void {
  let last = new Map<string, string>();
  return events.on('material.files', ({ materials }: MaterialsReport) => {
    const now = new Map(
      materials.map((m) => [
        m.id,
        JSON.stringify([m.declaration, m.shaderProblems, m.imageProblems]),
      ]),
    );
    const before = last;
    last = now;
    for (const [id, shader] of now)
      if (before.has(id) && before.get(id) !== shader) touchFolderDoc(docs, id);
  });
}
