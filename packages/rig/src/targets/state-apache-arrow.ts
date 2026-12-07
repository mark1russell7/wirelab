/**
 * The state target of `apache-arrow` for C023: Arrow IPC messages that need earlier state. A RecordBatch needs the
 * Schema and the DictionaryBatch of each dictionary field before it. A file has one non-delta DictionaryBatch for each
 * dictionary id. A stream can replace a dictionary with a second non-delta DictionaryBatch. Each case changes the order
 * or the count of the messages of a valid stream or file with the encoders of the package.
 */
import { Dictionary, Int32, Table, Utf8, makeData, makeVector, tableFromArrays, tableToIPC, vectorFromArray } from "apache-arrow";
import { FileBlock } from "apache-arrow/ipc/metadata/file";
import { DictionaryBatch, Message } from "apache-arrow/ipc/metadata/message";
import { outcomeOf } from "../outcome.ts";
import { APACHE_ARROW } from "./apache-arrow.ts";
import { MAGIC, concat, fileOf, fileParts, frameOf, messagesOf, streamOf, type IpcMessage } from "./apache-arrow-ipc.ts";
import { columnLine, type IpcVia } from "./ipc-read.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The type of the column `d`: UTF-8 values with `Int32` indices, and the dictionary id 0. */
const TYPE = new Dictionary(new Utf8(), new Int32(), 0);

/** The values of the column `d` of the stream. */
const STREAM_VALUES = ["a", "b", "a"] as const;

/** This function gives a valid stream of one Schema, one DictionaryBatch and one RecordBatch, as the writer gives it. */
const validStream = (values: readonly string[]): Uint8Array => tableToIPC(new Table({ d: vectorFromArray([...values], TYPE) }), "stream");

/** The kinds of message that a case moves: the Schema, a DictionaryBatch and a RecordBatch. */
type Kind = "schema" | "dictionary" | "batch";

/** This function gives the kind of the message `one`. */
function kindOf(one: IpcMessage): Kind {
  if (one.message.isSchema()) return "schema";
  if (one.message.isDictionaryBatch()) return "dictionary";
  if (one.message.isRecordBatch()) return "batch";
  throw new Error(`The stream of the rig has a message of the header type ${String(one.message.headerType)}.`);
}

/** This function gives the one message of the kind `kind` in `messages`. */
function only(messages: readonly IpcMessage[], kind: Kind): IpcMessage {
  const found = messages.filter((one) => kindOf(one) === kind);
  if (found.length !== 1) throw new Error(`The stream of the rig has ${String(found.length)} messages of the kind ${kind}.`);
  return found[0] as IpcMessage;
}

/** The messages of the valid stream, by kind. */
function streamMessages(values: readonly string[]): Record<Kind, IpcMessage> {
  const messages = messagesOf(validStream(values));
  return { schema: only(messages, "schema"), dictionary: only(messages, "dictionary"), batch: only(messages, "batch") };
}

/**
 * This function gives the streams of the cases. A stream can have a second non-delta DictionaryBatch of the id 0. The
 * second dictionary `["x", "y"]` replaces the first, so the column reads as `["x", "y", "x"]`. A stream has one
 * Schema. The second Schema of the case `schema sent twice` has an `Int32` column `d`, so a reader that takes it reads the
 * indices `[0, 1, 0]`.
 */
function streams(): Record<string, Uint8Array> {
  const { schema, dictionary, batch } = streamMessages(STREAM_VALUES);
  const replacement = streamMessages(["x", "y", "x"]).dictionary;
  const int32Schema = only(messagesOf(tableToIPC(tableFromArrays({ d: Int32Array.of(0) }), "stream")), "schema");
  return {
    valid: streamOf([schema, dictionary, batch]),
    "dictionary never sent": streamOf([schema, batch]),
    "dictionary sent after use": streamOf([schema, batch, dictionary]),
    "dictionary sent twice": streamOf([schema, dictionary, replacement, batch]),
    "schema never sent": streamOf([dictionary, batch]),
    "schema sent after use": streamOf([dictionary, batch, schema]),
    "schema sent twice": streamOf([schema, dictionary, int32Schema, batch]),
  };
}

/** The values of the column `d` of the file: the dictionary `["a", "b"]`, then a delta `["c"]`. */
const FILE_VALUES = ["a", "b", "c"] as const;

/** This function gives a valid file with a non-delta DictionaryBatch `["a", "b"]` and a delta DictionaryBatch `["c"]`. */
function validFile(): Uint8Array {
  const dictionary = vectorFromArray(["a", "b"], new Utf8()).concat(vectorFromArray(["c"], new Utf8()));
  const data = makeData({ type: TYPE, length: 3, nullCount: 0, data: Int32Array.of(0, 1, 2), dictionary });
  return tableToIPC(new Table({ d: makeVector(data) }), "file");
}

/** The bytes before the first message of a file: the magic text and 2 bytes of padding. */
const FILE_START = 8;

/**
 * This function gives a file of the messages `messages`, with the schema of the footer of `file`. The footer has one
 * block for each DictionaryBatch and each RecordBatch, at the offset of its frame.
 */
function fileOfMessages(file: Uint8Array, messages: readonly IpcMessage[]): Uint8Array {
  const start = new Uint8Array(FILE_START);
  start.set(MAGIC);
  const frames = messages.map((one) => ({ kind: kindOf(one), bytes: frameOf(one.message, one.body), bodyLength: one.body.length }));
  const blocks: Record<Kind, FileBlock[]> = { schema: [], dictionary: [], batch: [] };
  let at = FILE_START;
  for (const frame of frames) {
    blocks[frame.kind].push(new FileBlock(frame.bytes.length - frame.bodyLength, frame.bodyLength, at));
    at += frame.bytes.length;
  }
  return fileOf(concat([start, ...frames.map((one) => one.bytes)]), fileParts(file).footer, blocks.batch, blocks.dictionary);
}

/** This function gives a copy of a DictionaryBatch message with the flag `isDelta` set to `isDelta`. */
function withDelta(one: IpcMessage, isDelta: boolean): IpcMessage {
  const header = one.message.header() as DictionaryBatch;
  return { message: Message.from(new DictionaryBatch(header.data, header.id, isDelta), one.body.length), body: one.body };
}

/**
 * This function gives the files of the cases. Each file has the messages of the valid file in a new frame, and a footer
 * with the blocks of these frames. The file writer of the package writes the schema only in the footer, so the file has no
 * Schema message. The case `dictionary sent twice` has `isDelta` false in the second DictionaryBatch.
 */
function files(): Record<string, Uint8Array> {
  const file = validFile();
  const messages = messagesOf(fileParts(file).head.subarray(FILE_START));
  const batch = only(messages, "batch");
  if (messages.some((one) => kindOf(one) === "schema")) throw new Error("The file of the rig has a Schema message.");
  const dictionaries = messages.filter((one) => kindOf(one) === "dictionary");
  const [first, delta] = dictionaries;
  if (dictionaries.length !== 2 || first === undefined || delta === undefined) throw new Error("The file of the rig has no two DictionaryBatches.");
  return {
    valid: fileOfMessages(file, [first, delta, batch]),
    "dictionary never sent": fileOfMessages(file, [batch]),
    "dictionary sent twice": fileOfMessages(file, [first, withDelta(delta, false), batch]),
  };
}

/** This function gives the bytes of the case `name` of `all`. A name with no bytes is a fault of the rig. */
function pick(all: () => Record<string, Uint8Array>, name: string): () => Uint8Array {
  return () => {
    const bytes = all()[name];
    if (bytes === undefined) throw new Error(`The rig has no bytes for the case ${name}.`);
    return bytes;
  };
}

/** This function gives the text of the values `values` of the column `d`. */
const valuesText = (values: readonly string[]): string[] => [`d ${JSON.stringify(values)}`];

/**
 * This function gives one case. The bytes come from `bytesOf` before the call, so a fault of the rig is not a refusal.
 * The reader reads the bytes from `via`.
 */
function caseOf(via: IpcVia, path: string, name: string, expected: readonly string[], bytesOf: () => Uint8Array, control = false): ValueCase {
  const [state = "", ...words] = name.split(" ");
  return {
    dims: control ? { state: "dictionary" } : { fault: words.join(" "), state },
    detail: `${path} | ${name} | tableFromIPC`,
    ...(control ? { control: true } : {}),
    expected,
    run: () => {
      const bytes = bytesOf();
      return outcomeOf((signal) => columnLine(bytes, "d", via, signal), 5_000);
    },
  };
}

/** This function gives the cases of the stream. The replacement of a dictionary in a stream is valid. */
function streamCases(via: IpcVia): ValueCase[] {
  const of = (name: string) => pick(streams, name);
  return [
    caseOf(via, "stream", "dictionary, schema and batch in order", valuesText(STREAM_VALUES), of("valid"), true),
    caseOf(via, "stream", "dictionary never sent", [], of("dictionary never sent")),
    caseOf(via, "stream", "dictionary sent after use", [], of("dictionary sent after use")),
    caseOf(via, "stream", "dictionary sent twice", valuesText(["x", "y", "x"]), of("dictionary sent twice")),
    caseOf(via, "stream", "schema never sent", [], of("schema never sent")),
    caseOf(via, "stream", "schema sent after use", [], of("schema sent after use")),
    caseOf(via, "stream", "schema sent twice", [], of("schema sent twice")),
  ];
}

/** This function gives the cases of the file. A file has one non-delta DictionaryBatch for each id. */
function fileCases(via: IpcVia): ValueCase[] {
  const of = (name: string) => pick(files, name);
  return [
    caseOf(via, "file", "dictionary and its delta in order", valuesText(FILE_VALUES), of("valid"), true),
    caseOf(via, "file", "dictionary never sent", [], of("dictionary never sent")),
    caseOf(via, "file", "dictionary sent twice", [], of("dictionary sent twice")),
  ];
}

/** This function gives the state target of `apache-arrow`, which reads its bytes from `via`. */
export function stateTarget(via: IpcVia): ValueTarget {
  return { id: "apache-arrow/ipc-state", ...APACHE_ARROW, cases: [...streamCases(via), ...fileCases(via)] };
}

/** The state target of `apache-arrow`, which reads its bytes from memory. */
export const apacheArrowStateTarget: ValueTarget = stateTarget("memory");
