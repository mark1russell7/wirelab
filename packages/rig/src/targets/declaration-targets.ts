/**
 * The targets of C054 on each client of the rig that publishes its types: the type check of all its declarations. Each
 * case imports the client in one kind of project, and `skipLibCheck` is off. Thus `tsc` reads each declaration file that
 * the main entry needs, also the files of the dependencies of the client.
 *
 * A browser project has only the type packages that the manifest of the client declares. A client with a build for
 * browsers gets that case, because an app of a browser does not install the types of Node.js.
 *
 * The targets do not examine a project with no DOM library, and they do not compare a type with a value.
 */
import { readdirSync } from "node:fs";
import { CLIENTS } from "./entry-layouts.ts";
import { readManifest, rigPackageDir, type PackageManifest } from "./strict-layouts.ts";
import type { TypeCase, TypeTarget } from "./target.ts";

/** The fields of a manifest that tell which types an app gets, and if the package has a build for browsers. */
export interface TypedManifest extends Pick<PackageManifest, "exports" | "dependencies" | "peerDependencies"> {
  readonly browser?: unknown;
}

/**
 * The clients of the rig that publish no types. C054 examines the types of a package, so it does not apply to them. The
 * types of the scope `@types` are a different package. The test of this file compares the list with the published files.
 */
export const UNTYPED_CLIENTS: readonly string[] = ["dns-packet", "faye-websocket", "phoenix", "sockjs-client", "websocket", "ws"];

/** This function tells if the package in the folder `dir` publishes a declaration file. */
export function publishesTypes(dir: string): boolean {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).some((file) => /\.d\.[cm]?ts$/.test(file) && !file.includes("node_modules"));
}

/** This function tells if the package has a build for browsers: the field `browser` or the export condition `browser`. */
export function hasBrowserBuild(manifest: TypedManifest): boolean {
  return manifest.browser !== undefined || JSON.stringify(manifest.exports ?? null).includes('"browser":');
}

/** This function gives the type packages that a project gets with the package: `node` when the manifest declares `@types/node`. */
export function declaredTypes(manifest: TypedManifest): readonly string[] {
  return Object.hasOwn({ ...manifest.dependencies, ...manifest.peerDependencies }, "@types/node") ? ["node"] : [];
}

/** This function gives the case of the client `name` in one kind of project. */
function projectCase(name: string, detail: string, project: Pick<TypeCase, "resolution" | "types">, control = false): TypeCase {
  return {
    link: name,
    fault: "needs a type package",
    ...(control ? { control: true } : {}),
    detail,
    ...project,
    source: () => `import * as client from "${name}";\nexport const loaded: object = client;\n`,
  };
}

/**
 * The clients whose declarations fail in a project of Node.js. `@apollo/client` 4.3.8 takes types of `@wry/caches` 1.0.1,
 * and these declarations import `./common` with no extension. The control of such a client is the project with a bundler.
 */
export const NODE_FAULTS: readonly string[] = ["@apollo/client"];

/** The targets of the declarations, in the order of the clients. The project of Node.js is the control. */
export const declarationTargets: readonly TypeTarget[] = CLIENTS.filter((name) => !UNTYPED_CLIENTS.includes(name)).map((name) => {
  const manifest: PackageManifest & TypedManifest = readManifest(rigPackageDir(name));
  return {
    id: `${name}/declarations`,
    package: name,
    version: manifest.version,
    cases: [
      projectCase(name, "a project of Node.js with the types of Node.js", { resolution: "nodenext", types: ["node"] }, !NODE_FAULTS.includes(name)),
      projectCase(name, "a project with a bundler and the types of Node.js", { resolution: "bundler", types: ["node"] }, NODE_FAULTS.includes(name)),
      ...(hasBrowserBuild(manifest) ? [projectCase(name, "a browser project with only the declared type packages", { resolution: "bundler", types: declaredTypes(manifest) })] : []),
    ],
  };
});
