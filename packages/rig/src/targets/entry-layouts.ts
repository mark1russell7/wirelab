/**
 * The targets of C056 on each client of the rig: the import of each entry of the package. Each case makes the layout of
 * one package manager, as `strict-layouts.ts` does it. A new Node.js process then loads each entry of the package with
 * `import()` and with `require`. The case fails when an entry needs a module that the `package.json` does not declare.
 */
import { builtinModules } from "node:module";
import { outcomeOf } from "../outcome.ts";
import { inLayout, LIMIT_MS, readManifest, rigPackageDir, type Manager, type PackageManifest } from "./strict-layouts.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The value of a case with no undeclared import. */
export const ALL_DECLARED = "each import is declared";

/** The time limit of one case, in milliseconds. A case copies a package and loads each entry two times. */
const CASE_MS = 6 * LIMIT_MS;

/** The two sets of entries of a package. `browser` loads the entries with the export condition `browser`. */
type EntrySet = "each export" | "browser";

/** One load of an entry. `error` has the text and the code of the error. No `error` means that the entry loads. */
export interface EntryLoad {
  readonly entry: string;
  readonly error?: { readonly code: string; readonly message: string };
}

/**
 * The script of each case. It loads each entry of its second argument from the folder of its first argument, with
 * `import()` and then with `require`. The last line of its output is the list of the loads. An entry can write to the
 * console, so the script puts its list on a line of its own.
 */
const LOAD_SCRIPT = `
const [folder, entries] = process.argv.slice(1);
const load = require("node:module").createRequire(require("node:path").join(folder, "noop.js"));
const failure = (error) => ({ code: String(error?.code ?? ""), message: String(error?.message ?? error) });
process.on("uncaughtException", () => {});
process.on("unhandledRejection", () => {});
(async () => {
  const loads = [];
  for (const entry of JSON.parse(entries)) {
    for (const one of [() => import(entry), () => load(entry)]) {
      try {
        await one();
        loads.push({ entry });
      } catch (error) {
        loads.push({ entry, error: failure(error) });
      }
    }
  }
  require("node:fs").writeSync(1, "\\n" + JSON.stringify(loads));
  process.exit(0);
})();
`;

/**
 * This function gives the entries of a package: its name, or each key of its field `exports`. A pattern, a style sheet,
 * a source map and a JSON file are not in the list. Node.js does not load them as a module by one name.
 */
export function entriesOf({ name, exports }: Pick<PackageManifest, "name" | "exports">): string[] {
  const keys = typeof exports === "object" && exports !== null && !Array.isArray(exports) ? Object.keys(exports).filter((key) => key.startsWith(".")) : [];
  const entries = keys.filter((key) => !key.includes("*") && !/\.(json|css|map)$/.test(key)).map((key) => `${name}${key.slice(1)}`);
  return entries.length === 0 ? [name] : entries;
}

/** This function gives the name of the package in the module specifier `specifier`, or undefined for a path or a built-in module. */
export function packageOfSpecifier(specifier: string): string | undefined {
  if (/^([./#]|[a-z]:|node:|file:)/i.test(specifier)) return undefined;
  const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
  return builtinModules.includes(name) ? undefined : name;
}

/** The two errors of Node.js for a module that it does not find, from `require` and from `import`. */
const NOT_FOUND: ReadonlySet<string> = new Set(["MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND"]);

/**
 * This function gives one text for each undeclared package that `loads` need. An error that is not a missing module says
 * nothing about the class, for example an entry that needs a browser. A missing peer or optional dependency is declared.
 * When no entry loads, the case examined nothing, so the function throws an error.
 */
export function undeclaredImports(manifest: PackageManifest, loads: readonly EntryLoad[]): string[] {
  const declared = new Set([manifest.name, ...Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies })]);
  const missing = loads.flatMap(({ entry, error }) => {
    const specifier = error !== undefined && NOT_FOUND.has(error.code) ? /Cannot find (?:module|package) '([^']+)'/.exec(error.message)?.[1] : undefined;
    const name = specifier === undefined ? undefined : packageOfSpecifier(specifier);
    return name === undefined || declared.has(name) ? [] : [`${entry} needs ${name}`];
  });
  if (missing.length === 0 && loads.every((one) => one.error !== undefined)) throw new Error(`No entry of ${manifest.name} loads: ${loads[0]?.error?.message ?? "no entry"}`);
  return missing.length === 0 ? [ALL_DECLARED] : [...new Set(missing)];
}

/**
 * This function loads each entry of the package in the folder `dir` in the layout `manager`, and gives the undeclared
 * imports. It does not load the entries of `without`.
 */
export async function loadEntries(dir: string, manager: Manager, set: EntrySet, without: readonly string[] = []): Promise<readonly string[]> {
  const manifest = readManifest(dir);
  const output = await inLayout(dir, manager, LOAD_SCRIPT, [JSON.stringify(entriesOf(manifest).filter((entry) => !without.includes(entry)))], set === "browser" ? ["--conditions=browser"] : []);
  return undeclaredImports(manifest, JSON.parse(output.slice(output.lastIndexOf("\n") + 1)) as EntryLoad[]);
}

/**
 * The entries of a client that also fail in the flat layout, because no package of the layout has the module. For such a
 * client, the flat layout is a case, and the control loads the other entries.
 */
export const FLAT_FAULTS: Readonly<Record<string, readonly string[]>> = { "@apollo/client": ["@apollo/client/utilities/subscriptions/relay"] };

/** This function gives the case of the package `name` in the folder `dir` for one package manager and one set of entries. The flat layout is the control. */
function entryCase(name: string, dir: string, manager: Manager, entry: EntrySet): ValueCase {
  return {
    dims: { manager, entry },
    detail: `${manager} | ${entry} | import and require of each entry`,
    ...(manager === "npm" && FLAT_FAULTS[name] === undefined ? { control: true } : {}),
    expected: [ALL_DECLARED],
    run: () => outcomeOf(() => loadEntries(dir, manager, entry), CASE_MS),
  };
}

/** This function gives the control of a client of `FLAT_FAULTS`: the flat layout with no entry of `faults`. */
const otherEntries = (dir: string, faults: readonly string[]): ValueCase => ({
  dims: { manager: "npm", entry: "each export" },
  detail: "npm | each export | import and require of each entry with declared imports",
  control: true,
  expected: [ALL_DECLARED],
  run: () => outcomeOf(() => loadEntries(dir, "npm", "each export", faults), CASE_MS),
});

/** The clients of the rig with a target of the entries and a target of the load (`load-globals.ts`). Each one is a dependency of the rig, or of a package of the rig. */
export const CLIENTS: readonly string[] = [
  "@apollo/client",
  "@aws-amplify/api-graphql",
  "@aws-sdk/client-s3",
  "@bufbuild/protobuf",
  "@connectrpc/connect-node",
  "@connectrpc/connect-web",
  "@grpc/grpc-js",
  "@microsoft/signalr",
  "@msgpack/msgpack",
  "@opentelemetry/exporter-trace-otlp-proto",
  "@protobuf-ts/grpcweb-transport",
  "@stomp/stompjs",
  "@supabase/phoenix",
  "@supabase/postgrest-js",
  "@supabase/realtime-js",
  "@urql/core",
  "apache-arrow",
  "aws4fetch",
  "birpc",
  "bson",
  "dns-packet",
  "engine.io-client",
  "ethers",
  "faye-websocket",
  "graphql-http",
  "graphql-request",
  "graphql-ws",
  "hls.js",
  "mqtt",
  "msgpackr",
  "partysocket",
  "phoenix",
  "protobufjs",
  "pusher-js",
  "rxjs",
  "socket.io-client",
  "sockjs-client",
  "tus-js-client",
  "undici",
  "viem",
  "websocket",
  "ws",
];

/** This function gives the target of the entries of the client `name`. A client with a `browser` condition gets two more cases. */
function entryTarget(name: string): ValueTarget {
  const dir = rigPackageDir(name);
  const manifest = readManifest(dir);
  const sets: readonly EntrySet[] = JSON.stringify(manifest.exports ?? null).includes('"browser":') ? ["each export", "browser"] : ["each export"];
  return {
    id: `${name}/entries`,
    package: name,
    version: manifest.version,
    cases: [...(FLAT_FAULTS[name] === undefined ? [] : [otherEntries(dir, FLAT_FAULTS[name])]), ...sets.flatMap((set) => [entryCase(name, dir, "npm", set), entryCase(name, dir, "pnpm strict", set)])],
  };
}

/** The targets of the entries, in the order of the clients. */
export const entryLayoutTargets: readonly ValueTarget[] = CLIENTS.map(entryTarget);
