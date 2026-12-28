import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { fieldRangeTargets } from "../targets/codec-sweeps.ts";
import { float32Bytes } from "../targets/range-msgpackr.ts";
import { ivHex } from "../targets/range-hls-js.ts";
import { rangeTargets } from "../targets/range-targets.ts";
import { CLASS_ID, KNOWN, refusedOrExact, runProbe } from "./c025.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The range targets that the arm of this run names. The arm of the sweep names no target of this list. */
const armTargets = rangeTargets.filter((one) => arm?.arm.targets.includes(one.id) === true);

/** This function gives the line of each known fail of `targets`, in the order of the cases. */
const knownFails = (targets: typeof rangeTargets): string[] => valueLines(targets).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C025: the targets and the gate", () => {
  it("runs in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, rangeTargets.map((one) => one.package))).toEqual([]);
  });

  it("uses only values of the catalog, and each target has a control", () => {
    expect(valueCaseProblems(CLASS_ID, rangeTargets)).toEqual([]);
    for (const target of rangeTargets) expect(target.cases.some((one) => one.control === true)).toBe(true);
  });

  it("names a finding of C025 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(rangeTargets, (one) => one.control === true);
    const lines = valueLines(rangeTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });
});

describe("the oracle of C025", () => {
  it("passes an error or the exact value, and fails another value", () => {
    expect(refusedOrExact({ kind: "error", name: "RangeError", code: "", message: "too large" }, ["5"])).toBe("pass");
    expect(refusedOrExact({ kind: "value", values: ["5"] }, ["5"])).toBe("pass");
    expect(refusedOrExact({ kind: "value", values: ["0"] }, ["Infinity"])).toBe("fail");
    expect(refusedOrExact({ kind: "timeout", limitMs: 5 }, ["5"])).toBe("inconclusive");
  });

  it("writes a float32 of MessagePack and an IV of 16 octets", () => {
    expect(Buffer.from(float32Bytes(1.5)).toString("hex")).toBe("ca3fc00000");
    expect(ivHex(2n ** 32n + 1n)).toBe("00000000000000000000000100000001");
  });
});

describe.runIf(rigEnabled)("C025 on each range target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(rangeTargets);
    writeReport(results, "c025-ranges");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(rangeTargets));
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID && armTargets.length > 0)("C025 on an arm", () => {
  it("finds the fault again on the base commit, and no fault of the covered cells on the commit of the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    expect(armTargets.map((one) => one.id)).toEqual(arm.arm.targets);
    const results = await runProbe(armTargets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    expectSound(results);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    if (arm.kind === "base") expect(replyFailLines(results)).toEqual(knownFails(armTargets));
    expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
  });
});

// The sweep over the codecs of the rig. sweep-known.ts has the finding of each case that fails.
describeSweep(CLASS_ID, "field-range", fieldRangeTargets);
