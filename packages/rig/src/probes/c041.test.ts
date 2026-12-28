import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { headerMergeTargets, preferences } from "../targets/header-merges.ts";
import { mergedHeaderTargets } from "../targets/header-sweeps.ts";
import { headerCaseTargets } from "../targets/http-sweeps.ts";
import { CLASS_ID, MERGE_FINDINGS, knownMergeFailLines, runMergeProbe } from "./c041.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The header merge targets that the arm of this run names. An arm of the trailer frames names no target of this list. */
const armTargets = headerMergeTargets.filter((one) => arm?.arm.targets.includes(one.id) === true);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive" || (one.control && one.verdict !== "pass")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C041: the header merge targets", () => {
  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, headerMergeTargets)).toEqual([]);
    for (const target of headerMergeTargets) expect(new Set(target.cases.map((one) => one.control === true)), target.id).toEqual(new Set([true, false]));
  });

  it("give each case a different line", () => {
    const lines = valueLines(headerMergeTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("have one finding of C041 for each target, on the package of the target", () => {
    expect(Object.keys(MERGE_FINDINGS)).toEqual(headerMergeTargets.map((one) => one.id));
    for (const target of headerMergeTargets) {
      const finding = catalog.findings.find((one) => one.id === MERGE_FINDINGS[target.id]);
      expect(finding?.package, target.id).toBe(target.package);
      expect(catalog.findingClasses).toContainEqual({ finding: finding?.id, class: CLASS_ID, role: "primary" });
    }
  });

  it("read each preference of a Prefer header, in one order", () => {
    expect(preferences({ prefer: "tx=rollback, count=exact" })).toEqual(["count=exact", "tx=rollback"]);
    expect(preferences({ prefer: "count=exact,tx=rollback" })).toEqual(["count=exact", "tx=rollback"]);
    expect(preferences({})).toEqual([]);
  });
});

describe.runIf(rigEnabled)("C041 on the header merges", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runMergeProbe(headerMergeTargets);
    writeReport(results, "c041-header-merges");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownMergeFailLines(headerMergeTargets));
  }, 120_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID && armTargets.length > 0)("C041 on an arm of the header merges", () => {
  it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    expect(armTargets.map((one) => one.id).sort()).toEqual([...arm.arm.targets].sort());
    const results = await runMergeProbe(armTargets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    expectSound(results);
    expect(replyFailLines(results)).toEqual(arm.kind === "base" ? knownMergeFailLines(armTargets) : []);
    expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
  }, 120_000);
});

// The sweep over the clients of the rig. sweeps.ts has the finding of each case that fails.
describeSweep(CLASS_ID, "header-names", headerCaseTargets);
describeSweep(CLASS_ID, "merged-header", mergedHeaderTargets);
