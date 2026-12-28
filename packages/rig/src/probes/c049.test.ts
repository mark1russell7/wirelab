import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { amplifyCredentialTargets } from "../targets/amplify-realtime.ts";
import { ACCESS_TOKEN, PAGE_COOKIE, cookieLine, credentialPathTargets, pageFetch, tokenLine } from "../targets/credential-paths.ts";
import { credentialTargets } from "../targets/header-sweeps.ts";
import type { ValueTarget } from "../targets/target.ts";
import { authorizationTargets } from "../targets/http-sweeps.ts";
import { CLASS_ID, KNOWN, exactValue, knownFailLines, runProbe } from "./c049.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = credentialPathTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive, and that each control passes with a value and not an error. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

/** This function gives the cookie header that `pageFetch` gives to the real fetch for one request. */
async function cookieOf(origin: string, url: string, credentials: RequestInit["credentials"]): Promise<string | null> {
  let cookie: string | null = null;
  const real = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    cookie = new Headers(init?.headers).get("cookie");
    return Promise.resolve(new Response("ok"));
  };
  await pageFetch(origin, real as typeof fetch)(url, credentials === undefined ? {} : { credentials });
  return cookie;
}

describe("C049: the targets and the gate", () => {
  it("is not a security class, so the public rig runs it on each package", () => {
    expect(catalog.classes.find((one) => one.id === CLASS_ID)?.security).toBe("no");
    expect(publicRunProblems(catalog, CLASS_ID, credentialPathTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, credentialPathTargets)).toEqual([]);
    for (const target of credentialPathTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give the cases of a target one credential and one path, so each bad case has a control in the same cell", () => {
    for (const target of credentialPathTargets) {
      expect(new Set(target.cases.map((one) => one.dims["credential"])).size, target.id).toBe(1);
      expect(new Set(target.cases.map((one) => one.dims["path"])).size, target.id).toBe(1);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(credentialPathTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C049 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(credentialPathTargets, (one) => one.control === true);
    const lines = valueLines(credentialPathTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case", () => {
    expect(valueLines(credentialPathTargets, (one) => one.control !== true)).toEqual(knownFails());
  });

  it("use the package of the finding for each known fail", () => {
    for (const [line, id] of Object.entries(KNOWN)) {
      const target = credentialPathTargets.find((one) => valueLines([one]).includes(line));
      const finding = catalog.findings.find((one) => one.id === id);
      expect(target?.package, line).toBe(finding?.package);
    }
  });

  it("use the versions of the findings, or a release with the same code", () => {
    const versions = new Map(credentialPathTargets.map((one) => [one.package, one.version]));
    expect(versions.get("engine.io-client")).toBe("6.6.8");
    // F0017 names 2.119.0. The built code of 2.119.0 and 2.119.2 is the same, except the version text.
    // The 2 releases also pin the same `@supabase/phoenix` 0.4.5.
    expect(versions.get("@supabase/realtime-js")).toBe("2.119.2");
  });
});

describe("the reference readers of C049", () => {
  it("read the access token of a join and of a push of a token", () => {
    expect(tokenLine("phx_join", "realtime:room", { config: {}, access_token: ACCESS_TOKEN })).toBe(`phx_join realtime:room: access token ${ACCESS_TOKEN}`);
    expect(tokenLine("phx_join", "realtime:room", { config: {} })).toBe("phx_join realtime:room: no access token");
    expect(tokenLine("access_token", "realtime:room", { access_token: ACCESS_TOKEN })).toBe(`access_token realtime:room: access token ${ACCESS_TOKEN}`);
    expect(tokenLine("phx_join", "realtime:room", null)).toBe("phx_join realtime:room: no access token");
  });

  it("give the line of a request with its cookie", () => {
    expect(cookieLine("handshake", PAGE_COOKIE)).toBe("handshake: cookie lb_route=node-a");
    expect(cookieLine("post", undefined)).toBe("post: no cookie");
  });

  it("send the cookie of the page only to its origin, and never in the mode omit", async () => {
    const origin = "http://127.0.0.1:9200";
    expect(await cookieOf(origin, `${origin}/engine.io/?EIO=4`, "same-origin")).toBe(PAGE_COOKIE);
    expect(await cookieOf(origin, `${origin}/engine.io/?EIO=4`, "include")).toBe(PAGE_COOKIE);
    expect(await cookieOf(origin, `${origin}/engine.io/?EIO=4`, undefined)).toBe(PAGE_COOKIE);
    expect(await cookieOf(origin, `${origin}/engine.io/?EIO=4`, "omit")).toBeNull();
    expect(await cookieOf(origin, "http://127.0.0.1:9201/engine.io/?EIO=4", "include")).toBeNull();
  });
});

describe("the oracle of C049", () => {
  it("passes the credential on each message", () => {
    expect(exactValue({ kind: "value", values: [`phx_join realtime:room: access token ${ACCESS_TOKEN}`] }, [`phx_join realtime:room: access token ${ACCESS_TOKEN}`])).toBe("pass");
  });

  it("fails a message with no credential, a late push of the token, and an error", () => {
    const joinOk = [`phx_join realtime:room: access token ${ACCESS_TOKEN}`];
    expect(exactValue({ kind: "value", values: ["phx_join realtime:room: no access token"] }, joinOk)).toBe("fail");
    expect(exactValue({ kind: "value", values: ["phx_join realtime:room: no access token", `access_token realtime:room: access token ${ACCESS_TOKEN}`] }, joinOk)).toBe("fail");
    expect(exactValue({ kind: "error", name: "Error", code: "", message: "lost" }, joinOk)).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(exactValue({ kind: "timeout", limitMs: 5 }, [])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C049 on the credential paths", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(credentialPathTargets);
    writeReport(results, "c049-credential-paths");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 180_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C049 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = credentialPathTargets.filter((one) => arm.arm.targets.includes(one.id));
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
  }, 180_000);
});

// The sweep over the clients of the rig. sweeps.ts has the finding of each case that fails.
describeSweep(CLASS_ID, "authorization", authorizationTargets);
describeSweep(CLASS_ID, "amplify-credential", amplifyCredentialTargets);
describeSweep(CLASS_ID, "credential", credentialTargets);
