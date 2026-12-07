/**
 * The start of a `sockjs-client` session on the route of `src/peer-route.ts`. The targets of C004, C014 and C015 use it.
 * At the rung `container`, each request and each WebSocket of the client goes through the fault proxy.
 */
import { sockServerOptions, startClient, type ClientOptions, type Session, type SessionScript } from "@wirelab/suite-sockjs";
import { startPeer } from "../peer-route.ts";

/** This function starts the scripted SockJS server of `script` on the route, and a client with `client` on it. */
export async function startRoutedSession(script: SessionScript, client: ClientOptions): Promise<Session> {
  return startClient(await startPeer(sockServerOptions(script)), client);
}
