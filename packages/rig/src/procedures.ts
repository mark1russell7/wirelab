/**
 * The checks of the rig reports as procedures: one typed call in process, over HTTP, over MCP and on the command line
 * (`cli.ts`). Each procedure starts the function of the gate, so a probe test and a call give the same problems.
 *
 * A check with problems does not throw. Its result has `success: false`, each problem as data, and the error record
 * with the trace. The command line gives the exit code 1 for such a result.
 *
 * No probe imports this file, because this file reads the catalog. An arm whose probe imports it starts on each change
 * of the catalog (`arm-reach.ts`).
 */
import { readdir, readFile } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readHost } from "@mark1russell7/harness";
import type { PinProblem, PinProblemKind, PinRule } from "@mark1russell7/rigor-testkit/outcome-pins";
import { rigCoverage, type RigMap } from "@mark1russell7/rigor-testkit/rigs";
import { errorMessage } from "@mark1russell7/text";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { defineModule, defineProcedure, type Procedure, type ProcedureModule } from "@procedures/client";
import { catalog } from "@wirelab/catalog";
import { z } from "zod";
import { gitIn, reachOfChange, type Git } from "./arm-change.ts";
import { CHECK_SCOPE, observeWork, type CheckResult } from "./check-telemetry.ts";
import { SWEEP_STATES, sweepPairs, type SweepFilter, type SweepPair, type SweepRecord, type SweepState } from "./class-sweep.ts";
import { ARM_PROBLEM_KINDS, checkArms, wireClasses, readArms, type ArmProblem, type ArmRecord } from "./fabric/arms.ts";
import { absentPairs, bugsByClass, orderedGaps, type AbsentPair, type OrderedGap, type ProbeMap } from "./map-gaps.ts";
import { PRICE_BASES, RUNG_PRICES, type RungPrice } from "./rung-prices.ts";
import { CLUSTER_RECORDS_SUFFIX } from "./kind/cluster-record.ts";
import { clusterRecordsOf, clusterSummaryOf, RUN_TESTS, runOf, runsInARow, runTestsOf, type ClusterSummary, type RunSummary } from "./kind/cluster-summary.ts";
import { checkOutcomePins } from "./probes/outcome-pins.ts";
import { PINS_PATH, readRunReports, rebuildPins, resultsOf } from "./probes/run-reports.ts";
import { checkPublicRun, type PublicRunProblemKind } from "./security-gate.ts";
import { reasonOf } from "./sweep-reasons.ts";
import { checkVm, readVm, requireGuest, runVmRung, VM_FACTS_FORMAT, VM_PROBLEM_KINDS, type VmFacts, type VmProblem } from "./vm/vm.ts";

/** The error record of a check, as plain data. It has the ids of the trace when an SDK is active. */
export interface CheckRecord {
  readonly [field: string]: unknown;
  readonly format: string;
  readonly id: string;
  readonly at: string;
  readonly name: string;
  readonly message: string;
  readonly traceId?: string | undefined;
  readonly spanId?: string | undefined;
}

/** The fields that each result of a check has. The fields `error` and `record` are there only for a check with problems. */
export interface CheckFields {
  readonly success: boolean;
  readonly error?: string | undefined;
  readonly record?: CheckRecord | undefined;
}

/** A problem of the outcome pins, as plain data. */
export interface PinProblemData {
  readonly kind: PinProblemKind;
  readonly report: string;
  readonly line: string;
  readonly pin?: { readonly [field: string]: unknown; readonly rule: PinRule; readonly outcomes: string[] } | undefined;
  readonly observed?: string | undefined;
}

/** The input of `rig.report.check`. */
export interface ReportCheckInput {
  readonly report: string;
  readonly results: unknown[];
}

/** The result of the check of one report. */
export interface ReportCheck extends CheckFields {
  readonly report: string;
  readonly fails: number;
  readonly problems: PinProblemData[];
}

/** The input of `rig.run.check`. */
export interface RunCheckInput {
  readonly folder: string;
}

/** The result of the check of each report of a run. Each report has its own error record. */
export interface RunCheck {
  readonly success: boolean;
  readonly run: number;
  readonly date: string;
  readonly reports: ReportCheck[];
  readonly error?: string | undefined;
}

/** The input of `rig.pins.update`. */
export interface PinsUpdateInput {
  readonly folders: string[];
  readonly dryRun?: boolean | undefined;
}

/** The result of the rebuild of the pins, with the counts of the new file. */
export interface PinsUpdate extends CheckFields {
  readonly file: string;
  readonly written: boolean;
  readonly pins: number;
  readonly reports: number;
  readonly runs: number;
  readonly problems: string[];
}

/** The input of `rig.security.check`. */
export interface PublicRunInput {
  readonly class: string;
  readonly packages: string[];
}

/** The result of the gate of the public runs. */
export interface PublicRunCheck extends CheckFields {
  readonly problems: { readonly kind: PublicRunProblemKind; readonly package?: string | undefined; readonly text: string }[];
}

/** The result of `rig.sweep.list`: the pairs that the filter selects, with the count of each state. */
export interface SweepList {
  readonly counts: Readonly<Record<SweepState, number>>;
  readonly pairs: (SweepPair & { readonly why?: string | undefined })[];
}

/** The input of `rig.arms.reach`. */
export interface ArmsReachInput {
  readonly base: string;
  readonly root?: string | undefined;
}

/** The result of `rig.arms.reach`: the arms that the change can alter, and the arm jobs of the plan. */
export interface ArmsReach {
  /** The count of all arms. */
  readonly total: number;
  readonly arms: { readonly id: string; readonly paths: string[] }[];
  /** The id of the arm of each job of the plan. */
  readonly jobs: string[];
  readonly smoke: boolean;
  readonly notes: string[];
}

/** The input of `rig.map.counts`. */
export interface MapCountsInput {
  readonly rung?: string | undefined;
}

/** The pairs of a class and one rung of the probe map. */
export interface RungCounts {
  readonly rung: string;
  /** The count of the classes whose probe runs at the rung and stops a merge. */
  readonly gated: number;
  /** The count of the classes whose probe is ready at the rung, and no workflow starts it yet. */
  readonly planned: number;
  /** The classes that have a layer at the rung and no probe there. */
  readonly gaps: string[];
}

/** The result of `rig.map.counts`: each rung, with the sums of the rungs of the result. */
export interface MapCounts {
  readonly gated: number;
  readonly planned: number;
  readonly gaps: number;
  readonly rungs: RungCounts[];
}

/** The input of `rig.map.gaps`. */
export interface MapGapsInput {
  readonly rung?: string | undefined;
  readonly limit?: number | undefined;
}

/** The result of `rig.map.gaps`. */
export interface MapGaps {
  /** The count of the gaps, also when the list has a limit. */
  readonly total: number;
  /** The gaps in the order of their worth. */
  readonly gaps: OrderedGap[];
  /** The prices of the order, one for each rung. */
  readonly prices: RungPrice[];
  /** The pairs that cannot exist, each with its reason. */
  readonly absent: AbsentPair[];
}

/** The input of `rig.fabric.check`. */
export interface FabricCheckInput {
  readonly folder: string;
}

/** The result of `rig.fabric.check`: the record of each class at the rung `fabric`, and each problem. */
export interface FabricCheck extends CheckFields {
  readonly records: ArmRecord[];
  readonly problems: ArmProblem[];
}

/** The input of `rig.vm.check`. */
export interface VmCheckInput {
  readonly folder: string;
}

/** The input of `rig.vm.run`. */
export interface VmRunInput {
  readonly folder: string;
  readonly limitSeconds?: number | undefined;
}

/** The result of `rig.vm.run` and `rig.vm.check`: the facts of the run, the record of each class, and each problem. */
export interface VmCheck extends CheckFields {
  readonly facts?: VmFacts | undefined;
  readonly records: ArmRecord[];
  readonly problems: VmProblem[];
}

/** The schema of the error record of `@mark1russell7/otel-ts`. Its other fields stay. */
const recordSchema = z.looseObject({
  format: z.string(),
  id: z.string(),
  at: z.string(),
  name: z.string(),
  message: z.string(),
  traceId: z.string().optional(),
  spanId: z.string().optional(),
});

/** The fields of a result of a check with problems. */
const failureShape = {
  error: z.string().optional().describe("The text of the error of the check"),
  record: recordSchema.optional().describe("The error record, with the ids of the trace"),
};

/** The schema of a problem of the outcome pins. */
const pinProblemSchema = z.object({
  kind: z.enum(["changed", "unpinned", "gone"]),
  report: z.string(),
  line: z.string(),
  pin: z.looseObject({ rule: z.enum(["exact", "one-of", "measured"]), outcomes: z.array(z.string()) }).optional(),
  observed: z.string().optional(),
});

/** The schema of the check of one report. */
const reportCheckOutput = z.object({
  success: z.boolean().describe("False when the report has a problem"),
  report: z.string(),
  fails: z.number().int().describe("The count of the fails of the report"),
  problems: z.array(pinProblemSchema),
  ...failureShape,
});

/** This function gives the fields `error` and `record` of a check with problems. */
function failureFields(check: CheckResult<unknown, Error>): Pick<CheckFields, "error" | "record"> {
  return check.failure === undefined ? {} : { error: check.failure.error.message, record: { ...check.failure.record } };
}

/** This function gives a problem of the pins as plain data. */
function problemData({ pin, ...rest }: PinProblem): PinProblemData {
  return pin === undefined ? rest : { ...rest, pin: { ...pin, outcomes: [...pin.outcomes] } };
}

/** This function checks one report against the outcome pins, and gives the result as data. */
function checkReport(report: string, results: readonly object[]): ReportCheck {
  const check = checkOutcomePins(report, results);
  return {
    success: check.failure === undefined,
    report,
    fails: results.filter((one) => (one as { readonly verdict?: unknown }).verdict === "fail").length,
    problems: check.problems.map(problemData),
    ...failureFields(check),
  };
}

const reportCheckInput = z.object({
  report: z.string().min(1).describe("The name of the report, as the probe gives it to writeReport"),
  results: z.array(z.unknown()).describe("The results of the report"),
});

/** The procedure `rig.report.check` checks the results of one report against the outcome pins. */
export const reportCheckProcedure: Procedure<ReportCheckInput, ReportCheck> = defineProcedure({
  path: ["rig", "report", "check"],
  input: reportCheckInput,
  output: reportCheckOutput,
  metadata: {
    description: "Check the results of one report against the outcome pins",
    args: ["report"],
    effects: { reads: [], writes: [], idempotent: true, destructive: false },
  },
  handler: ({ report, results }) => Promise.resolve(checkReport(report, resultsOf(results))),
});

const runCheckInput = z.object({
  folder: z.string().min(1).describe("The folder of a downloaded run. Its name is the id of the run"),
});

const runCheckOutput = z.object({
  success: z.boolean().describe("False when a report has a problem"),
  run: z.number().int(),
  date: z.string(),
  reports: z.array(reportCheckOutput),
  error: failureShape.error,
});

/** The procedure `rig.run.check` checks each report of a downloaded run. Each report has its own span. */
export const runCheckProcedure: Procedure<RunCheckInput, RunCheck> = defineProcedure({
  path: ["rig", "run", "check"],
  input: runCheckInput,
  output: runCheckOutput,
  metadata: {
    description: "Check each report of a downloaded run of rig.yml against the outcome pins",
    args: ["folder"],
    effects: { reads: ["fs"], writes: [], idempotent: true, destructive: false },
    fsRoot: { paths: ["folder"] },
  },
  handler: ({ folder }) => {
    const { source, reports } = readRunReports(folder);
    const checks = [...reports].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, results]) => checkReport(name, results));
    const errors = checks.flatMap((one) => (one.error === undefined ? [] : [one.error]));
    return Promise.resolve({ success: errors.length === 0, run: source.run, date: source.date, reports: checks, ...(errors.length === 0 ? {} : { error: errors.join("\n") }) });
  },
});

const pinsUpdateInput = z.object({
  folders: z.array(z.string()).min(1).describe("The folder of each downloaded run. The name of a folder is the id of its run"),
  dryRun: z.boolean().optional().describe("Make the pins and write no file"),
});

const pinsUpdateOutput = z.object({
  success: z.boolean().describe("False when the new pins have a problem"),
  file: z.string(),
  written: z.boolean(),
  pins: z.number().int().describe("The count of the pins"),
  reports: z.number().int().describe("The count of the reports with pins"),
  runs: z.number().int().describe("The count of the runs of the call"),
  problems: z.array(z.string()),
  ...failureShape,
});

/** The procedure `rig.pins.update` makes `outcome-pins.json` again from the reports of downloaded runs. */
export const pinsUpdateProcedure: Procedure<PinsUpdateInput, PinsUpdate> = defineProcedure({
  path: ["rig", "pins", "update"],
  input: pinsUpdateInput,
  output: pinsUpdateOutput,
  metadata: {
    description: "Make outcome-pins.json again from the reports of downloaded runs of rig.yml",
    args: ["folders"],
    effects: { reads: ["fs"], writes: ["fs"], idempotent: true, destructive: true },
    fsRoot: { paths: ["folders"] },
  },
  handler: ({ folders, dryRun }) => {
    const { pins, check, written } = rebuildPins(folders, { dryRun: dryRun === true });
    const reports = Object.values(pins.reports);
    return Promise.resolve({
      success: check.failure === undefined,
      file: PINS_PATH,
      written,
      pins: reports.flat().length,
      reports: reports.length,
      runs: folders.length,
      problems: [...check.problems],
      ...failureFields(check),
    });
  },
});

const publicRunInput = z.object({
  class: z.string().min(1).describe("The id of the class of the probe, for example C021"),
  packages: z.array(z.string()).min(1).describe("The names of the packages that the probe examines"),
});

const publicRunOutput = z.object({
  success: z.boolean().describe("False when the public rig cannot examine a package"),
  problems: z.array(z.object({ kind: z.enum(["unknown-class", "held"]), package: z.string().optional(), text: z.string() })),
  ...failureShape,
});

/** The procedure `rig.security.check` tells which packages the public rig cannot examine for a class. */
export const publicRunProcedure: Procedure<PublicRunInput, PublicRunCheck> = defineProcedure({
  path: ["rig", "security", "check"],
  input: publicRunInput,
  output: publicRunOutput,
  metadata: {
    description: "Check that the public rig can examine the packages with the probe of a class",
    args: ["class", "packages"],
    effects: { reads: [], writes: [], idempotent: true, destructive: false },
  },
  handler: (input) => {
    const check = checkPublicRun(catalog, input.class, input.packages);
    return Promise.resolve({ success: check.failure === undefined, problems: [...check.problems], ...failureFields(check) });
  },
});

/** The record of the sweep. `class-sweep.test.ts` writes it. */
const SWEEP_URL = new URL("../../../docs/class-sweep.json", import.meta.url);

const sweepState = z.enum(SWEEP_STATES as readonly [SweepState, ...SweepState[]]);

const sweepListInput = z.object({
  package: z.string().optional().describe("The npm name of a package of the catalog"),
  class: z.string().optional().describe("The id of a class, for example C056"),
  state: sweepState.optional().describe("The state of the pairs: fails, passes, open (no target and no reason), excluded or waits (a reason tells why there is no target) or held (a security class with no public finding)"),
  installed: z.boolean().optional().describe("Only the packages that the rig installs, or only the other packages"),
});

const sweepListOutput = z.object({
  counts: z.record(sweepState, z.number().int()).describe("The count of the pairs of each state"),
  pairs: z.array(z.object({ package: z.string(), class: z.string(), state: sweepState, installed: z.boolean(), why: z.string().optional().describe("The reason of a pair with the state excluded or waits") })),
});

/** This function gives the reason of a pair with the state `excluded` or `waits`, and nothing for a different pair. */
function whyOf(pair: SweepPair): { readonly why?: string } {
  if (pair.state !== "excluded" && pair.state !== "waits") return {};
  const protocols = catalog.packageProtocols.filter((row) => row.package === pair.package).map((row) => row.protocol);
  const why = reasonOf({ ...pair, protocols })?.why;
  return why === undefined ? {} : { why };
}

/** The procedure `rig.sweep.list` gives the pairs of a package and a class, with the state of each pair in the rig. */
export const sweepListProcedure: Procedure<SweepFilter, SweepList> = defineProcedure({
  path: ["rig", "sweep", "list"],
  input: sweepListInput,
  output: sweepListOutput,
  metadata: {
    description: "List the pairs of a package and a bug class, with the state of each pair in the rig",
    args: ["package"],
    effects: { reads: ["fs"], writes: [], idempotent: true, destructive: false },
  },
  handler: async (filter) => {
    const pairs = sweepPairs(JSON.parse(await readFile(SWEEP_URL, "utf8")) as SweepRecord, filter);
    const count = (state: SweepState): number => pairs.filter((pair) => pair.state === state).length;
    const counts = Object.fromEntries(SWEEP_STATES.map((state) => [state, count(state)])) as Record<SweepState, number>;
    return { counts, pairs: pairs.map((pair) => ({ ...pair, ...whyOf(pair) })) };
  },
});

const armsReachInput = z.object({
  base: z.string().min(1).describe("The commit before the change, for example origin/main. The change goes from it to HEAD"),
  root: z.string().min(1).optional().describe("The root of the checkout. The default is the checkout of the rig"),
});

const armsReachOutput = z.object({
  total: z.number().int().describe("The count of all arms"),
  arms: z.array(z.object({ id: z.string(), paths: z.array(z.string()).describe("The paths of the change that reach the arm") })),
  jobs: z.array(z.string()).describe("The id of the arm of each job that rig-arms.yml starts for the change"),
  smoke: z.boolean().describe("True when only inputs of the install reach the arms, so one job is the smoke run"),
  notes: z.array(z.string()).describe("The lines about the change of the lockfile"),
});

/** The root of the checkout that has this file. */
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

/** This function gives a start of `git` in `root` that makes a span for each start. */
function tracedGit(root: string): Git {
  const git = gitIn(root);
  return (args) =>
    trace.getTracer(CHECK_SCOPE).startActiveSpan(`git ${args[0] ?? ""}`, { attributes: { "process.executable.name": "git" } }, (span) => {
      try {
        const output = git(args);
        span.setAttribute("process.exit.code", 0);
        return output;
      } catch (error) {
        const { status } = error as { readonly status?: unknown };
        if (typeof status === "number") span.setAttribute("process.exit.code", status);
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    });
}

/**
 * The procedure `rig.arms.reach` tells which arms the change from a commit to `HEAD` can alter, before a person or an
 * agent opens a pull request. The plan job of `rig-arms.yml` starts the same function.
 */
export const armsReachProcedure: Procedure<ArmsReachInput, ArmsReach> = defineProcedure({
  path: ["rig", "arms", "reach"],
  input: armsReachInput,
  output: armsReachOutput,
  metadata: {
    description: "Tell which arms the change from a commit to HEAD can alter",
    args: ["base"],
    effects: { reads: ["fs", "process"], writes: [], idempotent: true, destructive: false },
    fsRoot: { paths: ["root"] },
  },
  handler: ({ base, root = ROOT }) =>
    observeWork("arms-reach", { "rig.arms.base": base }, async (span) => {
      const { total, reach, plan, notes } = await reachOfChange({ root, base, git: tracedGit(root), lockReader: process.env["LOCK_READER"] ?? "" });
      span.setAttribute("rig.arms.reached", reach.size);
      return { total, arms: [...reach].map(([id, paths]) => ({ id, paths: [...paths] })), jobs: plan.rows.map((row) => row.id), smoke: plan.smoke, notes: [...notes] };
    }),
});

const mapCountsInput = z.object({
  rung: z.string().min(1).optional().describe("One rung of the map, for example kind. The default is each rung"),
});

const mapCountsOutput = z.object({
  gated: z.number().int().describe("The count of the pairs whose probe runs and stops a merge"),
  planned: z.number().int().describe("The count of the pairs whose probe is ready, and no workflow starts it yet"),
  gaps: z.number().int().describe("The count of the pairs with no probe"),
  rungs: z.array(z.object({ rung: z.string(), gated: z.number().int(), planned: z.number().int(), gaps: z.array(z.string()).describe("The classes with no probe at the rung") })),
});

/** The probe map: each class at each rung. */
const MAP_URL = new URL("../../../docs/probe-map.json", import.meta.url);

/** The procedure `rig.map.counts` counts the classes with a probe and the gaps at each rung of the probe map. */
export const mapCountsProcedure: Procedure<MapCountsInput, MapCounts> = defineProcedure({
  path: ["rig", "map", "counts"],
  input: mapCountsInput,
  output: mapCountsOutput,
  metadata: {
    description: "Count the bug classes with a probe and the gaps at each rung of the probe map",
    args: ["rung"],
    effects: { reads: ["fs"], writes: [], idempotent: true, destructive: false },
  },
  handler: ({ rung }) =>
    observeWork("map-counts", rung === undefined ? {} : { "rig.rung": rung }, async (span) => {
      const map = JSON.parse(await readFile(MAP_URL, "utf8")) as RigMap;
      const all = map.dimensions["env"] ?? [];
      if (rung !== undefined && !all.includes(rung)) throw new Error(`The probe map has no rung "${rung}". Its rungs are ${all.join(", ")}.`);
      const { cells } = rigCoverage(map);
      const rungs = (rung === undefined ? [...all] : [rung]).map((env) => {
        const own = cells.filter((cell) => cell.values["env"] === env);
        return { rung: env, gated: own.filter((cell) => cell.state === "gated").length, planned: own.filter((cell) => cell.state === "planned").length, gaps: own.filter((cell) => cell.state === "gap").map((cell) => cell.values["class"] ?? "") };
      });
      const sum = (of: (one: RungCounts) => number): number => rungs.reduce((total, one) => total + of(one), 0);
      const result = { gated: sum((one) => one.gated), planned: sum((one) => one.planned), gaps: sum((one) => one.gaps.length), rungs };
      span.setAttribute("rig.map.gaps", result.gaps);
      return result;
    }),
});

const mapGapsInput = z.object({
  rung: z.string().min(1).optional().describe("One rung of the map, for example vm. The default is each rung"),
  limit: z.number().int().min(1).optional().describe("The largest count of gaps in the list. The default is each gap"),
});

const mapGapsOutput = z.object({
  total: z.number().int().describe("The count of the gaps, also with a limit"),
  gaps: z.array(z.object({ class: z.string(), rung: z.string(), bugs: z.number().int().describe("The findings of the class in the catalog"), seconds: z.number().nullable().describe("The price of one run of the rung") })),
  prices: z.array(z.object({ rung: z.string(), seconds: z.number().nullable(), basis: z.enum(PRICE_BASES), source: z.string().optional(), text: z.string() })),
  absent: z.array(z.object({ class: z.string(), rung: z.string(), reason: z.string() })).describe("The pairs that cannot exist, each with its reason"),
});

/** The procedure `rig.map.gaps` sorts the gaps of the probe map: the most real bugs first, then the lowest price of a run. */
export const mapGapsProcedure: Procedure<MapGapsInput, MapGaps> = defineProcedure({
  path: ["rig", "map", "gaps"],
  input: mapGapsInput,
  output: mapGapsOutput,
  metadata: {
    description: "Sort the gaps of the probe map by the bugs of the class and the price of the rung",
    args: ["rung"],
    effects: { reads: ["fs"], writes: [], idempotent: true, destructive: false },
  },
  handler: ({ rung, limit }) =>
    observeWork("map-gaps", rung === undefined ? {} : { "rig.rung": rung }, async (span) => {
      const map = JSON.parse(await readFile(MAP_URL, "utf8")) as ProbeMap;
      const rungs = map.dimensions["env"] ?? [];
      if (rung !== undefined && !rungs.includes(rung)) throw new Error(`The probe map has no rung "${rung}". Its rungs are ${rungs.join(", ")}.`);
      const at = <T extends { readonly rung: string }>(all: readonly T[]): T[] => all.filter((one) => rung === undefined || one.rung === rung);
      const gaps = at(orderedGaps(map, bugsByClass(catalog.findingClasses)));
      const absent = at(absentPairs(map));
      span.setAttributes({ "rig.map.gaps": gaps.length, "rig.map.absent": absent.length });
      return { total: gaps.length, gaps: gaps.slice(0, limit), prices: at(RUNG_PRICES), absent };
    }),
});

const fabricCheckInput = z.object({
  folder: z.string().min(1).describe("The folder fabric of the records of a run, from the artifact rig-container of rig.yml"),
});

/** The record of each class at a rung with two ends. */
const armRecords = z.array(
  z.object({
    class: z.string(),
    passed: z.number().int().describe("The cases of the arm that passed"),
    failures: z.array(z.string()),
    found: z.number().int().describe("The results where the probe found the planted bug"),
    quiet: z.number().int().describe("The results where the probe was quiet on correct code"),
    controls: z.number().int().describe("The controls that gave their value"),
    crossed: z.number().int().describe("The connections that brought bytes from the far end of the rung"),
    bytes: z.number().int(),
    around: z.array(z.string()).describe("The hosts of the connections that went around the route"),
  }),
);

const fabricCheckOutput = z.object({
  success: z.boolean().describe("False when a class has a problem"),
  records: armRecords,
  problems: z.array(z.object({ class: z.string(), kind: z.enum(ARM_PROBLEM_KINDS), text: z.string() })),
  ...failureShape,
});

/** The procedure `rig.fabric.check` reads the record of each class at the rung `fabric` from a downloaded run, and checks it. */
export const fabricCheckProcedure: Procedure<FabricCheckInput, FabricCheck> = defineProcedure({
  path: ["rig", "fabric", "check"],
  input: fabricCheckInput,
  output: fabricCheckOutput,
  metadata: {
    description: "Check the record of each class at the rung fabric of a downloaded run",
    args: ["folder"],
    effects: { reads: ["fs"], writes: [], idempotent: true, destructive: false },
    fsRoot: { paths: ["folder"] },
  },
  handler: ({ folder }) => {
    const records = readArms(folder, wireClasses());
    const check = checkArms(records);
    return Promise.resolve({ success: check.failure === undefined, records, problems: [...check.problems], ...failureFields(check) });
  },
});

const vmCheckInput = z.object({
  folder: z.string().min(1).describe("The folder vm of the records of a run, from the artifact rig-vm of rig.yml"),
});

const vmRunInput = z.object({
  folder: z.string().min(1).describe("The folder that gets the records of the run. It is new or empty"),
  limitSeconds: z.number().int().min(1).optional().describe("The limit of all arms in seconds. The default is 600"),
});

const vmCheckOutput = z.object({
  success: z.boolean().describe("False when the run or a class has a problem"),
  facts: z
    .object({
      format: z.literal(VM_FACTS_FORMAT),
      host: z.object({ kernel: z.string().nullable(), hz: z.number().nullable(), vendor: z.string().nullable() }),
      bytesToNear: z.number().int().describe("The bytes that the interface of the near end received, by the counter of the kernel"),
      exit: z.number().int().describe("The exit code of the test run of the arms"),
    })
    .optional(),
  records: armRecords,
  problems: z.array(z.object({ class: z.string(), kind: z.enum(VM_PROBLEM_KINDS), text: z.string() })),
  ...failureShape,
});

/** This function reads the record of a run at the rung `vm` from `folder`, and checks it. */
function vmCheckOf(folder: string): VmCheck {
  const record = readVm(folder, wireClasses());
  const check = checkVm(record);
  return { success: check.failure === undefined, ...record, problems: [...check.problems], ...failureFields(check) };
}

/** The procedure `rig.vm.check` reads the record of a downloaded run at the rung `vm`, and checks the run and each class. */
export const vmCheckProcedure: Procedure<VmCheckInput, VmCheck> = defineProcedure({
  path: ["rig", "vm", "check"],
  input: vmCheckInput,
  output: vmCheckOutput,
  metadata: {
    description: "Check the record of each class at the rung vm of a downloaded run",
    args: ["folder"],
    effects: { reads: ["fs"], writes: [], idempotent: true, destructive: false },
    fsRoot: { paths: ["folder"] },
  },
  handler: ({ folder }) => Promise.resolve(vmCheckOf(folder)),
});

/**
 * The procedure `rig.vm.run` starts the container arm of each class at the rung `vm`, and checks the record. It is the
 * command that operates in the guest of the network labs. It refuses a machine that is not such a guest, before it
 * starts a container.
 */
export const vmRunProcedure: Procedure<VmRunInput, VmCheck> = defineProcedure({
  path: ["rig", "vm", "run"],
  input: vmRunInput,
  output: vmCheckOutput,
  metadata: {
    description: "Start the arm of each class in a guest of QEMU, and check the record",
    args: ["folder"],
    effects: { reads: ["fs", "process"], writes: ["fs", "process"], idempotent: false, destructive: false },
    fsRoot: { paths: ["folder"] },
  },
  handler: async ({ folder, limitSeconds = 600 }) => {
    requireGuest(readHost(), process.env);
    await runVmRung({ classes: wireClasses(), workspace: ROOT, folder, limitMs: limitSeconds * 1000 });
    return vmCheckOf(folder);
  },
});

/** The input of `rig.cluster.records`. */
export interface ClusterRecordsInput {
  readonly folder: string;
}

/** The summary of one file of records, with the path of the file in the folder. */
export interface ClusterFileSummary extends ClusterSummary {
  readonly file: string;
}

/** The records of the cluster in a folder of downloaded runs. */
export interface ClusterRecordsRead {
  readonly records: number;
  readonly failures: number;
  /** Each run, in the order of the ids. A run with no records is in the list too. */
  readonly runs: RunSummary[];
  /** The count of the last runs in a row whose tests passed and that have a result for each cell. */
  readonly inARow: number;
  readonly files: ClusterFileSummary[];
  /** The files that have no records of the format, for example the cut file of a job that GitHub stopped. */
  readonly unread: UnreadFile[];
}

/** A file whose content the procedure cannot read. */
export interface UnreadFile {
  readonly file: string;
  readonly error: string;
}

const clusterRecordsInput = z.object({
  folder: z.string().min(1).describe("The folder of one downloaded run, or a folder of many runs"),
});

const clusterRecordsOutput = z.object({
  records: z.number().int().describe("The count of the records of all files"),
  failures: z.number().int().describe("The count of the cells and starts with no result"),
  runs: z.array(
    z.object({
      run: z.string().describe("The id of the run from the name of its folder, or . for a folder that is one run"),
      files: z.number().int(),
      records: z.number().int(),
      failures: z.number().int(),
      unread: z.number().int().describe("The count of the files that are not files of records"),
      tests: z.enum(RUN_TESTS).describe("What the test report of the run tells. A run that stopped early has no report"),
    }),
  ),
  inARow: z.number().int().describe("The count of the last runs in a row whose tests passed and that have a result for each cell"),
  files: z.array(
    z.object({
      file: z.string(),
      arm: z.string(),
      records: z.number().int(),
      failures: z.array(z.object({ cell: z.string(), failure: z.string(), pods: z.array(z.string()).describe("One line for each pod at the time of the failure") })),
      longestWaitMs: z.number().optional().describe("The longest wait for a route that serves"),
      slowestStart: z.object({ pod: z.string(), seconds: z.number() }).optional().describe("The longest time from the node of a pod to the start of its container"),
      pulled: z.number().int().describe("The count of the images that a node pulled"),
      pullsFailed: z.number().int().describe("The count of the pulls that failed"),
      longestPullMs: z.number().optional(),
      readMs: z.number().describe("The time that the reads of the cluster took"),
    }),
  ),
  unread: z.array(z.object({ file: z.string(), error: z.string() })).describe("The files whose content is not a list of records"),
});

/** The file name of the test report in the artifact of the job `kind`. */
const KIND_REPORT = "rig-kind-report.json";

/**
 * This function gives the summary of each run in `paths`, the paths of `folder`. A run folder with no records counts as a
 * run, so a job whose cluster did not start ends a row of complete runs.
 */
async function runsOf(folder: string, paths: readonly string[], files: readonly ClusterFileSummary[], unread: readonly UnreadFile[]): Promise<RunSummary[]> {
  const idOf = (path: string): string => runOf(path.split(sep));
  // The files outside the run folders have no id, and they come first.
  const orderOf = (run: string): number => (run === "." ? -1 : Number(run));
  const ids = [...new Set(paths.map(idOf))].filter((id) => id !== "." || [...files, ...unread].some((one) => idOf(one.file) === "."));
  const runs = ids.map(async (run): Promise<RunSummary> => {
    const own = files.filter((one) => idOf(one.file) === run);
    const bad = unread.filter((one) => idOf(one.file) === run).length;
    const report = paths.find((one) => idOf(one) === run && basename(one) === KIND_REPORT);
    return {
      run,
      files: own.length + bad,
      records: own.reduce((sum, one) => sum + one.records, 0),
      failures: own.reduce((sum, one) => sum + one.failures.length, 0),
      unread: bad,
      tests: runTestsOf(report === undefined ? undefined : await readFile(join(folder, report), "utf8")),
    };
  });
  return (await Promise.all(runs)).toSorted((one, other) => orderOf(one.run) - orderOf(other.run));
}

/**
 * The procedure `rig.cluster.records` reads the records of the rung `kind` from the artifacts of one run or of many
 * runs. It gives the cells with no result and the state of the pods at that time. It also tells
 * which runs are complete. A folder with no records is an error, because it proves nothing.
 */
export const clusterRecordsProcedure: Procedure<ClusterRecordsInput, ClusterRecordsRead> = defineProcedure({
  path: ["rig", "cluster", "records"],
  input: clusterRecordsInput,
  output: clusterRecordsOutput,
  metadata: {
    description: "Give the cells of the rung kind with no result, and the state of the pods at that time",
    args: ["folder"],
    effects: { reads: ["fs"], writes: [], idempotent: true, destructive: false },
    fsRoot: { paths: ["folder"] },
  },
  handler: ({ folder }) =>
    observeWork("cluster-records", {}, async (span) => {
      const paths = (await readdir(folder, { recursive: true })).toSorted();
      const names = paths.filter((one) => one.endsWith(CLUSTER_RECORDS_SUFFIX));
      if (names.length === 0) throw new Error(`The folder ${folder} has no file with records of the cluster (*${CLUSTER_RECORDS_SUFFIX}).`);
      const files: ClusterFileSummary[] = [];
      const unread: UnreadFile[] = [];
      for (const file of names) {
        try {
          files.push({ file, ...clusterSummaryOf(clusterRecordsOf(await readFile(join(folder, file), "utf8"))) });
        } catch (error) {
          unread.push({ file, error: errorMessage(error) });
        }
      }
      const runs = await runsOf(folder, paths, files, unread);
      const result = { records: files.reduce((sum, one) => sum + one.records, 0), failures: files.reduce((sum, one) => sum + one.failures.length, 0), runs, inARow: runsInARow(runs), files, unread };
      span.setAttribute("rig.cluster.records", result.records);
      span.setAttribute("rig.cluster.failures", result.failures);
      span.setAttribute("rig.cluster.unread", unread.length);
      span.setAttribute("rig.cluster.runs", runs.length);
      span.setAttribute("rig.cluster.in_a_row", result.inARow);
      return result;
    }),
});

/** The procedures of the rig as data, for the registry of a host. */
export const rigModule: ProcedureModule = defineModule("@wirelab/rig", [reportCheckProcedure, runCheckProcedure, pinsUpdateProcedure, publicRunProcedure, sweepListProcedure, armsReachProcedure, mapCountsProcedure, mapGapsProcedure, fabricCheckProcedure, vmCheckProcedure, vmRunProcedure, clusterRecordsProcedure]);
