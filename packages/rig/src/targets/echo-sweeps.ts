/**
 * The sweeps on the adapters of `adapters.ts`: one case of a class for each client. The classes are C024 (the round trip
 * of a value), C028 (a structured value), C031 (the order of the replies), C035 (a lone surrogate), C037 (an escape) and
 * C039 (a permitted form). A sweep has no code of a client.
 */
import type { EchoAdapter, EchoSession, WireOptions } from "./adapter.ts";
import { echoAdapters } from "./adapters.ts";
import { jsonText, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";

/** This function opens a session of `adapter`, gives it to `use`, and stops it. */
export async function withSession<T>(adapter: EchoAdapter, use: (session: EchoSession) => Promise<T>, wire: WireOptions = {}): Promise<T> {
  const session = await adapter.open(wire);
  try {
    return await use(session);
  } finally {
    await session.stop();
  }
}

/** This function gives the text of the value that comes back for `value`. */
export const echoText = (adapter: EchoAdapter, value: unknown, wire: WireOptions = {}): Promise<readonly string[]> => withSession(adapter, async (session) => [jsonText(await session.echo(value))], wire);

/** The control of each echo target: a plain text comes back. */
const plainControl = (adapter: EchoAdapter): SweepCase => ({ detail: "control: the text a", control: true, expected: [jsonText("a")], call: () => echoText(adapter, "a") });

/** This function gives the target `topic` of `adapter`. A client with two adapters has the transport in the topic. */
export const echoTarget = (adapter: EchoAdapter, topic: string, cases: readonly SweepCase[]): ValueTarget => sweepTarget(adapter.package, `${topic}-${adapter.via}`, [plainControl(adapter), ...cases]);

/** The texts of C024, by the name of the case. Each one has characters that a format uses for itself. */
const TEXTS: readonly (readonly [string, string, Readonly<Record<string, string>>])[] = [
  ["a text with the delimiters of a URL", "a#b,c&d=e+f%20g?h/i", { value: "query text with # or ," }],
  ["a text that looks like JSON", '{"a":[1]}', { value: "key that looks like JSON" }],
  ["a text with two scripts and an emoji", "é漢😀", {}],
  ["a text with a line feed, a tab and a quote", 'a\n\tb"c\\d', {}],
  ["a text with white space at its ends", " a ", {}],
];

/** This function gives the cases of C024 for `adapter`. */
const textCases = (adapter: EchoAdapter): SweepCase[] =>
  TEXTS.map(([detail, text, dims]): SweepCase => ({ dims, detail, expected: [jsonText(text)], call: () => echoText(adapter, text) }));

/** The targets of C024: each text comes back with no change. */
export const echoedValueTargets: readonly ValueTarget[] = echoAdapters.map((adapter) => echoTarget(adapter, "round-trip", textCases(adapter)));

/** The structured values of C028. */
const STRUCTURED = { object: { a: { b: [1, "x"] } }, array: ["a", ["b", { c: 1 }]] } as const;

/** This function tells what a client that carries texts does with the structured value `value`. */
async function refusal(adapter: EchoAdapter, value: unknown): Promise<string> {
  return withSession(adapter, async (session) => {
    let back: unknown;
    try {
      back = await session.echo(value);
    } catch {
      return "refused or encoded";
    }
    return back === JSON.stringify(value) || jsonText(back) === JSON.stringify(value) ? "refused or encoded" : `sent as ${String(back)}`;
  });
}

/** The clients of texts whose types take more than a text, or whose code refuses it. The conversion of the WebSocket API gives each value as its string. */
const REFUSES = ["engine.io-client", "mqtt"];

/** The targets of C028: a structured value comes back as it was, and a client of texts refuses it. */
export const structuredTargets: readonly ValueTarget[] = echoAdapters.filter((adapter) => adapter.carries === "json" || REFUSES.includes(adapter.package)).map((adapter) =>
  echoTarget(
    adapter,
    "structured-values",
    Object.entries(STRUCTURED).map(
      ([name, value]): SweepCase => ({
        dims: { value: name, slot: "invoke argument" },
        detail: `the ${name} ${JSON.stringify(value)}`,
        expected: [adapter.carries === "json" ? jsonText(value) : "refused or encoded"],
        call: async () => (adapter.carries === "json" ? echoText(adapter, value) : [await refusal(adapter, value)]),
      }),
    ),
  ),
);

/** This function starts `count` calls at one time on a peer that answers the last one first, and gives the value of each call. */
const shuffled = (adapter: EchoAdapter, count: number): Promise<readonly string[]> =>
  withSession(adapter, async (session) => (await Promise.all(Array.from({ length: count }, (_, index) => session.echo(`call ${String(index)}`)))).map(jsonText), { hold: count });

/** The targets of C031: each call gets its own reply when the peer changes the order of the replies. */
export const shuffledReplyTargets: readonly ValueTarget[] = echoAdapters
  .filter((adapter) => adapter.matched)
  .map((adapter) =>
    echoTarget(
      adapter,
      "shuffled-replies",
      [2, 3, 10].map(
        (count): SweepCase => ({
          dims: { batch: String(count) },
          detail: `${String(count)} calls, and the peer answers the last one first`,
          expected: Array.from({ length: count }, (_, index) => jsonText(`call ${String(index)}`)),
          call: () => shuffled(adapter, count),
        }),
      ),
    ),
  );

/** The texts of C035, with a lone surrogate. */
const SURROGATES = { "lone high surrogate": "a\uD83D", "lone low surrogate": "\uDE00b", "reversed pair": "\uDE00\uD83D" } as const;

/** The lengths of the plain text before the surrogate. An encoder can have a fast path for a short text and one for a long text. */
const LENGTHS = [1, 200] as const;

/** This function tells if `bytes` is valid UTF-8. */
function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** This function sends `text`, and tells what the wire and the app get. A client can also refuse the text. */
async function surrogateText(adapter: EchoAdapter, text: string): Promise<readonly string[]> {
  return withSession(adapter, async (session) => {
    let back: unknown;
    try {
      back = await session.echo(text);
    } catch {
      return ["the text of TextEncoder, or a refusal"];
    }
    if (adapter.json && !session.sent.every(isUtf8)) return ["bytes that are not UTF-8"];
    return [back === text || back === text.toWellFormed() ? "the text of TextEncoder, or a refusal" : `the text ${jsonText(back)}`];
  });
}

/** The targets of C035: a text with a lone surrogate comes back as `TextEncoder` writes it, or the client refuses it. */
export const surrogateTargets: readonly ValueTarget[] = echoAdapters.map((adapter) =>
  echoTarget(
    adapter,
    "lone-surrogates",
    Object.entries(SURROGATES).flatMap(([input, text]) =>
      LENGTHS.map(
        (length): SweepCase => ({
          dims: { input, length: String(length) },
          detail: `${input} | after ${String(length)} characters`,
          expected: ["the text of TextEncoder, or a refusal"],
          call: () => surrogateText(adapter, `${"x".repeat(length)}${text}`),
        }),
      ),
    ),
  ),
);

/** This function writes each character of `text` that is not ASCII as its JSON escape. */
const escaped = (text: string): string => text.replace(/[^\0-\x7f]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** The clients whose replies are JSON text. */
const jsonAdapters = echoAdapters.filter((adapter) => adapter.json);

/** The targets of C037: a JSON escape gives the character of the escape. */
export const jsonEscapeTargets: readonly ValueTarget[] = jsonAdapters.map((adapter) =>
  echoTarget(adapter, "json-escapes", [
    { dims: { escape: "\\uXXXX", place: "text value" }, detail: "a surrogate pair as two escapes", expected: [jsonText("a😀b")], call: () => echoText(adapter, "a😀b", { rewrite: escaped }) },
    { dims: { escape: "\\uXXXX", place: "text value" }, detail: "a letter of two bytes as an escape", expected: [jsonText("é")], call: () => echoText(adapter, "é", { rewrite: escaped }) },
  ]),
);

/** This function writes JSON text in a permitted form: white space between the tokens, and an escape of each slash of a text. */
const spaced = (text: string): string => text.replace(/"(?:[^"\\]|\\.)*"|[[\]{},:]/g, (token) => (token.startsWith('"') ? token.replaceAll("/", "\\/") : ` ${token}\n `));

/** The targets of C039: a JSON text with white space and with an escape of a slash gives the same value. */
export const jsonFormTargets: readonly ValueTarget[] = jsonAdapters.map((adapter) =>
  echoTarget(adapter, "json-forms", [
    { detail: "white space between the tokens, and an escape of each slash", expected: [jsonText("a/b")], call: () => echoText(adapter, "a/b", { rewrite: spaced }) },
    ...(adapter.carries === "json"
      ? [{ dims: { field: "number literal" }, detail: "the number 100 as 1E+2", expected: ["100"], call: () => echoText(adapter, 100, { rewrite: (text) => text.replace(/100(?=[\]},])/, "1E+2") }) }]
      : []),
  ]),
);
