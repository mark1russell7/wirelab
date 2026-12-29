import { afterEach, describe, expect, it, vi } from "vitest";
import { until } from "../wait.ts";
import { scriptedServerClose, scriptedServerRecords, scriptedServerStart } from "./commands.ts";
import { startScriptedServer, type PageServer } from "./scripted-server.test-kit.ts";

/** The answers of the records that did not go to the page yet. The test holds them, so the copy of the page stays old. */
const held: (() => void)[] = [];
let holding = false;

// The commands of the page, with no page between them. A read with `last` is a read of the loop that follows the server.
vi.mock("vitest/browser", () => ({
  commands: {
    scriptedServerStart: (options: string, origin: string) => scriptedServerStart(undefined, options, origin),
    scriptedServerClose: (id: number) => scriptedServerClose(undefined, id),
    scriptedServerRecords: async (id: number, last: string) => {
      const records = await scriptedServerRecords(undefined, id, last);
      if (holding && last !== "") await new Promise<void>((resolve) => held.push(resolve));
      return records;
    },
  },
}));

const servers: PageServer[] = [];

/** This function lets the held answers go to the page. */
function release(): void {
  holding = false;
  for (const resolve of held.splice(0)) resolve();
}

afterEach(async () => {
  release();
  await Promise.all(servers.splice(0).map((server) => server.close()));
  vi.unstubAllGlobals();
});

/** This function starts the server of a page with one route, and the copy of its records does not follow it. */
async function serverWithOldCopy(): Promise<PageServer> {
  vi.stubGlobal("location", { origin: "http://localhost:63315" });
  const server = await startScriptedServer({ routes: [{ path: "/a", replies: [{ body: "one" }, { body: "two" }] }] });
  servers.push(server);
  await server.refresh();
  holding = true;
  return server;
}

describe("the copy of the records of a page", () => {
  it("has each request before the event that a wait saw, also when the copy is late", async () => {
    const server = await serverWithOldCopy();
    const messages: string[] = [];
    const client = (async () => {
      for (let count = 0; count < 2; count += 1) messages.push(await (await fetch(`${server.url}/a`)).text());
    })();
    expect(await until(() => messages.length >= 2, 3_000)).toBe(true);
    await client;
    expect(messages).toEqual(["one", "two"]);
    expect(server.requests.map((request) => request.target)).toEqual(["/a", "/a"]);
  });

  it("gives false at the limit of a wait, and a closed server does not stop a later wait", async () => {
    const server = await serverWithOldCopy();
    expect(await until(() => false, 20)).toBe(false);
    release();
    await server.close();
    expect(await until(() => true, 20)).toBe(true);
  });
});
