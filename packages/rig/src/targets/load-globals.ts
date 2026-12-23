/**
 * The targets of C051 on each client of the rig: the load of the package with one optional global absent. Each case
 * starts a new Node.js process, because a process loads a module one time only. The process removes the global, and
 * then it imports the main entry. The targets examine only the load. A call of a client can still read the global.
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { outcomeOf } from "../outcome.ts";
import { CLIENTS } from "./entry-layouts.ts";
import { readManifest, rigPackageDir } from "./strict-layouts.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 30_000;

/** The folder of the rig. The process of a case starts there, so it finds each package that the rig installs. */
const RIG_FOLDER = fileURLToPath(new URL("../../", import.meta.url));

/** This function starts a file with its arguments and no shell, and gives its output. */
const run = promisify(execFile);

/**
 * The globals of the cases. Each one is a value of the dimension `global` of the catalog. `Buffer` and `TextEncoder`
 * are not in the list: each supported runtime of these builds has them, so a client can read them at the load.
 */
export const LOAD_GLOBALS = ["WebSocket", "crypto", "fetch", "EventSource"] as const;

/** The value of a load with no error. */
export const LOADS = "the package loads";

/**
 * The script of each case. It removes the global of its second argument, when there is one, and it imports the module of
 * its first argument. The last line of its output is the result. A global that stays is an error of the case.
 */
const LOAD_SCRIPT = `
const [specifier, name] = process.argv.slice(1);
const end = (text) => {
  require("node:fs").writeSync(1, "\\n" + JSON.stringify(text));
  process.exit(0);
};
if (name !== undefined) delete globalThis[name];
if (name !== undefined && name in globalThis) end("the global " + name + " stays");
import(specifier).then(
  () => end("${LOADS}"),
  (error) => end(error instanceof Error ? error.name + ": " + error.message.split("\\n")[0] : String(error)),
);
`;

/** This function imports `specifier` in a new process with the global `absent` removed, and gives the result of the load. */
export async function loadWithout(specifier: string, absent?: string): Promise<readonly string[]> {
  const done = await run(process.execPath, ["-e", LOAD_SCRIPT, specifier, ...(absent === undefined ? [] : [absent])], { cwd: RIG_FOLDER, timeout: LIMIT_MS, encoding: "utf8" });
  return [JSON.parse(done.stdout.slice(done.stdout.lastIndexOf("\n") + 1)) as string];
}

/** This function gives the case of the client `name` with the global `absent` removed. No `absent` gives the control. */
function loadCase(name: string, absent?: (typeof LOAD_GLOBALS)[number]): ValueCase {
  return {
    dims: { global: absent ?? "WebSocket" },
    detail: absent === undefined ? "each global present | load" : `${absent} | absent | load`,
    ...(absent === undefined ? { control: true } : {}),
    expected: [LOADS],
    run: () => outcomeOf(() => loadWithout(name, absent), LIMIT_MS),
  };
}

/** The targets of the load, in the order of the clients. */
export const loadGlobalTargets: readonly ValueTarget[] = CLIENTS.map((name) => ({
  id: `${name}/load`,
  package: name,
  version: readManifest(rigPackageDir(name)).version,
  cases: [loadCase(name), ...LOAD_GLOBALS.map((global) => loadCase(name, global))],
}));
