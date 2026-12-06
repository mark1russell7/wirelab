import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { type CatalogRead, READS_FOLDER, fileRecord, recordReads, stackFiles } from "./reads.ts";

const folders: string[] = [];
const tempFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "catalog-reads-"));
  folders.push(folder);
  return folder;
};
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** This function gives each read of the record files of `folder`. */
const readsIn = (folder: string): CatalogRead[] =>
  readdirSync(folder)
    .flatMap((name) => readFileSync(join(folder, name), "utf8").split("\n"))
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as CatalogRead);

describe("stackFiles", () => {
  it("ignores the first lines of a stack", () => {
    expect(stackFiles(["Error", "    at get (/r/a.ts:1:1)", "    at f (/r/b.ts:2:2)"].join("\n"), 2)).toEqual(["/r/b.ts"]);
  });

  it("gives no file for a frame with no place, and a file for a place with a line and no column", () => {
    const stack = ["Error", "    at <anonymous>", "    at async Promise.all (index 0)", "    at f (/r/a.ts:3)", "    at g (C:/r/b.ts:4)"].join("\n");
    expect(stackFiles(stack)).toEqual(["/r/a.ts", "C:/r/b.ts"]);
  });

  it("reads a long frame in linear time", () => {
    const start = performance.now();
    expect(stackFiles(`Error\n    at ${"!".repeat(200_000)}x`)).toEqual([]);
    expect(stackFiles(`Error\n    at f (${"a:".repeat(100_000)}1:1)`)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("gives the source files of a stack, the innermost first, each once", () => {
    const stack = [
      "Error",
      "    at helper (/r/packages/rig/src/matrix.ts:12:5)",
      "    at /r/packages/rig/src/probes/c017.test.ts:8:3",
      "    at helper (/r/packages/rig/src/matrix.ts:14:5)",
      "    at run (file:///D:/w/packages/rig/src/workers/entry.ts:3:1)",
      "    at C:\\w\\packages\\rig\\src\\probes\\c001.test.ts:2:9",
      "    at runTest (/r/node_modules/@vitest/runner/dist/index.js:1:1)",
      "    at ModuleJob.run (node:internal/modules/esm/module_job.js:271:25)",
      "    at <anonymous>",
    ].join("\n");
    expect(stackFiles(stack)).toEqual([
      "/r/packages/rig/src/matrix.ts",
      "/r/packages/rig/src/probes/c017.test.ts",
      "D:/w/packages/rig/src/workers/entry.ts",
      "C:/w/packages/rig/src/probes/c001.test.ts",
    ]);
  });
});

describe("recordReads", () => {
  it("records each new read of a table with its stack, and gives the same values", () => {
    const reads: CatalogRead[] = [];
    const tables = { classes: [1, 2], probes: [3] };
    const view = recordReads(tables, (read) => reads.push(read));
    const readClasses = (): readonly number[] => view.classes;
    expect(readClasses()).toBe(tables.classes);
    readClasses();
    expect(view.probes).toEqual([3]);
    expect(reads.map((read) => read.table)).toEqual(["classes", "probes"]);
    expect(reads[0]?.files.some((file) => file.endsWith("/reads.test.ts"))).toBe(true);
  });

  it("records no key that is not a table", () => {
    const reads: CatalogRead[] = [];
    const view = recordReads({ classes: [] as number[] }, (read) => reads.push(read));
    expect((view as Record<string, unknown>)["missing"]).toBeUndefined();
    expect(Object.keys(view)).toEqual(["classes"]);
    expect(reads).toEqual([]);
  });
});

describe("fileRecord", () => {
  it("adds each read as one JSON line", () => {
    const folder = join(tempFolder(), "deep");
    const record = fileRecord(folder, fs, process.pid, 0);
    record({ table: "classes", files: ["/r/a.ts"] });
    record({ table: "probes", files: [] });
    expect(readsIn(folder)).toEqual([
      { table: "classes", files: ["/r/a.ts"] },
      { table: "probes", files: [] },
    ]);
  });
});

describe("the record of the catalog", () => {
  it("records the reads of a process and of its worker threads when the environment names a folder", () => {
    const folder = tempFolder();
    const index = pathToFileURL(join(import.meta.dirname, "index.ts")).href;
    const script = [
      `const { catalog } = await import(${JSON.stringify(index)});`,
      "catalog.classes;",
      'const { Worker } = await import("node:worker_threads");',
      `const code = ${JSON.stringify(`import(${JSON.stringify(index)}).then((m) => m.catalog.probes)`)};`,
      "await new Promise((done, fail) => new Worker(code, { eval: true }).on('exit', done).on('error', fail));",
    ].join("\n");
    execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, [READS_FOLDER]: folder }, stdio: "pipe" });
    expect(readdirSync(folder)).toHaveLength(2);
    expect(new Set(readsIn(folder).map((read) => read.table))).toEqual(new Set(["classes", "probes"]));
  });
});
