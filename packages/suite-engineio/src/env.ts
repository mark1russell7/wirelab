/**
 * This function gives the value of an environment variable of the test run. In Node.js, the value comes from `process`.
 * A page has no `process`, and there Vitest gives the variables of its setting `test.env` in `import.meta.env`.
 */
export function environmentOf(name: string): string | undefined {
  if (!("document" in globalThis)) return process.env[name];
  const { env } = import.meta as { readonly env?: Readonly<Record<string, string | undefined>> };
  return env?.[name];
}
