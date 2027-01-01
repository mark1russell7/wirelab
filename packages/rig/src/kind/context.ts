/**
 * The build context of the image of the fault proxy of the rung `kind`. The image holds `fault-proxy.ts`, `plan.ts` and
 * `ports.ts` of the rung `container`, and the packages that they import at run time, with their own dependencies. The
 * image also holds `@mark1russell7/rigor-testkit`, because the pod of the peers starts its program `rigor-peer`. The
 * base is the stock image node 24.21.0 on Alpine, at the digest of the Node lab of `@mark1russell7/harness`.
 *
 * The harness takes the packages from the install of the workspace (`BuildImage.packages`), and puts them in
 * `node_modules` of the context. It adds the lockfile of the workspace, so the image has the versions of the lockfile.
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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

/** The Dockerfile of the image. */
export const PROXY_DOCKERFILE: string = [
  `FROM ${PROXY_BASE}`,
  "WORKDIR /proxy",
  "COPY node_modules/ ./node_modules/",
  `COPY package.json ${PROXY_FILES.join(" ")} ./`,
  'CMD ["node", "fault-proxy.ts"]',
  "",
].join("\n");

/** The folder of the files of the rung `container`. */
const CONTAINER_FOLDER = join(dirname(fileURLToPath(import.meta.url)), "..", "container");

/**
 * This function writes the own files of the image into the empty folder `context`, and gives the image source for
 * `imageOf` of `@mark1russell7/harness`. `rig` is the folder of the rig package, which sees the packages of the image.
 */
export function stageContext(context: string, rig: string): BuildImage {
  rmSync(context, { recursive: true, force: true });
  mkdirSync(context, { recursive: true });
  for (const file of PROXY_FILES) cpSync(join(CONTAINER_FOLDER, file), join(context, file));
  // Node.js reads the files of the proxy as ES modules because of this manifest.
  writeFileSync(join(context, "package.json"), `${JSON.stringify({ name: PROXY_IMAGE, private: true, type: "module" }, null, 2)}\n`);
  writeFileSync(join(context, "Dockerfile"), PROXY_DOCKERFILE);
  return { kind: "build", name: PROXY_IMAGE, context, packages: { from: rig, imports: PROXY_IMPORTS } };
}
