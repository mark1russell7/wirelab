/**
 * The decode targets of `apache-arrow`: crafted Arrow IPC inputs for the probes of C020 and C021. The module changes a
 * field of the metadata with the encoders of the package. So it needs no byte positions inside the FlatBuffers tables.
 */
import { Dictionary, Int32, Table, Utf8, tableFromIPC, tableToIPC, vectorFromArray } from "apache-arrow";
import { FileBlock, Footer } from "apache-arrow/ipc/metadata/file";
import { BufferRegion, FieldNode, Message, RecordBatch } from "apache-arrow/ipc/metadata/message";
import { APACHE_ARROW } from "./apache-arrow.ts";
import type { CraftedInput, Decoders, DecodeSource, DecodeTarget } from "./target.ts";

/** The continuation marker before the metadata length of each message. */
const CONTINUATION = 0xffff_ffff;

/** The magic text at the start and at the end of an Arrow IPC file. */
export const MAGIC: Uint8Array = new TextEncoder().encode("ARROW1");

/** The most rows that the decoder `rows` lists. A crafted input of C020 declares at most a few rows. */
const MAX_LISTED_ROWS = 64;

/** One message of a stream: its decoded metadata, the bytes of the metadata, and its body. */
export interface IpcMessage {
  readonly message: Message;
  readonly body: Uint8Array;
}

/** This function gives the messages of an Arrow IPC stream, up to its end-of-stream marker. */
export function messagesOf(stream: Uint8Array): IpcMessage[] {
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const messages: IpcMessage[] = [];
  let at = 0;
  while (at + 8 <= stream.length) {
    if (view.getUint32(at, true) !== CONTINUATION) throw new Error(`The stream has no continuation marker at byte ${String(at)}.`);
    const length = view.getInt32(at + 4, true);
    if (length === 0) break;
    const message = Message.decode(stream.subarray(at + 8, at + 8 + length));
    const bodyStart = at + 8 + length;
    messages.push({ message, body: stream.subarray(bodyStart, bodyStart + message.bodyLength) });
    at = bodyStart + message.bodyLength;
  }
  return messages;
}

/** This function joins byte arrays. */
export function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** This function gives the frame of one message: the prefix, the metadata with padding to 8 bytes, and the body. */
export function frameOf(message: Message, body: Uint8Array): Uint8Array {
  const metadata = Message.encode(message);
  const padded = Math.ceil((8 + metadata.length) / 8) * 8 - 8;
  const head = new Uint8Array(8 + padded);
  const view = new DataView(head.buffer);
  view.setUint32(0, CONTINUATION, true);
  view.setInt32(4, padded, true);
  head.set(metadata, 8);
  return concat([head, body]);
}

/** This function gives a stream of the messages and an end-of-stream marker. */
export function streamOf(messages: readonly IpcMessage[]): Uint8Array {
  const end = new Uint8Array(8);
  new DataView(end.buffer).setUint32(0, CONTINUATION, true);
  return concat([...messages.map((one) => frameOf(one.message, one.body)), end]);
}

/** This function gives a copy of the record batch `batch` with the changes of `change`. */
function changedBatch(
  batch: RecordBatch,
  change: { readonly length?: number; readonly nodes?: readonly FieldNode[]; readonly buffers?: readonly BufferRegion[] },
): RecordBatch {
  return new RecordBatch(change.length ?? batch.length, [...(change.nodes ?? batch.nodes)], [...(change.buffers ?? batch.buffers)], batch.compression);
}

/** This function gives the stream `stream` with a change to each record batch message, and the bodies unchanged. */
function withBatches(stream: Uint8Array, change: (batch: RecordBatch, body: Uint8Array) => { batch: RecordBatch; body: Uint8Array }): Uint8Array {
  return streamOf(
    messagesOf(stream).map((one) => {
      if (!one.message.isRecordBatch()) return one;
      const changed = change(one.message.header(), one.body);
      return { message: Message.from(changed.batch, changed.body.length), body: changed.body };
    }),
  );
}

/** The parts of an Arrow IPC file: the bytes before the footer, and the decoded footer. */
export interface FileParts {
  readonly head: Uint8Array;
  readonly footer: Footer;
}

/** This function gives the parts of an Arrow IPC file. The file ends with the footer, its 4-byte length and the magic. */
export function fileParts(file: Uint8Array): FileParts {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const footerLength = view.getInt32(file.length - MAGIC.length - 4, true);
  const footerStart = file.length - MAGIC.length - 4 - footerLength;
  return { head: file.subarray(0, footerStart), footer: Footer.decode(file.subarray(footerStart, footerStart + footerLength)) };
}

/** This function gives a file of the bytes `head` and the blocks of the footer, with the schema of `footer`. */
export function fileOf(head: Uint8Array, footer: Footer, recordBatches: readonly FileBlock[], dictionaryBatches: readonly FileBlock[]): Uint8Array {
  const encoded = Footer.encode(new Footer(footer.schema, footer.version, [...recordBatches], [...dictionaryBatches]));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setInt32(0, encoded.length, true);
  return concat([head, encoded, length, MAGIC]);
}

/** This function gives a copy of the block `block` at the offset `offset`. */
const blockAt = (block: FileBlock, offset: number): FileBlock => new FileBlock(block.metaDataLength, block.bodyLength, offset);

/**
 * This function reads the table of `source` with `tableFromIPC`. Bytes in memory go to the sync reader. A response goes
 * to the async reader, which reads the body in the pieces of the socket.
 */
const tableOf = async (source: DecodeSource): Promise<Table> => (source instanceof Uint8Array ? tableFromIPC(source) : tableFromIPC(source));

/** The decoders of this module. The worker of `decode-run.ts` starts them. */
export const decoders: Decoders = {
  /** This decoder gives the count of rows and of batches. It reads no value, so its time does not grow with a declared count. */
  async table(source) {
    const table = await tableOf(source);
    return [`rows ${String(table.numRows)}`, `batches ${String(table.batches.length)}`];
  },
  /** This decoder gives the count of rows and the value of each row of each column as text. */
  async rows(source) {
    const table = await tableOf(source);
    if (table.numRows > MAX_LISTED_ROWS) return [`rows ${String(table.numRows)}, more than ${String(MAX_LISTED_ROWS)} to list`];
    const columns = table.schema.fields.map((field) => {
      const column = table.getChild(field.name);
      const values = Array.from({ length: table.numRows }, (_, row) => String(column?.get(row)));
      return `${field.name}: ${values.join(", ")}`;
    });
    return [`rows ${String(table.numRows)}`, ...columns];
  },
};

/**
 * The valid stream of C020: an `Int32` column and a `Utf8` column of 4 rows. The record batch has 5 buffers. In
 * order, they are the validity and the data of `x`, then the validity, the offsets and the data of `s`.
 */
function regionStream(): Uint8Array {
  return tableToIPC(new Table({ x: vectorFromArray([10, 20, 30, 40], new Int32()), s: vectorFromArray(["a", "bb", "ccc", "dddd"], new Utf8()) }), "stream");
}

/** The index of each buffer in the record batch of `regionStream`. */
const X_DATA = 1;
const S_OFFSETS = 3;
const S_DATA = 4;

/** This function gives a copy of `buffers` with the region of index `index` changed. */
function withRegion(buffers: readonly BufferRegion[], index: number, region: { readonly offset?: number; readonly length?: number }): BufferRegion[] {
  return buffers.map((one, at) => (at === index ? new BufferRegion(region.offset ?? one.offset, region.length ?? one.length) : one));
}

/** This function gives a copy of `body` with the value offset `index` of the column `s` set to `value`. */
function withValueOffset(batch: RecordBatch, body: Uint8Array, index: number, value: (offsets: Int32Array, dataLength: number) => number): Uint8Array {
  const copy = body.slice();
  const region = batch.buffers[S_OFFSETS];
  const data = batch.buffers[S_DATA];
  if (region === undefined || data === undefined) throw new Error("The record batch has no buffers of the column s.");
  const offsets = new Int32Array(copy.buffer, region.offset, region.length / 4);
  offsets[index] = value(offsets, data.length);
  return copy;
}

/** This function gives one crafted stream of C020: the valid stream with a change to its record batch. */
function regionCase(variant: string, change: (batch: RecordBatch, body: Uint8Array) => { batch: RecordBatch; body: Uint8Array }): CraftedInput[] {
  return [{ variant, bytes: withBatches(regionStream(), change) }];
}

/**
 * This function gives the crafted inputs of a cell of C020. Each one declares a region outside its container or below
 * its minimum, so a correct reader raises an error. The format has no head of a static parameter.
 */
function regionInputs(cell: Readonly<Record<string, string>>): CraftedInput[] {
  const key = `${cell["region"] ?? ""} | ${cell["badValue"] ?? ""}`;
  const buffers = (batch: RecordBatch, region: { readonly offset?: number; readonly length?: number }) =>
    changedBatch(batch, { buffers: withRegion(batch.buffers, X_DATA, region) });
  const nodes = (batch: RecordBatch, length: number, index?: number) =>
    batch.nodes.map((node, at) => (index === undefined || at === index ? new FieldNode(length, node.nullCount) : node));
  switch (key) {
    case "buffer of a column | end past the body":
      return regionCase("the data of x ends 8 bytes after the body", (batch, body) => ({ batch: buffers(batch, { offset: body.length - 8 }), body }));
    case "buffer of a column | start past the data":
      return regionCase("the data of x starts 8 bytes after the body", (batch, body) => ({ batch: buffers(batch, { offset: body.length + 8 }), body }));
    case "buffer of a column | size below the minimum":
      return regionCase("the data of x holds 2 of 4 values", (batch, body) => ({ batch: buffers(batch, { length: 8 }), body }));
    case "buffer of a column | size 0":
      return regionCase("the data of x has length 0", (batch, body) => ({ batch: buffers(batch, { length: 0 }), body }));
    case "nested field | end past the body":
      return regionCase("the last value offset of s ends 8 bytes after its data", (batch, body) => ({
        batch,
        body: withValueOffset(batch, body, 4, (_, dataLength) => dataLength + 8),
      }));
    case "nested field | start past the data":
      return regionCase("the value 3 of s starts 8 bytes after its data", (batch, body) => ({
        batch,
        body: withValueOffset(batch, withValueOffset(batch, body, 4, (_, dataLength) => dataLength + 16), 3, (_, dataLength) => dataLength + 8),
      }));
    case "nested field | size below the minimum":
      return regionCase("the value 2 of s has size -1", (batch, body) => ({
        batch,
        body: withValueOffset(batch, body, 3, (offsets) => (offsets[2] ?? 0) - 1),
      }));
    case "nested container size | end past the body":
      return regionCase("the batch and each column declare 6 rows, and the buffers hold 4", (batch, body) => ({
        batch: changedBatch(batch, { length: 6, nodes: nodes(batch, 6) }),
        body,
      }));
    case "nested container size | size below the minimum":
      return regionCase("the column x declares 2 rows in a batch of 4", (batch, body) => ({ batch: changedBatch(batch, { nodes: nodes(batch, 2, 0) }), body }));
    case "nested container size | size 0":
      return regionCase("the column x declares 0 rows in a batch of 4", (batch, body) => ({ batch: changedBatch(batch, { nodes: nodes(batch, 0, 0) }), body }));
    default:
      return [];
  }
}

/** The target of C020: `tableFromIPC` on a stream with a declared region outside its container. */
export const apacheArrowRegionTarget: DecodeTarget = {
  id: "apache-arrow/ipc-regions",
  ...APACHE_ARROW,
  module: import.meta.url,
  decoder: "rows",
  valid: () => withBatches(regionStream(), (batch, body) => ({ batch, body })),
  crafted: regionInputs,
};

/** The count of rows of the file of the size `1 MiB`: two `Int32` columns of 4 bytes for each row. */
const ROWS_OF_1_MIB = 131_072;

/** This function gives a table with a dictionary column `d` and an `Int32` column `x` of the size of the cell. */
function loopTable(size: string): Table {
  const rows = size === "1 MiB" ? ROWS_OF_1_MIB : 3;
  const words = ["a", "b", "c"];
  return new Table({
    d: vectorFromArray(
      Array.from({ length: rows }, (_, row) => words[row % words.length]),
      new Dictionary(new Utf8(), new Int32(), 0),
    ),
    x: vectorFromArray(
      Array.from({ length: rows }, (_, row) => row),
      new Int32(),
    ),
  });
}

/** This function gives the only block of a list of blocks, or an error. */
function onlyBlock(blocks: Iterable<FileBlock>, kind: string): FileBlock {
  const all = [...blocks];
  const [block] = all;
  if (all.length !== 1 || block === undefined) throw new Error(`The file has ${String(all.length)} ${kind} blocks, not 1.`);
  return block;
}

/** The offset of the schema message of a file: after the 6 bytes of the magic and 2 bytes of padding. */
const SCHEMA_OFFSET = 8;

/**
 * This function gives the crafted inputs of a cell of C021. A pointer case changes a block of the footer of a file. A
 * count case changes the count of rows of each record batch of a stream.
 */
function loopInputs(cell: Readonly<Record<string, string>>): CraftedInput[] {
  const table = loopTable(cell["size"] ?? "small file");
  switch (cell["input"]) {
    case "pointer to a block of another type": {
      const { head, footer } = fileParts(tableToIPC(table, "file"));
      const batch = onlyBlock(footer.recordBatches(), "record batch");
      const dictionary = onlyBlock(footer.dictionaryBatches(), "dictionary");
      return [
        { variant: "the record batch block points at the dictionary batch", bytes: fileOf(head, footer, [blockAt(batch, dictionary.offset)], [dictionary]) },
        { variant: "the record batch block points at the schema", bytes: fileOf(head, footer, [blockAt(batch, SCHEMA_OFFSET)], [dictionary]) },
        { variant: "the dictionary block points at the record batch", bytes: fileOf(head, footer, [batch], [blockAt(dictionary, batch.offset)]) },
      ];
    }
    case "large count field":
      return countInputs(table, 2 ** 31 - 1);
    case "count field below 0":
      return countInputs(table, -1);
    default:
      return [];
  }
}

/** This function gives the two count cases of a value: the count of rows of the batch, and of each column. */
function countInputs(table: Table, count: number): CraftedInput[] {
  const stream = tableToIPC(table, "stream");
  return [
    { variant: `the batch declares ${String(count)} rows`, bytes: withBatches(stream, (batch, body) => ({ batch: changedBatch(batch, { length: count }), body })) },
    {
      variant: `each column declares ${String(count)} rows`,
      bytes: withBatches(stream, (batch, body) => ({ batch: changedBatch(batch, { nodes: batch.nodes.map((node) => new FieldNode(count, node.nullCount)) }), body })),
    },
  ];
}

/** This function gives the valid input of a cell of C021: the file or the stream with no change, from the same encoders. */
function loopValid(cell: Readonly<Record<string, string>>): Uint8Array {
  const table = loopTable(cell["size"] ?? "small file");
  if (cell["input"] === "pointer to a block of another type") {
    const { head, footer } = fileParts(tableToIPC(table, "file"));
    return fileOf(head, footer, [...footer.recordBatches()], [...footer.dictionaryBatches()]);
  }
  return withBatches(tableToIPC(table, "stream"), (batch, body) => ({ batch, body }));
}

/** The target of C021: `tableFromIPC` on a file or a stream with a crafted pointer or count. */
export const apacheArrowLoopTarget: DecodeTarget = {
  id: "apache-arrow/ipc-loop",
  ...APACHE_ARROW,
  module: import.meta.url,
  decoder: "table",
  valid: loopValid,
  crafted: loopInputs,
};
