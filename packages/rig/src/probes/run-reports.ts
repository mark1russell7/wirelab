/**
 * The reports of downloaded runs of `rig.yml`, and the rebuild of `outcome-pins.json` from them. The name of the folder
 * of a run is the id of the run. `gh run download <id> --dir <folder>/<id>` gives that form. A folder of a run holds a
 * folder for each artifact: `rig`, `rig-container` and `rig-kind`.
 *
 * The job `suite` writes each report to `rig-c017-<name>.json`, because its `RIG_REPORT` is `rig-c017.json`. The other
 * jobs write each report to `rig-<name>.json`. A file that ends with `-report.json` is the report of vitest. Its field
 * `startTime` gives the day of the run.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pinSetProblems, pinsFromRuns, pinsOf, type OutcomePins, type PinSource, type PinsFile, type RunReports } from "@mark1russell7/rigor-testkit/outcome-pins";
import { observeCheck, type CheckResult } from "../check-telemetry.ts";
import { PIN_READER } from "./outcome-pins.ts";

/** The path of `outcome-pins.json`. */
export const PINS_PATH: string = fileURLToPath(new URL("./outcome-pins.json", import.meta.url));

/** The prefix of the name of a report file in each artifact. */
const PREFIX: Readonly<Record<string, string>> = { rig: "rig-c017-" };

/** This function gives the objects of `content`. A report is a list of results, and each result is an object. */
export const resultsOf = (content: readonly unknown[]): object[] => content.filter((one): one is object => typeof one === "object" && one !== null);

/** The reports of one run of `rig.yml`. The id of such a run is a number. */
export interface RigRun extends RunReports<object> {
  readonly source: PinSource & { readonly run: number };
}

/** This function gives the reports and the source of the run in the folder `folder`. */
export function readRunReports(folder: string): RigRun {
  const run = Number(basename(resolve(folder)));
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
      reports.set(file.slice(prefix.length, -".json".length), resultsOf(content));
    }
  }
  if (start === undefined) throw new Error(`The run ${String(run)} has no report of vitest, so it has no day.`);
  return { source: { run, date: new Date(start).toISOString().slice(0, 10) }, reports };
}

/** The error of a new set of pins that has problems. It holds each problem as a text. */
export class PinSetError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`The new pins have problems:\n${problems.join("\n")}`);
    this.name = "PinSetError";
    this.problems = problems;
  }
}

/** The name of the check of a set of pins in the telemetry. */
export const PIN_SET_CHECK = "pin-set";

/** This function checks the pins themselves in a span, and gives its result as data (`pinSetProblems`). */
export function checkPinSet(pins: OutcomePins): CheckResult<string, PinSetError> {
  return observeCheck({
    name: PIN_SET_CHECK,
    attributes: { "rig.pins": pins.pins.length },
    find: () => pinSetProblems(pins),
    kindOf: () => "invalid-pin",
    errorOf: (problems) => new PinSetError(problems),
  });
}

/** The options of `rebuildPins`. */
export interface RebuildOptions {
  /** The file of the pins. The function reads the earlier pins from it, and writes the new pins to it. */
  readonly file?: string;
  /** With `true`, the function writes no file. */
  readonly dryRun?: boolean;
}

/** The result of `rebuildPins`. */
export interface Rebuild {
  /** The new content of the file. */
  readonly pins: PinsFile;
  /** The check of the new pins. The function writes no file when the check has problems. */
  readonly check: CheckResult<string, PinSetError>;
  /** This field is true when the function wrote the file. */
  readonly written: boolean;
}

/** This function makes the file of the pins again from the runs in `folders`. */
export function rebuildPins(folders: readonly string[], { file = PINS_PATH, dryRun = false }: RebuildOptions = {}): Rebuild {
  if (folders.length === 0) throw new Error("Give the folder of one or more runs.");
  const before = pinsOf(JSON.parse(readFileSync(file, "utf8")) as PinsFile);
  const pins = pinsFromRuns({ runs: folders.map(readRunReports), reader: PIN_READER, before });
  const check = checkPinSet(pinsOf(pins));
  const written = !dryRun && check.failure === undefined;
  if (written) writeFileSync(file, `${JSON.stringify(pins, null, 2)}\n`);
  return { pins, check, written };
}
