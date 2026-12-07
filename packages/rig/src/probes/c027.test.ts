import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { metadataPairs, NO_REQUEST, partyLines, partyReference, rawFieldTargets, requestFields } from "../targets/raw-fields.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, knownFailLines, runProbe, sameFields } from "./c027.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = rawFieldTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C027: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, rawFieldTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, rawFieldTargets)).toEqual([]);
    for (const target of rawFieldTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give a bad value only to a bad case", () => {
    for (const one of rawFieldTargets.flatMap((target) => target.cases)) expect(one.dims["badValue"] === undefined, one.detail).toBe(one.control === true);
  });

  it("give each case a different line", () => {
    const lines = valueLines(rawFieldTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C027 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(rawFieldTargets, (one) => one.control === true);
    const lines = valueLines(rawFieldTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(rawFieldTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the reference parsers of C027", () => {
  it("read the path segments and the query pairs of a request target, and decode each segment", () => {
    expect(requestFields("/parties/main/lobby?_pk=wirelab")).toEqual(partyReference({ room: "lobby" }));
    expect(requestFields("/parties/chat/lobby%3Frole%3Dadmin?_pk=wirelab")).toEqual(partyReference({ party: "chat", room: "lobby?role=admin" }));
    expect(requestFields("/parties/main/lobby?role=admin?_pk=wirelab")).toEqual(["segment parties", "segment main", "segment lobby", "query role=admin?_pk=wirelab"]);
    expect(requestFields("/parties/main/%E0%A4%A")).toEqual(["segment parties", "segment main", "segment not decodable %E0%A4%A"]);
  });

  it("read the pairs of a header Upload-Metadata, and drop a pair with an empty key or more than one space", () => {
    const b64 = (text: string): string => Buffer.from(text).toString("base64");
    expect(metadataPairs("")).toEqual([]);
    expect(metadataPairs(`filename ${b64("report.txt")},empty`)).toEqual(["filename=report.txt", "empty="]);
    expect(metadataPairs(`filename ${b64("report.txt")},project name ${b64("wirelab")}`)).toEqual(["filename=report.txt"]);
    expect(metadataPairs(`owner,team ${b64("ops")}`)).toEqual(["owner=", "team=ops"]);
    expect(metadataPairs(`filename ${b64("report.txt")},`)).toEqual(["filename=report.txt"]);
  });
});

describe("the oracle of C027", () => {
  it("passes the fields that the app gave, and a refusal with an error", () => {
    expect(sameFields({ kind: "value", values: ["filename=report.txt"] }, ["filename=report.txt"])).toBe("pass");
    expect(sameFields({ kind: "error", name: "Error", code: "", message: "The key has a space." }, ["filename=report.txt"])).toBe("pass");
  });

  it("fails a lost field, an extra field and no request", () => {
    expect(sameFields({ kind: "value", values: ["filename=report.txt"] }, ["filename=report.txt", "project name=wirelab"])).toBe("fail");
    expect(sameFields({ kind: "value", values: ["owner=", "team=ops"] }, ["owner,team=ops"])).toBe("fail");
    expect(sameFields({ kind: "value", values: [NO_REQUEST] }, partyReference({ room: "lobby#admin" }))).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(sameFields({ kind: "timeout", limitMs: 5 }, ["filename=report.txt"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C027 on an app that encodes its value", () => {
  it("gives the room and the party that the app gave, so the peer decodes each segment", async () => {
    const room = "lobby?role=admin#top";
    const party = "chat?role=admin";
    const lines = await partyLines({ party: encodeURIComponent(party), room: encodeURIComponent(room) });
    expect(lines).toEqual(partyReference({ party, room }));
  }, 30_000);
});

describe.runIf(rigEnabled)("C027 on the raw fields", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(rawFieldTargets);
    writeReport(results, "c027-raw-fields");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 120_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C027 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    // The gate of a security class also holds each arm: an arm starts only on a package with a public finding.
    const armTargets = rawFieldTargets.filter((one) => arm.arm.targets.includes(one.id));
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
  }, 120_000);
});
