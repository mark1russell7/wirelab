import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import type { Outcome } from "../outcome.ts";
import { replyTargets } from "../targets/reply-targets.ts";
import * as c001 from "./c001.ts";
import * as c003 from "./c003.ts";
import * as c032 from "./c032.ts";
import * as c033 from "./c033.ts";
import * as c034 from "./c034.ts";
import * as c037 from "./c037.ts";
import * as c041 from "./c041.ts";
import * as c046 from "./c046.ts";
import { caseProblems, expectCode, expectError, expectTrailer, replyFailLines as failLines, replyLine as line, type ReplyCase } from "./replies.ts";
import { writeReport } from "./report.ts";

/** The arm of this run, or undefined. The runs of the probes start only when `RIG` is `1`, as in `c017.test.ts`. */
const arm = currentArm(process.env);
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** One reply probe: its class, its cases and its run. */
interface Probe {
  readonly CLASS_ID: string;
  readonly cases: () => ReplyCase[];
  readonly runProbe: typeof c001.runProbe;
}

/** This function gives the line of each case of `probe` on the targets in `ids` that is not a control and that `fails` selects. */
function linesWhere(probe: Probe, fails: (one: ReplyCase) => boolean): (ids: readonly string[]) => string[] {
  return (ids) =>
    probe
      .cases()
      .filter((one) => ids.includes(one.target) && one.control !== true && fails(one))
      .map(line);
}

/**
 * Each reply probe, with the lines of the cases that fail. On `@connectrpc/connect-web` 2.3.0, these fails are the candidates of the
 * W16 review of connect-web: c4 (C001), c5 (C003), c11 (C032), c6 (C033), and c2 and c3 (C034). The other targets add their
 * known fails, for example the fails of `@protobuf-ts/grpcweb-transport` of W34. A probe module with a container arm
 * keeps its known fails, because the container arm expects them too.
 */
const PROBES: readonly (readonly [Probe, (ids: readonly string[]) => string[]])[] = [
  // Each key of `Object.prototype` gives a code that is not a code.
  [c001, c001.knownFailLines],
  // Each bad escape replaces the code of the wire.
  [c003, c003.knownFailLines],
  // A trailers-only stream loses its trailers.
  [c032, linesWhere(c032, () => true)],
  // The details with the code 0 hide the status 13 on connect-web (`c033.ts`). viem 2.58.0 gives `undefined` for an
  // empty 200 (F0159). postgrest-js gives a success for a HEAD 404 (F0168) and for a 500 with a JSON scalar that is
  // not empty (F0169).
  [
    c033,
    linesWhere(
      c033,
      (one) =>
        c033.isConnectWebKnownFail(one) ||
        (one.target === "viem@2.58.0/send-raw" && one.dims["status"] === "200 with empty body") ||
        one.target === "postgrest-js/count-head" ||
        (one.target === "postgrest-js/select" && one.dims["body"] !== "empty"),
    ),
  ],
  [c034, c034.knownFailLines],
  // protobuf-ts 2.11.1 does not decode the percent encoding of grpc-message (W34). The caller gets the text of the wire.
  [c037, linesWhere(c037, (one) => one.target.startsWith("protobuf-ts/"))],
  // protobuf-ts 2.11.1 reads the names of the trailer frame as case-sensitive (W34). A frame Grpc-Status: 5 gives
  // DATA_LOSS on a unary call and a success on a server stream. Grpc-Status: 0 passes by chance, because a missing
  // status after a message is a success.
  [c041, linesWhere(c041, (one) => one.target.startsWith("protobuf-ts/") && one.detail !== "one message and the trailer frame Grpc-Status")],
  // The timeout option of protobuf-ts 2.11.1 only sends grpc-timeout (F0243, W34). A stalled response hangs the call
  // until the time limit of the rig. The abort signal ends each stalled call.
  [c046, linesWhere(c046, (one) => one.target.startsWith("protobuf-ts/") && one.dims["control"] === "timeout option")],
];

describe("the reply probes: the cases and the catalog", () => {
  const ids = replyTargets.map((one) => one.id);

  it.each(PROBES.map(([probe]) => [probe.CLASS_ID, probe] as const))("%s uses only values of the catalog and targets of the rig", (_, probe) => {
    expect(caseProblems(probe.cases(), ids)).toEqual([]);
  });

  it.each(PROBES.map(([probe]) => [probe.CLASS_ID, probe] as const))("%s has a control case and a case that is not a control", (_, probe) => {
    const cases = probe.cases();
    expect(cases.some((one) => one.control === true)).toBe(true);
    expect(cases.some((one) => one.control !== true)).toBe(true);
    expect(cases.every((one) => one.class === probe.CLASS_ID)).toBe(true);
  });

  it("finds each problem of a case", () => {
    const one: ReplyCase = { ...(c001.cases()[2] as ReplyCase), dims: { key: "nope", colour: "red" }, target: "none" };
    expect(caseProblems([one], ids)).toEqual([
      'C001: the dimension "key" has no value "nope".',
      'C001: the catalog has no dimension "colour".',
      'C001: the rig has no target "none".',
    ]);
  });
});

describe("the judges", () => {
  const error = (code: string): Outcome => ({ kind: "error", name: "ConnectError", code, message: "m" });
  const value: Outcome = { kind: "value", values: ["a"], trailers: [["x-t", "v"]] };
  const timeout: Outcome = { kind: "timeout", limitMs: 1 };

  it("expectCode passes only an error with the code", () => {
    expect(expectCode("Internal")(error("Internal"))).toBe("pass");
    expect(expectCode("Internal")(error("Unknown"))).toBe("fail");
    expect(expectCode("Internal")(value)).toBe("fail");
    expect(expectCode("Internal")(timeout)).toBe("inconclusive");
  });

  it("expectError passes each error", () => {
    expect(expectError()(error("Unknown"))).toBe("pass");
    expect(expectError()(value)).toBe("fail");
    expect(expectError()(timeout)).toBe("inconclusive");
  });

  it("expectTrailer passes only a value with the trailer", () => {
    expect(expectTrailer("x-t", "v")(value)).toBe("pass");
    expect(expectTrailer("x-t", "w")(value)).toBe("fail");
    expect(expectTrailer("x-t", "v")({ kind: "value", values: ["a"] })).toBe("fail");
    expect(expectTrailer("x-t", "v")(error("Unknown"))).toBe("fail");
  });

  it("expectSession passes only the state and the count of connections, with no error out of a socket event", () => {
    const session = (...values: string[]): Outcome => ({ kind: "value", values });
    expect(c034.expectSession("connected", true)(session("state=connected", "connections=2"))).toBe("pass");
    expect(c034.expectSession("connected", true)(session("state=connected", "connections=1"))).toBe("fail");
    expect(c034.expectSession("connected", false)(session("state=connected", "connections=1"))).toBe("pass");
    expect(c034.expectSession("disconnected", false)(session("state=unavailable", "connections=1"))).toBe("fail");
    expect(c034.expectSession("connected", true)(session("state=connected", "connections=2", "uncaught=TypeError: x"))).toBe("fail");
    expect(c034.expectSession("connected", true)(error("worker"))).toBe("fail");
    expect(c034.expectSession("connected", true)(timeout)).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("the reply probes on each reply target", () => {
  it.each(PROBES.map(([probe, knownFails]) => [probe.CLASS_ID, probe, knownFails] as const))(
    "%s finds the known instances again, and each control passes",
    async (id, probe, knownFails) => {
      const results = await probe.runProbe(replyTargets);
      writeReport(results, id.toLowerCase());
      expect(results.filter((one) => one.control && one.verdict !== "pass").map(line)).toEqual([]);
      expect(failLines(results)).toEqual(knownFails(replyTargets.map((one) => one.id)));
    },
    120_000,
  );
});

/** The arm of this run is an arm of a reply probe. Its class has a reply probe, and each of its targets is a reply target. */
const replyArm =
  arm !== undefined && PROBES.some(([probe]) => probe.CLASS_ID === arm.arm.class) && arm.arm.targets.every((id) => replyTargets.some((one) => one.id === id));

describe.runIf(process.env["RIG"] === "1" && replyArm)("a reply probe on an arm", () => {
  it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const found = PROBES.find(([probe]) => probe.CLASS_ID === arm.arm.class);
    if (found === undefined) throw new Error(`No reply probe has the class ${arm.arm.class}.`);
    const targets = arm.arm.targets.map((id) => {
      const target = replyTargets.find((one) => one.id === id);
      if (target === undefined) throw new Error(`The rig has no reply target "${id}".`);
      return target;
    });
    const results = await found[0].runProbe(targets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    expect(results.filter((one) => one.control && one.verdict !== "pass").map(line)).toEqual([]);
    if (arm.kind === "base") expect(failLines(results)).not.toEqual([]);
    else expect(failLines(results)).toEqual([]);
  }, 120_000);
});
