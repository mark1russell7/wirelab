/**
 * The browser mode of a suite. With the environment variable `SUITE_BROWSER`, Vitest runs the test files of the client
 * in a page of a browser of Playwright. The client then uses the `XMLHttpRequest`, `fetch`, `WebSocket` and
 * `EventSource` of the browser. The scripted servers stay in Node.js.
 */
import { fileURLToPath } from "node:url";
import { playwright } from "@vitest/browser-playwright";
import type { ViteUserConfig } from "vitest/config";
import { scriptedServerClose, scriptedServerRecords, scriptedServerStart } from "./commands.ts";

/** The browsers of the browser mode. */
export const suiteBrowsers = ["chromium", "firefox"] as const;

/** The name of a browser of the browser mode. */
export type SuiteBrowser = (typeof suiteBrowsers)[number];

/** The settings of the browser mode of one suite. */
export interface BrowserMode {
  /** The test files of the client. The other test files of the suite read files, thus they stay in Node.js. */
  readonly include: readonly string[];
  /** The environment variables that the tests read in the page. */
  readonly env: readonly string[];
  /** The packages that Vite prepares before the first test. A package that Vite finds later loads the page again. */
  readonly clients: readonly string[];
}

/** This function gives the browser of an environment, or `undefined` for Node.js. It refuses an unknown name. */
export function suiteBrowserOf(env: Readonly<Record<string, string | undefined>>): SuiteBrowser | undefined {
  const name = env["SUITE_BROWSER"];
  if (name === undefined || name === "") return undefined;
  const known = suiteBrowsers.find((item) => item === name);
  if (known === undefined) throw new Error(`SUITE_BROWSER is ${JSON.stringify(name)}. The browsers are ${suiteBrowsers.join(" and ")}.`);
  return known;
}

/** This function gives the path of a file next to this module. */
const here = (name: string): string => fileURLToPath(new URL(name, import.meta.url));

/**
 * This function gives the settings of Vitest for the browser mode of a suite, or no settings for Node.js. The variable
 * `SUITE_BROWSER_CHANNEL` names an installed browser of Chromium, for example `msedge`.
 */
export function browserSettings(mode: BrowserMode, environment: Readonly<Record<string, string | undefined>> = process.env): ViteUserConfig {
  const browser = suiteBrowserOf(environment);
  if (browser === undefined) return {};
  const channel = environment["SUITE_BROWSER_CHANNEL"];
  const launchOptions = channel === undefined || channel === "" ? {} : { channel };
  return {
    resolve: {
      alias: [
        { find: /^@mark1russell7\/rigor-testkit\/http$/, replacement: here("./scripted-server.test-kit.ts") },
        { find: /^\.\/run-child\.ts$/, replacement: here("./run-child.ts") },
      ],
    },
    // Some browser builds read the names `global` and `process.env.NODE_ENV` of Node.js.
    define: { global: "globalThis" },
    optimizeDeps: { include: [...mode.clients] },
    test: {
      include: [...mode.include],
      env: Object.fromEntries([...mode.env, "SUITE_BROWSER"].map((name) => [name, environment[name] ?? ""])),
      browser: {
        enabled: true,
        headless: true,
        screenshotFailures: false,
        provider: playwright({ launchOptions }),
        instances: [{ browser }],
        commands: { scriptedServerStart, scriptedServerRecords, scriptedServerClose },
      },
    },
  };
}
