/**
 * The page of the browser scenarios of C008. A scenario starts a headless browser on a page of a local server. The page
 * loads the ES modules of `engine.io-client` from the installed package, starts one client, and records each escape of
 * the page. Then it sends its report to the server.
 *
 * The page has an image that the server answers only after the report. Thus the load event of the page comes after the
 * report, and the screenshot of the browser session waits for it.
 */
import { withBrowserSession } from "@procedures/browser";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PeerAddress } from "../peer-route.ts";
import { startHttpPeer } from "./escape-peer.ts";
import type { EscapeOutcome } from "./target.ts";

/** The time limit in ms of the browser: its start, and the page with its report. */
const BROWSER_LIMIT_MS = 20_000;

/** The time in ms that the page waits for the first event of its client. */
const PAGE_LIMIT_MS = 12_000;

/** The time in ms that the page waits after its outcome for late escapes. */
const PAGE_SETTLE_MS = 300;

/** The client that the page starts. The page adds no field, so a scenario gives each option of the client. */
export interface PageClient {
  /** The URL of the client. Without it, the client connects to the origin of the page. */
  readonly url?: string;
  /** The options of the client, as JSON. */
  readonly options: { readonly transports: readonly string[]; readonly path?: string };
}

/** The report of the page: the outcome of its client, and each escape of the page in order. */
export type PageReport = EscapeOutcome & { readonly escapes: readonly string[] };

/** One package that the page loads: its folder, its entry module, and the modules that a browser replaces. */
interface PagePackage {
  readonly folder: string;
  readonly entry: string;
  /** The field `browser` of the package: a path of a module, and the path of the module that a browser loads. */
  readonly browser: Readonly<Record<string, string | false>>;
}

const fromRig = createRequire(import.meta.url);
const clientJson = fromRig.resolve("engine.io-client/package.json");
const fromClient = createRequire(clientJson);

/** This function gives the folder of the package `name` of the client. `entry` is the path that `require` gives for it. */
function folderOf(name: string, entry: string): string {
  const path = fromClient.resolve(name).replaceAll("\\", "/");
  if (!path.endsWith(`/${entry}`)) throw new Error(`The package ${name} has its entry at ${path}, not at ${entry}.`);
  return path.slice(0, -entry.length - 1);
}

/** This function gives the package in `folder`, with the entry module `entry` of its ES modules. */
async function pagePackage(folder: string, entry: string): Promise<PagePackage> {
  const manifest = JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as { readonly browser?: PagePackage["browser"] };
  return { folder, entry, browser: manifest.browser ?? {} };
}

/** This function gives each package that the page loads, by its name. */
async function pagePackages(): Promise<ReadonlyMap<string, PagePackage>> {
  return new Map([
    ["engine.io-client", await pagePackage(dirname(clientJson), "build/esm/index.js")],
    ["engine.io-parser", await pagePackage(folderOf("engine.io-parser", "build/cjs/index.js"), "build/esm/index.js")],
    ["@socket.io/component-emitter", await pagePackage(folderOf("@socket.io/component-emitter", "lib/cjs/index.js"), "lib/esm/index.js")],
  ]);
}

/** The folder of the modules of the packages on the server. */
const MODULES = "/modules/";

/** This function gives the file of the module at the URL path `path`, or undefined when no package has it. */
export function moduleFile(packages: ReadonlyMap<string, PagePackage>, path: string): string | undefined {
  for (const [name, one] of packages) {
    const prefix = `${MODULES}${name}/`;
    if (!path.startsWith(prefix)) continue;
    const file = path.slice(prefix.length);
    // Only the modules of a build go to the page. A path with an empty part or a dot part is not one of them.
    if (!/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.js$/.test(file)) return undefined;
    const inBrowser = one.browser[`./${file}`];
    return inBrowser === false ? undefined : join(one.folder, inBrowser ?? file);
  }
  return undefined;
}

/** This function gives the JSON of `value` as a text that can be in a script element. */
const inScript = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

/** This function gives the HTML of the page that starts `client`. */
function pageHtml(packages: ReadonlyMap<string, PagePackage>, client: PageClient): string {
  const imports = Object.fromEntries([...packages].map(([name, one]) => [name, `${MODULES}${name}/${one.entry}`]));
  return `<!doctype html>
<html lang="en">
<title>An escape scenario of C008</title>
<img src="/reported" alt="">
<script type="importmap">${inScript({ imports })}</script>
<script type="module">
const escapes = [];
const text = (value) => (value instanceof Error ? value.name + ": " + value.message : typeof value + " " + String(value));
addEventListener("error", (event) => escapes.push("uncaughtException " + text(event.error)));
addEventListener("unhandledrejection", (event) => escapes.push("unhandledRejection " + text(event.reason)));
const client = ${inScript(client)};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let report;
try {
  if (typeof WebTransport !== "function") throw new Error("The browser has no WebTransport.");
  const { Socket } = await import("engine.io-client");
  const outcome = await new Promise((resolve) => {
    setTimeout(() => resolve({ settled: false, outcome: "no outcome in ${String(PAGE_LIMIT_MS)} ms" }), ${String(PAGE_LIMIT_MS)});
    const socket = new Socket(client.url ?? location.origin, client.options);
    const settle = (outcome) => resolve({ settled: true, outcome });
    socket.on("open", () => settle("open event"));
    socket.on("error", (error) => settle("error event: " + (error instanceof Error ? error.message : String(error))));
    socket.on("close", (reason) => settle("close event: " + reason));
  });
  await wait(${String(PAGE_SETTLE_MS)});
  report = { ...outcome, escapes };
} catch (error) {
  report = { fault: text(error) };
}
await fetch("/report", { method: "POST", body: JSON.stringify(report) });
</script>
</html>
`;
}

/** The server of the page, and the report that the page sends to it. */
export interface PageServer {
  readonly address: PeerAddress;
  /** This function gives the report of the page. It throws when the page gave no report, or the report of a fault. */
  report(): PageReport;
}

/** This function reads the body of `request` as text. */
async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** This function starts the server of the page that starts `client`. */
export async function startPageServer(client: PageClient): Promise<PageServer> {
  const packages = await pagePackages();
  const html = pageHtml(packages, client);
  let report: PageReport | { readonly fault: string } | undefined;
  let image: ServerResponse | undefined;
  /** This function ends the request of the image after the report. */
  const release = (): void => {
    if (report !== undefined) image?.writeHead(204).end();
  };
  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = new URL(request.url ?? "/", "http://page.invalid").pathname;
    if (path === "/") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
    } else if (path === "/reported") {
      image = response;
      release();
    } else if (path === "/report" && request.method === "POST") {
      report = JSON.parse(await bodyOf(request)) as PageReport;
      response.writeHead(204).end();
      release();
    } else {
      const file = moduleFile(packages, path);
      if (file === undefined) response.writeHead(404).end();
      else response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }).end(await readFile(file));
    }
  };
  const address = await startHttpPeer((request, response) => {
    answer(request, response).catch((error: unknown) => response.destroy(error instanceof Error ? error : undefined));
  });
  return {
    address,
    report: () => {
      if (report === undefined) throw new Error("The page gave no report.");
      if ("fault" in report) throw new Error(`The page failed: ${report.fault}`);
      return report;
    },
  };
}

/** This function starts `client` on a page of a new headless browser, and gives the report of the page. */
export async function runInPage(client: PageClient): Promise<PageReport> {
  const server = await startPageServer(client);
  const folder = await mkdtemp(join(tmpdir(), "rig-page-"));
  try {
    const url = `http://${server.address.authority}/`;
    await withBrowserSession({ timeout: BROWSER_LIMIT_MS }, (session) => session.screenshot({ url }, join(folder, "page.png")));
    return server.report();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
