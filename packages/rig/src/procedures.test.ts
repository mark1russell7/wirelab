import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MEASURED_MARK, type PinsFile } from "@mark1russell7/rigor-testkit/outcome-pins";
import type { Print } from "@procedures/cli-kit";
import { callerOf } from "@procedures/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ARMS } from "./arms.ts";
import { captureChecks } from "./check-capture.ts";
import { CLUSTER_RECORDS_FORMAT, type ClusterRecord } from "./kind/cluster-record.ts";
import { clusterStateOf } from "./kind/cluster-state.ts";
import { clusterSummaryOf } from "./kind/cluster-summary.ts";
import { OUTCOME_PINS } from "./probes/outcome-pins.ts";
import { checkPinSet, PINS_PATH, rebuildPins } from "./probes/run-reports.ts";
import { rigModule, type ClusterRecordsRead, type FabricCheck, type MapCounts, type MapGaps, type PinsUpdate, type PublicRunCheck, type ReportCheck, type RunCheck, type SweepList, type VmCheck } from "./procedures.ts";
import { rigCli } from "./rig-cli.ts";

const rig = callerOf(rigModule);

/** A report with pins, and the results that agree with them. A measured pin gets the number 12 at each mark. */
const REPORT = "c049-credential-paths";
const agreeing = OUTCOME_PINS.pins.filter((pin) => pin.report === REPORT).map((pin) => ({ target: pin.line, outcome: (pin.outcomes[0] ?? "").replaceAll(MEASURED_MARK, "12"), verdict: "fail" }));

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "rig-run-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** This function writes a downloaded run with the reports `reports`, and gives its folder. */
function writeRun(id: string, reports: Readonly<Record<string, readonly object[]>>, artifact = "rig-container", prefix = "rig-"): string {
  const dir = join(folder, id, artifact);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${artifact}-report.json`), JSON.stringify({ startTime: Date.UTC(2026, 11, 20, 5) }));
  for (const [name, results] of Object.entries(reports)) writeFileSync(join(dir, `${prefix}${name}.json`), JSON.stringify(results));
  return join(folder, id);
}

/** This function starts one command line, and gives its exit code and its texts. */
async function command(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const write = (text: string): void => void out.push(text);
  const spinner = { stop: () => {}, succeed: () => {}, fail: () => {}, text: "" };
  const print: Print = { info: write, success: write, warning: write, error: (text) => void err.push(text), table: () => {}, spin: () => spinner };
  return { code: await rigCli(print).run(argv), out, err };
}

describe("rig.report.check", () => {
  it("agrees with the pins of a known report, and gives each problem as data for another outcome", async () => {
    expect(agreeing.length).toBeGreaterThan(1);
    expect(await rig<ReportCheck>(["rig", "report", "check"], { report: REPORT, results: agreeing })).toEqual({ success: true, report: REPORT, fails: agreeing.length, problems: [] });
    const [first, ...rest] = agreeing;
    const checked = await rig<ReportCheck>(["rig", "report", "check"], { report: REPORT, results: [{ ...first, outcome: "another" }, ...rest] });
    expect(checked.success).toBe(false);
    expect(checked.problems.map((one) => [one.kind, one.line, one.observed])).toEqual([["changed", first?.target, "another"]]);
    expect(checked.error).toBe(checked.record?.message);
  });

  it("puts the span of the check in the trace of the call, and gives the trace in its record", async () => {
    const capture = captureChecks();
    try {
      const checked = await rig<ReportCheck>(["rig", "report", "check"], { report: REPORT, results: [] });
      const spans = await capture.telemetry.spans();
      const check = spans.find((span) => span.name === "rig.check outcome-pins");
      expect(check?.spanContext().traceId).toBe(checked.record?.traceId);
      expect(checked.record?.["name"]).toBe("OutcomePinError");
    } finally {
      await capture.end();
    }
  });
});

describe("rig.run.check", () => {
  it("checks each report of a run, in the order of the names, with one span for each", async () => {
    const run = writeRun("47000000001", { [REPORT]: agreeing, "arm-x": [{ target: "a", outcome: "x", verdict: "fail" }], "no-pins": [{ target: "a", outcome: "x", verdict: "fail" }] });
    const capture = captureChecks();
    try {
      const checked = await rig<RunCheck>(["rig", "run", "check"], { folder: run });
      expect([checked.success, checked.run, checked.date]).toEqual([false, 47000000001, "2026-12-20"]);
      expect(checked.reports.map((one) => [one.report, one.success])).toEqual([["arm-x", true], [REPORT, true], ["no-pins", false]]);
      expect((await capture.telemetry.spans()).filter((span) => span.name.startsWith("rig.check ")).map((span) => span.attributes["rig.report"])).toEqual(["arm-x", REPORT, "no-pins"]);
    } finally {
      await capture.end();
    }
  });

  it("refuses a folder that is not a run", async () => {
    await expect(rig(["rig", "run", "check"], { folder })).rejects.toThrow(/is not the id of a run/);
    mkdirSync(join(folder, "7"));
    await expect(rig(["rig", "run", "check"], { folder: join(folder, "7") })).rejects.toThrow(/has no report of vitest/);
  });
});

describe("rig.pins.update", () => {
  it("makes the pins from a run, and writes no file in a dry run", async () => {
    const before = readFileSync(PINS_PATH, "utf8");
    const run = writeRun("47000000002", { [REPORT]: agreeing }, "rig", "rig-c017-");
    const updated = await rig<PinsUpdate>(["rig", "pins", "update"], { folders: [run], dryRun: true });
    expect(updated).toMatchObject({ success: true, written: false, pins: OUTCOME_PINS.pins.length, runs: 1, problems: [] });
    expect(readFileSync(PINS_PATH, "utf8")).toBe(before);
  });

  it("writes the file, keeps the pins that agree, and adds the source and the new pin", () => {
    const file = join(folder, "pins.json");
    writeFileSync(file, readFileSync(PINS_PATH, "utf8"));
    const old = JSON.parse(readFileSync(PINS_PATH, "utf8")) as PinsFile;
    const run = writeRun("47000000003", { [REPORT]: agreeing, "no-pins": [{ target: "a", outcome: "x", verdict: "fail" }] });
    expect(rebuildPins([run], { file }).written).toBe(true);
    const made = JSON.parse(readFileSync(file, "utf8")) as PinsFile;
    expect(made.sources).toEqual([...old.sources, { run: 47000000003, date: "2026-12-20" }]);
    expect(made.reports).toEqual({ ...old.reports, "no-pins": [{ line: "a", outcome: "x" }] });
  });

  it("writes no file when the new pins have a problem, and gives the problem with its record", () => {
    const file = join(folder, "pins.json");
    const bad: PinsFile = { sources: [], skip: [], reports: { kept: [{ line: "a", oneOf: ["x"], reason: "a race" }] } };
    writeFileSync(file, JSON.stringify(bad));
    const { check, written } = rebuildPins([writeRun("47000000004", {})], { file });
    expect(written).toBe(false);
    expect(check.problems).toEqual(["kept: a: the rule one-of needs 2 different texts or more."]);
    expect(check.failure?.record.name).toBe("PinSetError");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(bad);
    expect(checkPinSet(OUTCOME_PINS).failure).toBeUndefined();
  });
});

describe("rig.security.check", () => {
  it("gives the packages that the public rig cannot examine", async () => {
    expect(await rig<PublicRunCheck>(["rig", "security", "check"], { class: "C021", packages: ["apache-arrow"] })).toEqual({ success: true, problems: [] });
    const refused = await rig<PublicRunCheck>(["rig", "security", "check"], { class: "C021", packages: ["apache-arrow", "no-such-package"] });
    expect(refused.success).toBe(false);
    expect(refused.problems.map((one) => [one.kind, one.package])).toEqual([["held", "no-such-package"]]);
  });
});

describe("rig.sweep.list", () => {
  it("gives the pairs of a package and a class with their state, and the count of each state", async () => {
    const signalr = await rig<SweepList>(["rig", "sweep", "list"], { package: "@microsoft/signalr", class: "C056" });
    expect(signalr).toEqual({ counts: { fails: 1, passes: 0, open: 0, excluded: 0, waits: 0, held: 0 }, pairs: [{ package: "@microsoft/signalr", class: "C056", state: "fails", installed: true }] });
    const fails = await rig<SweepList>(["rig", "sweep", "list"], { state: "fails", installed: true });
    expect(fails.pairs.length).toBe(fails.counts.fails);
    expect(fails.pairs.every((pair) => pair.state === "fails" && pair.installed)).toBe(true);
    expect(fails.pairs.length).toBeGreaterThan(0);
  });

  it("gives the reason of each pair that has no target because of a reason", async () => {
    const excluded = await rig<SweepList>(["rig", "sweep", "list"], { package: "ws", state: "excluded" });
    expect(excluded.pairs.map((pair) => [pair.class, pair.why])).toContainEqual(["C054", "The package publishes no types."]);
    const waits = await rig<SweepList>(["rig", "sweep", "list"], { state: "waits" });
    expect(waits.pairs.length).toBeGreaterThan(0);
    expect(waits.pairs.filter((pair) => pair.why === undefined)).toEqual([]);
    const passes = await rig<SweepList>(["rig", "sweep", "list"], { package: "ws", state: "passes" });
    expect(passes.pairs.length).toBeGreaterThan(0);
    expect(passes.pairs.filter((pair) => pair.why !== undefined)).toEqual([]);
  });

  it("refuses a state that the record does not have", async () => {
    await expect(rig(["rig", "sweep", "list"], { state: "unknown" })).rejects.toThrow(/state/);
  });
});

describe("rig.map.counts", () => {
  it("gives the counts of the baseline for each rung, with the classes of the gaps", async () => {
    const baseline = JSON.parse(readFileSync(new URL("../../../docs/probe-baseline.json", import.meta.url), "utf8")) as { readonly cells: Readonly<Record<string, string>> };
    const states = Object.values(baseline.cells);
    const all = await rig<MapCounts>(["rig", "map", "counts"], {});
    expect([all.gated, all.planned, all.gaps]).toEqual(["gated", "planned", "gap"].map((state) => states.filter((one) => one === state).length));
    const kind = await rig<MapCounts>(["rig", "map", "counts"], { rung: "kind" });
    expect(kind.rungs).toEqual(all.rungs.filter((one) => one.rung === "kind"));
    expect(kind.gated).toBeGreaterThan(0);
    await expect(rig(["rig", "map", "counts"], { rung: "moon" })).rejects.toThrow('no rung "moon"');
  });

  it("puts the count of the gaps in its span, with a duration", async () => {
    const capture = captureChecks();
    try {
      const { gaps } = await rig<MapCounts>(["rig", "map", "counts"], { rung: "kind" });
      const spans = await capture.telemetry.spans();
      expect(spans.find((one) => one.name === "rig.check map-counts")?.attributes).toMatchObject({ "rig.rung": "kind", "rig.map.gaps": gaps, "rig.check.outcome": "ok" });
      expect((await capture.telemetry.metricPoints()).map((one) => one.name)).toContain("rig.check.duration");
    } finally {
      await capture.end();
    }
  });
});

describe("rig.cluster.records", () => {
  const state = clusterStateOf(readFileSync(new URL("./kind/fixtures/fleet-late-pod.json", import.meta.url), "utf8"));
  const at = "2026-12-30T00:50:27Z";
  const green: ClusterRecord = { arm: "C013", cell: "a | b", ms: 1_000, at, readMs: 80, waits: [{ port: 30_200, ms: 1_900 }, { port: 30_201, ms: 2_400 }], state };
  const red: ClusterRecord = { arm: "fleet", cell: "the start of the server group", ms: 25_000, failure: "timed out", at, readMs: 90, waits: [], state, journals: [] };

  /** This function writes the file of records `name` of the run `run`. */
  function writeRecords(run: string, name: string, content: object): void {
    const dir = join(folder, run, "rig-kind");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), JSON.stringify(content));
  }

  it("gives each cell with no result of each run, with the state of the pods, and the longest times", async () => {
    writeRecords("1", "rig-c013-cluster-kind.json", { format: CLUSTER_RECORDS_FORMAT, arm: "C013", records: [green, green] });
    writeRecords("2", "rig-c000-fleet-cluster-kind.json", { format: CLUSTER_RECORDS_FORMAT, arm: "fleet", records: [red, { ...red, cell: "no answer", state: undefined, stateError: "no server" }] });
    const read = await rig<ClusterRecordsRead>(["rig", "cluster", "records"], { folder });
    expect([read.records, read.failures]).toEqual([4, 2]);
    expect(read.files.map((one) => [one.file, one.arm, one.records, one.longestWaitMs, one.pulled, one.pullsFailed, one.readMs])).toEqual([
      [join("1", "rig-kind", "rig-c013-cluster-kind.json"), "C013", 2, 2_400, 0, 0, 160],
      [join("2", "rig-kind", "rig-c000-fleet-cluster-kind.json"), "fleet", 2, undefined, 0, 0, 180],
    ]);
    expect(read.files[0]?.slowestStart?.seconds).toBe(0);
    // The start of a container that started again is not the start of its pod.
    const again = state.pods.map((pod) => ({ ...pod, containers: pod.containers.map((one) => ({ ...one, restarts: 1 })) }));
    expect(clusterSummaryOf({ format: CLUSTER_RECORDS_FORMAT, arm: "C013", records: [{ ...green, state: { ...state, pods: again } }] }).slowestStart).toBeUndefined();
    const failures = read.files[1]?.failures ?? [];
    expect(failures.map((one) => [one.cell, one.failure])).toEqual([["the start of the server group", "timed out"], ["no answer", "timed out"]]);
    expect(failures[0]?.pods[2]).toMatch(/^rig-fleet-6d7d974fd7-slcqf: not ready, phase Pending, no address, on its node for 25 s/);
    expect(failures[1]?.pods).toEqual(["no state: no server"]);
    const { code, out } = await command("rig", "cluster", "records", folder);
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("4 records in 2 files, 2 with no result.");
    expect(out.join("\n")).toContain("fleet, the start of the server group: timed out\n  rig-fleet-");
  });

  it("refuses a folder with no records, because it proves nothing", async () => {
    await expect(rig(["rig", "cluster", "records"], { folder })).rejects.toThrow("no file with records of the cluster");
  });

  it("names a file that it cannot read, and reads the other files", async () => {
    writeRecords("1", "rig-c011-cluster-kind.json", { format: "another/1", records: [] });
    writeRecords("1", "rig-c012-cluster-kind.json", {});
    writeFileSync(join(folder, "1", "rig-kind", "rig-c012-cluster-kind.json"), '{"format":"rig-clu');
    writeRecords("1", "rig-c013-cluster-kind.json", { format: CLUSTER_RECORDS_FORMAT, arm: "C013", records: [green] });
    const { records, files, unread } = await rig<ClusterRecordsRead>(["rig", "cluster", "records"], { folder });
    expect([records, files.map((one) => one.arm), unread.map((one) => one.file.slice(-26))]).toEqual([1, ["C013"], ["rig-c011-cluster-kind.json", "rig-c012-cluster-kind.json"]]);
    expect(unread[0]?.error).toContain(`does not have the format ${CLUSTER_RECORDS_FORMAT}`);
    expect((await command("rig", "cluster", "records", folder)).out.join("\n")).toContain("rig-c012-cluster-kind.json is not a file of records");
  });

  it("counts the last complete runs in a row, and a run that stopped early ends the row", async () => {
    const content = (records: readonly ClusterRecord[]): object => ({ format: CLUSTER_RECORDS_FORMAT, arm: "C013", records });
    const read = (): Promise<ClusterRecordsRead> => rig<ClusterRecordsRead>(["rig", "cluster", "records"], { folder });
    const report = (run: string): string => join(folder, run, "rig-kind", "rig-kind-report.json");
    // The run 9 is before the run 10: the order is the order of the numbers.
    for (const run of ["9", "10", "11", "12"]) {
      writeRecords(run, "rig-c013-cluster-kind.json", content([green]));
      writeFileSync(report(run), '{"success":true}');
    }
    const all = await read();
    expect([all.inARow, all.runs.map((one) => one.run)]).toEqual([4, ["9", "10", "11", "12"]]);
    // A run that stopped early has no failed record, and its report is absent or cut.
    rmSync(report("10"));
    expect([(await read()).inARow, (await read()).failures]).toEqual([2, 0]);
    writeFileSync(report("10"), '{"succ');
    expect((await read()).runs[1]?.tests).toBe("no report");
    // A run whose cluster did not start has a folder and no records.
    rmSync(join(folder, "11"), { recursive: true });
    mkdirSync(join(folder, "11"));
    const empty = await read();
    expect([empty.inARow, empty.runs[2]]).toEqual([1, { run: "11", files: 0, records: 0, failures: 0, unread: 0, tests: "no report" }]);
    const out = (await command("rig", "cluster", "records", folder)).out.join("\n");
    expect(out).toContain("run 11: 0 records in 0 files, 0 with no result, tests: no report");
    expect(out).toContain("The last 1 of 4 runs are complete");
    // A red test, a cell with no result and a cut file of records each end the row.
    writeFileSync(report("12"), '{"success":false}');
    expect([(await read()).inARow, (await read()).runs[3]?.tests]).toEqual([0, "failed"]);
    writeFileSync(report("12"), '{"success":true}');
    writeRecords("12", "rig-c013-cluster-kind.json", content([{ ...green, failure: "timed out" }]));
    expect((await read()).inARow).toBe(0);
    writeRecords("12", "rig-c013-cluster-kind.json", content([green]));
    writeFileSync(join(folder, "12", "rig-kind", "rig-c011-cluster-kind.json"), '{"format":"rig-clu');
    expect([(await read()).inARow, (await read()).runs[3]?.unread]).toEqual([0, 1]);
  });

  it("takes a folder with no run ids as one run, and a run with no test report is not complete", async () => {
    writeRecords(".", "rig-c013-cluster-kind.json", { format: CLUSTER_RECORDS_FORMAT, arm: "C013", records: [green] });
    const read = await rig<ClusterRecordsRead>(["rig", "cluster", "records"], { folder });
    expect([read.inARow, read.runs]).toEqual([0, [{ run: ".", files: 1, records: 1, failures: 0, unread: 0, tests: "no report" }]]);
  });

  it("puts the files outside the run folders first, so the runs stay in the order of their ids", async () => {
    const content = { format: CLUSTER_RECORDS_FORMAT, arm: "C013", records: [green] };
    // The name "2-old" is no id of a run, and its path is between the paths of the runs 10 and 9.
    for (const run of ["10", "2-old", "9"]) writeRecords(run, "rig-c013-cluster-kind.json", content);
    expect((await rig<ClusterRecordsRead>(["rig", "cluster", "records"], { folder })).runs.map((one) => one.run)).toEqual([".", "9", "10"]);
  });

  it("puts the count of the failures in its span", async () => {
    writeRecords("1", "rig-c000-fleet-cluster-kind.json", { format: CLUSTER_RECORDS_FORMAT, arm: "fleet", records: [red] });
    const capture = captureChecks();
    try {
      await rig(["rig", "cluster", "records"], { folder });
      expect((await capture.telemetry.spans()).find((one) => one.name === "rig.check cluster-records")?.attributes).toMatchObject({ "rig.cluster.records": 1, "rig.cluster.failures": 1, "rig.cluster.runs": 1, "rig.cluster.in_a_row": 0 });
    } finally {
      await capture.end();
    }
  });
});

describe("rig.map.gaps", () => {
  it("gives the gaps of the map, with the most bugs first, and the reason of each pair that cannot exist", async () => {
    const counts = await rig<MapCounts>(["rig", "map", "counts"], {});
    const all = await rig<MapGaps>(["rig", "map", "gaps"], {});
    expect([all.total, all.gaps.length]).toEqual([counts.gaps, counts.gaps]);
    expect(all.gaps.map((one) => one.bugs)).toEqual(all.gaps.map((one) => one.bugs).sort((one, other) => other - one));
    expect(all.absent.filter((one) => one.reason === "")).toEqual([]);
    const vendor = await rig<MapGaps>(["rig", "map", "gaps"], { rung: "vendor", limit: 2 });
    expect(vendor.total).toBe(counts.rungs.find((one) => one.rung === "vendor")?.gaps.length);
    expect(vendor.gaps).toEqual(all.gaps.filter((one) => one.rung === "vendor").slice(0, 2));
    expect(vendor.prices.map((one) => one.rung)).toEqual(["vendor"]);
    await expect(rig(["rig", "map", "gaps"], { rung: "moon" })).rejects.toThrow('no rung "moon"');
  });

  it("puts the counts in its span, and has one line for each class on the command line", async () => {
    const capture = captureChecks();
    try {
      const { total, absent } = await rig<MapGaps>(["rig", "map", "gaps"], { rung: "vendor" });
      const span = (await capture.telemetry.spans()).find((one) => one.name === "rig.check map-gaps");
      expect(span?.attributes).toMatchObject({ "rig.rung": "vendor", "rig.map.gaps": total, "rig.map.absent": absent.length, "rig.check.outcome": "ok" });
    } finally {
      await capture.end();
    }
    const { code, out } = await command("rig", "map", "gaps", "vendor");
    expect(code).toBe(0);
    expect(out.join("\n")).toMatch(/^C\d{3} \(bugs: \d+\): vendor$/m);
  });
});

describe("rig.fabric.check", () => {
  it("gives a problem for each class of a folder with no records, and the exit code 1", async () => {
    const checked = await rig<FabricCheck>(["rig", "fabric", "check"], { folder });
    expect(checked.success).toBe(false);
    expect(new Set(checked.problems.map((one) => one.class)).size).toBe(checked.records.length);
    expect(checked.record?.["name"]).toBe("RungArmsError");
    const { code, out } = await command("rig", "fabric", "check", folder);
    expect(code).toBe(1);
    expect(out.join("\n")).toContain(`${String(checked.records.length)} classes at the rung fabric, ${String(checked.problems.length)} problems.`);
  });
});

describe("rig.vm.check", () => {
  it("gives a problem for the run and for each class of a folder with no records, and the exit code 1", async () => {
    const checked = await rig<VmCheck>(["rig", "vm", "check"], { folder });
    expect(checked.success).toBe(false);
    expect(checked.facts).toBeUndefined();
    expect(new Set(checked.problems.map((one) => one.class)).size).toBe(checked.records.length + 1);
    expect(checked.record?.["name"]).toBe("RungArmsError");
    const { code, out } = await command("rig", "vm", "check", folder);
    expect(code).toBe(1);
    expect(out[0]).toBe("The run has no facts of its machine.");
    expect(out.join("\n")).toContain(`${String(checked.records.length)} classes at the rung vm, ${String(checked.problems.length)} problems.`);
  });
});

describe("rig.vm.run", () => {
  it("refuses a machine that is not a guest of the network labs, and writes no record", async () => {
    await expect(rig(["rig", "vm", "run"], { folder })).rejects.toThrow("only in a guest of");
    expect(readdirSync(folder)).toEqual([]);
  });
});

describe("the command line", () => {
  it("has one command for each procedure", async () => {
    const { code, out } = await command("--help");
    expect(code).toBe(0);
    for (const one of rigModule.procedures) expect(out.join("\n")).toContain(`wirelab ${one.path.join(" ")}`);
  });

  it("reads the results from a report file, and gives the exit code 1 for a problem", async () => {
    const good = join(folder, "good.json");
    writeFileSync(good, JSON.stringify(agreeing));
    expect(await command("rig", "report", "check", REPORT, "--results", `@${good}`)).toEqual({ code: 0, out: [`${REPORT}: ${String(agreeing.length)} fails, 0 problems.`], err: [] });
    const bad = join(folder, "bad.json");
    writeFileSync(bad, JSON.stringify(agreeing.slice(1)));
    const failed = await command("rig", "report", "check", REPORT, "--results", `@${bad}`);
    expect(failed.code).toBe(1);
    expect(failed.out[0]).toBe(`${REPORT}: ${String(agreeing.length - 1)} fails, 1 problems.`);
    expect(failed.err.join("\n")).toContain("gone: ");
  });

  it("lists the pairs of the sweep, one line for each package and state", async () => {
    expect(await command("rig", "sweep", "list", "@@microsoft/signalr", "--class", "C056")).toEqual({ code: 0, out: ["1 pairs: 1 fails, 0 passes, 0 open, 0 excluded, 0 waits, 0 held.", "@microsoft/signalr fails: C056"], err: [] });
  });

  it("tells the arms that a change reaches", async () => {
    expect(await command("rig", "arms", "reach", "HEAD")).toEqual({ code: 0, out: [`The change reaches 0 of ${String(ARMS.length)} arms.`], err: [] });
    const refused = await command("rig", "arms", "reach", "no-such-commit");
    expect([refused.code, refused.err.join("\n")]).toEqual([1, expect.stringContaining('The checkout has no commit "no-such-commit".')]);
  });

  it("rebuilds the pins in a dry run, and gives the exit code 1 for a folder that is not a run", async () => {
    const run = writeRun("47000000005", { [REPORT]: agreeing });
    const { code, out } = await command("rig", "pins", "update", run, "--dry-run");
    expect(code).toBe(0);
    expect(out).toEqual([expect.stringMatching(new RegExp(`^The rebuild gives ${String(OUTCOME_PINS.pins.length)} pins of \\d+ reports from 1 runs\\. It wrote no file\\.$`))]);
    const refused = await command("rig", "run", "check", folder);
    expect(refused.code).toBe(1);
    expect(refused.err.join("\n")).toContain("is not the id of a run");
  });

  it("exports the span, the count and the error record of a check over OTLP when the environment has an endpoint", async () => {
    // The names of the signals are plain text in the protobuf of OTLP.
    const bodies = new Map<string, string>();
    const collector = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const url = request.url ?? "";
        bodies.set(url, `${bodies.get(url) ?? ""}${Buffer.concat(chunks).toString("latin1")}`);
        response.end();
      });
    });
    await new Promise<void>((resolve) => void collector.listen(0, "127.0.0.1", resolve));
    try {
      const endpoint = `http://127.0.0.1:${String((collector.address() as AddressInfo).port)}`;
      const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
      const run = promisify(execFile)(process.execPath, [cli, "rig", "security", "check", "C021", "no-such-package"], { env: { PATH: process.env["PATH"], OTEL_EXPORTER_OTLP_ENDPOINT: endpoint } });
      await expect(run).rejects.toMatchObject({ code: 1, stdout: expect.stringMatching(/trace [0-9a-f]{32}/) as string });
      expect([...bodies.keys()].sort()).toEqual(["/v1/logs", "/v1/metrics", "/v1/traces"]);
      expect(bodies.get("/v1/traces")).toContain("rig.check public-run");
      expect(bodies.get("/v1/metrics")).toContain("rig.check.problems");
      expect(bodies.get("/v1/logs")).toContain("PublicRunError");
    } finally {
      await new Promise((resolve) => collector.close(resolve));
    }
  }, 30_000);
});
