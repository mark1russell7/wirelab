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

/** One suite: its folder name, its dependencies and the text of its workflow. */
interface Suite {
  readonly name: string;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly workflow: string;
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
    return { name, dependencies: manifest.dependencies, workflow: readFileSync(`${root}.github/workflows/${name}.yml`, "utf8") };
  });

describe("the pins of the clients of the suites", () => {
  it("find a range with no lockfile path, and accept a range with the path", () => {
    const suite: Suite = { name: "suite-x", dependencies: { client: "^1.2.3", "@wirelab/x": "workspace:*", exact: "1.0.0" }, workflow: "    paths:\n      - packages/suite-x/**\n" };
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
