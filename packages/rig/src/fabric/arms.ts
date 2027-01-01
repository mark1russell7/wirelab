/**
 * The arms of a rung with two ends: `fabric` and `vm`. An arm is the container arm of the probe of a class
 * (`src/probes/<class>.container.test.ts`), on a route between the two ends. `runArms` starts each arm in a test run of
 * its own, and no arm has a copy for these rungs.
 *
 * `checkArms` then reads the records of the run. For each class it asks four questions:
 *
 * - Did the arm operate, with no failed case?
 * - Did the probe find the planted bug again? The planted bug is the known bug of the class in a pinned release.
 * - Was the probe quiet on correct code?
 * - Did the connections of the probe go to the far end of the rung?
 *
 * Each answer is a number in the record of the class, so a run is a proof that a person can read again.
 */
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FABRIC_TARGET } from "@mark1russell7/harness";
import { context, propagation } from "@opentelemetry/api";
import { observeCheck, observeWork, type CheckResult } from "../check-telemetry.ts";
import { recordLines } from "../container/records.ts";
import { LANE_COUNT, laneFolder, LANES_VARIABLE, type Lane } from "./lanes.ts";

/** The folder of the rig package. */
const RIG = fileURLToPath(new URL("../../", import.meta.url));

/** The rungs that start the container arms on lanes. The fabric has routers between its ends, and the guest has its own kernel. */
export type ArmsRung = "fabric" | "vm";

/** The name of the file of the arms of a lane, in the folder of the lane. */
export const ARMS_FILE = "arms.jsonl";

/** The names of the files of a run, in its folder. */
const FILES = { report: "arms-report.json", log: "arms.log", results: "rig.json" } as const;

/** The container arm of a class. */
const ARM = /^(c\d{3})\.container\.test\.ts$/;

/** This function gives the class of the arm in the file `path`, or undefined for a file that is no arm. */
export function classOfArm(path: string): string | undefined {
  return ARM.exec(basename(path))?.[1]?.toUpperCase();
}

/** This function gives the classes of these rungs: each class with a container arm. */
export function wireClasses(): string[] {
  return readdirSync(join(RIG, "src", "probes"))
    .flatMap((file) => classOfArm(file) ?? [])
    .sort();
}

/** This function gives the lines of the file `name` in the folder `folder` of a lane. A file that does not exist has no line. */
export function recordsIn(folder: string, name: string): unknown[] {
  return recordLines({ proxyHost: "", pairs: [], records: folder }, name);
}

/** The options of `runArms`. */
export interface ArmsRun {
  readonly rung: ArmsRung;
  readonly classes: readonly string[];
  readonly lanes: readonly Lane[];
  /** The folder of the records of the run. */
  readonly folder: string;
  /** The limit of the run in ms. At the limit, each process of the run stops. */
  readonly limitMs: number;
}

/**
 * This function gives the environment of the test run from `env`. The run is a test run in a test run, so it does not
 * get the variables of the outer vitest. `RIG` starts the probes. The trace of the caller goes with it.
 */
export function armsEnvOf(env: Readonly<Record<string, string | undefined>>, run: Pick<ArmsRun, "folder" | "lanes">): Record<string, string> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  const kept = Object.entries(env).filter((one): one is [string, string] => one[1] !== undefined && !/^(VITEST|RIG_(PROXY|PEER|SCRIPT|RUNG|ARM))/.test(one[0]));
  return {
    ...Object.fromEntries(kept),
    ...Object.fromEntries(Object.entries(carrier).map(([name, value]) => [name.toUpperCase(), value])),
    RIG: "1",
    RIG_REPORT: join(run.folder, FILES.results),
    [LANES_VARIABLE]: JSON.stringify(run.lanes),
  };
}

/**
 * This function starts the arms of `run.classes` on the lanes, and gives the exit code of the test run. Its output goes
 * to a file. A run that passes its limit gives -1, and the file `arms.log` then shows the arms that ended. No process of
 * the run stays, so no arm operates on a rung that is gone.
 */
export function runArms(run: ArmsRun): Promise<number> {
  return observeWork(`${run.rung}-arms-run`, { "rig.rung": run.rung, "rig.arms.classes": run.classes.length, "rig.arms.lanes": run.lanes.length }, async (span) => {
    const args = [
      join("node_modules", "vitest", "vitest.mjs"),
      "run",
      "--config=src/fabric/vitest-config.test-kit.ts",
      `--maxWorkers=${String(run.lanes.length)}`,
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${join(run.folder, FILES.report)}`,
      ...run.classes.map((id) => `src/probes/${id.toLowerCase()}.container.test.ts`),
    ];
    const log = createWriteStream(join(run.folder, FILES.log));
    const child = spawn(process.execPath, args, { cwd: RIG, env: armsEnvOf(process.env, run), stdio: ["ignore", "pipe", "pipe"], detached: true });
    // The run is a process group of its own, because the workers of vitest are children of the child.
    const timer = setTimeout(() => {
      span.setAttribute("rig.arms.limit.reached", true);
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    }, run.limitMs);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    try {
      const code = await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (exit) => resolve(exit ?? -1));
      });
      span.setAttribute("process.exit.code", code);
      return code;
    } finally {
      clearTimeout(timer);
      log.end();
    }
  });
}

/** The record of one class at a rung with two ends. */
export interface ArmRecord {
  readonly class: string;
  /** The count of the cases of the arm that passed. */
  readonly passed: number;
  /** The messages of the failed cases. */
  readonly failures: string[];
  /** The count of the results where the probe found the planted bug. */
  readonly found: number;
  /** The count of the results where the probe was quiet on correct code. */
  readonly quiet: number;
  /** The count of the controls that gave their value. A probe that only has planted bugs has these controls as its quiet side. */
  readonly controls: number;
  /** The count of the connections that brought bytes from the far end of the rung. */
  readonly crossed: number;
  /** The count of the bytes that these connections brought to the client. */
  readonly bytes: number;
  /** The hosts of the peers of the other connections. Such a connection went around the route of the rung. */
  readonly around: string[];
}

/** The part of the JSON report of vitest that this module reads. */
interface TestReport {
  readonly testResults: readonly {
    readonly name: string;
    readonly message?: string;
    readonly assertionResults: readonly { readonly status: string; readonly fullName: string; readonly failureMessages?: readonly string[] | null }[];
  }[];
}

/** One line of `connections.jsonl` of a proxy. */
interface ConnectionLine {
  readonly peerHost: string;
  readonly bytes: { readonly down: number };
}

/** This function gives the connections of each class, from the records of the lanes in `folder`. */
function connectionsByClass(folder: string): Map<string, ConnectionLine[]> {
  const all = new Map<string, ConnectionLine[]>();
  for (let lane = 0; lane < LANE_COUNT; lane += 1) {
    const own = laneFolder(folder, lane);
    const arms = recordsIn(own, ARMS_FILE) as { readonly class: string; readonly before: number }[];
    const lines = recordsIn(own, "connections.jsonl") as ConnectionLine[];
    // The arms of a lane run one after the other. Thus the connections of an arm end where the next arm starts.
    for (const [at, arm] of arms.entries()) all.set(arm.class, [...(all.get(arm.class) ?? []), ...lines.slice(arm.before, arms[at + 1]?.before)]);
  }
  return all;
}

/** This function gives the JSON of the file `file`, or `none` when the file does not exist. */
function jsonOf<T>(file: string, none: T): T {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : none;
}

/** This function reads the record of each class of `classes` from the folder `folder` of a run. `target` is the address of the far end. */
export function readArms(folder: string, classes: readonly string[], target: string = FABRIC_TARGET): ArmRecord[] {
  const report = jsonOf<TestReport>(join(folder, FILES.report), { testResults: [] });
  const connections = connectionsByClass(folder);
  return classes.map((id) => {
    const files = report.testResults.filter((one) => classOfArm(one.name) === id);
    const cases = files.flatMap((one) => one.assertionResults);
    const results = jsonOf<readonly { readonly verdict?: string; readonly control?: unknown }[]>(join(folder, FILES.results.replace(".json", () => `-${id.toLowerCase()}-container.json`)), []);
    const lines = connections.get(id) ?? [];
    const across = lines.filter((one) => one.peerHost === target && one.bytes.down > 0);
    return {
      class: id,
      passed: cases.filter((one) => one.status === "passed").length,
      failures: [
        ...cases.filter((one) => one.status === "failed").map((one) => `${one.fullName}: ${(one.failureMessages ?? []).join("\n")}`),
        // A file that stops before its first case has no case, and only this message.
        ...files.flatMap((one) => (one.assertionResults.length === 0 && (one.message ?? "") !== "" ? [one.message ?? ""] : [])),
      ],
      found: results.filter((one) => one.verdict === "fail").length,
      quiet: results.filter((one) => one.verdict === "pass").length,
      controls: results.filter((one) => typeof one.control === "string" && one.control.startsWith("value")).length,
      crossed: across.length,
      bytes: across.reduce((sum, one) => sum + one.bytes.down, 0),
      around: [...new Set(lines.filter((one) => one.peerHost !== target).map((one) => one.peerHost))],
    };
  });
}

/** The kinds of a problem of a class. */
export const ARM_PROBLEM_KINDS = ["no-run", "failed-case", "no-planted-bug", "not-quiet", "no-crossing", "around-the-route"] as const;

/** One problem of a class. */
export interface ArmProblem {
  readonly class: string;
  readonly kind: (typeof ARM_PROBLEM_KINDS)[number];
  readonly text: string;
}

/** This function gives the problems of the record `record`. A record with no problem is the proof of its class at the rung. */
export function armProblems(record: ArmRecord): ArmProblem[] {
  const found: [boolean, ArmProblem["kind"], string][] = [
    [record.passed === 0, "no-run", "no case of the arm passed"],
    [record.failures.length > 0, "failed-case", record.failures.join("\n")],
    [record.found === 0, "no-planted-bug", "the probe found no planted bug"],
    [record.quiet + record.controls === 0, "not-quiet", "the probe has no result where it was quiet on correct code"],
    [record.crossed === 0, "no-crossing", "no connection brought bytes from the far end"],
    [record.around.length > 0, "around-the-route", `connections went to ${record.around.join(", ")} and not to the far end`],
  ];
  return found.filter(([bad]) => bad).map(([, kind, text]) => ({ class: record.class, kind, text }));
}

/** The error of a run with problems. `Problem` is a problem of a class or of the rung. */
export class RungArmsError<Problem extends { readonly class: string; readonly kind: string; readonly text: string } = ArmProblem> extends Error {
  override readonly name = "RungArmsError";
  readonly problems: readonly Problem[];
  constructor(rung: ArmsRung, problems: readonly Problem[]) {
    super(`The rung ${rung} has ${String(problems.length)} problems:\n${problems.map((one) => `${one.class} ${one.kind}: ${one.text}`).join("\n")}`);
    this.problems = problems;
  }
}

/** This function checks the record of each class at the rung `fabric`. It has a span, a duration, a count of the problems by kind and one error record. */
export function checkArms(records: readonly ArmRecord[]): CheckResult<ArmProblem, RungArmsError> {
  return observeCheck({
    name: "fabric-arms",
    attributes: { "rig.rung": "fabric", "rig.arms.classes": records.length },
    find: () => records.flatMap(armProblems),
    kindOf: (one) => one.kind,
    errorOf: (problems) => new RungArmsError("fabric", problems),
  });
}
