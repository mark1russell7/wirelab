/**
 * The command-line face of the procedures of `procedures.ts`. The commands, the flags and the help come from the
 * schemas and the metadata of the procedures. `cli.ts` starts it.
 */
import { createProcedureCli, type FormatHook, type Print, type ProcedureCli } from "@procedures/cli-kit";
import { SWEEP_STATES } from "./class-sweep.ts";
import { rigModule, type ArmsReach, type ClusterRecordsRead, type FabricCheck, type MapCounts, type MapGaps, type SweepList, type VmCheck } from "./procedures.ts";

/** The fields of the results that the texts show. */
interface Shown {
  readonly report: string;
  readonly fails: number;
  readonly problems: readonly unknown[];
  readonly record?: { readonly traceId?: string };
}

/** This function gives the line of the trace of a result with problems, or no line. */
const traceLines = ({ record }: Pick<Shown, "record">): string[] => (record?.traceId === undefined ? [] : [`trace ${record.traceId}`]);

/** This function gives one line for the record of each class at the rung `rung`, and the count of the problems. */
const armLines = (one: FabricCheck | VmCheck, rung: string): string[] => [
  ...one.records.map((each) => `${each.class}: ${String(each.found)} found, ${String(each.quiet)} quiet, ${String(each.controls)} controls, ${String(each.crossed)} connections, ${String(each.bytes)} bytes`),
  `${String(one.records.length)} classes at the rung ${rung}, ${String(one.problems.length)} problems.`,
  ...traceLines({ ...(one.record?.traceId === undefined ? {} : { record: { traceId: one.record.traceId } }) }),
];

/** This function gives the line of the machine of a run at the rung `vm`, and then the lines of its classes. */
const vmLines = (one: VmCheck): string[] => [
  one.facts === undefined
    ? "The run has no facts of its machine."
    : `Kernel ${one.facts.host.kernel ?? "not known"}, system vendor ${one.facts.host.vendor ?? "not known"}. The kernel counted ${String(one.facts.bytesToNear)} bytes.`,
  ...armLines(one, "vm"),
];

/** The text of each result for a person. The command line prints the error of a failed result after it. */
const FORMAT: Readonly<Record<string, FormatHook>> = {
  "rig.report.check": (result) => {
    const one = result as Shown;
    return [`${one.report}: ${String(one.fails)} fails, ${String(one.problems.length)} problems.`, ...traceLines(one)];
  },
  "rig.run.check": (result) => {
    const run = result as { readonly run: number; readonly date: string; readonly reports: readonly Shown[] };
    const failed = run.reports.filter((one) => one.problems.length > 0);
    return [
      `Run ${String(run.run)} of ${run.date}: ${String(run.reports.length)} reports, ${String(failed.length)} with problems.`,
      ...failed.flatMap((one) => [`${one.report}: ${String(one.problems.length)} problems.`, ...traceLines(one)]),
    ];
  },
  "rig.pins.update": (result) => {
    const one = result as { readonly pins: number; readonly reports: number; readonly runs: number; readonly written: boolean } & Pick<Shown, "record">;
    const counts = `${String(one.pins)} pins of ${String(one.reports)} reports from ${String(one.runs)} runs`;
    return [one.written ? `outcome-pins.json has ${counts}.` : `The rebuild gives ${counts}. It wrote no file.`, ...traceLines(one)];
  },
  "rig.security.check": (result) => {
    const one = result as Shown;
    return [`The public run has ${String(one.problems.length)} problems.`, ...traceLines(one)];
  },
  "rig.arms.reach": (result) => {
    const { total, arms, jobs, smoke, notes } = result as ArmsReach;
    return [
      ...notes,
      ...arms.map((one) => `${one.id}: ${one.paths.join(", ")}`),
      `The change reaches ${String(arms.length)} of ${String(total)} arms.`,
      ...(smoke ? [`Only inputs of the install reach the arms, so the smoke run keeps the arm ${jobs[0] ?? "(none)"}.`] : []),
    ];
  },
  "rig.map.counts": (result) => {
    const { gated, planned, gaps, rungs } = result as MapCounts;
    return [`${String(gated)} gated pairs, ${String(planned)} planned, ${String(gaps)} gaps.`, ...rungs.map((one) => `${one.rung}: ${String(one.gated)} gated, ${String(one.planned)} planned, ${String(one.gaps.length)} gaps${one.gaps.length === 0 ? "" : ` (${one.gaps.join(" ")})`}`)];
  },
  "rig.map.gaps": (result) => {
    const { total, gaps, prices, absent } = result as MapGaps;
    // One line for each class, in the order of the gaps. The rungs of a class are in the order of their prices.
    const lines = new Map<string, string[]>();
    for (const one of gaps) lines.set(one.class, [...(lines.get(one.class) ?? []), one.rung]);
    const bugs = new Map(gaps.map((one) => [one.class, one.bugs]));
    return [
      `${String(total)} gaps. ${String(absent.length)} pairs cannot exist.`,
      ...prices.map((one) => `${one.rung}: ${one.seconds === null ? "no price" : `${String(one.seconds)} s`} (${one.basis}). ${one.text}`),
      ...[...lines].map(([id, rungs]) => `${id} (bugs: ${String(bugs.get(id) ?? 0)}): ${rungs.join(" ")}`),
    ];
  },
  "rig.fabric.check": (result) => armLines(result as FabricCheck, "fabric"),
  "rig.vm.check": (result) => vmLines(result as VmCheck),
  "rig.vm.run": (result) => vmLines(result as VmCheck),
  "rig.cluster.records": (result) => {
    const { records, failures, runs, inARow, files, unread } = result as ClusterRecordsRead;
    return [
      ...files.map((one) =>
        [
          `${one.file}: ${String(one.records)} records, ${String(one.failures.length)} with no result`,
          ...(one.longestWaitMs === undefined ? [] : [`longest wait for the route ${String(one.longestWaitMs)} ms`]),
          ...(one.slowestStart === undefined ? [] : [`slowest start ${String(one.slowestStart.seconds)} s`]),
          `${String(one.pulled)} pulls, ${String(one.pullsFailed)} failed`,
        ].join(", "),
      ),
      ...files.flatMap((file) => file.failures.flatMap((one) => [`${file.arm}, ${one.cell}: ${one.failure}`, ...one.pods.map((pod) => `  ${pod}`)])),
      ...unread.map((one) => `${one.file} is not a file of records: ${one.error}`),
      ...runs.flatMap((one) => [
        `run ${one.run}: ${String(one.records)} records in ${String(one.files)} files, ${String(one.failures)} with no result`,
        ...one.absent.map(({ arm, cells }) => `  ${arm} has no record of ${String(cells.length)} cells: ${cells.join("; ")}`),
      ]),
      `${String(inARow)} of ${String(runs.length)} runs in a row, up to the last run, have a result for each cell.`,
      `${String(records)} records in ${String(files.length)} files, ${String(failures)} with no result.`,
    ];
  },
  "rig.sweep.list": (result) => {
    const { counts, pairs } = result as SweepList;
    // One line for each package and state, so a list of all pairs stays readable.
    const lines = new Map<string, string[]>();
    for (const one of pairs) lines.set(`${one.package} ${one.state}`, [...(lines.get(`${one.package} ${one.state}`) ?? []), one.class]);
    return [`${String(pairs.length)} pairs: ${SWEEP_STATES.map((state) => `${String(counts[state])} ${state}`).join(", ")}.`, ...[...lines].map(([name, ids]) => `${name}: ${ids.join(" ")}`)];
  },
};

/** This function makes the command line of the rig. A test gives its own print functions. */
export function rigCli(print?: Print): ProcedureCli {
  return createProcedureCli({
    name: "wirelab",
    description: "the checks of the rig reports",
    procedures: rigModule.procedures,
    format: FORMAT,
    ...(print === undefined ? {} : { print }),
  });
}
