import { findBrowser } from "@procedures/browser";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { browserEscapeTargets } from "../targets/escape-browser-targets.ts";
import { startPageServer } from "../targets/escape-page.ts";
import { KNOWN_ESCAPES, escapeCaseProblems, escapeFailLines, escapeRigProblems, knownEscapeFails, runEscapeProbe } from "./c008.ts";
import { writeReport } from "./report.ts";

/**
 * The browser targets of the probe of C008. The runs of the probe start only when `RIG` is `1`, as in `c008.test.ts`. A
 * computer with no browser starts no run. In CI, a runner with no browser is a fault, so the test starts and fails.
 */
const arm = currentArm(process.env);
const hasBrowser = findBrowser() !== undefined || process.env["CI"] === "true";
const rigEnabled = process.env["RIG"] === "1" && arm === undefined && hasBrowser;

describe("the browser cases of C008", () => {
  it("use only values of the catalog, and each target has a control and a known fail", () => {
    expect(escapeCaseProblems(browserEscapeTargets)).toEqual([]);
    for (const target of browserEscapeTargets) {
      expect(target.cases.some((one) => one.control === true)).toBe(true);
      expect(knownEscapeFails([target])).toEqual(target.cases.filter((one) => one.control !== true).map((one) => `${target.id} | ${one.detail}`));
    }
    expect(Object.values(KNOWN_ESCAPES)).toContain("F0027");
  });
});

describe("the page of the browser cases", () => {
  it("gives a browser each module that the client imports, and no module of Node.js", async () => {
    const server = await startPageServer({ options: { transports: ["webtransport"] } });
    const origin = `http://${server.address.authority}`;
    const html = await (await fetch(origin)).text();
    const { imports } = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)?.[1] ?? "{}") as { imports: Record<string, string> };
    const texts = new Map<string, string>();
    const load = async (url: string): Promise<void> => {
      if (texts.has(url)) return;
      const response = await fetch(url);
      expect(response.status, url).toBe(200);
      const text = await response.text();
      texts.set(url, text);
      for (const [, spec = ""] of text.matchAll(/^(?:import\s*|(?:import|export)\b[^"';]*?\bfrom\s*)["']([^"']+)["']/gm)) {
        const path = spec.startsWith(".") ? spec : imports[spec];
        expect(path, `${url} imports ${spec}`).toBeTypeOf("string");
        await load(new URL(path ?? "", url).href);
      }
    };
    for (const path of Object.values(imports)) await load(new URL(path, origin).href);
    expect([...texts.values()].filter((text) => text.includes("new WebTransport(")).length).toBe(1);
    for (const path of ["/modules/engine.io-client/package.json", "/modules/engine.io-client/..%2fx.js", "/modules/ws/index.js"]) {
      expect((await fetch(new URL(path, origin))).status, path).toBe(404);
    }
  });

  it("gives the report of the page, and throws with no report or a fault", async () => {
    const server = await startPageServer({ options: { transports: ["webtransport"] } });
    const send = (report: unknown): Promise<Response> => fetch(`http://${server.address.authority}/report`, { method: "POST", body: JSON.stringify(report) });
    expect(() => server.report()).toThrow("The page gave no report.");
    const image = fetch(`http://${server.address.authority}/reported`);
    await send({ fault: "Error: x" });
    expect((await image).status).toBe(204);
    expect(() => server.report()).toThrow("The page failed: Error: x");
    await send({ settled: true, outcome: "open event", escapes: [] });
    expect(server.report()).toEqual({ settled: true, outcome: "open event", escapes: [] });
  });
});

describe.runIf(rigEnabled)("the escape probe of C008 on each browser target", () => {
  it("finds the known instance again, and each control passes", async () => {
    const results = await runEscapeProbe(browserEscapeTargets);
    writeReport(results, "c008-browser");
    expect(escapeRigProblems(results)).toEqual([]);
    expect(escapeFailLines(results)).toEqual(knownEscapeFails(browserEscapeTargets));
  }, 120_000);
});
