/**
 * The URL targets of C048: a value that a client derives from a URL. Each case gives the value of the reference: the
 * WHATWG URL parse of the same URL plus the documented rule of the client. Each call is in memory and opens no socket.
 */
import { createRequire } from "node:module";
import { AwsV4Signer } from "aws4fetch";
import { io } from "socket.io-client";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call in memory, in milliseconds. */
const LIMIT_MS = 5_000;

/** This function gives a case whose call gives its values, or throws. */
function caseOf(
  dims: Readonly<Record<string, string>>,
  detail: string,
  expected: readonly string[],
  call: () => Promise<readonly string[]> | readonly string[],
  control = false,
): ValueCase {
  return { dims, detail, ...(control ? { control: true } : {}), expected, run: () => outcomeOf(async () => call(), LIMIT_MS) };
}

/** The keys of the signer. They are the example keys of the AWS documents. */
const KEYS = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" } as const;

/** This function gives the service and the region that `aws4fetch` guesses from `url`, as two lines. */
function guessLines(url: string): readonly string[] {
  const signer = new AwsV4Signer({ url, ...KEYS });
  return [`service ${signer.service}`, `region ${signer.region}`];
}

/**
 * The target `aws4fetch/guess`. With no service and no region, `AwsV4Signer` guesses them from the host. The reference
 * is the signing name and the region of each S3 host form of the AWS documents. A bucket is in a dot host or a dash
 * host, in the virtual-hosted style or in the path style. An access point has its own host. The signing name of each
 * form is `s3`.
 */
export const awsGuessTarget: ValueTarget = {
  id: "aws4fetch/guess",
  package: "aws4fetch",
  version: "1.0.20",
  cases: [
    caseOf({ derived: "region", url: "bucket on a dash host" }, "region | path style, dash host", ["service s3", "region us-west-2"], () =>
      guessLines("https://s3-us-west-2.amazonaws.com/rig-bucket/key"), true),
    caseOf({ derived: "region", url: "bucket on a dash host" }, "region | virtual-hosted style, dot host", ["service s3", "region us-west-2"], () =>
      guessLines("https://rig-bucket.s3.us-west-2.amazonaws.com/key"), true),
    caseOf({ derived: "region", url: "bucket on a dash host" }, "region | virtual-hosted style, dash host", ["service s3", "region us-west-2"], () =>
      guessLines("https://rig-bucket.s3-us-west-2.amazonaws.com/key")),
    caseOf({ derived: "service", url: "access point host" }, "service | access point host", ["service s3", "region us-west-2"], () =>
      guessLines("https://rig-ap-123456789012.s3-accesspoint.us-west-2.amazonaws.com/key")),
  ],
};

/** The URL helpers of `sockjs-client`. The client joins the path of each request to the URL of the server with `addPath`. */
interface SockjsUrl {
  addPath(url: string, path: string): string;
}

/** The module `lib/utils/url.js` of `sockjs-client`. The package has no field `exports`, so the path is public. */
const sockjsUrl = createRequire(import.meta.url)("sockjs-client/lib/utils/url.js") as SockjsUrl;

/** This function gives the reference of `addPath`: the WHATWG parse of `url`, with `path` added to its path and the same query. */
function joinedPath(url: string, path: string): string {
  const parsed = new URL(url);
  parsed.pathname = `${parsed.pathname}${path}`;
  return parsed.href;
}

/** This function gives the case of the URL `url`: the URL of the request `/info` keeps the whole query (RFC 3986, section 3.4). */
const addPathCase = (detail: string, url: string, control = false): ValueCase =>
  caseOf({ derived: "query", url: "second ? in query" }, detail, [`url ${joinedPath(url, "/info")}`], () => [`url ${sockjsUrl.addPath(url, "/info")}`], control);

/** The target `sockjs-client/add-path`. The URL of each request of the client keeps the query of the URL of the server. */
export const sockjsAddPathTarget: ValueTarget = {
  id: "sockjs-client/add-path",
  package: "sockjs-client",
  version: "1.6.1",
  cases: [
    addPathCase("query | one ? in the query", "http://rig.invalid/echo?room=a&token=abc", true),
    addPathCase("query | a second ? in the query", "http://rig.invalid/echo?next=/home?tab=2&token=abc"),
  ],
};

/**
 * This function gives the URI of the manager of `io(uri)`. The manager does not connect, so no case opens a socket.
 * The types make the field `uri` private, and no public method gives it. The engine of the manager connects to this URI.
 */
function managerUri(uri: string): readonly string[] {
  const socket = io(uri, { autoConnect: false, forceNew: true });
  const manager: unknown = socket.io;
  return [`uri ${String((manager as { readonly uri?: unknown }).uri)}`];
}

/**
 * The target `socket.io-client/lookup`. In Node.js, `location` does not exist. With no scheme, the documented rule of
 * `url()` gives `https`: the reference is the WHATWG parse of the URL with that scheme.
 */
export const socketioLookupTarget: ValueTarget = {
  id: "socket.io-client/lookup",
  package: "socket.io-client",
  version: "4.8.4",
  cases: [
    caseOf({ derived: "scheme", url: "no scheme" }, "scheme | a scheme http", ["uri http://localhost:3000"], () => managerUri("http://localhost:3000"), true),
    caseOf({ derived: "scheme", url: "no scheme" }, "scheme | no scheme", [`uri ${new URL("https://localhost:3000").origin}`], () => managerUri("localhost:3000")),
  ],
};

/** The targets of C048, in the order of the report. */
export const urlDerivedTargets: readonly ValueTarget[] = [awsGuessTarget, sockjsAddPathTarget, socketioLookupTarget];
