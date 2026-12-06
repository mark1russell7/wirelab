/**
 * The record of the table reads of the catalog. A run of the rig sets the environment variable `WIRELAB_CATALOG_READS` to a
 * folder. Then each read of a table of `catalog` adds one line to a file of that folder. The line has the table and the
 * source files on the stack. The check of the rig compares these reads with the tables of its static scan for each arm.
 *
 * The package operates also outside Node, so this module imports no module of Node. It gets the modules of Node from
 * `process.getBuiltinModule` only when the environment names a folder.
 */

/** The environment variable that names the folder of the record. */
export const READS_FOLDER = "WIRELAB_CATALOG_READS";

/** One read of a table: the name of the table and the source files on the stack, the innermost file first. */
export interface CatalogRead {
  readonly table: string;
  readonly files: readonly string[];
}

/** The parts of the Node `process` that the record uses. */
interface NodeProcess {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly pid: number;
  readonly getBuiltinModule?: (id: string) => unknown;
}

/** The parts of `node:fs` that the record uses. */
interface RecordFs {
  appendFileSync(path: string, data: string): void;
  mkdirSync(path: string, options: { readonly recursive: true }): unknown;
}

/**
 * This function gives the source files of a stack text, the innermost file first. It ignores the first `skip` lines. It
 * keeps each file once, and it leaves out the files of `node_modules` and the modules of Node.
 */
export function stackFiles(stack: string, skip = 1): string[] {
  const files: string[] = [];
  for (const line of stack.split("\n").slice(skip)) {
    if (line.includes("node:")) continue;
    const file = frameFile(line);
    if (file === undefined || file.includes("/node_modules/")) continue;
    if (!files.includes(file)) files.push(file);
  }
  return files;
}

/** The end of the name of a source file. The expression has no repeated group, so its time is linear. */
const SOURCE = /\.[cm]?[jt]sx?$/;

/** This function gives the line number and the column off the end of `text`: `a.ts:3:9` gives `a.ts`. */
function withoutPosition(text: string): string | undefined {
  let rest = text;
  for (let part = 0; part < 2; part++) {
    const colon = rest.lastIndexOf(":");
    const digits = rest.slice(colon + 1);
    if (colon < 0 || digits === "" || [...digits].some((char) => char < "0" || char > "9")) return part === 0 ? undefined : rest;
    rest = rest.slice(0, colon);
  }
  return rest;
}

/**
 * This function gives the source file of one frame of a V8 stack, or undefined. The frame is `at name (place)` or
 * `at place`, and the place is a path or a `file:` URL, then a line number and a column. This function uses no
 * regular expression with a repeated group, because the text of a stack can be long.
 */
function frameFile(line: string): string | undefined {
  let place = line.trim();
  if (!place.startsWith("at ")) return undefined;
  place = place.slice("at ".length);
  if (place.endsWith(")")) place = place.slice(place.lastIndexOf("(") + 1, -1);
  let path = withoutPosition(place);
  if (path === undefined) return undefined;
  if (path.startsWith("file://")) {
    path = path.slice("file://".length);
    // A URL of a Windows file is file:///D:/a, so its path starts with a slash before the drive.
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
  }
  path = path.replaceAll("\\", "/");
  return SOURCE.test(path) && !/\s/.test(path) ? path : undefined;
}

/** The limit of the frames of a stack, in V8. Other engines do not have it. */
const engine = Error as { stackTraceLimit?: number | undefined };

/**
 * This function gives a view of `tables` that calls `record` once for each new read. A read is new when the view did not
 * read the table on the same stack before. Only an own key of `tables` is a table. The view gives the values of `tables`.
 */
export function recordReads<T extends object>(tables: T, record: (read: CatalogRead) => void): T {
  const seen = new Set<string>();
  return new Proxy(tables, {
    get(target, key, receiver) {
      if (typeof key === "string" && Object.hasOwn(target, key)) {
        const limit = engine.stackTraceLimit;
        engine.stackTraceLimit = 64;
        const stack = new Error("read").stack ?? "";
        engine.stackTraceLimit = limit;
        // The first line is the message, and the second line is this function.
        const files = stackFiles(stack, 2);
        const id = `${key}\n${files.join("\n")}`;
        if (!seen.has(id)) {
          seen.add(id);
          record({ table: key, files });
        }
      }
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
}

/**
 * This function gives a record that adds each read as one JSON line to a file of `folder`. Each process and each thread
 * has its file. The argument `fs` is `node:fs`.
 */
export function fileRecord(folder: string, fs: RecordFs, pid: number, threadId: number): (read: CatalogRead) => void {
  fs.mkdirSync(folder, { recursive: true });
  const file = `${folder}/reads-${String(pid)}-${String(threadId)}.jsonl`;
  return (read) => {
    fs.appendFileSync(file, `${JSON.stringify(read)}\n`);
  };
}

/** This function gives `tables`, or a recorded view of `tables` when the environment of Node names a folder of the record. */
export function withReadRecord<T extends object>(tables: T): T {
  const node = (globalThis as { process?: NodeProcess }).process;
  const folder = node?.env[READS_FOLDER];
  if (node?.getBuiltinModule === undefined || folder === undefined || folder === "") return tables;
  const fs = node.getBuiltinModule("node:fs") as RecordFs;
  const { threadId } = node.getBuiltinModule("node:worker_threads") as { threadId: number };
  return recordReads(tables, fileRecord(folder, fs, node.pid, threadId));
}
