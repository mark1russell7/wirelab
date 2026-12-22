/** The part of `import.meta` that Vite gives to a module of a page. */
interface PageMeta {
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * This function reads the records of a scripted server again. The server of a page has the method `refresh`, because the
 * page has only a copy of the records. In Node.js, the records are the records of the server, so nothing occurs.
 */
export async function refreshed(server: object): Promise<void> {
  await (server as { readonly refresh?: () => Promise<void> }).refresh?.();
}

/**
 * This function gives the value of an environment variable of the test run. In Node.js, the value comes from `process`.
 * A page has no `process`, and there Vitest gives the variables of its setting `test.env` in `import.meta.env`.
 *
 * Vite fills `import.meta.env` only in a module that has this text. Thus the code reads it in one expression.
 */
export function environmentOf(name: string): string | undefined {
  if (!("document" in globalThis)) return process.env[name];
  return (import.meta as PageMeta).env?.[name];
}
