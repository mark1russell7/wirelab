import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { dnsPacketCodecTarget, pointerMessage, summary } from "../targets/codec-dns-packet.ts";
import { codecContractTargets } from "../targets/codec-sweeps.ts";
import { contractSweepTargets } from "../targets/contract-sweeps.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, runProbe, sameAsSibling } from "./c053.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each codec target of C053. */
const targets: readonly ValueTarget[] = [dnsPacketCodecTarget];

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[]): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C053: the targets", () => {
  it("run in public: C053 is not a security class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each contract has a control", () => {
    expect(valueCaseProblems(CLASS_ID, targets)).toEqual([]);
    const contracts = new Set(targets.flatMap((target) => target.cases.map((one) => one.dims["contract"])));
    const controlled = new Set(targets.flatMap((target) => target.cases.filter((one) => one.control === true).map((one) => one.dims["contract"])));
    expect([...controlled].sort()).toEqual([...contracts].sort());
  });

  it("name a finding of C053 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(targets, (one) => one.control === true);
    const lines = valueLines(targets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });
});

describe("the oracle of C053", () => {
  it("passes only the exact values, and fails an error", () => {
    expect(sameAsSibling({ kind: "value", values: ["102"] }, ["102"])).toBe("pass");
    expect(sameAsSibling({ kind: "value", values: ["100"] }, ["102"])).toBe("fail");
    expect(sameAsSibling({ kind: "error", name: "RangeError", code: "", message: "out of range" }, ["102"])).toBe("fail");
    expect(sameAsSibling({ kind: "timeout", limitMs: 5 }, ["102"])).toBe("inconclusive");
  });

  it("crafts a message whose answer name points at the name of the question", () => {
    const message = pointerMessage();
    expect(message.readUInt16BE(12 + 15 + 4)).toBe(0xc00c);
    expect(message.subarray(12, 27).toString("latin1")).toBe("\u0001a\u0007example\u0003com\u0000");
    expect(summary(null)).toEqual(["null"]);
  });
});

describe.runIf(rigEnabled)("C053 on each codec target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(targets);
    writeReport(results, "c053-codecs");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(targets));
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C053 on an arm", () => {
  it("finds the fault again on the base commit, and no fault of the covered cells on the commit of the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = targets.filter((one) => arm.arm.targets.includes(one.id));
    expect(armTargets.map((one) => one.id)).toEqual(arm.arm.targets);
    const results = await runProbe(armTargets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    expectSound(results);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    if (arm.kind === "base") expect(replyFailLines(results)).toEqual(knownFails(armTargets));
    expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
  });
});

describeSweep(CLASS_ID, "codec-contract", codecContractTargets);
describeSweep(CLASS_ID, "contract-sweep", contractSweepTargets);
