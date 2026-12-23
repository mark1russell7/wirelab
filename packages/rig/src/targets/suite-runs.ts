/**
 * The full oracle of C055 on the real test suite of a package. The driver adds one failing test to the end of each test
 * file of an upstream commit. Then it runs each file alone, all files in turn, and the files in parallel. A correct
 * suite reports each added failure, and each other test gives the same result in each mode.
 *
 * The workflow `rig-suites.yml` fetches the commit, installs its packages and starts the driver. The runs take minutes
 * and use fixed ports, so they run only there. The unit tests start the same driver on small suites.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { reportError } from "@mark1russell7/otel-ts/error";
import { trace } from "@opentelemetry/api";
import { CHECK_SCOPE } from "../check-telemetry.ts";
import { outcomeOf } from "../outcome.ts";
import { isMqttTest, isPartysocketTest, MQTT_FIX, MQTT_RELEASE, PARTYKIT_FIX, PARTYKIT_RELEASE, readSuite, replayEnv, SOURCES_ENV, type SourcePin } from "./suite-files.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The modes of a run: one file alone, all files in turn, or the files in parallel. Each one is a value of the dimension `run` of C055. */
export type RunMode = "one file" | "all files" | "files in parallel";

/** A test runner. */
export type Runner = "node" | "vitest";

/** A test suite of an upstream commit, and how to start it. */
export interface Suite {
  readonly id: string;
  readonly package: string;
  readonly version: string;
  readonly pin: SourcePin;
  /** True for the commit of the fix. Each of its cases is a control. */
  readonly control: boolean;
  /** The folder in which the runner starts, from the root of the checkout. */
  readonly cwd: string;
  /** The folder of the test files, from the root of the checkout. */
  readonly folder: string;
  /** This function tells if the runner of the suite takes the file `name`. */
  readonly keep: (name: string) => boolean;
  readonly runner: Runner;
  /** The arguments of Node.js before those of the runner. */
  readonly nodeArgs: readonly string[];
}

/** The parts of a suite of MQTT.js. The script `unit-test:node` of the release gives the arguments. */
const MQTT_SUITE = { package: "mqtt", version: "5.16.1", cwd: ".", folder: "test/node", keep: isMqttTest, runner: "node", nodeArgs: ["-r", "esbuild-register"] } as const;

/**
 * The arguments of the suite of MQTT.js at the commit of the fix. The fix removes the hooks that call `process.exit(0)`,
 * and it adds `--test-force-exit` to the script `unit-test:node`. Without the argument, a file with an open handle does
 * not stop, and its run ends at the time limit.
 */
const MQTT_FIX_ARGS = [...MQTT_SUITE.nodeArgs, "--test-force-exit"] as const;

/** The parts of a suite of partysocket. The script `check:test` starts Vitest in the folder of the package. */
const PARTYSOCKET_SUITE = {
  package: "partysocket",
  version: "1.3.0",
  cwd: "packages/partysocket",
  folder: "packages/partysocket/src/tests",
  keep: isPartysocketTest,
  runner: "vitest",
  nodeArgs: [],
} as const;

/** Each suite of the oracle. The workflow starts one job for each of them. */
export const SUITES: readonly Suite[] = [
  { id: "mqtt-fix", pin: MQTT_FIX, control: true, ...MQTT_SUITE, nodeArgs: MQTT_FIX_ARGS },
  { id: "mqtt-release", pin: MQTT_RELEASE, control: false, ...MQTT_SUITE },
  { id: "partysocket-fix", pin: PARTYKIT_FIX, control: true, ...PARTYSOCKET_SUITE },
  { id: "partysocket-release", pin: PARTYKIT_RELEASE, control: false, ...PARTYSOCKET_SUITE },
];

/** The environment variable with the id of the suite that a job runs. */
export const SUITE_ENV = "RIG_C055_SUITE";

/** The environment variable with the Node.js of the suite. The rig itself can run on a different version. */
export const SUITE_NODE_ENV = "RIG_C055_NODE";

/** The time limit of one run of a runner, in milliseconds. After it, the driver stops the run. */
const RUN_LIMIT_MS = 10 * 60_000;

/** The time for the last bytes of the output after the exit of a runner, in milliseconds. */
const PIPE_LIMIT_MS = 5_000;

/** The time limit of the runs of one case, in milliseconds. A timeout gives no verdict. */
export const CASE_LIMIT_MS: number = 45 * 60_000;

/** The number of files that Node.js runs at the same time in the mode `files in parallel`: the number of `unit-test:node`. */
const PARALLEL_FILES = 4;

/** This function gives the name of the test that the driver adds to the file `name`. */
export const addedName = (name: string): string => `wirelab added failure of ${name}`;

/**
 * This function gives the text of the failing test for the end of the file `name`. A test file of `node --test` can
 * import a different test file. Thus the test exists only in the process of its own file.
 */
export function addedTest(name: string, runner: Runner): string {
  const test = `wirelabAddedTest(${JSON.stringify(addedName(name))}, () => { throw new Error("wirelab added this failure"); });`;
  if (runner === "vitest") return `\nimport { it as wirelabAddedTest } from "vitest";\n${test}\n`;
  return `\nimport { it as wirelabAddedTest } from "node:test";\nif ((process.argv[1] ?? "").replaceAll("\\\\", "/").endsWith(${JSON.stringify(`/${name}`)})) ${test}\n`;
}

/** The result of one run of a runner: its exit code, and the name of each test that failed. */
export interface SuiteRun {
  /** The exit code, or null when the time limit stopped the run. */
  readonly code: number | null;
  readonly failed: readonly string[];
}

/** This function gives the name of each test that fails in a TAP output of `node --test`, with no repeat. */
export function tapFailures(tap: string): string[] {
  const names = [...tap.matchAll(/^\s*not ok \d+ - (.*?)(?: # .*)?\s*$/gm)].map((match) => (match[1] ?? "").replaceAll(/\\([#\\])/g, "$1"));
  return [...new Set(names)];
}

/** The part of the JSON report of Vitest that the driver reads. */
interface VitestReport {
  readonly testResults?: readonly { readonly name: string; readonly status: string; readonly assertionResults: readonly { readonly fullName: string; readonly status: string }[] }[];
}

/**
 * This function gives the name of each test that fails in the JSON report of Vitest. A file that fails with no failing
 * test, for example at its import, gives the name `file <name>`. A text that is not JSON gives no name.
 */
export function vitestFailures(json: string): string[] {
  let report: VitestReport;
  try {
    report = JSON.parse(json) as VitestReport;
  } catch {
    return [];
  }
  const names = (report.testResults ?? []).flatMap((file) => {
    const failed = file.assertionResults.filter((one) => one.status === "failed").map((one) => one.fullName);
    return failed.length === 0 && file.status === "failed" ? [`file ${basename(file.name)}`] : failed;
  });
  return [...new Set(names)];
}

/** This function gives the arguments of Node.js that start the runner of `suite` on `files` in the mode `mode`. */
export function runArguments(suite: Pick<Suite, "runner" | "nodeArgs">, checkout: string, files: readonly string[], mode: RunMode, report: string): string[] {
  if (suite.runner === "node") {
    const concurrency = mode === "files in parallel" ? PARALLEL_FILES : 1;
    return [...suite.nodeArgs, `--test-concurrency=${String(concurrency)}`, "--test-reporter=tap", "--test", ...files];
  }
  const parallel = mode === "files in parallel" ? [] : ["--no-file-parallelism"];
  return [...suite.nodeArgs, join(checkout, "node_modules/vitest/vitest.mjs"), "run", ...parallel, "--reporter=json", `--outputFile=${report}`, ...files];
}

/**
 * This function gives the environment of a suite: that of a replay with no `VITEST` variables and no `GITHUB_ACTIONS`.
 * With `GITHUB_ACTIONS`, partysocket skips the tests that bind the shared port of F0071.
 */
export function suiteEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(replayEnv(env)).filter(([key]) => key !== "GITHUB_ACTIONS" && key !== "TEST" && key !== "NODE_ENV" && !key.startsWith("VITEST")));
}

/** This function starts the runner of `suite` on `names` and gives its result. It puts the run in a span. */
export async function runSuite(suite: Suite, checkout: string, names: readonly string[], mode: RunMode, limitMs: number = RUN_LIMIT_MS): Promise<SuiteRun> {
  const attributes = { "rig.suite.id": suite.id, "rig.suite.mode": mode, "rig.suite.files": names.length };
  return trace.getTracer(CHECK_SCOPE).startActiveSpan("rig.suite_run", { attributes }, async (span) => {
    const temp = mkdtempSync(join(tmpdir(), "wirelab-suite-"));
    try {
      const report = join(temp, "report.json");
      const args = runArguments(suite, checkout, names.map((name) => join(checkout, suite.folder, name)), mode, report);
      const node = process.env[SUITE_NODE_ENV] ?? "";
      const { code, stdout } = await start(node === "" ? process.execPath : node, args, join(checkout, suite.cwd), limitMs);
      const failed = suite.runner === "node" ? tapFailures(stdout) : vitestFailures(reportText(report));
      span.setAttributes({ "rig.suite.failed": failed.length, ...(code === null ? {} : { "process.exit.code": code }) });
      if (code === null) reportError(new Error(`The run of ${suite.id} did not stop in ${String(limitMs)} ms.`), { logger: CHECK_SCOPE, attributes });
      return { code, failed };
    } finally {
      rmSync(temp, { recursive: true, force: true });
      span.end();
    }
  });
}

/** This function gives the report in `file`, or an empty text when the runner wrote no file. */
function reportText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** This function starts a command and gives its exit code and its output. After `limitMs` it stops the command, and the code is null. */
function start(command: string, args: readonly string[], cwd: string, limitMs: number): Promise<{ readonly code: number | null; readonly stdout: string }> {
  return new Promise((resolve, reject) => {
    // The output to stderr goes nowhere, so a full pipe cannot stop the child.
    const child = spawn(command, args, { cwd, env: suiteEnv(), stdio: ["ignore", "pipe", "ignore"], timeout: limitMs, killSignal: "SIGKILL" });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", reject);
    // `close` comes after the last byte. A process that a test leaves can keep the pipe open, so `exit` starts a time limit.
    child.once("exit", (code) => {
      const end = (): void => {
        clearTimeout(timer);
        child.stdout.destroy();
        resolve({ code, stdout: Buffer.concat(chunks).toString("utf8") });
      };
      const timer = setTimeout(end, PIPE_LIMIT_MS);
      child.once("close", end);
    });
  });
}

/** The result of each mode on one suite. */
export interface SuiteRecord {
  readonly suite: string;
  /** The result of each file alone, by the name of the file. */
  readonly alone: Readonly<Record<string, SuiteRun>>;
  /** The result of all files in turn. */
  readonly all: SuiteRun;
  /** The result of the files in parallel. */
  readonly parallel: SuiteRun;
}

/**
 * This function adds the failing test to each file of `suite`, and runs the 3 modes. At the end, it writes the old text
 * of each file again.
 */
export async function recordSuite(suite: Suite, checkout: string, files: readonly { readonly name: string; readonly text: string }[], limitMs?: number): Promise<SuiteRecord> {
  const names = files.map((file) => file.name);
  try {
    for (const file of files) writeFileSync(join(checkout, suite.folder, file.name), file.text + addedTest(file.name, suite.runner));
    const alone: Record<string, SuiteRun> = {};
    for (const name of names) alone[name] = await runSuite(suite, checkout, [name], "one file", limitMs);
    const all = await runSuite(suite, checkout, names, "all files", limitMs);
    const parallel = await runSuite(suite, checkout, names, "files in parallel", limitMs);
    return { suite: suite.id, alone, all, parallel };
  } finally {
    for (const file of files) writeFileSync(join(checkout, suite.folder, file.name), file.text);
  }
}

/** The value of a mode in which each added failure is in the report, and the run fails. */
export const EACH_REPORTED = "each added failure is reported";

/** This function gives the values of the files alone: one line for each file whose run hides the added failure. */
export function aloneValues(record: Pick<SuiteRecord, "alone">): string[] {
  const lines = Object.entries(record.alone).flatMap(([name, run]) => {
    const reported = run.failed.includes(addedName(name));
    if (reported && run.code !== null && run.code !== 0) return [];
    return [`${name}: ${codeText(run.code)}, the added failure is ${reported ? "reported" : "lost"}`];
  });
  return lines.length === 0 ? [EACH_REPORTED] : lines;
}

/** This function gives the values of a run of all files. A value is an exit code of a pass, or a file whose added failure is lost. */
export function togetherValues(record: Pick<SuiteRecord, "alone">, run: SuiteRun): string[] {
  const lost = Object.keys(record.alone).filter((name) => !run.failed.includes(addedName(name)));
  const lines = [...(run.code === null || run.code === 0 ? [codeText(run.code)] : []), ...lost.map((name) => `${name}: the added failure is lost`)];
  return lines.length === 0 ? [EACH_REPORTED] : lines;
}

/** This function gives the text of an exit code. */
const codeText = (code: number | null): string => (code === null ? "no exit code" : `exit code ${String(code)}`);

/** A test that fails in one mode and passes in a different mode. */
export interface Difference {
  readonly test: string;
  readonly failsIn: readonly RunMode[];
}

/**
 * This function gives each test, other than the added tests, whose result is not the same in the 3 modes. It is a
 * record and not a gate: a bind of the shared port of F0071 depends on the time of the 2 files.
 */
export function differences(record: SuiteRecord): Difference[] {
  const added = new Set(Object.keys(record.alone).map(addedName));
  const modes: readonly (readonly [RunMode, ReadonlySet<string>])[] = [
    ["one file", new Set(Object.values(record.alone).flatMap((run) => run.failed))],
    ["all files", new Set(record.all.failed)],
    ["files in parallel", new Set(record.parallel.failed)],
  ];
  const names = new Set(modes.flatMap(([, failed]) => [...failed]).filter((name) => !added.has(name)));
  return [...names]
    .map((test) => ({ test, failsIn: modes.filter(([, failed]) => failed.has(test)).map(([mode]) => mode) }))
    .filter((one) => one.failsIn.length < modes.length);
}

/**
 * This function gives the target of `suite`. Its 2 cases read the same record, so the runs start one time. `take` gets
 * the record, for the artifact of the job.
 */
export function suiteRunTarget(suite: Suite, take: (record: SuiteRecord) => void = () => undefined, env: NodeJS.ProcessEnv = process.env): ValueTarget {
  let record: Promise<SuiteRecord> | undefined;
  const recordOnce = (): Promise<SuiteRecord> => {
    record ??= (async () => {
      const files = readSuite(suite.pin, suite.folder, suite.keep, env);
      const got = await recordSuite(suite, join(env[SOURCES_ENV] ?? "", suite.pin.commit), files);
      take(got);
      return got;
    })();
    return record;
  };
  const makeCase = (run: RunMode, values: (record: SuiteRecord) => string[]): ValueCase => ({
    dims: { position: "last test of a file", run },
    detail: `last test of a file | ${run} | ${suite.folder} at ${suite.pin.commit.slice(0, 7)} (${suite.pin.ref})`,
    ...(suite.control ? { control: true } : {}),
    expected: [EACH_REPORTED],
    run: () => outcomeOf(async () => values(await recordOnce()), CASE_LIMIT_MS),
  });
  return {
    id: `${suite.package}/suite-runs`,
    package: suite.package,
    version: suite.version,
    cases: [makeCase("one file", aloneValues), makeCase("all files", (got) => togetherValues(got, got.all))],
  };
}
