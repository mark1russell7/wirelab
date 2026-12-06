import { setTimeout as delay } from "node:timers/promises";
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { PAGE_HREF, decisionLine, holdTimers, securePageTargets } from "../targets/secure-page.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, exactValue, runProbe } from "./c050.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = securePageTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive, and that each control passes with a value and not an error. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C050: the targets and the gate", () => {
  it("is a security class, so the public rig runs it only on packages with a public finding of the class", () => {
    expect(catalog.classes.find((one) => one.id === CLASS_ID)?.security).toBe("yes");
    expect(publicRunProblems(catalog, CLASS_ID, securePageTargets.map((one) => one.package))).toEqual([]);
    expect(publicRunProblems(catalog, CLASS_ID, ["no-such-package"])).toHaveLength(1);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, securePageTargets)).toEqual([]);
    for (const target of securePageTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(securePageTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C050 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(securePageTargets, (one) => one.control === true);
    const lines = valueLines(securePageTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case", () => {
    expect(valueLines(securePageTargets, (one) => one.control !== true)).toEqual(knownFails());
  });

  it("use the package and the version of the finding for each known fail", () => {
    for (const [line, id] of Object.entries(KNOWN)) {
      const target = securePageTargets.find((one) => valueLines([one]).includes(line));
      const finding = catalog.findings.find((one) => one.id === id);
      expect(target?.package, line).toBe(finding?.package);
      expect(target?.version, line).toBe(finding?.version);
    }
  });

  it("expect each URL of the public reports with localhost or a name under .localhost to connect", () => {
    for (const target of securePageTargets) {
      for (const one of target.cases.filter((each) => each.control !== true)) {
        expect(one.dims["host"] === "localhost" || one.dims["host"] === "*.localhost", one.detail).toBe(true);
        expect(one.expected[0]?.endsWith(": allowed"), one.detail).toBe(true);
      }
    }
  });
});

describe("the reference readers of C050", () => {
  it("put the page of each case on https", () => {
    expect(new URL(PAGE_HREF).protocol).toBe("https:");
  });

  it("give the line of a decision", () => {
    expect(decisionLine("http://localhost", "allowed")).toBe("http://localhost from a page on https: allowed");
  });

  it("hold each timer, and put back the real timers", async () => {
    const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
    let ran = false;
    const restore = holdTimers();
    try {
      const timer = setTimeout(() => {
        ran = true;
      }, 0);
      clearTimeout(timer);
      setTimeout(() => {
        ran = true;
      }, 0);
    } finally {
      restore();
    }
    // A held timer is not a timer of Node. Thus it does not start after this wait.
    await delay(5);
    expect(ran).toBe(false);
    expect(globalThis.setTimeout).toBe(real.setTimeout);
    expect(globalThis.clearTimeout).toBe(real.clearTimeout);
  });
});

describe("the oracle of C050", () => {
  it("passes the decision of the spec table", () => {
    const ok = [decisionLine("http://localhost", "allowed")];
    expect(exactValue({ kind: "value", values: ok }, ok)).toBe("pass");
  });

  it("fails a different decision and an error", () => {
    const ok = [decisionLine("http://localhost", "allowed")];
    expect(exactValue({ kind: "value", values: [decisionLine("http://localhost", "SecurityError")] }, ok)).toBe("fail");
    expect(exactValue({ kind: "error", name: "SyntaxError", code: "", message: "The URL is invalid" }, ok)).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(exactValue({ kind: "timeout", limitMs: 5 }, [])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C050 on a page on https", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(securePageTargets);
    writeReport(results, "c050-secure-page");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 60_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C050 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    // The gate of a security class also holds each arm: an arm starts only on a package with a public finding.
    const armTargets = securePageTargets.filter((one) => arm.arm.targets.includes(one.id));
    expect(publicRunProblems(catalog, CLASS_ID, armTargets.map((one) => one.package))).toEqual([]);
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
  }, 60_000);
});
