import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** The folder of the repository. */
const root = fileURLToPath(new URL("../../../", import.meta.url));

/** The manifest of the rig and the configuration of Renovate. */
const manifest = JSON.parse(readFileSync(`${root}packages/rig/package.json`, "utf8")) as { dependencies: Record<string, string> };
const renovate = JSON.parse(readFileSync(`${root}renovate.json`, "utf8")) as {
  packageRules: { matchFileNames?: string[]; matchDepTypes?: string[]; matchPackageNames?: string[]; enabled?: boolean }[];
};

/** The dependencies of the rig that are not targets: the rigor packages, the browser runs, the packages of this repository, fast-check, and the packages of the procedures and the telemetry. */
const TOOLS = ["@mark1russell7/**", "@wirelab/**", "fast-check", "@opentelemetry/**", "@procedures/**", "zod"];
const isTool = (name: string): boolean => TOOLS.some((tool) => (tool.endsWith("/**") ? name.startsWith(tool.slice(0, -2)) : name === tool));

/** The version of a pin: the text after the last `@` of an npm alias, or the pin itself. */
const versionOf = (pin: string): string => (pin.startsWith("npm:") ? pin.slice(pin.lastIndexOf("@") + 1) : pin);

describe("the pins of the targets of the rig", () => {
  const targets = Object.entries(manifest.dependencies).filter(([name]) => !isTool(name));

  it("are exact versions", () => {
    // A range lets an install take a version with no fault, and the probe then loses a known instance.
    const ranges = targets.filter(([, pin]) => !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(versionOf(pin)));
    expect(ranges).toEqual([]);
  });

  it("keep the version in the name of an alias", () => {
    // An alias such as `viem-2.58.1` names the version that it pins. A bump of the pin alone breaks that name.
    const named = targets.filter(([name]) => /-\d+\.\d+\.\d+$/.test(name));
    expect(named.length).toBeGreaterThan(0);
    for (const [name, pin] of named) expect(versionOf(pin), name).toBe(name.slice(name.search(/-\d+\.\d+\.\d+$/) + 1));
  });

  it("are outside the updates of Renovate, and the tools keep their updates", () => {
    const rule = renovate.packageRules.find(
      (one) => one.matchFileNames?.includes("packages/rig/package.json") === true && one.matchDepTypes?.includes("dependencies") === true,
    );
    expect(rule?.enabled).toBe(false);
    // Each negated name of the rule is a tool, so the rule holds each target.
    expect(rule?.matchPackageNames).toEqual(TOOLS.map((tool) => `!${tool}`));
  });
});
