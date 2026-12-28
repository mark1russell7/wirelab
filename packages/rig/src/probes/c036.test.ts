import { encodeWebSocketFrame, splitBytes } from "@mark1russell7/rigor-proxy";
import { catalog } from "@wirelab/catalog";
import { toUtf8String, Utf8ErrorFuncs } from "ethers";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { CONTAINER_SPEC } from "../container/plan.ts";
import { publicRunProblems } from "../security-gate.ts";
import { ETHERS_DOCUMENTED, HANDSHAKE_CASES, handshakeBytes, handshakeTarget, textValues, utf8DecoderTargets } from "../targets/utf8-decoders.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, knownFailLines, runProbe } from "./c036.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = utf8DecoderTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C036: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, utf8DecoderTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, utf8DecoderTargets)).toEqual([]);
    for (const target of utf8DecoderTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(utf8DecoderTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C036 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(utf8DecoderTargets, (one) => one.control === true);
    const lines = valueLines(utf8DecoderTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(utf8DecoderTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the oracle of C036", () => {
  it("gives the count and the tail of the code points of a text", () => {
    expect(textValues("�A")).toEqual(["2 code points", "tail fffd 41"]);
    expect(textValues("😀")).toEqual(["1 code point", "tail 1f600"]);
  });

  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["2 code points", "tail fffd 41"] }, ["2 code points", "tail fffd 41"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["1 code point", "tail fffd"] }, ["2 code points", "tail fffd 41"])).toBe("fail");
    expect(exactValue({ kind: "error", name: "TypeError", code: "INVALID_ARGUMENT", message: "invalid codepoint" }, ["error \"bad protocol\""])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["error \"nicht unterstützt\""])).toBe("inconclusive");
  });
});

describe("the documented differences of ethers", () => {
  it.each(ETHERS_DOCUMENTED)("hold for $what, and the default function refuses the bytes", ({ bytes, client, whatwg }) => {
    const input = Uint8Array.from(bytes);
    expect(toUtf8String(input, Utf8ErrorFuncs.replace)).toBe(client);
    expect(new TextDecoder().decode(input)).toBe(whatwg);
    expect(() => toUtf8String(input)).toThrow(/invalid codepoint/);
  });

  it("lose no valid byte before or after the bad bytes", () => {
    for (const { bytes, client, what } of ETHERS_DOCUMENTED) {
      expect(toUtf8String(Uint8Array.from([0x41, ...bytes, 0x42]), Utf8ErrorFuncs.replace), what).toBe(`A${client}B`);
    }
  });
});

describe("the handshake cases of C036 at the rung container", () => {
  it("have the same lines and the same values from memory and from the wire", () => {
    const memory = handshakeTarget("memory");
    const wire = handshakeTarget("wire");
    expect(valueLines([wire])).toEqual(valueLines([memory]));
    expect(wire.cases.map((one) => one.expected)).toEqual(memory.cases.map((one) => one.expected));
  });

  it("put each cut of each split of the plan inside a UTF-8 sequence of a bad case", () => {
    const pieces = CONTAINER_SPEC.ranges?.splitPieces;
    if (pieces === undefined) throw new Error("The plan of the rung container has no range of split pieces.");
    for (const one of HANDSHAKE_CASES.filter((each) => [...each.error].some((char) => (char.codePointAt(0) ?? 0) > 0x7f))) {
      // The proxy reads each WebSocket frame whole, so a split cuts the frame with its header.
      const frame = encodeWebSocketFrame({ opcode: one.frame === "text" ? 1 : 2, payload: handshakeBytes(one.error) });
      for (let count = pieces[0]; count <= pieces[1]; count += 1) {
        const starts = splitBytes(frame, count)
          .slice(1)
          .map((part) => part[0] ?? 0);
        expect(
          starts.every((byte) => (byte & 0xc0) === 0x80),
          `${one.detail}, ${String(count)} pieces`,
        ).toBe(true);
      }
    }
  });
});

describe.runIf(rigEnabled)("C036 on each decoder target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(utf8DecoderTargets);
    writeReport(results, "c036-utf8-decoders");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C036 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = utf8DecoderTargets.filter((one) => arm.arm.targets.includes(one.id));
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
