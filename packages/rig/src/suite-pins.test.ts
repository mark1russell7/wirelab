import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The rule of the clients of the suites. A suite workflow starts on a change of the folder of its suite. An update of a
 * client with an exact pin changes `package.json` of the suite, so the pull request of the update starts the suite. A client
 * with a range gets its update in `pnpm-lock.yaml` only. Then the suite starts only when its workflow has the lockfile in its paths.
 */

/** The folder of the repository. */
const root = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * The dependencies of the suites that are not a client under test. The packages of the harness are the shared packages and the
 * packages of this repository. `@bufbuild/protobuf` reads the messages of the runner of the Connect suite, and
 * `mqtt-packet` reads the packets of the MQTT trace.
 */
const TOOLS = ["@mark1russell7/**", "@wirelab/**", "@bufbuild/protobuf", "mqtt-packet"];
const isTool = (name: string): boolean => TOOLS.some((tool) => (tool.endsWith("/**") ? name.startsWith(tool.slice(0, -2)) : name === tool));

/** One suite: its folder name, its dependencies, the text of its workflow and the text of its Vitest configuration. */
interface Suite {
  readonly name: string;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly workflow: string;
  readonly config: string;
}

/** The browsers of the browser mode, as `suiteBrowsers` of `@wirelab/suite-engineio/browser` gives them. */
const BROWSERS = /^\s*browser: \[chromium, firefox\]$/m;

/**
 * This function gives what the workflow of `suite` does not have for the browser mode of its Vitest configuration. With no
 * job, the checks of the page run nowhere: a computer with no `SUITE_BROWSER` runs the suite in Node.js only.
 */
function browserProblems(suite: Suite): string[] {
  if (!/\bbrowserSettings\(/.test(suite.config)) return [];
  const job = /^ {2}browser:\n(?: {3,}.*\n|\n)+/m.exec(suite.workflow)?.[0] ?? "";
  if (job === "") return [`${suite.name}: the workflow has no job "browser".`];
  const variables = [...(/env: \[([^\]]*)\]/.exec(suite.config)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
  const needs: readonly (readonly [string, RegExp])[] = [
    ["a matrix of Chromium and Firefox", BROWSERS],
    ["the install of the browser of the matrix", /^\s*browsers: \$\{\{ matrix\.browser \}\}$/m],
    ["the variable SUITE_BROWSER", /^\s*SUITE_BROWSER: \$\{\{ matrix\.browser \}\}$/m],
    ...variables.map((name): readonly [string, RegExp] => [`the variable ${name}`, new RegExp(`^\\s*${name}: \\S`, "m")]),
  ];
  const problems = needs.filter(([, pattern]) => !pattern.test(job)).map(([what]) => `${suite.name}: the job "browser" does not have ${what}.`);
  // The scripted servers of the browser mode are in suite-engineio, so a change of them starts each suite with a browser job.
  if (!/^\s*- packages\/suite-engineio\/\*\*$/m.test(suite.workflow)) problems.push(`${suite.name}: a change of the browser mode in suite-engineio does not start the workflow.`);
  return problems;
}

/** This function gives each client of `suite` with a range, when no change of the lockfile starts its workflow. */
function pinProblems(suite: Suite): string[] {
  if (/^\s*- ["']?pnpm-lock\.yaml["']?\s*$/m.test(suite.workflow)) return [];
  return Object.entries(suite.dependencies)
    .filter(([name, pin]) => !isTool(name) && !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(pin))
    .map(([name, pin]) => `${suite.name}: ${name} has the range ${pin}, and the workflow does not start on a change of the lockfile.`);
}

/** Each suite of the repository. */
const suites = readdirSync(`${root}packages`)
  .filter((name) => name.startsWith("suite-"))
  .map((name): Suite => {
    const manifest = JSON.parse(readFileSync(`${root}packages/${name}/package.json`, "utf8")) as { dependencies: Record<string, string> };
    const text = (file: string): string => readFileSync(`${root}${file}`, "utf8").replaceAll("\r\n", "\n");
    return { name, dependencies: manifest.dependencies, workflow: text(`.github/workflows/${name}.yml`), config: text(`packages/${name}/vitest.config.ts`) };
  });

describe("the pins of the clients of the suites", () => {
  it("find a range with no lockfile path, and accept a range with the path", () => {
    const suite: Suite = { name: "suite-x", dependencies: { client: "^1.2.3", "@wirelab/x": "workspace:*", exact: "1.0.0" }, workflow: "    paths:\n      - packages/suite-x/**\n", config: "" };
    expect(pinProblems(suite)).toEqual(["suite-x: client has the range ^1.2.3, and the workflow does not start on a change of the lockfile."]);
    expect(pinProblems({ ...suite, workflow: `${suite.workflow}      - pnpm-lock.yaml\n` })).toEqual([]);
    // The install step names the lockfile in its flag. That is not a path of the trigger.
    expect(pinProblems({ ...suite, workflow: `${suite.workflow}      - run: pnpm install --frozen-lockfile\n` })).toHaveLength(1);
  });

  it.each(suites)("start $name on an update of a client", (suite) => {
    // Each suite has a client under test. A suite with no client here has a tool name in TOOLS that is its client.
    expect(Object.keys(suite.dependencies).filter((name) => !isTool(name))).not.toEqual([]);
    expect(suite.workflow).toMatch(new RegExp(`^\\s*- packages/${suite.name}/\\*\\*$`, "m"));
    expect(pinProblems(suite)).toEqual([]);
  });
});

describe("the browser jobs of the suites", () => {
  it("find a suite with a browser mode and no complete job", () => {
    const suite: Suite = { name: "suite-x", dependencies: {}, workflow: "jobs:\n  suite:\n    steps: []\n", config: 'browserSettings({ env: ["BROKER"] })' };
    expect(browserProblems({ ...suite, config: "defineConfig({})" })).toEqual([]);
    expect(browserProblems(suite)).toEqual(['suite-x: the workflow has no job "browser".']);
    expect(browserProblems({ ...suite, workflow: "jobs:\n  browser:\n    strategy:\n      matrix:\n        browser: [chromium]\n" })).toEqual([
      'suite-x: the job "browser" does not have a matrix of Chromium and Firefox.',
      'suite-x: the job "browser" does not have the install of the browser of the matrix.',
      'suite-x: the job "browser" does not have the variable SUITE_BROWSER.',
      'suite-x: the job "browser" does not have the variable BROKER.',
      "suite-x: a change of the browser mode in suite-engineio does not start the workflow.",
    ]);
  });

  it("run each browser mode in Chromium and Firefox", () => {
    const withBrowser = suites.filter((suite) => suite.config.includes("browserSettings("));
    expect(withBrowser.map((suite) => suite.name)).toEqual(["suite-engineio", "suite-mqtt", "suite-socketio", "suite-sockjs"]);
    expect(withBrowser.flatMap(browserProblems)).toEqual([]);
  });
});
