/**
 * The text form of the values that go between a page and Node.js in the browser mode of a suite. The form is JSON, and
 * bytes and `undefined` keep their types: a script of a server and the records of a server hold both.
 */

/** The key of the marks of the text form. No script and no record of a server has this key. */
const MARK = "$wire";

/** This function gives the text form of a value. */
export function pack(value: unknown): string {
  // JSON.stringify calls toJSON of a value before its replacer. Thus the replacer reads the value from its holder.
  return JSON.stringify([value], function replace(this: unknown, key: string): unknown {
    const item = (this as Readonly<Record<string, unknown>>)[key];
    if (item === undefined) return { [MARK]: "undefined" };
    if (ArrayBuffer.isView(item)) return { [MARK]: "bytes", base64: new Uint8Array(item.buffer, item.byteOffset, item.byteLength).toBase64() };
    return item;
  });
}

/** This function gives the value of a text form. */
export function unpack(text: string): unknown {
  return (restore(JSON.parse(text)) as readonly unknown[])[0];
}

/** This function gives a value with its marks replaced by the values that they stand for. */
function restore(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(restore);
  const item = value as Readonly<Record<string, unknown>>;
  if (item[MARK] === "undefined") return undefined;
  if (item[MARK] === "bytes") return Uint8Array.fromBase64(String(item["base64"]));
  return Object.fromEntries(Object.entries(item).map(([key, part]) => [key, restore(part)]));
}
