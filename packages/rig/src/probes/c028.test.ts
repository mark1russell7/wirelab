import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { structuredTargets } from "../targets/echo-sweeps.ts";
import { structuredFormTargets } from "../targets/form-sweeps.ts";
import { NO_REQUEST } from "../targets/raw-fields.ts";
import type { ValueTarget } from "../targets/target.ts";
import { arrayLiteral, filterLines, filterReference, hubReference, pgValue, rpcLines, rpcReference, searchLines, valueCodecTargets } from "../targets/value-codecs.ts";
import { CLASS_ID, KNOWN, knownFailLines, runProbe, sameEncodedValue } from "./c028.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = valueCodecTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

/** This function gives a request target of the table `docs` with the query pairs `pairs`. */
const docsTarget = (pairs: readonly (readonly [string, string])[]): string => `/docs?${new URLSearchParams([["select", "id"], ...pairs.map(([key, value]): [string, string] => [key, value])]).toString()}`;

describe("C028: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, valueCodecTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, valueCodecTargets)).toEqual([]);
    for (const target of valueCodecTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give a bad value only to a bad case", () => {
    for (const one of valueCodecTargets.flatMap((target) => target.cases)) expect(one.dims["value"] === undefined, one.detail).toBe(one.control === true);
  });

  it("give each case a different line", () => {
    const lines = valueLines(valueCodecTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C028 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(valueCodecTargets, (one) => one.control === true);
    const lines = valueLines(valueCodecTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(valueCodecTargets, (one) => one.control !== true)).toEqual(knownFails());
  });

  it("use the versions of the findings, or a release with the same code", () => {
    const versions = new Map(valueCodecTargets.map((one) => [one.package, one.version]));
    expect(versions.get("@microsoft/signalr")).toBe("11.0.0");
    // The findings of postgrest-js name 2.119.0. The built code of 2.119.0 and 2.119.2 is the same, byte for byte.
    expect(versions.get("@supabase/postgrest-js")).toBe("2.119.2");
  });
});

describe("the reference parsers of C028", () => {
  it("read a Postgres array literal, and refuse a text that is not one", () => {
    expect(arrayLiteral("{}")).toEqual([]);
    expect(arrayLiteral("{a,b}")).toEqual(["a", "b"]);
    expect(arrayLiteral('{"a","b c"}')).toEqual(["a", "b c"]);
    expect(arrayLiteral('{"a\\"b"}')).toEqual(['a"b']);
    expect(arrayLiteral("a,b")).toBeUndefined();
    expect(arrayLiteral("{a,}")).toBeUndefined();
    expect(arrayLiteral('{"a"b}')).toBeUndefined();
  });

  it("read a text as Postgres reads it for the type", () => {
    expect(pgValue("text", "open")).toBe('"open"');
    expect(pgValue("integer", "5")).toBe("5");
    expect(pgValue("integer", "five")).toBe("not an integer five");
    expect(pgValue("integer[]", "{1,2}")).toBe("[1,2]");
    expect(pgValue("text[]", "a,b")).toBe("not an array literal a,b");
    expect(pgValue("jsonb", '{"plan":"pro"}')).toBe('{"plan":"pro"}');
    expect(pgValue("jsonb", "[object Object]")).toBe("not json [object Object]");
    expect(pgValue("jsonb", "{[object Object]}")).toBe("not json {[object Object]}");
  });

  it("read the filters of a select, with no select pair", () => {
    expect(filterLines(docsTarget([["status", "eq.open"]]))).toEqual([filterReference("status", "eq", "open")]);
    expect(filterLines(docsTarget([["tags", 'eq.{"a","b"}']]))).toEqual([filterReference("tags", "eq", ["a", "b"])]);
    expect(filterLines(docsTarget([["meta", 'cs.{"plan":"pro"}']]))).toEqual([filterReference("meta", "cs", { plan: "pro" })]);
    expect(filterLines(docsTarget([["tags", "eq.a,b"]]))).toEqual(["tags eq not an array literal a,b"]);
    expect(filterLines(docsTarget([["meta", "neq.[object Object]"]]))).toEqual(["meta neq not json [object Object]"]);
  });

  it("read the arguments of a function call from the JSON body, or from the query", () => {
    expect(rpcLines({ method: "POST", url: "/rpc/search_items", body: '{"filter":{"status":"open"}}' })).toEqual([rpcReference("filter", { status: "open" })]);
    expect(rpcLines({ method: "GET", url: "/rpc/search_items?n=5&ids=%7B1%2C2%7D", body: "" })).toEqual([rpcReference("n", 5), rpcReference("ids", [1, 2])]);
    expect(rpcLines({ method: "GET", url: "/rpc/search_items?filter=%5Bobject+Object%5D", body: "" })).toEqual(["argument filter not json [object Object]"]);
    expect(rpcLines({ method: "POST", url: "/rpc/search_items", body: "{" })).toEqual(["body not json {"]);
  });

  it("give one stream id for each stream of a hub call, and keep the plain arguments", () => {
    expect(hubReference(["stream", 7, "stream"])).toEqual(["arguments [7]", "streams 2"]);
    expect(hubReference(["stream", "stream"])).toEqual(["arguments []", "streams 2"]);
  });
});

describe("the oracle of C028", () => {
  it("passes the value that the app gave, and a refusal with an error", () => {
    expect(sameEncodedValue({ kind: "value", values: [rpcReference("filter", { status: "open" })] }, [rpcReference("filter", { status: "open" })])).toBe("pass");
    expect(sameEncodedValue({ kind: "error", name: "TypeError", code: "", message: "The value has no encoding." }, ["arguments []", "streams 2"])).toBe("pass");
  });

  it("fails [object Object], a,b, the plain JSON of a stream and no request", () => {
    expect(sameEncodedValue({ kind: "value", values: ["argument filter not json [object Object]"] }, [rpcReference("filter", { status: "open" })])).toBe("fail");
    expect(sameEncodedValue({ kind: "value", values: ["tags eq not an array literal a,b"] }, [filterReference("tags", "eq", ["a", "b"])])).toBe("fail");
    expect(sameEncodedValue({ kind: "value", values: ['arguments [{"observers":[]}]', "streams 1"] }, hubReference(["stream", "stream"]))).toBe("fail");
    expect(sameEncodedValue({ kind: "value", values: [NO_REQUEST] }, hubReference(["stream"]))).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(sameEncodedValue({ kind: "timeout", limitMs: 5 }, ["arguments []", "streams 1"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C028 on an app that encodes its value", () => {
  it("gives the object argument of a GET call when the app writes it as JSON text", async () => {
    const filter = { status: "open" };
    expect(await searchLines({ filter: JSON.stringify(filter) }, { get: true })).toEqual([rpcReference("filter", filter)]);
  }, 30_000);
});

describe.runIf(rigEnabled)("C028 on the value codecs", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(valueCodecTargets);
    writeReport(results, "c028-value-codecs");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 120_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C028 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = valueCodecTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "structured", structuredTargets);
describeSweep(CLASS_ID, "structured-form", structuredFormTargets);
