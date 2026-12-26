/** CA2 / M4U: what copying files of the OS into a folder of the project did (main/import-files.ts). */
export type FileImportResult =
  | {
      ok: true;
      /** `file`: the project path of the copy. */
      imported: { from: string; file: string }[];
      skipped: { from: string; reason: string }[];
    }
  | { ok: false; reason: string };
