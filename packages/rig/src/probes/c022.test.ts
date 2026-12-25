import { catalog } from "@wirelab/catalog";
import { Endianness } from "apache-arrow/fb/endianness";
import { Schema as SchemaTable } from "apache-arrow/fb/schema";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { apacheArrowEndiannessTarget, bigEndianIpc } from "../targets/flag-apache-arrow.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, knownFailLines, runProbe } from "./c022.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each flag target of C022. */
const targets: readonly ValueTarget[] = [apacheArrowEndiannessTarget];

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C022: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each path has a control", () => {
    expect(valueCaseProblems(CLASS_ID, targets)).toEqual([]);
    const paths = new Set(targets.flatMap((target) => target.cases.map((one) => one.dims["path"])));
    const controlled = new Set(targets.flatMap((target) => target.cases.filter((one) => one.control === true).map((one) => one.dims["path"])));
    expect([...controlled].sort()).toEqual([...paths].sort());
  });

  it("name a finding of C022 for each known fail, and no known fail is a control", () => {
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

describe("the input of C022", () => {
  it("has the flag endianness = Big in each schema that the writer of the package writes", () => {
    const write = SchemaTable.addEndianness;
    const written: Endianness[] = [];
    SchemaTable.addEndianness = (builder, value) => {
      written.push(value);
      write(builder, value);
    };
    try {
      bigEndianIpc("stream");
      expect(written).toEqual([Endianness.Big]);
      // The writer of the package puts the schema of a file only in its footer.
      bigEndianIpc("file");
      expect(written).toEqual([Endianness.Big, Endianness.Big]);
    } finally {
      SchemaTable.addEndianness = write;
    }
    expect(SchemaTable.addEndianness).toBe(write);
  });
});

describe.runIf(rigEnabled)("C022 on each flag target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(targets);
    writeReport(results, "c022-flags");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C022 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes it, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = targets.filter((one) => arm.arm.targets.includes(one.id));
    expect(armTargets.map((one) => one.id)).toEqual(arm.arm.targets);
    const results = await runProbe(armTargets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    expectSound(results);
    expect(replyFailLines(results)).toEqual(arm.kind === "base" ? knownFailLines(armTargets) : []);
    expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
  });
});
