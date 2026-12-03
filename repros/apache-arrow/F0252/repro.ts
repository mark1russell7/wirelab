// F0252: apache-arrow 21.2.0. An Arrow IPC stream has one Schema message, at its start. The stream reader accepts a
// second Schema message: RecordBatchStreamReaderImpl.next() calls reset() with the new schema, and it drops the
// dictionaries. The next RecordBatch reads with the new schema, and the values of the column change with no error.
import * as A from "apache-arrow";

const type = new A.Dictionary(new A.Utf8(), new A.Int32(), 0);
const stream = A.tableToIPC(new A.Table({ d: A.vectorFromArray(["a", "b", "a"], type) }), "stream");
// A second schema: the column d is Int32, with no dictionary.
const otherStream = A.tableToIPC(A.tableFromArrays({ d: Int32Array.of(0) }), "stream");

// This function gives the bytes and the header type of each message, from the prefix and the bodyLength.
function messages(bytes: Uint8Array): { bytes: Uint8Array; header: A.MessageHeader }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = [];
  let position = 0;
  while (position + 8 <= bytes.length) {
    const metadataLength = view.getInt32(position + 4, true);
    if (metadataLength === 0) break;
    const message = A.Message.decode(bytes.subarray(position + 8, position + 8 + metadataLength));
    const end = position + 8 + metadataLength + message.bodyLength;
    found.push({ bytes: bytes.subarray(position, end), header: message.headerType });
    position = end;
  }
  return found;
}

const list = messages(stream);
console.log(`messages: ${list.map((m) => A.MessageHeader[m.header]).join(", ")}`);
const [schema, dictionary, batch] = list;
const otherSchema = messages(otherStream).find((m) => m.header === A.MessageHeader.Schema);
if (!schema || !dictionary || !batch || !otherSchema) throw new Error("the streams do not have the expected messages");

// The same stream with the second Schema message after the DictionaryBatch, and the end-of-stream marker.
const end = Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0);
const twoSchemas = new Uint8Array([...schema.bytes, ...dictionary.bytes, ...otherSchema.bytes, ...batch.bytes, ...end]);

const read = (bytes: Uint8Array): string => {
  try {
    const table = A.tableFromIPC(bytes);
    return `${table.numRows} rows, d = ${JSON.stringify(Array.from(table.getChild("d") ?? []))}`;
  } catch (error) {
    return `throws: ${(error as Error).message}`;
  }
};

console.log(`full stream: ${read(stream)}`);
const result = read(twoSchemas);
console.log(`stream with a second Schema message: ${result}`);

if (!result.startsWith("throws")) {
  console.log("BUG PRESENT: the stream reader accepts a second Schema message, and the values of the column change.");
  process.exit(1);
}
console.log("OK: the stream reader refuses a second Schema message.");
