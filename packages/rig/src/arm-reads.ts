/**
 * The check of the catalog reads of an arm. The arm job of the workflow `rig-arms.yml` starts this file with `node`, in the
 * root of the repository, after the probe. The arguments are the arm id, the folder of the record and the path of the
 * report. The probe operated with `WIRELAB_CATALOG_READS` set to the folder, so the catalog recorded each read of a table.
 *
 * The check fails when the arm read a table that the static scan of `arm-reach.ts` does not give for it. Then a change
 * of that table does not start the arm, and the scan has a miss. The check also fails when the record is empty, because
 * then the record does not operate.
 */
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { ARMS_FILE, RIG, type TableRead, readsOutsideScan } from "./arm-reach.ts";
import type { Arm } from "./arms.ts";

const [id, folder, report] = process.argv.slice(2);
if (id === undefined || folder === undefined || report === undefined) throw new Error("Give the arm id, the folder of the record and the path of the report.");

const arms = JSON.parse(readFileSync(ARMS_FILE, "utf8")) as Arm[];
const arm = arms.find((one) => one.id === id);
if (arm === undefined) throw new Error(`The arm ${id} is not in ${ARMS_FILE}.`);

const texts = new Map(
  execFileSync("git", ["ls-files", `${RIG}/src`], { encoding: "utf8" })
    .split("\n")
    .filter((path) => path.endsWith(".ts"))
    .map((path) => [path, readFileSync(path, "utf8")] as const),
);

const root = `${process.cwd().replaceAll("\\", "/")}/`;
/** This function gives the path of `file` in the repository, or `file` when it is outside the repository. */
const inRepository = (file: string): string => (file.startsWith(root) ? file.slice(root.length) : file);

/** This function gives each read of the record files of `folder`, one line at a time. */
async function* readsIn(folder: string, names: readonly string[]): AsyncGenerator<TableRead> {
  for (const name of names) {
    for await (const line of createInterface({ input: createReadStream(join(folder, name), "utf8"), crlfDelay: Infinity })) {
      if (line === "") continue;
      const read = JSON.parse(line) as TableRead;
      yield { table: read.table, files: read.files.map(inRepository) };
    }
  }
}

const names = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".jsonl")) : [];
if (names.length === 0) {
  process.stderr.write(`The record in ${folder} is empty: the catalog recorded no read. Set WIRELAB_CATALOG_READS for the probe.\n`);
  process.exit(1);
}
const reads: TableRead[] = [];
for await (const read of readsIn(folder, names)) reads.push(read);
const check = readsOutsideScan(arm, arms, texts, reads);
const scanned = check.scanned === undefined ? undefined : [...check.scanned].sort();
writeFileSync(
  report,
  `${JSON.stringify({ arm: id, scanned: scanned ?? null, read: [...check.read].sort(), outside: check.outside, others: check.others }, null, 2)}\n`,
);
process.stderr.write(`The arm ${id} read the tables ${[...check.read].sort().join(", ") || "(none)"}.\n`);
process.stderr.write(`The scan gives ${scanned === undefined ? "each table" : scanned.join(", ") || "(none)"}. ${String(check.others)} reads of other files do not count.\n`);
if (check.outside.length > 0) {
  for (const read of check.outside) process.stderr.write(`The scan has no table ${read.table}, but the arm read it: ${read.files.join(" < ")}\n`);
  process.exit(1);
}
