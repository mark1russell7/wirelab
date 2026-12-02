import { clients } from "./clients.ts";
import { serve } from "./serve.ts";

/**
 * The client program for the conformance runner: `node src/client-main.ts <client>`. It reads the requests of the runner
 * on standard input and writes the responses on standard output.
 */
async function main(name: string | undefined): Promise<void> {
  const client = name === undefined ? undefined : clients[name];
  if (client === undefined) {
    process.stderr.write(`Give the name of a client: ${Object.keys(clients).join(", ")}.\n`);
    process.exitCode = 2;
    return;
  }
  await serve(process.stdin, (bytes) => process.stdout.write(bytes), client);
}

if (import.meta.main) await main(process.argv[2]);
