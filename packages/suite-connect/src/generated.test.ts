// The generated frames of W12 for Connect, gRPC-Web and gRPC. The servers of `stream-server.test-kit.ts` write the
// envelopes of a server stream, and cut the bytes at generated places. Each client gives each message one time, in order and with no change.
import { cutBytes, generatedRuns, wireBytes, wireCuts } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readSizeDelimited, writeSizeDelimited } from "./protocol.ts";
import { messageEnvelope, routes, startStreamServers, stopStreamServers, streamOf } from "./stream-server.test-kit.ts";

beforeAll(startStreamServers);
afterAll(stopStreamServers);

const messages = fc.array(wireBytes, { maxLength: 6 });

describe("the generated envelopes of a server stream", () => {
  it.each(routes)("%s: each message arrives one time and in order, for each cut of the bytes", async (name, route) => {
    await fc.assert(
      fc.asyncProperty(messages, wireCuts, async (data, cuts) => {
        const body = Uint8Array.from([...data.map((bytes) => messageEnvelope(bytes)), route.end].flatMap((item) => [...item]));
        expect(await streamOf(route, cutBytes(body, cuts))).toEqual({ data: data.map((bytes) => [...bytes]), error: undefined });
      }),
      generatedRuns(`suite-connect/${name}`),
    );
  });
});

async function* streamed(pieces: readonly Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* pieces;
}

async function collect(pieces: readonly Uint8Array[]): Promise<number[][]> {
  const found: number[][] = [];
  for await (const message of readSizeDelimited(streamed(pieces))) found.push([...message]);
  return found;
}

describe("the generated size-delimited frames of the runner", () => {
  it("come back with no change, for each cut of the bytes", async () => {
    await fc.assert(
      fc.asyncProperty(messages, wireCuts, async (data, cuts) => {
        const bytes = Uint8Array.from(data.flatMap((message) => [...writeSizeDelimited(message)]));
        expect(await collect(cutBytes(bytes, cuts))).toEqual(data.map((message) => [...message]));
      }),
      generatedRuns("suite-connect/size-delimited", 200),
    );
  });

  it("give an error when the stream ends in a message", async () => {
    await fc.assert(
      fc.asyncProperty(wireBytes, fc.nat(), wireCuts, async (message, end, cuts) => {
        const framed = writeSizeDelimited(message);
        const short = framed.slice(0, 1 + (end % (framed.byteLength - 1)));
        await expect(collect(cutBytes(short, cuts))).rejects.toThrow("The stream ended in a message");
      }),
      generatedRuns("suite-connect/size-delimited-short", 200),
    );
  });
});
