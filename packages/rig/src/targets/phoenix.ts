/**
 * The type target of `@supabase/phoenix`, the Phoenix client of `@supabase/realtime-js`. The workspace does not install
 * it directly: the types of `@supabase/realtime-js` import it.
 */
import type { TypeTarget } from "./target.ts";

/** The package and the version of the target. The version is the version that `@supabase/realtime-js` 2.119.2 installs. */
export const PHOENIX = { package: "@supabase/phoenix", version: "0.4.5" } as const;

/** A module that uses the client of `@supabase/realtime-js`. Its types import the types of `@supabase/phoenix`. */
const CLIENT = `import type { RealtimeClient } from "@supabase/realtime-js";\nexport type Client = RealtimeClient;\n`;

/**
 * The type target of `@supabase/phoenix`. F0237 is the known instance. The declarations name the namespace `NodeJS`,
 * which only the type package `node` declares. Thus a client in a project with no type package does not compile.
 */
export const phoenixTypesTarget: TypeTarget = {
  id: "phoenix/types",
  ...PHOENIX,
  cases: [
    { fault: "needs a type package", control: true, detail: "a client of realtime-js with the type package node", types: ["node"], source: () => CLIENT },
    { fault: "needs a type package", detail: "a client of realtime-js with no type package, as in a browser project", source: () => CLIENT },
  ],
};
