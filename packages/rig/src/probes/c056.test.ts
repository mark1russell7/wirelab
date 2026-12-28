import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { ALL_DECLARED, entriesOf, entryLayoutTargets, FLAT_FAULTS, loadEntries, packageOfSpecifier, undeclaredImports } from "../targets/entry-layouts.ts";
import { layoutEnv, layoutNames, strictLayoutTargets } from "../targets/strict-layouts.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c056.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { knownFailProblems } from "./sweep-known.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = strictLayoutTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C056: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, strictLayoutTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, strictLayoutTargets)).toEqual([]);
    for (const target of strictLayoutTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(strictLayoutTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C056 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines([...strictLayoutTargets, ...entryLayoutTargets], (one) => one.control === true);
    const lines = valueLines([...strictLayoutTargets, ...entryLayoutTargets]);
    const proven = new Set(catalog.probes.filter((one) => one.state === "proven").map((one) => one.class));
    expect(knownFailProblems(KNOWN, new Set(ofClass), proven)).toEqual([]);
    for (const line of Object.keys(KNOWN)) {
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(strictLayoutTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the layouts of C056", () => {
  it("link only the declared dependencies in the strict layout, and each dependency in the flat layout", () => {
    const strict = layoutNames("pnpm strict", "@microsoft/signalr");
    const flat = layoutNames("npm", "@microsoft/signalr");
    expect(strict).not.toContain("tough-cookie");
    expect(flat).toContain("tough-cookie");
    expect(strict.every((name) => flat.includes(name))).toBe(true);
  });

  it("start each case with no NODE_PATH, so the hoisted folder of the workspace does not hide a missing dependency", () => {
    const before = process.env["NODE_PATH"];
    process.env["NODE_PATH"] = "hoisted";
    try {
      expect(Object.keys(layoutEnv()).filter((key) => key.toUpperCase() === "NODE_PATH")).toEqual([]);
    } finally {
      if (before === undefined) delete process.env["NODE_PATH"];
      else process.env["NODE_PATH"] = before;
    }
  });
});

/** This function writes `files` (a path and its text) into a new folder, gives the folder to `use`, and removes it. */
async function withFiles<T>(files: Readonly<Record<string, string>>, use: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "wirelab-c056-test-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return await use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the entries of each client in each layout", () => {
  it("have a target for each client of the catalog that the rig installs by its own name", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { readonly dependencies: Readonly<Record<string, string>> };
    const clients = new Set(catalog.packages.map((one) => one.name));
    const installed = Object.keys(manifest.dependencies).filter((name) => clients.has(name));
    expect(installed.filter((name) => !entryLayoutTargets.some((one) => one.package === name))).toEqual([]);
  });

  it("use only values of the catalog, and each case has a different line and a control of the same entries", () => {
    expect(valueCaseProblems(CLASS_ID, entryLayoutTargets)).toEqual([]);
    const lines = valueLines(entryLayoutTargets);
    expect(new Set(lines).size).toBe(lines.length);
    for (const target of entryLayoutTargets) {
      const controls = target.cases.filter((one) => one.control === true);
      expect(controls, target.id).toHaveLength(FLAT_FAULTS[target.package] === undefined ? target.cases.length / 2 : 1);
    }
  });

  it("are the name of the package, or each key of its exports that is a module", () => {
    expect(entriesOf({ name: "a" })).toEqual(["a"]);
    expect(entriesOf({ name: "a", exports: { import: "./a.js", require: "./a.cjs" } })).toEqual(["a"]);
    expect(entriesOf({ name: "@s/a", exports: { ".": "./a.js", "./b": "./b.js", "./c/*": "./c/*.js", "./package.json": "./package.json", "./a.css": "./a.css" } })).toEqual(["@s/a", "@s/a/b"]);
  });

  it("need the package of a specifier, and no package for a path or a built-in module", () => {
    expect(["ws", "ws/lib/a.js", "@s/a/b", "./a", "/a", "C:\\a", "file:///a", "node:fs", "fs/promises"].map(packageOfSpecifier)).toEqual(["ws", "ws", "@s/a", undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it("fail on an undeclared package only, not on a missing peer or on a different error", () => {
    const manifest = { name: "a", version: "1.0.0", dependencies: { b: "1" }, peerDependencies: { react: "*" } };
    const missing = (entry: string, name: string) => ({ entry, error: { code: "ERR_MODULE_NOT_FOUND", message: `Cannot find package '${name}' imported from /x.js` } });
    const other = { entry: "a/dom", error: { code: "", message: "document is not defined" } };
    expect(undeclaredImports(manifest, [{ entry: "a" }, missing("a/react", "react"), other])).toEqual([ALL_DECLARED]);
    expect(undeclaredImports(manifest, [missing("a/c", "c/lib"), missing("a/c", "c")])).toEqual(["a/c needs c"]);
    expect(() => undeclaredImports(manifest, [other])).toThrow("No entry of a loads: document is not defined");
  });

  it("find an undeclared module of one entry in the strict layout, and the flat layout hides it", async () => {
    const files = {
      "package.json": JSON.stringify({ name: "bad", version: "1.0.0", exports: { ".": "./index.cjs", "./two": "./two.mjs" }, dependencies: { dep: "1" } }),
      "index.cjs": 'console.log("text of the entry"); module.exports = require("dep");',
      "two.mjs": 'import "hidden";',
      "node_modules/dep/package.json": JSON.stringify({ name: "dep", version: "1.0.0", dependencies: { hidden: "1" } }),
      "node_modules/dep/index.js": "",
      "node_modules/dep/node_modules/hidden/package.json": JSON.stringify({ name: "hidden", version: "1.0.0" }),
      "node_modules/dep/node_modules/hidden/index.js": "",
    };
    await withFiles(files, async (dir) => {
      expect(await loadEntries(dir, "pnpm strict", "each export")).toEqual(["bad/two needs hidden"]);
      expect(await loadEntries(dir, "npm", "each export")).toEqual([ALL_DECLARED]);
    });
  });
});

describe("the oracle of C056", () => {
  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["build gives a connection"] }, ["build gives a connection"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["build error Cannot find module 'tough-cookie'"] }, ["build gives a connection"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["build gives a connection"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C056 on each package in each layout", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(strictLayoutTargets);
    writeReport(results, "c056-strict-layouts");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });

  it("finds each entry of each client with declared imports only", async () => {
    const results = await runProbe(entryLayoutTargets);
    writeReport(results, "c056-entry-layouts");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(entryLayoutTargets));
  }, 300_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C056 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = strictLayoutTargets.filter((one) => arm.arm.targets.includes(one.id));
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
