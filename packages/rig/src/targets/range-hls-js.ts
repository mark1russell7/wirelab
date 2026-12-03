/**
 * The range target of `hls.js` for C025: the 128-bit IV of an AES-128 key of a media playlist. RFC 8216 gives the IV as
 * 16 octets. With no IV attribute, the IV is the Media Sequence Number, a big-endian number with zeros on the left. An IV
 * attribute is a hexadecimal-sequence with no minimum length, so a short one has zeros on the left too.
 */
import { M3U8Parser, PlaylistLevelType } from "hls.js";
import { outcomeOf } from "../outcome.ts";
import { HLS_JS } from "./hls-js.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** This function gives the 16 octets of the number `value` as hex, big-endian, with zeros on the left. */
export function ivHex(value: bigint): string {
  return value.toString(16).padStart(32, "0");
}

/** This function parses a media playlist with the AES-128 key tag `key` and gives the IV of its first segment as hex. */
function ivOf(key: string, sequence: string): Promise<readonly string[]> {
  const playlist = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n${key}\n#EXTINF:6.0,\nsegment.ts\n#EXT-X-ENDLIST\n`;
  const details = M3U8Parser.parseLevelPlaylist(playlist, "https://media.example/live/index.m3u8", 0, PlaylistLevelType.MAIN, 0, null);
  const iv = details.fragments[0]?.decryptdata?.iv;
  return Promise.resolve([iv === undefined || iv === null ? "no IV" : `IV ${Buffer.from(iv).toString("hex")}`]);
}

/** The key tag with no IV attribute: the IV is the Media Sequence Number. */
const NO_IV = '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"';

/** This function gives the key tag with the IV attribute `iv`. */
const withIv = (iv: string): string => `${NO_IV},IV=${iv}`;

/** The cases of the target: each IV and its control. */
const cases: readonly ValueCase[] = [
  {
    dims: { field: "128-bit IV" },
    detail: "128-bit IV | Media Sequence Number 5 | no IV attribute",
    control: true,
    expected: [`IV ${ivHex(5n)}`],
    run: () => outcomeOf(() => ivOf(NO_IV, "5"), 5_000),
  },
  {
    dims: { field: "128-bit IV", badValue: "2^32+1" },
    detail: "128-bit IV | Media Sequence Number 2^32+1 | no IV attribute",
    expected: [`IV ${ivHex(2n ** 32n + 1n)}`],
    run: () => outcomeOf(() => ivOf(NO_IV, String(2n ** 32n + 1n)), 5_000),
  },
  {
    dims: { field: "128-bit IV" },
    detail: "128-bit IV | IV=0x00000000000000000000000000000001 | 32 hex digits",
    control: true,
    expected: [`IV ${ivHex(1n)}`],
    run: () => outcomeOf(() => ivOf(withIv(`0x${ivHex(1n)}`), "0"), 5_000),
  },
  {
    dims: { field: "128-bit IV", badValue: "short hex" },
    detail: "128-bit IV | IV=0x1 | 1 hex digit",
    expected: [`IV ${ivHex(1n)}`],
    run: () => outcomeOf(() => ivOf(withIv("0x1"), "0"), 5_000),
  },
];

/** The range target of `hls.js`. */
export const hlsIvTarget: ValueTarget = { id: "hls.js/key-iv", ...HLS_JS, cases };
