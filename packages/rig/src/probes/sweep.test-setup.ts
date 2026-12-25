// The tests of one sweep. The test file of a class calls describeSweep with the targets of the class. Thus the sweep
// counts the targets as targets of the class, and each class has the same checks.
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import type { ValueTarget } from "../targets/target.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { runSweep, SWEEP_KNOWN, sweepKnownLines, WAITS, WAITS_FOR } from "./sweeps.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The time limit of one run of a sweep, in milliseconds. */
const RUN_MS = 180_000;

/** The options of a sweep. */
export interface SweepOptions {
  /** The count of the targets that run at the same time. */
  readonly lanes?: number;
}

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

/** This function declares the tests of the sweep `report` of the class `classId` on `targets`. */
export function describeSweep(classId: string, report: string, targets: readonly ValueTarget[], options: SweepOptions = {}): void {
  const arm = currentArm(process.env);
  const rig = process.env["RIG"] === "1";
  const armTargets = targets.filter((one) => arm?.arm.targets.includes(one.id) === true);

  describe(`${classId}: the sweep ${report}`, () => {
    it("runs in public only on packages with a public finding of the class, or when the class is not a security class", () => {
      expect(publicRunProblems(catalog, classId, targets.map((one) => one.package))).toEqual([]);
    });

    it("uses only values of the catalog, and each target has a control and a case", () => {
      expect(valueCaseProblems(classId, targets)).toEqual([]);
      for (const target of targets) {
        expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
        expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
      }
      const lines = valueLines(targets);
      expect(new Set(lines).size).toBe(lines.length);
    });

    it("names a finding of the class for each known fail, and no known fail is a control", () => {
      const ofClass = catalog.findingClasses.filter((one) => one.class === classId).map((one) => one.finding);
      const controls = valueLines(targets, (one) => one.control === true);
      const proven = catalog.probes.some((one) => one.class === WAITS_FOR && one.state === "proven");
      for (const line of sweepKnownLines(classId, targets)) {
        const finding = SWEEP_KNOWN[classId]?.[line];
        // A new instance waits while the probe of its primary class is not proven. The proof of that class ends the wait.
        if (finding === WAITS) expect(proven, line).toBe(false);
        else expect(ofClass, line).toContain(finding);
        expect(controls, line).not.toContain(line);
      }
    });
  });

  describe.runIf(rig && arm === undefined)(`${classId}: the run of the sweep ${report}`, () => {
    it(
      "finds the known instances again, each other client passes, and each control passes",
      async () => {
        const results = await runSweep(classId, targets, options.lanes);
        writeReport(results, `${classId.toLowerCase()}-${report}`);
        expectSound(results);
        expect(replyFailLines(results)).toEqual(sweepKnownLines(classId, targets));
      },
      RUN_MS,
    );
  });

  describe.runIf(rig && arm?.arm.class === classId && armTargets.length > 0)(`${classId}: the sweep ${report} on an arm`, () => {
    it(
      "finds the fault again on the base commit, and the fix closes it, with no new fail",
      async () => {
        if (arm === undefined) throw new Error("This run has no arm.");
        expect(armTargets.map((one) => one.id)).toEqual(arm.arm.targets);
        const results = await runSweep(classId, armTargets, options.lanes);
        writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
        expectSound(results);
        expect(replyFailLines(results)).toEqual(arm.kind === "base" ? sweepKnownLines(classId, armTargets) : []);
        expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
      },
      RUN_MS,
    );
  });
}
