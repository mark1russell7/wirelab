# grpcweb-transport: a trailer frame with `Grpc-Status` in upper case reads as OK

**Version:** @protobuf-ts/grpcweb-transport 2.11.1. The same code is on `main`.

`parseTrailer()` keeps the letter case of each name in the trailer frame, and `parseStatus()` reads only `grpc-status`. When a server writes `Grpc-Status: 5`, the transport does not see the status. A server stream then ends with the status `OK`, so the app does not get the error. A unary call with no message gives `DATA_LOSS` in place of the status.

Code: [grpc-web-format.ts L352-L371](https://github.com/timostamm/protobuf-ts/blob/3f14440c5e52dd8223ac1919ad7f44e31432c667/packages/grpcweb-transport/src/grpc-web-format.ts#L352-L371)

## What the specification says

The server in this case is wrong. [PROTOCOL-WEB.md](https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-WEB.md) says that "trailers encoded in the last length-prefixed message must always use lower-case names". So this is a request for a more tolerant client, not a report of a broken rule.

There are two reasons to accept such a trailer:

- The failure is silent. A stream with an error looks like a stream that succeeded.
- The same document encodes the trailers as an HTTP/1 header block, and the names of HTTP fields are case-insensitive (RFC 9110, section 5.1). The Connect conformance suite has this case (`trailers-in-body/mixed-case`) and expects a client to read the status. `@connectrpc/connect-web` does.

The names of the response headers have no such problem, because `fetch` gives them in lower case.

## Output of the repro

The script is `repro.ts` in this folder. It needs no server, because it replaces `fetch`.

```text
server stream, one message, trailer 'grpc-status: 5'   got NOT_FOUND  expected NOT_FOUND
server stream, one message, trailer 'Grpc-Status: 5'   got OK         expected NOT_FOUND
unary, no message, trailer 'grpc-status: 5'            got NOT_FOUND  expected NOT_FOUND
unary, no message, trailer 'Grpc-Status: 5'            got DATA_LOSS  expected NOT_FOUND
BUG PRESENT: the client does not read a trailer name with upper-case letters.
```

## A possible fix

The names of the trailer frame become lower case, as the names of the response headers are. A custom trailer such as `X-Trailer` then has the key `x-trailer` in the metadata. An app that reads `X-Trailer` today must change its key.

```diff
diff --git a/packages/grpcweb-transport/src/grpc-web-format.ts b/packages/grpcweb-transport/src/grpc-web-format.ts
index b64779a..b336fc9 100644
--- a/packages/grpcweb-transport/src/grpc-web-format.ts
+++ b/packages/grpcweb-transport/src/grpc-web-format.ts
@@ -356,7 +356,8 @@ function parseTrailer(trailerData: Uint8Array): HttpHeaders {
             continue;
         let [key, ...val] = chunk.split(":");
         const value = val.join(":").trim();
-        key = key.trim();
+        // Metadata names are case-insensitive, and the names of the response headers are in lower case too.
+        key = key.trim().toLowerCase();
         let e = headers[key];
         if (typeof e == "string")
             headers[key] = [e, value];
```

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
