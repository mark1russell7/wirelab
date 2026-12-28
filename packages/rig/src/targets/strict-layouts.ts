/**
 * The targets of C056: the runtime imports of a package. Each case copies the package of the rig into a new folder of the
 * temp folder. It links the dependencies in the layout of one package manager, and starts a new Node.js process. That
 * process loads the main entry and builds a client. Node.js then finds only the modules of that layout.
 */
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { errorMessage } from "@mark1russell7/text";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
export const LIMIT_MS = 10_000;

/** The folder of this module. The lookup from it finds each package that the rig installed. */
const RIG_DIR = dirname(fileURLToPath(import.meta.url));

/** This function starts a file with its arguments and no shell, and gives its output. */
const run = promisify(execFile);

/** The package managers of the cases. Each one is a value of the dimension `manager` of the catalog. */
export type Manager = "pnpm strict" | "npm";

/**
 * This function gives the folder of the package `name`, as `require` finds it from the folder `from`, or undefined. It
 * reads the folders of the lookup on disk, because the field `exports` of a package can hide its `package.json`. The
 * lookup uses a placeholder name, because `resolve.paths` gives no folders for the name of a built-in module, for
 * example `punycode`.
 */
function findPackageDir(name: string, from: string): string | undefined {
  const folders = createRequire(join(from, "noop.js")).resolve.paths("wirelab-lookup") ?? [];
  const found = folders.map((folder) => join(folder, name)).find((dir) => existsSync(join(dir, "package.json")));
  return found === undefined ? undefined : realpathSync(found);
}

/** This function gives the folder of the package `name` from the folder `from`. A package with no folder is an error. */
function packageDir(name: string, from: string): string {
  const found = findPackageDir(name, from);
  if (found === undefined) throw new Error(`The package ${name} is not in a lookup folder of ${from}.`);
  return found;
}

/** The fields of a `package.json` that the cases read. */
export interface PackageManifest {
  readonly name: string;
  readonly version: string;
  readonly exports?: unknown;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

/** This function gives the `package.json` in the folder `dir`. */
export function readManifest(dir: string): PackageManifest {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as PackageManifest;
}

/** This function gives the names in the field `dependencies` of the `package.json` in the folder `dir`. */
function dependencyNames(dir: string): string[] {
  return Object.keys(readManifest(dir).dependencies ?? {});
}

/**
 * This function gives the peer dependencies and the optional dependencies of the package in the folder `dir` that are
 * on disk. An app that installs them gets them beside the package, in the strict layout too.
 */
function presentPeers(dir: string): string[] {
  const { peerDependencies, optionalDependencies } = readManifest(dir);
  return Object.keys({ ...peerDependencies, ...optionalDependencies }).filter((name) => findPackageDir(name, dir) !== undefined);
}

/**
 * This function gives the packages of a layout, each with its folder in the rig. `pnpm strict` gives only the declared
 * dependencies of `root`, and its peers on disk. `npm` gives each dependency of each package, at the top level, as a
 * flat install makes it.
 */
function layoutPackages(manager: Manager, rootDir: string): Map<string, string> {
  const packages = new Map<string, string>();
  const queue = [...dependencyNames(rootDir), ...presentPeers(rootDir)].map((name) => ({ name, from: rootDir }));
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (packages.has(next.name)) continue;
    const dir = packageDir(next.name, next.from);
    packages.set(next.name, dir);
    if (manager === "npm") queue.push(...dependencyNames(dir).map((name) => ({ name, from: dir })));
  }
  return packages;
}

/** The clients that the rig does not install by its own name, each with the package of the rig that installs it. */
const OWNERS: Readonly<Record<string, string>> = { "@apollo/client": "@wirelab/suite-graphql-http", "@supabase/phoenix": "@supabase/realtime-js" };

/** This function gives the folder from which an import finds the package `name`: the rig, or the package that installs it. */
export function ownerDir(name: string): string {
  const owner = OWNERS[name];
  return owner === undefined ? RIG_DIR : packageDir(owner, RIG_DIR);
}

/** This function gives the folder of the package `name` of the rig. */
export function rigPackageDir(name: string): string {
  return packageDir(name, ownerDir(name));
}

/** This function gives the names of the packages that the layout `manager` links beside the package `name` of the rig. */
export function layoutNames(manager: Manager, name: string): string[] {
  return [...layoutPackages(manager, rigPackageDir(name)).keys()].sort();
}

/**
 * This function gives the environment of each child process: the environment of the rig with no `NODE_PATH`. The bin
 * of `vitest` from pnpm sets `NODE_PATH` to the hoisted folder of the workspace. With it, Node.js finds each module of
 * the workspace from the temp folder too.
 */
export function layoutEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "NODE_PATH"));
}

/**
 * This function copies the package in the folder `rootDir` into a new folder of the temp folder. It links the packages of the
 * layout `manager` beside it. It starts the CommonJS `script` in a new Node.js process with the arguments `folder` and
 * `args`, and with the options `nodeArgs` of Node.js. It gives the text that the script writes, then it removes the folder.
 */
export async function inLayout(rootDir: string, manager: Manager, script: string, args: readonly string[], nodeArgs: readonly string[] = []): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), "wirelab-c056-"));
  try {
    const modules = join(folder, "node_modules");
    cpSync(rootDir, join(modules, readManifest(rootDir).name), { recursive: true, dereference: true, filter: (path) => !relative(rootDir, path).split(sep).includes("node_modules") });
    for (const [dependency, dir] of layoutPackages(manager, rootDir)) {
      const link = join(modules, dependency);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(dir, link, "junction");
    }
    const done = await run(process.execPath, [...nodeArgs, "-e", script, folder, ...args], { cwd: folder, env: layoutEnv(), timeout: LIMIT_MS, encoding: "utf8" });
    return done.stdout;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The URL of each hub connection. No case starts the connection, so the port has no server. */
const HUB_URL = "http://127.0.0.1:9/hub";

/**
 * The script of each `@microsoft/signalr` case. It loads the package from the folder of its first argument, and builds
 * a hub connection to the URL of its second argument.
 */
const SIGNALR_SCRIPT = `
const [folder, url] = process.argv.slice(1);
const load = require("node:module").createRequire(require("node:path").join(folder, "noop.js"));
let result = {};
try {
  new (load("@microsoft/signalr").HubConnectionBuilder)().withUrl(url).build();
} catch (error) {
  result = { error: error instanceof Error ? error.message : String(error) };
}
process.stdout.write(JSON.stringify(result));
`;

/** This function loads `@microsoft/signalr` in the layout `manager` and builds a hub connection. It gives the result of the build. */
async function signalrBuild(manager: Manager): Promise<readonly string[]> {
  const result = JSON.parse(await inLayout(rigPackageDir("@microsoft/signalr"), manager, SIGNALR_SCRIPT, [HUB_URL])) as { readonly error?: string };
  return result.error === undefined ? ["build gives a connection"] : [`build error ${errorMessage(result.error).split("\n")[0] ?? ""}`];
}

/** This function gives the case of `call` for the package manager `manager` and the main entry. */
function layoutCase(manager: Manager, what: string, call: () => Promise<readonly string[]>, control = false): ValueCase {
  return {
    dims: { manager, entry: "main" },
    detail: `${manager} | main | ${what}`,
    ...(control ? { control: true } : {}),
    expected: ["build gives a connection"],
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/**
 * The target `@microsoft/signalr/strict-layout`. The builder makes a fetch client on Node.js, and that client loads its
 * cookie module. A flat layout has each module, so its case is the control.
 */
export const signalrLayoutTarget: ValueTarget = {
  id: "@microsoft/signalr/strict-layout",
  package: "@microsoft/signalr",
  version: "11.0.0",
  cases: [
    layoutCase("npm", "build of a hub connection", () => signalrBuild("npm"), true),
    layoutCase("pnpm strict", "build of a hub connection", () => signalrBuild("pnpm strict")),
  ],
};

/** The targets of C056, in the order of the report. */
export const strictLayoutTargets: readonly ValueTarget[] = [signalrLayoutTarget];
