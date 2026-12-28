/** Each adapter of the rig, from the file of each wire format. */
import type { EchoAdapter } from "./adapter.ts";
import { binaryAdapters } from "./adapter-binary.ts";
import { httpAdapters } from "./adapter-http.ts";
import { jsonWsAdapters } from "./adapter-json-ws.ts";
import { lengthPrefixedAdapters } from "./adapter-length-prefixed.ts";
import { socketRawAdapters } from "./adapter-socket-raw.ts";
import { textFrameAdapters } from "./adapter-text-frames.ts";

/** Each adapter, in the order of the formats. */
export const echoAdapters: readonly EchoAdapter[] = [...jsonWsAdapters, ...textFrameAdapters, ...socketRawAdapters, ...httpAdapters, ...lengthPrefixedAdapters, ...binaryAdapters];
