import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { amplifyUrlTargets } from "../targets/amplify-realtime.ts";
import { urlValueTargets } from "../targets/header-sweeps.ts";
import { urlDerivedTargets } from "../targets/url-derived.ts";
import type { ValueTarget } from "../targets/target.ts";
import { httpUrlTargets } from "../targets/http-sweeps.ts";
import { socketUrlTargets } from "../targets/socket-sweeps.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c048.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = urlDerivedTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C048: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, urlDerivedTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, urlDerivedTargets)).toEqual([]);
    for (const target of urlDerivedTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(urlDerivedTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C048 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(urlDerivedTargets, (one) => one.control === true);
    const lines = valueLines(urlDerivedTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(urlDerivedTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the oracle of C048", () => {
  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["service s3", "region us-west-2"] }, ["service s3", "region us-west-2"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["service rig-bucket", "region s3-us-west-2"] }, ["service s3", "region us-west-2"])).toBe("fail");
    expect(exactValue({ kind: "error", name: "TypeError", code: "ERR_INVALID_URL", message: "Invalid URL" }, ["uri https://localhost:3000"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["url http://rig.invalid/echo/info?room=a"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C048 on each URL target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(urlDerivedTargets);
    writeReport(results, "c048-url-derived");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C048 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = urlDerivedTargets.filter((one) => arm.arm.targets.includes(one.id));
    expect(armTargets.map((one) => one.id)).toEqual(arm.arm.targets);
    const results = await runProbe(armTargets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    expectSound(results);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    if (arm.kind === "base") expect(replyFailLines(results)).toEqual(knownFails(armTargets));
    // The fix closes the cells that it covers. Each other known fail stays, and no new fail occurs.
    const covered = (line: string): boolean => (arm.arm.covers ?? [line]).some((cell) => line === cell || line.startsWith(`${cell} | `));
    if (arm.kind === "fixed") expect(replyFailLines(results)).toEqual(knownFails(armTargets).filter((line) => !covered(line)));
    expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
  });
});

// The sweep over the clients of the rig. sweeps.ts has the finding of each case that fails.
describeSweep(CLASS_ID, "http-urls", httpUrlTargets);
describeSweep(CLASS_ID, "socket-urls", socketUrlTargets);
describeSweep(CLASS_ID, "amplify-url", amplifyUrlTargets);
describeSweep(CLASS_ID, "url-value", urlValueTargets);
