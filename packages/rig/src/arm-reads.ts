/**
 * The check of the catalog reads of the arms. The job reads of the workflow `rig-arms.yml` starts this file with `node`,
 * in the root of the repository. The arguments are the folder of the downloaded reports of the arms and the path of the
 * report of the check.
 *
 * Each arm job sets `WIRELAB_CATALOG_READS` to the folder `catalog-reads/<arm id>`, so the catalog recorded each read of
 * a table there. Each report folder of an arm thus has the folder `catalog-reads/<arm id>`.
 *
 * The check fails when an arm read a table that the static scan of `arm-reach.ts` does not give for it. Then a change of
 * that table does not start the arm, and the scan has a miss. The check also fails on an empty record of an arm whose
 * probe wrote a report. Then the record does not operate.
 */
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { ARMS_FILE, RIG, type TableRead, readsOutsideScan } from "./arm-reach.ts";
import type { Arm } from "./arms.ts";

const [folder, report] = process.argv.slice(2);
if (folder === undefined || report === undefined) throw new Error("Give the folder of the reports of the arms and the path of the report.");

const arms = JSON.parse(readFileSync(ARMS_FILE, "utf8")) as Arm[];
const texts = new Map(
  execFileSync("git", ["ls-files", `${RIG}/src`], { encoding: "utf8" })
    .split("\n")
    .filter((path) => path.endsWith(".ts"))
    .map((path) => [path, readFileSync(path, "utf8")] as const),
);

const root = `${process.cwd().replaceAll("\\", "/")}/`;
/** This function gives the path of `file` in the repository, or `file` when it is outside the repository. */
const inRepository = (file: string): string => (file.startsWith(root) ? file.slice(root.length) : file);

/** This function gives each read of the record files in `folders`, one line at a time. */
async function* readsIn(folders: readonly string[]): AsyncGenerator<TableRead> {
  for (const records of folders) {
    for (const name of readdirSync(records).filter((one) => one.endsWith(".jsonl"))) {
      for await (const line of createInterface({ input: createReadStream(join(records, name), "utf8"), crlfDelay: Infinity })) {
        if (line === "") continue;
        const read = JSON.parse(line) as TableRead;
        yield { table: read.table, files: read.files.map(inRepository) };
      }
    }
  }
}

const dirs = (path: string): string[] =>
  existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) : [];

/** The record folders of each arm. The two kinds of an arm add to one list. */
const recordsOf = new Map<string, string[]>();
const empty: string[] = [];
for (const name of dirs(folder)) {
  const reads = join(folder, name, "catalog-reads");
  const ids = dirs(reads);
  if (ids.length === 0 && readdirSync(join(folder, name)).some((file) => /^rig-arm.*\.json$/.test(file))) empty.push(name);
  for (const id of ids) recordsOf.set(id, [...(recordsOf.get(id) ?? []), join(reads, id)]);
}

const results = [];
let fails = empty.length;
for (const [id, records] of [...recordsOf].sort(([a], [b]) => a.localeCompare(b))) {
  const arm = arms.find((one) => one.id === id);
  if (arm === undefined) throw new Error(`The arm ${id} is not in ${ARMS_FILE}.`);
  const reads: TableRead[] = [];
  for await (const read of readsIn(records)) reads.push(read);
  const check = readsOutsideScan(arm, arms, texts, reads);
  const scanned = check.scanned === undefined ? undefined : [...check.scanned].sort();
  results.push({ arm: id, scanned: scanned ?? null, read: [...check.read].sort(), outside: check.outside, others: check.others });
  process.stderr.write(
    `The arm ${id} read ${[...check.read].sort().join(", ") || "no table"}. The scan gives ${scanned === undefined ? "each table" : scanned.join(", ") || "no table"}. ${String(check.others)} reads of other files do not count.\n`,
  );
  for (const read of check.outside) process.stdout.write(`::error title=Catalog read outside the scan::The arm ${id} read the table ${read.table}, but the scan does not give it: ${read.files.join(" < ")}\n`);
  if (check.outside.length > 0) fails++;
}
for (const name of empty) process.stdout.write(`::error title=Empty catalog record::The report ${name} has no catalog reads. Set WIRELAB_CATALOG_READS for the probe.\n`);
if (recordsOf.size === 0 && empty.length === 0) process.stderr.write(`The folder ${folder} has no report of an arm.\n`);
writeFileSync(report, `${JSON.stringify({ arms: results, empty }, null, 2)}\n`);
if (fails > 0) process.exit(1);
