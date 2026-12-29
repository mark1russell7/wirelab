/**
 * The build context of the image of the fault proxy of the rung `kind`. The image holds `fault-proxy.ts`, `plan.ts` and
 * `ports.ts` of the rung `container`, and the packages that they import at run time, with their own dependencies. The
 * image also holds `@mark1russell7/rigor-testkit`, because the pod of the peers starts its program `rigor-peer`. The
 * base is the stock image node 24.21.0 on Alpine, at the digest of the Node lab of `@mark1russell7/harness`.
 *
 * The context copies each package from the install of the workspace, so the image has the versions of the lockfile. The
 * lockfile of the workspace goes into the context too: the harness refuses a manifest of packages with no lockfile.
 *
 * The harness leaves each folder `node_modules` out of a build context. Thus the packages go into the folder `vendor`,
 * and the Dockerfile copies that folder to `node_modules` in the image.
 */
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BuildImage } from "@mark1russell7/harness";

/** The base of the image, at the digest of the Node lab of `@mark1russell7/harness`. */
export const PROXY_BASE = "node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1";

/** The repository of the tag of the image. */
export const PROXY_IMAGE = "wirelab-rig-proxy";

/** The files of the rung `container` that the image runs. */
export const PROXY_FILES = ["fault-proxy.ts", "plan.ts", "ports.ts"] as const;

/** The packages that the files of the proxy import, and the package of the program of the peers. */
export const PROXY_IMPORTS = ["@mark1russell7/rigor-proxy", "@mark1russell7/rigor-chaos", "@mark1russell7/rigor-testkit"] as const;

/** The folder of the packages in the build context. The image holds them in `node_modules`. */
export const PROXY_VENDOR = "vendor";

/** The Dockerfile of the image. */
export const PROXY_DOCKERFILE: string = [
  `FROM ${PROXY_BASE}`,
  "WORKDIR /proxy",
  `COPY ${PROXY_VENDOR}/ ./node_modules/`,
  `COPY package.json ${PROXY_FILES.join(" ")} ./`,
  'CMD ["node", "fault-proxy.ts"]',
  "",
].join("\n");

/** The folder of the files of the rung `container`. */
const CONTAINER_FOLDER = join(dirname(fileURLToPath(import.meta.url)), "..", "container");

/** A package of the closure: its name, its version and the real folder of its install. */
export interface ClosurePackage {
  readonly name: string;
  readonly version: string;
  readonly folder: string;
}

/** The fields of a package.json that the closure reads. */
interface Manifest {
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

/** This function reads the package.json of `folder`. */
function manifestOf(folder: string): Manifest {
  return JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Manifest;
}

/**
 * This function gives the real folder of the package `name`, as Node finds it from `from`. It is the first folder
 * `node_modules/<name>` in `from` or in a parent of it.
 */
function packageFolder(name: string, from: string): string {
  for (let folder = from; ; folder = dirname(folder)) {
    const candidate = join(folder, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(folder) === folder) throw new Error(`The package ${name} is not installed above ${from}.`);
  }
}

/**
 * This function gives each package that `imports` need at run time, from the folder `from`. These are the packages
 * and their dependencies, in the order of the first find. Two versions of one name stop it, because the context is flat.
 */
export function closureOf(imports: readonly string[], from: string): ClosurePackage[] {
  const found = new Map<string, ClosurePackage>();
  const queue = imports.map((name) => ({ name, from }));
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const folder = packageFolder(next.name, next.from);
    const manifest = manifestOf(folder);
    const version = manifest.version ?? "";
    const seen = found.get(next.name);
    if (seen !== undefined) {
      if (seen.version !== version) throw new Error(`The proxy needs ${next.name} ${seen.version} and ${version}. The context holds one version of each package.`);
      continue;
    }
    found.set(next.name, { name: next.name, version, folder });
    for (const dependency of Object.keys(manifest.dependencies ?? {})) queue.push({ name: dependency, from: folder });
  }
  return [...found.values()];
}

/**
 * This function writes the build context into the empty folder `context`, and gives its image source for `imageOf` of
 * `@mark1russell7/harness`. `rig` is the folder of the rig package, and `lockfile` is the lockfile of the workspace.
 */
export function stageContext(context: string, rig: string, lockfile: string): BuildImage {
  rmSync(context, { recursive: true, force: true });
  mkdirSync(context, { recursive: true });
  for (const file of PROXY_FILES) cpSync(join(CONTAINER_FOLDER, file), join(context, file));
  const closure = closureOf(PROXY_IMPORTS, rig);
  for (const one of closure) cpSync(one.folder, join(context, PROXY_VENDOR, one.name), { recursive: true, dereference: true });
  const dependencies = Object.fromEntries(closure.map((one) => [one.name, one.version]));
  writeFileSync(join(context, "package.json"), `${JSON.stringify({ name: "wirelab-rig-proxy", private: true, type: "module", dependencies }, null, 2)}\n`);
  cpSync(lockfile, join(context, "pnpm-lock.yaml"));
  writeFileSync(join(context, "Dockerfile"), PROXY_DOCKERFILE);
  return { kind: "build", name: PROXY_IMAGE, context };
}
