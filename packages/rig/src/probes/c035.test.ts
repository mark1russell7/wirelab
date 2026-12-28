import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { surrogateTargets } from "../targets/echo-sweeps.ts";
import type { ValueTarget } from "../targets/target.ts";
import { bsonStringPayload, cleanUtf8Targets, msgpackPayload, msgpackUtf8Target, payloadValues, protobufjsUtf8Target } from "../targets/utf8-encoders.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c035.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each string target of C035. */
const targets: readonly ValueTarget[] = [protobufjsUtf8Target, msgpackUtf8Target, ...cleanUtf8Targets];

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[]): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C035: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each length has a control", () => {
    expect(valueCaseProblems(CLASS_ID, targets)).toEqual([]);
    for (const target of targets) {
      const lengths = new Set(target.cases.map((one) => one.dims["length"]));
      const controlled = new Set(target.cases.filter((one) => one.control === true).map((one) => one.dims["length"]));
      expect([...controlled].sort(), target.id).toEqual([...lengths].sort());
    }
  });

  it("give each input at each length of the catalog, except the reversed pair at length 1", () => {
    for (const target of targets) {
      const bad = target.cases.filter((one) => one.control !== true).map((one) => `${one.dims["input"] ?? ""} @ ${one.dims["length"] ?? ""}`);
      expect(bad.length, target.id).toBe(14);
      expect(bad, target.id).not.toContain("reversed pair @ 1");
    }
  });

  it("name a finding of C035 for each known fail, and no known fail is a control", () => {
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

describe("the oracle of C035", () => {
  it("passes only the exact payload of the reference", () => {
    const fffd = payloadValues(new Uint8Array([0xef, 0xbf, 0xbd]));
    expect(exactValue({ kind: "value", values: fffd }, fffd)).toBe("pass");
    expect(exactValue({ kind: "value", values: payloadValues(new Uint8Array([0xed, 0xa0, 0x80])) }, fffd)).toBe("fail");
    expect(exactValue({ kind: "error", name: "RangeError", code: "", message: "lone surrogate" }, fffd)).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, fffd)).toBe("inconclusive");
  });

  it("gives the size, the last bytes and the start of the hash of a payload", () => {
    expect(payloadValues(new Uint8Array([0x61, 0xef, 0xbf, 0xbd]))).toEqual(["4 bytes", "tail 61 ef bf bd", expect.stringMatching(/^sha256 [0-9a-f]{16}$/)]);
  });

  it("reads the payload of each header of a MessagePack str, and refuses another type", () => {
    expect([...msgpackPayload(new Uint8Array([0xa2, 0x61, 0x62]))]).toEqual([0x61, 0x62]);
    expect([...msgpackPayload(new Uint8Array([0xd9, 0x01, 0x61]))]).toEqual([0x61]);
    expect([...msgpackPayload(new Uint8Array([0xda, 0x00, 0x01, 0x61]))]).toEqual([0x61]);
    expect([...msgpackPayload(new Uint8Array([0xdb, 0x00, 0x00, 0x00, 0x01, 0x61]))]).toEqual([0x61]);
    expect(() => msgpackPayload(new Uint8Array([0x01]))).toThrow(/not the header/);
  });

  it("reads the payload of a BSON string with no NUL at its end", () => {
    // The document { a: "xy" }: its size, the type 2, the name "a", the size of the string, the bytes, a NUL and the end.
    expect([...bsonStringPayload(new Uint8Array([15, 0, 0, 0, 2, 0x61, 0, 3, 0, 0, 0, 0x78, 0x79, 0, 0]))]).toEqual([0x78, 0x79]);
  });
});

describe.runIf(rigEnabled)("C035 on each string target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(targets);
    writeReport(results, "c035-strings");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(targets));
    expect(knownFails(cleanUtf8Targets)).toEqual([]);
  });
});

describeSweep(CLASS_ID, "surrogate", surrogateTargets);
