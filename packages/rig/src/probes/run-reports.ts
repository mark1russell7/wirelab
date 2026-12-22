/**
 * This script makes `outcome-pins.json` again from the reports of runs of `rig.yml`. Each argument is the folder of one
 * run, and the name of the folder is the id of the run. `gh run download <id> --dir <folder>/<id>` gives that form.
 * A folder of a run holds a folder for each artifact: `rig`, `rig-container` and `rig-kind`.
 *
 * The job `suite` writes each report to `rig-c017-<name>.json`, because its `RIG_REPORT` is `rig-c017.json`. The other
 * jobs write each report to `rig-<name>.json`. A file that ends with `-report.json` is the report of vitest. Its field
 * `startTime` gives the day of the run.
 *
 * Use: node packages/rig/src/probes/outcome-pins-update.ts <folder of a run>...
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createPrinter } from "@mark1russell7/text/print";
import { OUTCOME_PINS, pinSetProblems, pinsFromRuns, pinsOf, type RunReports } from "./outcome-pins.ts";

/** The prefix of the name of a report file in each artifact. */
const PREFIX: Readonly<Record<string, string>> = { rig: "rig-c017-" };

/** This function gives the reports and the source of the run in the folder `folder`. */
function runOf(folder: string): RunReports {
  const run = Number(basename(folder));
  if (!Number.isSafeInteger(run)) throw new Error(`The name of the folder ${folder} is not the id of a run.`);
  const reports = new Map<string, readonly object[]>();
  let start: number | undefined;
  for (const artifact of readdirSync(folder)) {
    const dir = join(folder, artifact);
    if (!statSync(dir).isDirectory()) continue;
    const prefix = PREFIX[artifact] ?? "rig-";
    for (const file of readdirSync(dir).filter((one) => one.endsWith(".json"))) {
      const content: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
      if (file.endsWith("-report.json")) {
        const { startTime } = content as { readonly startTime?: unknown };
        if (typeof startTime === "number") start = Math.min(start ?? startTime, startTime);
        continue;
      }
      if (!file.startsWith(prefix) || !Array.isArray(content)) continue;
      reports.set(file.slice(prefix.length, -".json".length), content.filter((one): one is object => typeof one === "object" && one !== null));
    }
  }
  if (start === undefined) throw new Error(`The run ${String(run)} has no report of vitest, so it has no day.`);
  return { source: { run, date: new Date(start).toISOString().slice(0, 10) }, reports };
}

const folders = process.argv.slice(2);
if (folders.length === 0) throw new Error("Give the folder of one or more runs.");
const file = pinsFromRuns(folders.map(runOf), OUTCOME_PINS.skip);
const problems = pinSetProblems(pinsOf(file));
if (problems.length > 0) throw new Error(`The new pins have problems:\n${problems.join("\n")}`);
writeFileSync(new URL("./outcome-pins.json", import.meta.url), `${JSON.stringify(file, null, 2)}\n`);
const count = Object.values(file.reports).reduce((sum, records) => sum + records.length, 0);
const print = createPrinter({ out: process.stdout, err: process.stderr });
print.status("ok", `outcome-pins.json has ${String(count)} pins of ${String(Object.keys(file.reports).length)} reports from ${String(folders.length)} runs.`);
