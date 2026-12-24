import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SpanStatusCode } from "@opentelemetry/api";
import { callerOf } from "@procedures/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitIn, reachOfChange } from "./arm-change.ts";
import { ARMS_FILE, CATALOG_DATA, LOCKFILE, RIG } from "./arm-reach.ts";
import { ARMS } from "./arms.ts";
import { captureChecks } from "./check-capture.ts";
import { rigModule, type ArmsReach } from "./procedures.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
/** The id of the empty tree of git. A change from it has each file. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const PROBE = `${RIG}/src/probes/outcome-pins.test.ts`;

const reachProcedure = (input: object): Promise<ArmsReach> => callerOf(rigModule)<ArmsReach>(["rig", "arms", "reach"], input);

/** A small checkout: the files that the plan reads, one commit, and then one commit for each change. */
let checkout: string;
let first: string;
const git = (...args: readonly string[]): string => gitIn(checkout)(["-c", "user.name=rig", "-c", "user.email=rig@example.invalid", "-c", "commit.gpgsign=false", ...args]).trim();

/** This function writes `text` after the file `path`, and gives the commit before and the commit after the change. */
function change(path: string, text: string): string {
  const before = git("rev-parse", "HEAD");
  writeFileSync(join(checkout, path), `${readFileSync(join(checkout, path), "utf8")}${text}`);
  git("commit", "--quiet", "--all", "--message", "change");
  return before;
}

beforeAll(() => {
  checkout = mkdtempSync(join(tmpdir(), "rig-checkout-"));
  for (const path of [`${RIG}/src`, `${RIG}/package.json`, CATALOG_DATA, LOCKFILE]) {
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    cpSync(join(ROOT, path), join(checkout, path), { recursive: true });
  }
  git("init", "--quiet");
  git("add", "--all");
  git("commit", "--quiet", "--message", "first");
  first = git("rev-parse", "HEAD");
}, 60_000);
afterAll(() => {
  rmSync(checkout, { recursive: true, force: true });
});

describe("reachOfChange", () => {
  it("reaches each arm from the empty tree, and no arm from the same commit", async () => {
    const all = await reachOfChange({ root: checkout, base: EMPTY_TREE });
    expect([all.total, all.reach.size, all.plan.smoke]).toEqual([ARMS.length, ARMS.length, false]);
    const none = await reachOfChange({ root: checkout, base: "HEAD" });
    expect([none.reach.size, none.plan.rows, none.plan.smoke]).toEqual([0, [], false]);
  });

  it("gives the path that reaches each arm, and reads the checkout of root", async () => {
    const [arm] = ARMS;
    const probe = `${RIG}/src/probes/${(arm?.class ?? "").toLowerCase()}.ts`;
    expect(existsSync(join(checkout, probe))).toBe(true);
    const before = change(probe, "export const changedByTheTest = 1;\n");
    const { reach } = await reachOfChange({ root: checkout, base: before });
    expect(reach.get(arm?.id ?? "")).toEqual([probe]);
    expect(reach.size).toBeLessThan(ARMS.length);
    const test = change(PROBE, "// A comment.\n");
    expect((await reachOfChange({ root: checkout, base: test })).reach.size).toBe(0);
  });

  it("reaches each arm and tells the reason when the reader of the lockfile fails", async () => {
    const before = change(LOCKFILE, "# A comment.\n");
    const { reach, notes } = await reachOfChange({ root: checkout, base: before, lockReader: join(checkout, "no-reader.js") });
    expect(reach.size).toBe(ARMS.length);
    expect(notes).toEqual([expect.stringContaining(`No verdict of ${LOCKFILE}, so its change reaches each arm: `)]);
  });

  it("refuses a base that is not a commit, and never reads it as an option of git", async () => {
    await expect(reachOfChange({ root: checkout, base: "no-such-commit" })).rejects.toThrow('The checkout has no commit "no-such-commit".');
    const file = join(checkout, "written-by-git");
    await expect(reachOfChange({ root: checkout, base: `--output=${file}` })).rejects.toThrow("The checkout has no commit");
    expect(existsSync(file)).toBe(false);
  });

  it("imports only modules of Node.js and files with the same limit, because the plan job has no install", () => {
    const seen = new Set<string>();
    const outside: string[] = [];
    const walk = (path: string): void => {
      if (seen.has(path)) return;
      seen.add(path);
      const text = readFileSync(path, "utf8");
      // An import of types is gone when Node.js strips the types.
      for (const [, from = ""] of text.matchAll(/^(?:import|export) (?!type )(?:[^;]*? from )?"([^"]+)";$/gm)) {
        if (from.startsWith("./")) walk(join(dirname(path), from));
        else if (!from.startsWith("node:")) outside.push(`${path}: ${from}`);
      }
    };
    walk(join(ROOT, RIG, "src/arm-plan.ts"));
    expect(outside).toEqual([]);
    expect([...seen].map((path) => path.slice(path.lastIndexOf("/") + 1))).toEqual(expect.arrayContaining(["arm-plan.ts", "arm-change.ts", "arm-reach.ts"]));
  });
});

describe("rig.arms.reach", () => {
  it("gives the same jobs as the plan of the workflow, with a span for each start of git", async () => {
    const arms = JSON.parse(readFileSync(join(checkout, ARMS_FILE), "utf8")) as { readonly id: string }[];
    const capture = captureChecks();
    try {
      const reached = await reachProcedure({ base: first, root: checkout });
      const output = execFileSync(process.execPath, [join(ROOT, RIG, "src/arm-plan.ts"), first], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const [matrix = "", smoke] = output.split("\n");
      expect(reached.jobs).toEqual((JSON.parse(matrix.slice("matrix=".length)) as { readonly id: string }[]).map((row) => row.id));
      expect(`smoke=${String(reached.smoke)}`).toBe(smoke);
      expect(reached.total).toBe(arms.length);
      expect(reached.arms.length).toBeGreaterThan(0);
      const spans = (await capture.telemetry.spans()).filter((span) => span.name.startsWith("git "));
      expect(new Set(spans.map((span) => span.name))).toEqual(new Set(["git rev-parse", "git show", "git diff", "git ls-files", "git ls-tree"]));
      const work = (await capture.telemetry.spans()).find((span) => span.name === "rig.check arms-reach");
      expect(work?.attributes).toMatchObject({ "rig.arms.base": first, "rig.arms.reached": reached.arms.length, "rig.check.outcome": "ok" });
      expect(new Set(spans.map((span) => span.parentSpanContext?.spanId))).toEqual(new Set([work?.spanContext().spanId]));
    } finally {
      await capture.end();
    }
  });

  it("gives the exit code of git in its span, and one error record with the trace, for a base that is not a commit", async () => {
    const capture = captureChecks();
    try {
      await expect(reachProcedure({ base: "no-such-commit", root: checkout })).rejects.toThrow('The checkout has no commit "no-such-commit".');
      const spans = (await capture.telemetry.spans()).filter((span) => span.name.startsWith("git "));
      expect(spans.map((span) => [span.name, span.status.code, span.attributes["process.executable.name"], span.attributes["process.exit.code"]])).toEqual([["git rev-parse", SpanStatusCode.ERROR, "git", 1]]);
      const work = (await capture.telemetry.spans()).find((span) => span.name === "rig.check arms-reach");
      expect(work?.attributes["rig.check.outcome"]).toBe("error");
      expect((await capture.telemetry.logRecords()).map((record) => record.spanContext?.traceId)).toEqual([work?.spanContext().traceId]);
    } finally {
      await capture.end();
    }
  });
});
