/**
 * The targets of C055: the test suite of a package. A failing test makes the run fail, and each file gives the same
 * result alone and with the others.
 *
 * The source cases read the test files of one upstream commit. The workflow `rig.yml` fetches each commit by its id
 * into the folder of `RIG_C055_SOURCES`. The commit id is the integrity check. The static scanners are plain functions
 * on the text of the files.
 *
 * The replay cases write a small test file to the temp folder and run it alone with `node --test`. The oracle reads
 * the exit code and the fail count. No verdict depends on the wall time.
 */
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. A timeout gives no verdict. */
const LIMIT_MS = 30_000;

/** The environment variable with the folder of the fetched commits. Each commit is in the subfolder of its id. */
export const SOURCES_ENV = "RIG_C055_SOURCES";

/** One file of a test suite: its name in its folder, and its text. */
export interface SourceFile {
  readonly name: string;
  readonly text: string;
}

/** A commit of an upstream repository. The workflow fetches it by its id. */
export interface SourcePin {
  /** The repository on GitHub, as `owner/name`. */
  readonly repo: string;
  /** The full id of the commit. */
  readonly commit: string;
  /** The tag or the branch of the commit, for a report. */
  readonly ref: string;
}

/** The commit of the tag `v5.16.1` of MQTT.js. Five test files call `process.exit(0)` in an `after` hook (F0123). */
export const MQTT_RELEASE: SourcePin = { repo: "mqttjs/MQTT.js", commit: "66a97084191c2efea86d050e17c9a95b6491a68c", ref: "v5.16.1" };

/** The head of the fix of F0123 (mqttjs/MQTT.js#2110). No `after` hook calls `process.exit`. */
export const MQTT_FIX: SourcePin = { repo: "mark1russell7/MQTT.js", commit: "64ae5679ebbefa9989afdd0711bf26fca97ebe22", ref: "fix of mqttjs/MQTT.js#2110" };

/** The commit of the tag `partysocket@1.3.0`. Two test files bind port 50136 (F0071). */
export const PARTYKIT_RELEASE: SourcePin = { repo: "cloudflare/partykit", commit: "886022d51bc788b22ca6599e65797fdd9999b319", ref: "partysocket@1.3.0" };

/** The commit of the fix of F0071 (cloudflare/partykit#447). It moves the edge cases to port 50160. */
export const PARTYKIT_FIX: SourcePin = { repo: "mark1russell7/partykit", commit: "c2e60cff841ce39b28f2eef71089ba550b2d35ce", ref: "fix of cloudflare/partykit#447" };

/** Each commit that the workflow fetches, in the order of the cases. */
export const SOURCE_PINS: readonly SourcePin[] = [MQTT_FIX, MQTT_RELEASE, PARTYKIT_FIX, PARTYKIT_RELEASE];

/** The folder of the test files of MQTT.js. The script `unit-test:node` runs `test/node/*.ts` with `node --test`. */
const MQTT_TESTS = "test/node";

/** The folder of the test files of partysocket. Vitest runs the files of this folder in parallel. */
const PARTYSOCKET_TESTS = "packages/partysocket/src/tests";

/** This function gives the short id of the commit of `pin`. */
const short = (pin: SourcePin): string => pin.commit.slice(0, 7);

/** This function compares 2 texts by their code units, so the order is the same on each computer. */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * This function gives the arguments of a call, from its open parenthesis at `from` to the matching close parenthesis.
 * It counts each parenthesis, also a parenthesis in a string or a comment.
 */
export function callText(text: string, from: number): string {
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    if (text[at] === "(") depth++;
    else if (text[at] === ")" && --depth === 0) return text.slice(from, at + 1);
  }
  return text.slice(from);
}

/** An `after` call of `node:test`. It also finds `t.after`, the hook of one test. */
const AFTER_CALL = /\bafter\s*\(/g;

/** A call of `process.exit`. */
const EXIT_CALL = /\bprocess\.exit\s*\(/;

/**
 * This function gives the names of the files with an `after` hook that calls `process.exit`, in order. It reads only
 * the function in the call. A hook that the call names, for example `after(cleanUp)`, is not examined.
 */
export function exitHookFiles(files: readonly SourceFile[]): string[] {
  const hasExitHook = (text: string): boolean =>
    [...text.matchAll(AFTER_CALL)].some((call) => EXIT_CALL.test(callText(text, call.index + call[0].length - 1)));
  return files
    .filter((file) => hasExitHook(file.text))
    .map((file) => file.name)
    .sort(byText);
}

/** The value of a suite with no `after` hook that calls `process.exit`. */
export const NO_EXIT_HOOK = "no after hook calls process.exit";

/** This function gives the values of the exit hooks of `files`: one line for each file with such a hook. */
export function exitHookValues(files: readonly SourceFile[]): string[] {
  const found = exitHookFiles(files);
  return found.length === 0 ? [NO_EXIT_HOOK] : found.map((name) => `after hook calls process.exit: ${name}`);
}

/** A constant of a port: `const NAME = 50132;`. */
const PORT_CONSTANT = /\bconst\s+([A-Za-z_]\w*)\s*=\s*(\d{2,5})\s*;/g;

/** A bind of a port: the option `port` of a server, or the first argument of `listen`. */
const PORT_BIND = /\bport:\s*([^,}\n]+)|\.listen\(\s*([^,)\n]+)/g;

/**
 * This function gives the value of a port expression: a number, a constant, or a constant plus a number. It gives
 * undefined for another expression.
 */
export function portValue(expression: string, constants: ReadonlyMap<string, number>): number | undefined {
  const match = /^(?:(\d+)|([A-Za-z_]\w*)(?:\s*\+\s*(\d+))?)$/.exec(expression.trim());
  if (match === null) return undefined;
  if (match[1] !== undefined) return Number(match[1]);
  const base = constants.get(match[2] ?? "");
  return base === undefined ? undefined : base + Number(match[3] ?? 0);
}

/** This function gives each fixed port that the text binds, in order. Port 0 asks the system for a free port, so it is not in the list. */
export function boundPorts(text: string): number[] {
  const constants = new Map<string, number>();
  for (const match of text.matchAll(PORT_CONSTANT)) constants.set(match[1] ?? "", Number(match[2]));
  const ports = new Set<number>();
  for (const match of text.matchAll(PORT_BIND)) {
    const port = portValue(match[1] ?? match[2] ?? "", constants);
    if (port !== undefined && port !== 0) ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

/** A port that more than one file binds, with the names of those files in order. */
export interface SharedPort {
  readonly port: number;
  readonly files: readonly string[];
}

/** This function gives each port that more than one file of `files` binds, in the order of the ports. */
export function sharedPorts(files: readonly SourceFile[]): SharedPort[] {
  const binders = new Map<number, string[]>();
  for (const file of files) {
    for (const port of boundPorts(file.text)) binders.set(port, [...(binders.get(port) ?? []), file.name]);
  }
  return [...binders]
    .filter(([, names]) => names.length > 1)
    .sort(([a], [b]) => a - b)
    .map(([port, names]) => ({ port, files: [...names].sort(byText) }));
}

/** The value of a suite in which each file binds different ports. */
export const NO_SHARED_PORT = "no port is bound by two files";

/** This function gives the values of the shared ports of `files`: one line for each port. */
export function sharedPortValues(files: readonly SourceFile[]): string[] {
  const found = sharedPorts(files);
  return found.length === 0 ? [NO_SHARED_PORT] : found.map((one) => `port ${one.port}: ${one.files.join(", ")}`);
}

/**
 * This function reads the files of `folder` in the checkout of `pin`, in order. It reads only the files that `keep`
 * accepts. First, it makes sure that the checkout is at the commit of the pin.
 */
export function readSuite(pin: SourcePin, folder: string, keep: (name: string) => boolean, env: NodeJS.ProcessEnv = process.env): SourceFile[] {
  const root = env[SOURCES_ENV];
  if (root === undefined || root === "") throw new Error(`The variable ${SOURCES_ENV} has no value.`);
  const checkout = join(root, pin.commit);
  const head = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (head !== pin.commit) throw new Error(`The checkout of ${pin.repo} is at ${head}, not at ${pin.commit}.`);
  const dir = join(checkout, folder);
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && keep(entry.name))
    .map((entry) => entry.name)
    .sort(byText)
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
}

/** This function tells if `name` is a file that `unit-test:node` of MQTT.js runs. */
export const isMqttTest = (name: string): boolean => name.endsWith(".ts");

/** This function tells if `name` is a test file of partysocket. */
export const isPartysocketTest = (name: string): boolean => /\.test\.tsx?$/.test(name);

/** The position of the failing test in a replay file: a value of the dimension `position` of C055. */
export type Position = "last test of a file" | "only test of a file";

/** The values of a run of a suite with one failing test: the run fails, and it counts 1 fail. */
export const FAILED_RUN: readonly string[] = ["exit code non-zero", "fail count 1"];

/**
 * This function gives the text of a replay file. Its last test fails. With `exitHook`, the suite has the `after` hook of
 * the 5 files of F0123, and that hook calls `process.exit(0)`. The control file has no hook.
 */
export function replayText(position: Position, exitHook: boolean): string {
  const tests =
    position === "only test of a file"
      ? ['  it("only test", () => {', '    throw new Error("the only test fails");', "  });"]
      : ['  it("first test", () => {});', '  it("last test", () => {', '    throw new Error("the last test fails");', "  });"];
  return [
    'import { after, describe, it } from "node:test";',
    'describe("suite", () => {',
    ...(exitHook ? ["  after(() => {", "    process.exit(0);", "  });"] : []),
    ...tests,
    "});",
    "",
  ].join("\n");
}

/** This function gives the values of a run of `node --test`: the class of its exit code and the fail count of its TAP output. */
export function replayValues(code: number | null, tap: string): string[] {
  const fails = /^# fail (\d+)\s*$/m.exec(tap)?.[1];
  const exit = code === null ? "no exit code" : code === 0 ? "exit code 0" : "exit code non-zero";
  return [exit, fails === undefined ? "no fail count" : `fail count ${fails}`];
}

/**
 * This function gives the environment of a replay run: the environment of the rig with no `NODE_OPTIONS` and no
 * `NODE_TEST_CONTEXT`. With these variables, the child runs as a part of another test runner.
 */
export function replayEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const drop = new Set(["NODE_OPTIONS", "NODE_TEST_CONTEXT"]);
  return Object.fromEntries(Object.entries(env).filter(([key]) => !drop.has(key.toUpperCase())));
}

/** This function runs `file` alone with `node --test` and the TAP reporter. It gives the exit code and the output. */
function nodeTest(file: string, cwd: string, signal: AbortSignal): Promise<{ readonly code: number | null; readonly stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--test", "--test-reporter=tap", file], { cwd, env: replayEnv(), signal, encoding: "utf8" }, (error, stdout) => {
      if (error === null) resolve({ code: 0, stdout });
      else if (typeof error.code === "number") resolve({ code: error.code, stdout });
      else reject(error);
    });
  });
}

/** This function writes a replay file to a new temp folder, runs it alone, and gives the values of the run. */
async function replay(position: Position, exitHook: boolean, signal: AbortSignal): Promise<string[]> {
  const folder = mkdtempSync(join(tmpdir(), "wirelab-c055-"));
  try {
    const file = join(folder, "suite.test.mjs");
    writeFileSync(file, replayText(position, exitHook));
    const run = await nodeTest(file, folder, signal);
    return replayValues(run.code, run.stdout);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** This function makes one replay case. The control has no hook. */
function replayCase(position: Position, exitHook: boolean): ValueCase {
  return {
    dims: { position, run: "one file" },
    detail: `${position} | one file | ${exitHook ? "after hook calls process.exit(0)" : "no after hook"}`,
    ...(exitHook ? {} : { control: true }),
    expected: FAILED_RUN,
    run: () => outcomeOf((signal) => replay(position, exitHook, signal), LIMIT_MS),
  };
}

/** This function makes one source case: a scan of the test files of one commit. */
function sourceCase(dims: Readonly<Record<string, string>>, detail: string, control: boolean, expected: string, scan: () => string[]): ValueCase {
  return {
    dims,
    detail,
    ...(control ? { control: true } : {}),
    expected: [expected],
    run: () => outcomeOf(async () => scan(), LIMIT_MS),
  };
}

/** This function makes the case of the exit hooks of `test/node` at the commit of `pin`. */
function mqttHookCase(pin: SourcePin, control: boolean): ValueCase {
  const detail = `last test of a file | ${MQTT_TESTS} at ${short(pin)} (${pin.ref})`;
  return sourceCase({ position: "last test of a file" }, detail, control, NO_EXIT_HOOK, () => exitHookValues(readSuite(pin, MQTT_TESTS, isMqttTest)));
}

/** This function makes the case of the shared ports of the partysocket tests at the commit of `pin`. */
function partysocketPortCase(pin: SourcePin, control: boolean): ValueCase {
  const detail = `files in parallel | src/tests at ${short(pin)} (${pin.ref})`;
  return sourceCase({ run: "files in parallel" }, detail, control, NO_SHARED_PORT, () => sharedPortValues(readSuite(pin, PARTYSOCKET_TESTS, isPartysocketTest)));
}

/** The target `mqtt/exit-hooks`. At `v5.16.1`, 5 files of `test/node` call `process.exit(0)` in an `after` hook (F0123). */
export const mqttExitHookTarget: ValueTarget = {
  id: "mqtt/exit-hooks",
  package: "mqtt",
  version: "5.16.1",
  cases: [mqttHookCase(MQTT_FIX, true), mqttHookCase(MQTT_RELEASE, false)],
};

/**
 * The target `mqtt/exit-hook-replay`. A file with the hook of F0123 and a failing last test runs alone. The run exits
 * 0 and counts no fail.
 */
export const mqttReplayTarget: ValueTarget = {
  id: "mqtt/exit-hook-replay",
  package: "mqtt",
  version: "5.16.1",
  cases: [
    replayCase("last test of a file", false),
    replayCase("only test of a file", false),
    replayCase("last test of a file", true),
    replayCase("only test of a file", true),
  ],
};

/** The target `partysocket/test-ports`. At `partysocket@1.3.0`, 2 test files bind port 50136 (F0071). */
export const partysocketPortTarget: ValueTarget = {
  id: "partysocket/test-ports",
  package: "partysocket",
  version: "1.3.0",
  cases: [partysocketPortCase(PARTYKIT_FIX, true), partysocketPortCase(PARTYKIT_RELEASE, false)],
};

/** The targets that read the fetched commits. They run only when `RIG_C055_SOURCES` has a value. */
export const sourceTargets: readonly ValueTarget[] = [mqttExitHookTarget, partysocketPortTarget];

/** The targets that run a replay file. They need no fetch. */
export const replayTargets: readonly ValueTarget[] = [mqttReplayTarget];

/** Each target of C055, in the order of the report. */
export const suiteTargets: readonly ValueTarget[] = [...sourceTargets, ...replayTargets];
