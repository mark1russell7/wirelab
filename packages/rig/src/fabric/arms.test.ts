import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureChecks } from "../check-capture.ts";
import { armProblems, armsEnvOf, checkArms, classOfArm, wireClasses, readArms, runArms, type ArmRecord } from "./arms.ts";
import { laneRoutes, LANES_VARIABLE } from "./lanes.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "rig-fabric-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const lines = (all: readonly object[]): string => all.map((one) => `${JSON.stringify(one)}\n`).join("");
const connection = (down: number, peerHost = "10.2.0.2"): object => ({ port: 11_000, peerHost, end: "close", bytes: { up: 10, down } });

/** This function writes the records of one lane: the arms with the count of the connections before each, and the connections. */
function writeLane(lane: number, arms: readonly object[], connections: readonly object[]): void {
  const own = join(folder, `lane-${String(lane)}`);
  mkdirSync(own);
  writeFileSync(join(own, "arms.jsonl"), lines(arms));
  writeFileSync(join(own, "connections.jsonl"), lines(connections));
}

/** This function writes the report of vitest with one file for each class of `cases`, and the results of each probe. */
function writeRun(cases: Readonly<Record<string, readonly string[]>>, results: Readonly<Record<string, readonly object[]>>): void {
  const testResults = Object.entries(cases).map(([id, states]) => ({
    name: `/work/packages/rig/src/probes/${id.toLowerCase()}.container.test.ts`,
    message: states.length === 0 ? "The file has a syntax error." : "",
    assertionResults: states.map((status, at) => ({ status, fullName: `case ${String(at)}`, failureMessages: status === "failed" ? ["It is 2, not 1."] : [] })),
  }));
  writeFileSync(join(folder, "arms-report.json"), JSON.stringify({ testResults }));
  for (const [id, own] of Object.entries(results)) writeFileSync(join(folder, `rig-${id.toLowerCase()}-container.json`), JSON.stringify(own));
}

const GOOD: ArmRecord = { class: "C001", passed: 1, failures: [], found: 1, quiet: 1, controls: 0, crossed: 1, bytes: 9, around: [] };

describe("the arms of the rung fabric", () => {
  it("are the container arms, and the test of the fabric is not one of them", () => {
    expect(classOfArm("/a/src/probes/c017.container.test.ts")).toBe("C017");
    expect(classOfArm("/a/src/fabric/fabric.container.test.ts")).toBeUndefined();
    expect(wireClasses()).toContain("C017");
  });

  it("get no route and no variable of the outer test run, and they get the lanes", () => {
    const lanes = laneRoutes({ proxyHost: "a", control: "http://b:1", peerHost: "c", folder });
    const env = armsEnvOf({ PATH: "/bin", VITEST_POOL_ID: "1", RIG_PROXY_PORTS: "9200-9455", RIG_SCRIPT_CONTROL: "http://127.0.0.1:9190", RIG_REPORT: "/tmp/rig.json" }, { lanes, folder });
    expect(env).toMatchObject({ PATH: "/bin", RIG: "1", RIG_REPORT: join(folder, "rig.json"), [LANES_VARIABLE]: JSON.stringify(lanes) });
    expect(Object.keys(env).filter((name) => /^(VITEST|RIG_PROXY|RIG_SCRIPT)/.test(name))).toEqual([]);
  });
});

describe("the limit of the run", () => {
  it("stops the test run at its limit and gives -1", async () => {
    const lanes = laneRoutes({ proxyHost: "127.0.0.1", control: "http://127.0.0.1:9", peerHost: "127.0.0.1", folder });
    const capture = captureChecks();
    try {
      // A start of vitest takes longer than 1 ms, so this run cannot end before its limit.
      expect(await runArms({ rung: "vm", classes: ["C002"], lanes, folder, limitMs: 1 })).toBe(-1);
      const span = (await capture.telemetry.spans()).find((one) => one.name.endsWith("vm-arms-run"));
      expect(span?.attributes).toMatchObject({ "rig.rung": "vm", "rig.arms.classes": 1, "rig.arms.lanes": lanes.length, "rig.arms.limit.reached": true });
    } finally {
      await capture.end();
    }
    expect(readArms(folder, ["C002"]).flatMap(armProblems).map((one) => one.kind)).toContain("no-run");
  });
});

describe("the records of the rung fabric", () => {
  it("give each class its own cases, results and connections", () => {
    writeRun({ C001: ["passed", "skipped"], C002: ["passed"] }, { C001: [{ verdict: "fail" }, { verdict: "pass" }, { verdict: "pass" }], C002: [{ verdict: "fail", control: "value 3 rows" }] });
    // C001 has the first two connections of its lane. The second one brought no byte, so it did not cross.
    writeLane(1, [{ class: "C001", before: 0 }, { class: "C002", before: 2 }], [connection(100), connection(0), connection(7), connection(8)]);
    const records = readArms(folder, ["C001", "C002"]);
    expect(records).toEqual([
      { class: "C001", passed: 1, failures: [], found: 1, quiet: 2, controls: 0, crossed: 1, bytes: 100, around: [] },
      { class: "C002", passed: 1, failures: [], found: 1, quiet: 0, controls: 1, crossed: 2, bytes: 15, around: [] },
    ]);
    expect(records.flatMap(armProblems)).toEqual([]);
  });

  it("have each problem for a class that did not operate", () => {
    expect(readArms(folder, ["C001"]).flatMap(armProblems).map((one) => one.kind)).toEqual(["no-run", "no-planted-bug", "not-quiet", "no-crossing"]);
  });

  it("have a problem for a connection that went around the fabric", () => {
    writeRun({ C001: ["passed"] }, { C001: [{ verdict: "fail" }, { verdict: "pass" }] });
    writeLane(1, [{ class: "C001", before: 0 }], [connection(5), connection(5, "172.17.0.1")]);
    expect(readArms(folder, ["C001"]).flatMap(armProblems)).toEqual([
      { class: "C001", kind: "around-the-route", text: "connections went to 172.17.0.1 and not to the far end" },
    ]);
  });

  it("keep the message of a failed case, and of a file that stops before its first case", () => {
    writeRun({ C001: ["failed"], C002: [] }, {});
    const [first, second] = readArms(folder, ["C001", "C002"]);
    expect(first?.failures).toEqual(["case 0: It is 2, not 1."]);
    expect(second?.failures).toEqual(["The file has a syntax error."]);
  });

  it.each([
    ["no-run", { passed: 0 }],
    ["failed-case", { failures: ["It is 2, not 1."] }],
    ["no-planted-bug", { found: 0 }],
    ["not-quiet", { quiet: 0 }],
    ["no-crossing", { crossed: 0 }],
    ["around-the-route", { around: ["127.0.0.1"] }],
  ])("have the problem %s for a record with only that fault", (kind, fault) => {
    expect(armProblems(GOOD)).toEqual([]);
    expect(armProblems({ ...GOOD, ...fault }).map((one) => one.kind)).toEqual([kind]);
  });

  it("have a span, a count of the problems by kind and an error record", async () => {
    const capture = captureChecks();
    try {
      const { failure } = checkArms([GOOD, { ...GOOD, class: "C002", found: 0 }]);
      expect(failure?.error.message).toContain("C002 no-planted-bug: the probe found no planted bug");
      const spans = await capture.telemetry.spans();
      const span = spans.find((one) => one.name === "rig.check fabric-arms");
      expect(span?.attributes).toMatchObject({ "rig.rung": "fabric", "rig.arms.classes": 2, "rig.check.problem_count": 1, "rig.check.outcome": "problems" });
      expect(failure?.record.traceId).toBe(span?.spanContext().traceId);
      expect(await capture.problemCounts()).toEqual({ "fabric-arms no-planted-bug": 1 });
    } finally {
      await capture.end();
    }
  });
});
