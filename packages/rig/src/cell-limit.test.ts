import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CELL_LIMIT_MS, CellLimitError, CUT_CELL_LIMIT_MS, CUT_CLASSES, cellLimitOf, limitCell } from "./cell-limit.ts";
import { captureChecks } from "./check-capture.ts";
import { outcomeOf } from "./outcome.ts";
import { peerAddress, peerListen } from "./peer-route.ts";
import { runLifecycleProbe } from "./probes/c013.ts";
import { noteRouteEvent } from "./route-events.ts";
import { startTestRoute } from "./route.test-kit.ts";
import { runScenario } from "./scenario-run.ts";
import type { LifecycleTarget } from "./targets/target.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const never = (): Promise<never> => new Promise<never>(() => undefined);

/** The variables of a rung with a fault proxy, for work that uses no peer. */
const container = { RIG_PROXY_PORTS: "9200-9200", RIG_PEER_PORTS: "9600-9600", RIG_PROXY_RECORDS: "/tmp/no-records" };

describe.skipIf(process.platform === "win32")("the limit of a cell whose peer never answers", () => {
  it.each([
    ["container", "C001", CELL_LIMIT_MS],
    ["kind", "C001", CELL_LIMIT_MS],
    ["kind", "C013", CUT_CELL_LIMIT_MS],
  ])("at the rung %s, ends a cell of %s after %i ms, with the cell, the client, the peer and the pod in its error", async (rung, id, limitMs) => {
    const route = await startTestRoute();
    const env = { ...route.env, RIG_RUNG: rung };
    const sockets: Socket[] = [];
    const server = createServer((socket) => sockets.push(socket));
    const { host, port } = peerListen(env);
    await new Promise<void>((resolve) => server.listen(port, host, resolve));
    const accepted = once(server, "connection");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let client: WebSocket | undefined;
    let failure: unknown;
    const cell = limitCell({ class: id, line: "a/client | the open of a socket" }, async () => {
      noteRouteEvent("pod", "the cut deleted pod/old");
      client = new WebSocket(`ws://${peerAddress(port, env).authority}/`);
      await once(client, "open");
    }, undefined, env).catch((error: unknown) => (failure = error));
    try {
      await accepted;
      await vi.advanceTimersByTimeAsync(limitMs - 1);
      expect(failure).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await cell;
      expect(failure).toBeInstanceOf(CellLimitError);
      const text = (failure as Error).message;
      expect(text).toContain(`${id}, a/client | the open of a socket: the cell gave no result in ${String(limitMs)} ms at the rung ${rung}.`);
      expect(text).toMatch(new RegExp(`Last event of the client: connected to the port ${String(route.proxyPort)} of the proxy, [0-9.]+ s before the limit \\(1 open\\)\\.`));
      expect(text).toMatch(new RegExp(`Last event of the peer: accepted a connection on the port ${String(port)} of the peer, [0-9.]+ s before the limit \\(1 open\\)\\.`));
      expect(text).toMatch(/Last event of the pod: the cut deleted pod\/old, [0-9.]+ s before the limit\.$/);
    } finally {
      vi.useRealTimers();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await route.close();
    }
  });

  it("stops the probe, so no cell starts after the cell with no end", async () => {
    for (const [name, value] of Object.entries(container)) vi.stubEnv(name, value);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const started: string[] = [];
    const cells = ["the first", "the second"].map((detail) => ({ call: "close", phase: "open", detail }) as const);
    const target: LifecycleTarget = { id: "a/client", package: "a", version: "1.0.0", cells, run: (one) => (started.push(one.detail), never()) };
    const probe = expect(runLifecycleProbe([target])).rejects.toThrow(/^C013, a\/client \| the first: the cell gave no result in 45000 ms at the rung container\./);
    await vi.advanceTimersByTimeAsync(CELL_LIMIT_MS);
    await probe;
    expect(started).toEqual(["the first"]);
  });

  it("is not an outcome of the client when a case starts its scenario in outcomeOf, and names the case too", async () => {
    for (const [name, value] of Object.entries(container)) vi.stubEnv(name, value);
    const module = "data:text/javascript,export const scenarios = { hang: () => new Promise(() => {}) };";
    const inCase = (): Promise<unknown> => outcomeOf(async () => [(await runScenario(module, "hang", { limitMs: 200, settleMs: 0 })).report.outcome?.outcome ?? ""], 10_000);
    await expect(limitCell({ class: "C010", line: "a/client | a callback" }, inCase)).rejects.toThrow(/^C010, a\/client \| a callback: scenario, .* \| hang: the cell gave no result in 200 ms/);
  });

  it("ends a scenario in a worker, with the events of the worker", async () => {
    for (const [name, value] of Object.entries(container)) vi.stubEnv(name, value);
    const module = "data:text/javascript,export const scenarios = { hang: () => new Promise(() => {}) };";
    const cell = { class: "C008", line: "a/client | a scenario with no end" };
    await expect(runScenario(module, "hang", { cell, limitMs: 200, settleMs: 0 })).rejects.toThrow(
      "C008, a/client | a scenario with no end: the cell gave no result in 200 ms at the rung container. Last event of the client: no event (0 open).",
    );
  });
});

describe("the limit of a cell", () => {
  it("does not operate at the rung process", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    void limitCell({ class: "C001", line: "a" }, never, 10, {});
    expect(vi.getTimerCount()).toBe(0);
  });

  const thrown = (): Promise<never> => {
    throw new Error("the fault of the work");
  };

  it("keeps no timer after a result or an error of the work", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    expect(await limitCell({ class: "C001", line: "a" }, () => Promise.resolve(1), undefined, container)).toBe(1);
    await expect(limitCell({ class: "C001", line: "b" }, thrown, undefined, container)).rejects.toThrow("the fault of the work");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives each cell a span, and gives an error of the work a record in that span", async () => {
    const capture = captureChecks();
    try {
      await limitCell({ class: "C001", line: "a" }, () => Promise.resolve(1), undefined, container);
      await expect(limitCell({ class: "C001", line: "b" }, thrown, undefined, container)).rejects.toThrow("the fault of the work");
      const spans = await capture.telemetry.spans();
      expect(spans.map((span) => [span.name, span.attributes["rig.class"], span.attributes["rig.cell"], span.attributes["rig.rung"], span.attributes["rig.check.outcome"]])).toEqual([
        ["rig.check cell", "C001", "a", "container", "ok"],
        ["rig.check cell", "C001", "b", "container", "error"],
      ]);
      const logs = await capture.telemetry.logRecords();
      expect(logs.map((one) => one.spanContext?.traceId)).toEqual([spans[1]?.spanContext().traceId]);
    } finally {
      await capture.end();
    }
  });
});

describe("the runners of the probes", () => {
  const source = fileURLToPath(new URL("./", import.meta.url));
  const folder = `${source}probes/`;
  /** The files that operate at a rung with a fault proxy: each runner, and each arm of the rungs. */
  const files = readdirSync(folder).filter((name) => name.endsWith(".ts") && (!name.endsWith(".test.ts") || /\.(container|kind)\.test\.ts$/.test(name)));

  it("start each cell with its limit", () => {
    // The decode probes have their runner beside the folder of the probes.
    const runners = [...files.map((name) => `probes/${name}`), ...readdirSync(source).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))];
    const bare = runners.flatMap((name) =>
      readFileSync(`${source}${name}`, "utf8")
        .split("\n")
        .flatMap((line, at) => (/\b(target|one)\.(run|reply)\(|await .*\brunDecode\(/.test(line) && !line.includes("limitCell(") ? [`${name}:${String(at + 1)} ${line.trim()}`] : [])),
    );
    expect(bare).toEqual([]);
  });

  it("have a test limit above the limit of a cell in each arm", () => {
    const arms = files.filter((name) => name.endsWith(".test.ts"));
    const limits = arms.flatMap((name) => {
      const rung = name.endsWith(".kind.test.ts") ? "kind" : "container";
      const limit = cellLimitOf((name.split(".")[0] ?? "").toUpperCase(), rung);
      return [...readFileSync(`${folder}${name}`, "utf8").matchAll(/^ {2}\}, ([\d_]+)\);$/gm)].map((one) => ({ name, ok: Number(one[1]?.replaceAll("_", "")) > limit }));
    });
    expect(limits.length).toBeGreaterThan(30);
    expect(limits.filter((one) => !one.ok)).toEqual([]);
  });

  it("know each class with a cut", () => {
    const cutting = files.filter((name) => name.endsWith(".kind.test.ts") && !readFileSync(`${folder}${name}`, "utf8").includes("holdKindArm("));
    expect(cutting.map((name) => (name.split(".")[0] ?? "").toUpperCase())).toEqual([...CUT_CLASSES]);
  });
});
