#!/usr/bin/env node
// JSON Schema of the scene file (decision 0021 H), generated from the TypeScript types of
// packages/scene (`SceneFile` in src/file.ts), never hand-written: `schemas/scene-file.schema.json`.
// Usage: node scripts/gen-scene-schema.mjs [--check]
//   (no flag)  write schemas/scene-file.schema.json
//   --check    exit 1 when the committed file differs from what the types generate
// A test (scripts/gen-scene-schema.test.mjs) runs the same check, so a type change without a
// regenerated schema fails `npm test`. Fix: `npm run gen:scene-schema` and commit the result.
import console from 'node:console';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createGenerator } from 'ts-json-schema-generator';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SCENE_SCHEMA_PATH = join(root, 'schemas', 'scene-file.schema.json');

/** The schema text (2-space JSON, newline-terminated) for the current types. */
export function generateSceneSchemaText() {
  const schema = createGenerator({
    path: join(root, 'packages', 'scene', 'src', 'file.ts'),
    tsconfig: join(root, 'packages', 'scene', 'tsconfig.json'),
    type: 'SceneFile',
    expose: 'export',
    topRef: true,
    skipTypeCheck: true,
    additionalProperties: false,
  }).createSchema('SceneFile');
  schema.title = 'render-riff scene file';
  return `${JSON.stringify(schema, null, 2)}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = generateSceneSchemaText();
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(SCENE_SCHEMA_PATH, 'utf8');
    } catch {
      /* missing = out of date */
    }
    if (current !== text) {
      console.error(
        'schemas/scene-file.schema.json is out of date with packages/scene types.\n' +
          'Fix: npm run gen:scene-schema, then commit schemas/scene-file.schema.json.',
      );
      process.exit(1);
    }
  } else {
    writeFileSync(SCENE_SCHEMA_PATH, text);
    console.log(`wrote ${SCENE_SCHEMA_PATH}`);
  }
}
