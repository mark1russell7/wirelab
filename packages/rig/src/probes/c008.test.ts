import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { escapeTargets } from "../targets/escape-targets.ts";
import { escapeCaseProblems, escapeVerdict, reportText, runEscapeProbe, type EscapeResult } from "./c008.ts";
import { writeReport } from "./report.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, as in `replies.test.ts`. */
const arm = currentArm(process.env);
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The arm of this run is an arm of the escape probe: its class is C008, and each of its targets is an escape target. */
const escapeArm = arm !== undefined && arm.arm.class === "C008" && arm.arm.targets.every((id) => escapeTargets.some((one) => one.id === id));

/**
 * The finding of each case that fails on the version of the rig. In F0072, pusher-js keeps the `TypeError` inside, so
 * no escape comes. The case fails because the client gives no event and stays `connecting`.
 */
const KNOWN: Readonly<Record<string, string>> = {
  "realtime-js/socket | a binary frame of kind 9, which the client does not know": "F0022",
  "engine.io-client/handshake | an open packet that is not JSON": "F0029",
  "engine.io-client/handshake | an open packet with the JSON value null": "F0029",
  "engine.io-client/handshake | a poll response whose body stops before its length": "F0026",
  "pusher-js/socket | a pusher:error with the code null": "F0072",
  "pusher-js/socket | a presence channel_data that is not JSON": "F0076",
  "partysocket/url-provider | a URL provider that rejects with undefined": "F0040",
  "partysocket/url-provider | a URL provider that rejects with null": "F0040",
  "viem/ipc | a reply of eth_chainId that is JSON with no value": "F0151",
  "realtime-js/socket | a text frame that is not JSON": "F0236",
  "ethers/websocket | a frame that is not JSON": "F0135",
  "ethers/websocket | an eth_subscription message with no params": "F0135",
  "tus-js-client/url-storage | an upload that starts with a creation request, and a URL storage that rejects": "F0191",
  "tus-js-client/url-storage | an upload that starts with a resume of a known URL, and a URL storage that rejects": "F0191",
  "tus-js-client/url-storage | an upload that starts with two partial uploads, and a URL storage that rejects": "F0191",
};

/**
 * The tracker item of each new instance that the probe found. The gate of the catalog accepts its finding only when the
 * probe is proven, so the item adds the finding with the arms.
 */
const PENDING: Readonly<Record<string, string>> = {};

/** This function gives one line for a case or a result: the target and the detail. */
const line = (one: { readonly target: string; readonly detail: string }): string => `${one.target} | ${one.detail}`;

/** This function gives the line of each known fail of the targets with an id in `ids`, in the order of the cases. */
const knownFails = (ids: readonly string[]): string[] =>
  escapeTargets
    .filter((target) => ids.includes(target.id))
    .flatMap((target) => target.cases.map((one) => line({ target: target.id, detail: one.detail })))
    .filter((one) => KNOWN[one] !== undefined || PENDING[one] !== undefined);

/** This function checks each result of a run against the known fails of `ids`. */
function expectKnown(results: readonly EscapeResult[], ids: readonly string[], fails: readonly string[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.verdict === "fail").map(line)).toEqual(fails);
  expect(ids.length).toBeGreaterThan(0);
}

describe("the cases of C008", () => {
  it("use only values of the catalog, and each target has a control", () => {
    expect(escapeCaseProblems(escapeTargets)).toEqual([]);
    for (const target of escapeTargets) expect(target.cases.some((one) => one.control === true)).toBe(true);
  });

  it("name a finding of C008 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === "C008").map((one) => one.finding);
    const cases = escapeTargets.flatMap((target) => target.cases.map((one) => ({ line: line({ target: target.id, detail: one.detail }), one })));
    for (const [key, finding] of Object.entries(KNOWN)) {
      expect(ofClass).toContain(finding);
      expect(cases.find((each) => each.line === key)?.one.control, key).toBe(undefined);
    }
    for (const key of Object.keys(PENDING)) expect(cases.find((each) => each.line === key)?.one, key).toEqual(expect.not.objectContaining({ control: true }));
  });
});

describe("the oracle of C008", () => {
  const settled = { settled: true, outcome: "error event" };
  it("passes only a settled scenario with no escape", () => {
    expect(escapeVerdict({ escapes: [], outcome: settled, fault: undefined })).toBe("pass");
    expect(escapeVerdict({ escapes: ["uncaughtException TypeError: x"], outcome: settled, fault: undefined })).toBe("fail");
    expect(escapeVerdict({ escapes: [], outcome: { settled: false, outcome: "no outcome in 3000 ms" }, fault: undefined })).toBe("fail");
  });

  it("gives no verdict for a fault of the rig", () => {
    const report = { escapes: [], outcome: undefined, fault: "The scenario failed: Error: port" };
    expect(escapeVerdict(report)).toBe("inconclusive");
    expect(reportText(report)).toBe("The scenario failed: Error: port");
  });
});

describe.runIf(rigEnabled)("the escape probe of C008 on each escape target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runEscapeProbe(escapeTargets);
    writeReport(results, "c008-escapes");
    const ids = escapeTargets.map((one) => one.id);
    expectKnown(results, ids, knownFails(ids));
  }, 300_000);
});

describe.runIf(process.env["RIG"] === "1" && escapeArm)("the escape probe of C008 on an arm", () => {
  it("finds the known fails on the base commit, and no fail on the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const targets = escapeTargets.filter((one) => arm.arm.targets.includes(one.id));
    const results = await runEscapeProbe(targets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    const ids = targets.map((one) => one.id);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    expectKnown(results, ids, arm.kind === "base" ? knownFails(ids) : []);
  }, 300_000);
});
