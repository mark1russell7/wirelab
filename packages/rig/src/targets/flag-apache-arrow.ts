/**
 * The flag target of `apache-arrow` for C022: the field `Schema.endianness` of Arrow IPC. A big-endian producer writes
 * `endianness = Big` and the values of the body in big-endian byte order. The writer of the package writes these bytes
 * on a big-endian host. The reader swaps the bytes, or it refuses the input. It does not read the values as little endian.
 */
import { tableFromArrays, tableToIPC } from "apache-arrow";
import { Endianness } from "apache-arrow/fb/endianness";
import { Schema as SchemaTable } from "apache-arrow/fb/schema";
import { Message } from "apache-arrow/ipc/metadata/message";
import { outcomeOf } from "../outcome.ts";
import { APACHE_ARROW } from "./apache-arrow.ts";
import { columnLine, type IpcVia } from "./ipc-read.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The int32 values of the column `x`. */
export const VALUES: readonly number[] = [1, 2, 3];

/** The two forms of Arrow IPC. A file has the magic text `ARROW1` and 2 bytes of padding before its first message. */
const FORMATS = [
  { format: "stream", start: 0 },
  { format: "file", start: 8 },
] as const;

/** One form of Arrow IPC. */
type Format = (typeof FORMATS)[number]["format"];

/** This function gives the bytes of the column `x` with the values `VALUES`, as the writer of the package gives them. */
const littleEndianIpc = (format: Format): Uint8Array => tableToIPC(tableFromArrays({ x: Int32Array.from(VALUES) }), format);

/**
 * This function gives the position of the body of the first RecordBatch message in `bytes`. The messages start at the
 * byte `start`. Each message has a continuation marker, the length of its metadata, the metadata and its body. The data
 * of the column `x` starts the body.
 */
function recordBatchBody(bytes: Uint8Array, start: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = start; at + 8 <= bytes.length; ) {
    const length = view.getInt32(at + 4, true);
    if (view.getUint32(at, true) !== 0xffff_ffff || length <= 0) break;
    const message = Message.decode(bytes.subarray(at + 8, at + 8 + length));
    if (message.isRecordBatch()) return at + 8 + length;
    at += 8 + length + message.bodyLength;
  }
  throw new Error("The IPC bytes have no RecordBatch message.");
}

/**
 * This function gives the bytes of the column `x` from a big-endian producer. The writer of the package writes
 * `endianness = Big`, as on a big-endian host. Then the function writes each int32 of the body in big-endian byte
 * order. The metadata stays little endian, as the format says.
 */
export function bigEndianIpc(format: Format): Uint8Array {
  const write = SchemaTable.addEndianness;
  SchemaTable.addEndianness = (builder) => {
    write(builder, Endianness.Big);
  };
  let bytes: Uint8Array;
  try {
    bytes = littleEndianIpc(format);
  } finally {
    SchemaTable.addEndianness = write;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bodyStart = recordBatchBody(bytes, FORMATS.find((one) => one.format === format)?.start ?? 0);
  for (const [index, value] of VALUES.entries()) {
    const at = bodyStart + 4 * index;
    if (view.getInt32(at, true) !== value) throw new Error(`The ${format} has no int32 ${String(value)} at byte ${String(at)}.`);
    view.setInt32(at, value, false);
  }
  return bytes;
}

/**
 * This function gives the cases of one form: the bytes of the package as a control, then the bytes of a big-endian
 * producer. The reader reads the bytes from `via`.
 */
function formatCases(format: Format, via: IpcVia): ValueCase[] {
  const expected = [`x ${JSON.stringify(VALUES)}`];
  return [
    {
      dims: { path: format },
      detail: `${format} | little endian | tableFromIPC`,
      control: true,
      expected,
      run: () => {
        const bytes = littleEndianIpc(format);
        return outcomeOf((signal) => columnLine(bytes, "x", via, signal), 5_000);
      },
    },
    {
      dims: { flag: "endianness", path: format },
      detail: `${format} | Schema.endianness Big, big-endian body | tableFromIPC`,
      expected,
      // The bytes are made before the call. A fault of this step fails the probe, and it is not a refusal of the reader.
      run: () => {
        const bytes = bigEndianIpc(format);
        return outcomeOf((signal) => columnLine(bytes, "x", via, signal), 5_000);
      },
    },
  ];
}

/** This function gives the flag target of `apache-arrow`, which reads its bytes from `via`. */
export function endiannessTarget(via: IpcVia): ValueTarget {
  return { id: "apache-arrow/ipc-endianness", ...APACHE_ARROW, cases: FORMATS.flatMap((one) => formatCases(one.format, via)) };
}

/** The flag target of `apache-arrow`, which reads its bytes from memory. */
export const apacheArrowEndiannessTarget: ValueTarget = endiannessTarget("memory");
