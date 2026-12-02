/**
 * Each reply target of the rig. A reply probe gets this list, and it starts each case on the target of its id.
 */
import { connectWebReplyTargets } from "./connect-web.ts";
import { graphqlReplyTargets } from "./graphql-over-http.ts";
import { grpcJsTargets } from "./grpc-js.ts";
import { postgrestReplyTargets } from "./postgrest-js.ts";
import { protobufTsGrpcWebReplyTargets } from "./protobuf-ts-grpcweb.ts";
import { pusherReplyTargets } from "./pusher-js.ts";
import type { ReplyTarget } from "./target.ts";
import { viemReplyTargets } from "./viem.ts";

/**
 * Each reply target of the rig: `@connectrpc/connect-web`, `@protobuf-ts/grpcweb-transport`, `@grpc/grpc-js`, the GraphQL
 * clients, `viem`, `@supabase/postgrest-js` and `pusher-js`.
 */
export const replyTargets: readonly ReplyTarget[] = [
  ...connectWebReplyTargets,
  ...protobufTsGrpcWebReplyTargets,
  ...grpcJsTargets,
  ...graphqlReplyTargets,
  ...viemReplyTargets,
  ...postgrestReplyTargets,
  ...pusherReplyTargets,
];
