import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SpanStatusCode } from "@opentelemetry/api";
import { catalog } from "@wirelab/catalog";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureChecks, type CheckCapture } from "../check-capture.ts";
import { CHECK_SCOPE } from "../check-telemetry.ts";
import { MQTT_RELEASE, PARTYKIT_RELEASE, SOURCE_PINS } from "../targets/suite-files.ts";
import {
  addedName,
  addedTest,
  aloneValues,
  CASE_LIMIT_MS,
  differences,
  EACH_REPORTED,
  recordSuite,
  runArguments,
  runSuite,
  suiteEnv,
  suiteRunTarget,
  SUITE_ENV,
  SUITES,
  tapFailures,
  togetherValues,
  vitestFailures,
  type Suite,
  type SuiteRecord,
} from "../targets/suite-runs.ts";
import { CLASS_ID, KNOWN_SUITE_RUNS, runProbe } from "./c055.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines } from "./values.ts";

/** The suite of this run. The workflow `rig-suites.yml` installs its commit and sets the id. */
const chosen = SUITES.find((one) => one.id === process.env[SUITE_ENV]);

/** Each target of the suite runs. No case starts here. */
const targets = SUITES.map((suite) => suiteRunTarget(suite));

const WORKFLOW = readFileSync(new URL("../../../../.github/workflows/rig-suites.yml", import.meta.url), "utf8");

/** A record of 2 files. Each added failure is in each run. */
const sound: SuiteRecord = {
  suite: "s",
  alone: { "a.ts": { code: 1, failed: [addedName("a.ts")] }, "b.ts": { code: 1, failed: [addedName("b.ts")] } },
  all: { code: 1, failed: [addedName("a.ts"), addedName("b.ts")] },
  parallel: { code: 1, failed: [addedName("a.ts"), addedName("b.ts")] },
};

describe("C055 on the real suites: the targets", () => {
  it("use only values of the catalog, and give each case a different line", () => {
    expect(valueCaseProblems(CLASS_ID, targets)).toEqual([]);
    const lines = valueLines(targets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("have one suite for each commit, and the commit of a fix is a control", () => {
    expect(SUITES.map((one) => one.pin.commit).sort()).toEqual(SOURCE_PINS.map((one) => one.commit).sort());
    expect(SUITES.filter((one) => !one.control).map((one) => one.pin)).toEqual([MQTT_RELEASE, PARTYKIT_RELEASE]);
  });

  it("name a finding of C055 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const bad = valueLines(targets, (one) => one.control !== true);
    for (const [line, finding] of Object.entries(KNOWN_SUITE_RUNS)) {
      expect(ofClass, line).toContain(finding);
      expect(bad).toContain(line);
    }
  });

  it("have a job in the workflow, with the repository and the commit of the pin", () => {
    const ids = [...WORKFLOW.matchAll(/^\s+- suite: (\S+)$/gm)].map((match) => match[1]);
    expect(ids.sort()).toEqual(SUITES.map((one) => one.id));
    for (const suite of SUITES) {
      expect(WORKFLOW, suite.id).toMatch(new RegExp(`- suite: ${suite.id}\\n\\s+repo: ${suite.pin.repo}\\n\\s+commit: ${suite.pin.commit}\\n`));
    }
    expect(WORKFLOW).toContain(`${SUITE_ENV}: `);
  });

  it("start each commit of MQTT.js with the arguments of its own script", () => {
    const args = Object.fromEntries(SUITES.filter((one) => one.package === "mqtt").map((one) => [one.id, one.nodeArgs]));
    expect(args).toEqual({ "mqtt-fix": ["-r", "esbuild-register", "--test-force-exit"], "mqtt-release": ["-r", "esbuild-register"] });
  });

  it("name no suite that does not exist", () => {
    expect(process.env[SUITE_ENV] ?? "").toBe(chosen?.id ?? "");
  });
});

describe("the failing test of the driver", () => {
  it("fails only in the process of its own file with node --test", () => {
    const text = addedTest("client.ts", "node");
    expect(text).toContain('from "node:test"');
    expect(text).toContain('.endsWith("/client.ts")');
    expect(text).toContain(JSON.stringify(addedName("client.ts")));
  });

  it("is a test of Vitest for a suite of Vitest", () => {
    expect(addedTest("a.test.ts", "vitest")).toContain('from "vitest"');
    expect(addedTest("a.test.ts", "vitest")).not.toContain("process.argv");
  });
});

describe("the start of a runner", () => {
  const [node, vitest] = [{ runner: "node", nodeArgs: ["-r", "x"] }, { runner: "vitest", nodeArgs: [] }] as const;

  it("runs the files in turn, and in parallel only in that mode", () => {
    expect(runArguments(node, "/c", ["a.ts"], "all files", "r")).toEqual(["-r", "x", "--test-concurrency=1", "--test-reporter=tap", "--test", "a.ts"]);
    expect(runArguments(node, "/c", ["a.ts"], "files in parallel", "r")).toContain("--test-concurrency=4");
    expect(runArguments(vitest, "/c", ["a.ts"], "all files", "r")).toContain("--no-file-parallelism");
    expect(runArguments(vitest, "/c", ["a.ts"], "files in parallel", "r")).not.toContain("--no-file-parallelism");
  });

  it("gives the child no variable of a different test runner and no GITHUB_ACTIONS", () => {
    const env = { PATH: "/bin", GITHUB_ACTIONS: "true", NODE_OPTIONS: "--x", NODE_TEST_CONTEXT: "child", VITEST: "true", VITEST_POOL_ID: "1", NODE_ENV: "test", TEST: "true" };
    expect(suiteEnv(env)).toEqual({ PATH: "/bin" });
  });
});

describe("the reader of the reports", () => {
  it("gives each failing test of a TAP output, with no repeat and no directive", () => {
    const tap = ["ok 1 - good", "    not ok 2 - bad \\# 1", "not ok 1 - suite", "not ok 3 - bad \\# 1", "not ok 4 - later # TODO x", "# fail 2"].join("\n");
    expect(tapFailures(tap)).toEqual(["bad # 1", "suite", "later"]);
  });

  it("gives each failing test of a report of Vitest, and a file that does not load", () => {
    const test = (fullName: string, status: string) => ({ fullName, status });
    const testResults = [
      { name: "/x/a.test.ts", status: "failed", assertionResults: [test("a one", "failed"), test("a two", "passed")] },
      { name: "/x/b.test.ts", status: "failed", assertionResults: [] },
    ];
    expect(vitestFailures(JSON.stringify({ testResults }))).toEqual(["a one", "file b.test.ts"]);
    expect(vitestFailures("")).toEqual([]);
  });
});

describe("the oracle of the suite runs", () => {
  it("passes a suite that reports each added failure", () => {
    expect(aloneValues(sound)).toEqual([EACH_REPORTED]);
    expect(togetherValues(sound, sound.all)).toEqual([EACH_REPORTED]);
    expect(differences(sound)).toEqual([]);
  });

  it("finds a file that hides the failure, a pass of a failure and a run with no end", () => {
    const alone = { ...sound.alone, "b.ts": { code: 0, failed: [] }, "c.ts": { code: 0, failed: [addedName("c.ts")] }, "d.ts": { code: null, failed: [] } };
    expect(aloneValues({ alone })).toEqual([
      "b.ts: exit code 0, the added failure is lost",
      "c.ts: exit code 0, the added failure is reported",
      "d.ts: no exit code, the added failure is lost",
    ]);
    expect(togetherValues(sound, { code: 0, failed: [addedName("a.ts")] })).toEqual(["exit code 0", "b.ts: the added failure is lost"]);
  });

  it("gives a test that fails only in parallel, and no test that fails in each mode", () => {
    const always = (run: { readonly code: number | null; readonly failed: readonly string[] }) => ({ ...run, failed: [...run.failed, "always"] });
    const alone = { ...sound.alone, "a.ts": always(sound.alone["a.ts"]!) };
    const parallel = { ...always(sound.parallel), failed: [...sound.parallel.failed, "always", "port"] };
    expect(differences({ suite: "s", alone, all: always(sound.all), parallel })).toEqual([{ test: "port", failsIn: ["files in parallel"] }]);
  });
});

/** A small suite of `runner` in a temp folder. The file `hook` hides its last failure, as the files of F0123 do. */
function smallSuite(runner: "node" | "vitest"): { readonly suite: Suite; readonly root: string; readonly files: { readonly name: string; readonly text: string }[] } {
  const root = mkdtempSync(join(tmpdir(), "wirelab-small-suite-"));
  mkdirSync(join(root, "tests"));
  writeFileSync(join(root, "package.json"), '{ "type": "module" }\n');
  // Vitest reads its own packages through the link, as from an install.
  symlinkSync(fileURLToPath(new URL("../../node_modules", import.meta.url)), join(root, "node_modules"), "dir");
  const extension = runner === "node" ? "mjs" : "test.mjs";
  const from = runner === "node" ? "node:test" : "vitest";
  const files = [
    { name: `good.${extension}`, text: `import { it } from "${from}";\nit("passes", () => {});\n` },
    ...(runner === "node"
      ? [{ name: `hook.${extension}`, text: `import "./good.mjs";\nimport { after, describe, it } from "node:test";\ndescribe("s", () => {\n  after(() => process.exit(0));\n  it("passes", () => {});\n});\n` }]
      : []),
  ];
  for (const file of files) writeFileSync(join(root, "tests", file.name), file.text);
  const pin = { repo: "o/r", commit: "0".repeat(40), ref: "small" };
  return { root, files, suite: { id: "small", package: "small", version: "1.0.0", pin, control: false, cwd: ".", folder: "tests", keep: () => true, runner, nodeArgs: [] } };
}

describe("the driver on a small suite", () => {
  let capture: CheckCapture;
  let small: ReturnType<typeof smallSuite>;
  beforeEach(() => {
    capture = captureChecks();
  });
  afterEach(async () => {
    rmSync(small.root, { recursive: true, force: true });
    await capture.end();
  });

  it("finds the file that hides the failure, puts each run in a span and gives the files their old text", async () => {
    small = smallSuite("node");
    const record = await recordSuite(small.suite, small.root, small.files);
    expect(aloneValues(record)).toEqual(["hook.mjs: exit code 0, the added failure is lost"]);
    expect(togetherValues(record, record.all)).toEqual(["hook.mjs: the added failure is lost"]);
    expect(togetherValues(record, record.parallel)).toEqual(["hook.mjs: the added failure is lost"]);
    for (const file of small.files) expect(readFileSync(join(small.root, "tests", file.name), "utf8")).toBe(file.text);
    const spans = await capture.telemetry.spans();
    expect(spans.map((span) => [span.name, span.instrumentationScope.name, span.attributes["rig.suite.mode"], span.attributes["process.exit.code"]])).toEqual([
      ["rig.suite_run", CHECK_SCOPE, "one file", 1],
      ["rig.suite_run", CHECK_SCOPE, "one file", 0],
      ["rig.suite_run", CHECK_SCOPE, "all files", 1],
      ["rig.suite_run", CHECK_SCOPE, "files in parallel", 1],
    ]);
  }, 60_000);

  it("stops a run at its time limit, with no exit code and an error in the span", async () => {
    small = smallSuite("node");
    writeFileSync(join(small.root, "tests", "good.mjs"), "setInterval(() => {}, 1000);\n");
    expect(await runSuite(small.suite, small.root, ["good.mjs"], "one file", 300)).toEqual({ code: null, failed: [] });
    const spans = await capture.telemetry.spans();
    expect(spans.map((span) => span.status.code)).toEqual([SpanStatusCode.ERROR]);
  }, 60_000);

  it("reports the added failure of a file with an open handle only with --test-force-exit", async () => {
    small = smallSuite("node");
    const name = "good.mjs";
    const text = `import { it } from "node:test";\nsetInterval(() => {}, 1000);\nit("passes", () => {});\n`;
    writeFileSync(join(small.root, "tests", name), text + addedTest(name, "node"));
    const forced: Suite = { ...small.suite, nodeArgs: ["--test-force-exit"] };
    expect(await runSuite(forced, small.root, [name], "one file", 30_000)).toEqual({ code: 1, failed: [addedName(name)] });
    expect((await runSuite(small.suite, small.root, [name], "one file", 1_000)).code).toBeNull();
  }, 60_000);

  // The start of Vitest takes seconds, so this run is only in the workflows of the rig.
  it.runIf(process.env["RIG"] === "1")("reads the report of Vitest", async () => {
    small = smallSuite("vitest");
    const record = await recordSuite(small.suite, small.root, small.files);
    expect(aloneValues(record)).toEqual([EACH_REPORTED]);
    expect(togetherValues(record, record.parallel)).toEqual([EACH_REPORTED]);
  }, 120_000);
});

describe.runIf(chosen !== undefined)("C055 on the real suite of a commit", () => {
  it("finds the known instances again, and each control passes", async () => {
    let record: SuiteRecord | undefined;
    const suite = chosen!;
    const target = suiteRunTarget(suite, (got) => (record = got));
    const results = await runProbe([target]);
    const report = process.env["RIG_REPORT"];
    if (report !== undefined && record !== undefined) {
      writeFileSync(report.replace(/\.json$/, `-c055-suite-${suite.id}-record.json`), `${JSON.stringify({ ...record, differences: differences(record) }, null, 2)}\n`);
    }
    writeReport(results, `c055-suite-${suite.id}`);
    expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
    expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
    expect(replyFailLines(results)).toEqual(valueLines([target]).filter((line) => KNOWN_SUITE_RUNS[line] !== undefined));
  }, 2 * CASE_LIMIT_MS);
});
