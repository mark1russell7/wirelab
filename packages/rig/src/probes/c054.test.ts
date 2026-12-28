import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { CLIENTS } from "../targets/entry-layouts.ts";
import { declarationTargets, declaredTypes, hasBrowserBuild, publishesTypes, UNTYPED_CLIENTS } from "../targets/declaration-targets.ts";
import { rigPackageDir } from "../targets/strict-layouts.ts";
import { typeTargets } from "../targets/type-targets.ts";
import { checkTypes, compilerOptions, errorsText, literalOf, runTypeProbe, typeCaseProblems, type TypeResult } from "./c054.ts";
import { writeReport } from "./report.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, as in `replies.test.ts`. */
const arm = currentArm(process.env);
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The arm of this run is an arm of the type probe: its class is C054, and each of its targets is a type target. */
const typeArm = arm !== undefined && arm.arm.class === "C054" && arm.arm.targets.every((id) => typeTargets.some((one) => one.id === id));

/** The finding of each case that fails on the version of the rig, and the error of `tsc` that its repro gives. */
const KNOWN: Readonly<Record<string, { readonly finding: string; readonly error: string }>> = {
  "partysocket/types | a client of partysocket/ws on Node.js with no DOM lib": { finding: "F0052", error: "TS2304" },
  "partysocket/types | PartySocket.fetch with a host and a basePath, which the runtime accepts with no room": { finding: "F0054", error: "TS2741" },
  "pusher-js/types | the configuration example of the README: a channelAuthorization with only an endpoint": { finding: "F0080", error: "TS2322" },
  "pusher-js/types | a number in channel.subscriptionCount after a count event": { finding: "F0081", error: "TS2322" },
  "engine.io-client/types | perMessageDeflate: false, which its JSDoc names as the value that turns it off": { finding: "F0033", error: "TS2322" },
  "engine.io-client/types | send with a callback as its second argument, which the runtime accepts": { finding: "F0033", error: "TS2559" },
  "socket.io-client/types | the value of socket.recovered after a connection with no connection state recovery": { finding: "F0060", error: "TS2322" },
  "partysocket/types | the message of the same error event in onError of the React hooks of partysocket": { finding: "F0053", error: "TS2339" },
  "socket.io-client/types | the reply of timeout(ms).emitWithAck(), which the peer acknowledges with ok": { finding: "F0062", error: "TS2322" },
  "rxjs/types | the first value with resultSelector, an option of WebSocketSubjectConfig that the subject does not read": { finding: "F0006", error: "TS2322" },
  "realtime-js/types | the status disconnected of onHeartbeat after sendHeartbeat() on a client with no connection": { finding: "F0023", error: "TS2322" },
  "signalr/types | the value of subscriber.closed after the Completion of a stream, which its doc comment tells that the client sets": { finding: "F0112", error: "TS2322" },
  "postgrest-js/types | error instanceof PostgrestError for the error of the result of a failed select": { finding: "F0175", error: "TS2322" },
  "phoenix/types | a client of realtime-js with no type package, as in a browser project": { finding: "F0237", error: "TS2503" },
  "tus-js-client/declarations | a browser project with only the declared type packages": { finding: "F0269", error: "TS2591" },
  "msgpackr/declarations | a browser project with only the declared type packages": { finding: "F0270", error: "TS2591" },
  "@aws-sdk/client-s3/declarations | a browser project with only the declared type packages": { finding: "F0271", error: "TS2591" },
  "@apollo/client/declarations | a project of Node.js with the types of Node.js": { finding: "F0309", error: "TS2835" },
};

/** This function gives one line for a case or a result: the target and the detail. */
const line = (one: { readonly target: string; readonly detail: string }): string => `${one.target} | ${one.detail}`;

/** Each target of the class: the targets of one type, and the targets of all the declarations of a client. */
const allTargets = [...typeTargets, ...declarationTargets];

/** This function gives the line of each known fail of the targets with an id in `ids`, in the order of the cases. */
const knownFails = (ids: readonly string[]): string[] =>
  allTargets
    .filter((target) => ids.includes(target.id))
    .flatMap((target) => target.cases.map((one) => line({ target: target.id, detail: one.detail })))
    .filter((one) => KNOWN[one] !== undefined);

/** This function gives each fail of `results` whose outcome does not have the error of its finding. */
const wrongErrors = (results: readonly TypeResult[]): string[] =>
  results.filter((one) => one.verdict === "fail" && !one.outcome.includes(`error ${KNOWN[line(one)]?.error ?? "none"}`)).map((one) => `${line(one)}: ${one.outcome}`);

/** This function checks each result of a run against the known fails of `ids`. */
function expectKnown(results: readonly TypeResult[], ids: readonly string[], fails: readonly string[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.verdict === "fail").map(line)).toEqual(fails);
  expect(wrongErrors(results)).toEqual([]);
  expect(ids.length).toBeGreaterThan(0);
}

describe("the cases of C054", () => {
  it("use only values of the catalog, and each target has a control", () => {
    expect(typeCaseProblems(allTargets)).toEqual([]);
    for (const target of allTargets) expect(target.cases.some((one) => one.control === true)).toBe(true);
  });

  it("name a finding of C054 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === "C054").map((one) => one.finding);
    const cases = allTargets.flatMap((target) => target.cases.map((one) => ({ line: line({ target: target.id, detail: one.detail }), one })));
    for (const [key, known] of Object.entries(KNOWN)) {
      expect(ofClass).toContain(known.finding);
      expect(cases.find((each) => each.line === key)?.one.control, key).toBe(undefined);
    }
  });
});

describe("the declarations of each client", () => {
  it("have a target for each client that publishes types, and for no other client", () => {
    expect(CLIENTS.filter((name) => !publishesTypes(rigPackageDir(name)))).toEqual(UNTYPED_CLIENTS);
    expect(declarationTargets.map((one) => one.package)).toEqual(CLIENTS.filter((name) => !UNTYPED_CLIENTS.includes(name)));
  });

  it("have a browser case only for a client with a browser build, with the type packages that the client declares", () => {
    expect([{}, { browser: "x.js" }, { exports: { ".": { browser: "./x.js" } } }, { exports: { "./browser": "./x.js" } }].map(hasBrowserBuild)).toEqual([false, true, true, false]);
    expect(declaredTypes({})).toEqual([]);
    expect(declaredTypes({ dependencies: { "@types/node": "26" } })).toEqual(["node"]);
    expect(declaredTypes({ peerDependencies: { "@types/node": "26" } })).toEqual(["node"]);
    const browser = (name: string): unknown => declarationTargets.find((one) => one.package === name)?.cases[2]?.types;
    expect([browser("tus-js-client"), browser("ethers"), browser("@grpc/grpc-js")]).toEqual([[], ["node"], undefined]);
  });
});

describe("the oracle of C054", () => {
  it("gives the first errors of a long list, with the count of the others", () => {
    expect(errorsText(["a", "b", "c"])).toBe("a | b | c");
    expect(errorsText(["a", "b", "c"], 2)).toBe("a | b | 1 more");
    expect(errorsText(["a", "b"], 2)).toBe("a | b");
  });


  it("gives a literal for each plain runtime value, and none for an object", () => {
    expect([undefined, null, true, 3, "a"].map(literalOf)).toEqual(["undefined", "null", "true", "3", '"a"']);
    expect(literalOf({})).toBe(undefined);
    expect(literalOf(Number.NaN)).toBe(undefined);
  });

  it("reads the types of each package: skipLibCheck is off, and strict is on", () => {
    expect(compilerOptions({})).toEqual(expect.objectContaining({ skipLibCheck: false, strict: true, lib: ["es2023", "dom"], moduleResolution: "nodenext" }));
    expect(compilerOptions({ resolution: "bundler", lib: ["es2023"] })).toEqual(expect.objectContaining({ module: "preserve", moduleResolution: "bundler", lib: ["es2023"] }));
    expect(compilerOptions({})).toEqual(expect.objectContaining({ types: [] }));
    expect(compilerOptions({ types: ["node"] })).toEqual(expect.objectContaining({ types: ["node"] }));
  });
});

describe.runIf(rigEnabled)("the type probe of C054 on each type target", () => {
  it("tells a module that compiles from a module with a type error", () => {
    expect(checkTypes("export const one: number = 1;\n", {})).toEqual({ kind: "compiles" });
    const check = checkTypes('export const one: number = "1";\n', {});
    expect(check.kind === "errors" && check.errors.every((each) => each.includes("error TS2322"))).toBe(true);
  }, 60_000);

  it("finds the known instances again, with the errors of their repros, and each control passes", async () => {
    const results = await runTypeProbe(typeTargets);
    writeReport(results, "c054-types");
    const ids = typeTargets.map((one) => one.id);
    expectKnown(results, ids, knownFails(ids));
  }, 180_000);

  it("compiles the declarations of each client in each kind of project, with the known fails", async () => {
    const results = await runTypeProbe(declarationTargets, 3);
    writeReport(results, "c054-declarations");
    const ids = declarationTargets.map((one) => one.id);
    expectKnown(results, ids, knownFails(ids));
  }, 300_000);
});

describe.runIf(process.env["RIG"] === "1" && typeArm)("the type probe of C054 on an arm", () => {
  it("finds the known fails on the base commit, and no fail on the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const targets = typeTargets.filter((one) => arm.arm.targets.includes(one.id));
    const results = await runTypeProbe(targets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    const ids = targets.map((one) => one.id);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    expectKnown(results, ids, arm.kind === "base" ? knownFails(ids) : []);
  }, 180_000);
});
