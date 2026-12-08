// The committed scene file schema is generated from the packages/scene types (scripts/gen-scene-
// schema.mjs) and the scene files the repo can produce validate against it.
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { describe, expect, it } from 'vitest';
import { generateSceneSchemaText, SCENE_SCHEMA_PATH } from './gen-scene-schema.mjs';
import { defaultScene, serializeSceneFile } from '../packages/scene/src/index';

const clone = (v) => JSON.parse(JSON.stringify(v));
const committed = () => JSON.parse(readFileSync(SCENE_SCHEMA_PATH, 'utf8'));
const validator = () => new Ajv({ strict: false }).compile(committed());

describe('schemas/scene-file.schema.json', () => {
  it('is up to date with the TypeScript types (fix: npm run gen:scene-schema)', () => {
    expect(readFileSync(SCENE_SCHEMA_PATH, 'utf8')).toBe(generateSceneSchemaText());
  }, 60_000);

  it('accepts the default scene as written by serializeSceneFile', () => {
    const validate = validator();
    const file = JSON.parse(serializeSceneFile(defaultScene()));
    expect(validate(file), JSON.stringify(validate.errors)).toBe(true);
  });

  it('accepts a pre-bump (envelope 2) file content shape except the version, and rejects bad files', () => {
    const validate = validator();
    const file = JSON.parse(serializeSceneFile(defaultScene()));
    expect(validate({ ...file, version: 2 })).toBe(false); // the schema describes the current layout
    expect(validate({ ...file, kind: 'other' })).toBe(false);
    const bad = clone(file);
    bad.scene.entities[0].transform.t = [0, 0];
    expect(validate(bad)).toBe(false);
    // V604 (scene v6): the role is the primary component; an `actor` key is refused
    const withActor = clone(file);
    withActor.scene.entities[0].actor = { type: 'empty', data: {} };
    expect(validate(withActor)).toBe(false);
    const noComponents = clone(file);
    delete noComponents.scene.entities[0].components;
    expect(validate(noComponents)).toBe(false);
  });
});
