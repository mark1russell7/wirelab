# grpcweb-transport: a content type with upper-case letters gives "unexpected response content type"

**Version:** @protobuf-ts/grpcweb-transport 2.11.1. The same code is on `main`.

`parseFormat()` compares the `content-type` of the reply with a case-sensitive `switch`. A server that writes `Application/Grpc-Web+Proto` sends a valid reply. The call ends with an `RpcError` with the code `INTERNAL`, and the app does not get the message.

Code: [grpc-web-format.ts L291-L312](https://github.com/timostamm/protobuf-ts/blob/3f14440c5e52dd8223ac1919ad7f44e31432c667/packages/grpcweb-transport/src/grpc-web-format.ts#L291-L312)

## What the specification says

[RFC 9110, section 8.3.1](https://www.rfc-editor.org/rfc/rfc9110#section-8.3.1) says: "The type and subtype tokens are case-insensitive." `fetch` changes the names of the headers to lower case, but it keeps their values.

The severity is low. Most servers write this type in lower case.

## Output of the repro

The script is `repro.ts` in this folder. It needs no server, because it replaces `fetch`.

```text
application/grpc-web+proto   got hi
Application/Grpc-Web+Proto   got INTERNAL: unexpected response content type: Application/Grpc-Web+Proto
application/grpc-web         got hi
Application/gRPC-Web         got INTERNAL: unexpected response content type: Application/gRPC-Web
BUG PRESENT: the client refuses a content type with upper-case letters.
```

## A possible fix

```diff
diff --git a/packages/grpcweb-transport/src/grpc-web-format.ts b/packages/grpcweb-transport/src/grpc-web-format.ts
--- a/packages/grpcweb-transport/src/grpc-web-format.ts
+++ b/packages/grpcweb-transport/src/grpc-web-format.ts
@@ -294,7 +294,8 @@ function parseFormat(contentType: string | undefined | null): GrpcWebFormat {
     // > missing in Content-Type (as "application/grpc-web")
     //
     // see https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-WEB.md
-    switch (contentType) {
+    // The type and the subtype of a media type are case-insensitive (RFC 9110, section 8.3.1).
+    switch (contentType?.toLowerCase()) {
         case "application/grpc-web-text":
         case "application/grpc-web-text+proto":
             return "text";
```

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
