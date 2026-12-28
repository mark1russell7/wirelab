import { readFileSync } from "node:fs";
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import {
  FAILED_RUN,
  MQTT_FIX,
  MQTT_RELEASE,
  NO_EXIT_HOOK,
  NO_SHARED_PORT,
  PARTYKIT_FIX,
  PARTYKIT_RELEASE,
  SOURCE_PINS,
  SOURCES_ENV,
  boundPorts,
  callText,
  exitHookFiles,
  exitHookValues,
  isMqttTest,
  isPartysocketTest,
  portValue,
  readSuite,
  replayEnv,
  replayTargets,
  replayText,
  replayValues,
  sharedPortValues,
  sharedPorts,
  sourceTargets,
  suiteTargets,
  type SourceFile,
} from "../targets/suite-files.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, exactValue, runProbe } from "./c055.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The replay runs. They start a child process for each case, so they run only in the workflows of the rig. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The runs on the fetched commits. The workflow `rig.yml` fetches each commit and sets the folder. */
const sourcesEnabled = (process.env[SOURCES_ENV] ?? "") !== "" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = suiteTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

/** The after hook of `test/node/client.ts` of MQTT.js `v5.16.1`. */
const MQTT_EXIT_HOOK = `describe('MqttClient', () => {
	const server = serverBuilder('mqtt')
	server.listen(ports.PORT)

	after(() => {
		// clean up and make sure the server is no longer listening...
		if (server.listening) {
			server.close()
		}

		process.exit(0)
	})

	it('should have static VERSION set', function _test(t) {
		assert.equal(mqtt.MqttClient.VERSION, MQTTJS_VERSION)
	})
})
`;

/** The same hook with no call of `process.exit`, as in the fix of mqttjs/MQTT.js#2110. */
const MQTT_CLEAN_HOOK = MQTT_EXIT_HOOK.replace(/\n\s*process\.exit\(0\)/, "");

/** A file that names `process.exit` only in a comment, and uses a hook that the call names. */
const MQTT_NAMED_HOOK = `describe('abstract', () => {
	async function afterExec() {
		await teardownHelper.runAll()
	}
	after(afterExec)
	// the \`after\` hook calls \`process.exit(0)\`, which swallows the result of whatever runs last.
	it('works', () => {})
})
`;

/** The ports of `integration.test.ts` of `partysocket@1.3.0`: 50132 to 50136. */
const INTEGRATION_PORTS = `const PORT = 50132;
describe.skipIf(!!process.env.GITHUB_ACTIONS)("Integration", () => {
  beforeAll(() => {
    wss = new WebSocketServer({ port: PORT });
  });
  it("a", () => { new PartySocket({ host: \`localhost:\${PORT}\`, room: "a" }); });
  beforeAll(() => { wss = new WebSocketServer({ port: PORT + 1 }); });
  beforeAll(() => { wss = new WebSocketServer({ port: PORT + 2 }); });
  beforeAll(() => { wss = new WebSocketServer({ port: PORT + 3 }); });
  beforeAll(() => { wss = new WebSocketServer({ port: PORT + 4 }); });
});
`;

/** The port of `edge-cases.test.ts` of `partysocket@1.3.0`: 50136, in 2 blocks of the file. */
const EDGE_CASE_PORTS = `const PORT = 50136;
describe.skipIf(!!process.env.GITHUB_ACTIONS)("Edge Cases - BinaryType", () => {
  beforeAll(() => { wss = new WebSocketServer({ port: PORT }); });
});
describe.skipIf(!!process.env.GITHUB_ACTIONS)("Edge Cases - RetryCount", () => {
  it("retries", () => { const wss = new WebSocketServer({ port: PORT }); });
});
`;

/** A file with a free port, a port of `listen` and an option that is not a number. */
const OTHER_PORTS = `const WIRE_PORT = 50145;
wss = new WebSocketServer({ port: WIRE_PORT }, () => resolve());
stallServer.listen(0, () => {});
server.listen(50170); // test-ports: the text of a sample, no server starts
const options = { port: someOption.value };
`;

describe("C055: the targets", () => {
  it("is not a security class", () => {
    expect(catalog.classes.find((one) => one.id === CLASS_ID)?.security).toBe("no");
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, suiteTargets)).toEqual([]);
    for (const target of suiteTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(suiteTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C055 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(suiteTargets, (one) => one.control === true);
    const lines = valueLines(suiteTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case", () => {
    expect(valueLines(suiteTargets, (one) => one.control !== true)).toEqual(knownFails());
  });

  it("use the package and the version of the finding for each known fail", () => {
    for (const [line, id] of Object.entries(KNOWN)) {
      const target = suiteTargets.find((one) => valueLines([one]).includes(line));
      const finding = catalog.findings.find((one) => one.id === id);
      expect(target?.package, line).toBe(finding?.package);
      expect(target?.version, line).toBe(finding?.version);
    }
  });

  it("put each target in one group: the fetched commits or the replay files", () => {
    expect([...sourceTargets, ...replayTargets].map((one) => one.id)).toEqual(suiteTargets.map((one) => one.id));
  });
});

describe("the pins of C055", () => {
  it("name each commit by its full id", () => {
    for (const pin of SOURCE_PINS) expect(pin.commit, pin.repo).toMatch(/^[0-9a-f]{40}$/);
    expect(new Set(SOURCE_PINS.map((pin) => pin.commit)).size).toBe(SOURCE_PINS.length);
  });

  it("are the commits that the workflow fetches", () => {
    const workflow = readFileSync(new URL("../../../../.github/workflows/rig.yml", import.meta.url), "utf8");
    for (const pin of SOURCE_PINS) expect(workflow, pin.repo).toContain(`fetch ${pin.repo} ${pin.commit}`);
    expect(workflow).toContain(`${SOURCES_ENV}=`);
  });

  it("put the release and its fix on the same package", () => {
    expect(MQTT_RELEASE.repo.split("/")[1]).toBe(MQTT_FIX.repo.split("/")[1]);
    expect(PARTYKIT_RELEASE.repo.split("/")[1]).toBe(PARTYKIT_FIX.repo.split("/")[1]);
  });

  it("refuse to read when the folder of the commits is not set", () => {
    expect(() => readSuite(MQTT_RELEASE, "test/node", isMqttTest, {})).toThrow(SOURCES_ENV);
  });

  it("keep the files of each runner", () => {
    expect(["client.ts", "util.ts", "leaked.js"].filter(isMqttTest)).toEqual(["client.ts", "util.ts"]);
    expect(["edge-cases.test.ts", "react-ssr.test.tsx", "fixture.js", "type-helper.ts"].filter(isPartysocketTest)).toEqual([
      "edge-cases.test.ts",
      "react-ssr.test.tsx",
    ]);
  });
});

describe("the scan of the after hooks", () => {
  const files: SourceFile[] = [
    { name: "secure_client.ts", text: MQTT_EXIT_HOOK },
    { name: "abstract_client.ts", text: MQTT_NAMED_HOOK },
    { name: "client.ts", text: MQTT_EXIT_HOOK },
    { name: "mqtt.ts", text: MQTT_CLEAN_HOOK },
  ];

  it("gives the text of a call up to its matching parenthesis", () => {
    const text = "after(() => { f(g(1)) }) + rest";
    expect(callText(text, text.indexOf("("))).toBe("(() => { f(g(1)) })");
    expect(callText("after(open", 5)).toBe("(open");
  });

  it("finds each file with an after hook that calls process.exit, in order", () => {
    expect(exitHookFiles(files)).toEqual(["client.ts", "secure_client.ts"]);
    expect(exitHookValues(files)).toEqual(["after hook calls process.exit: client.ts", "after hook calls process.exit: secure_client.ts"]);
  });

  it("finds a call in the hook of one test", () => {
    expect(exitHookFiles([{ name: "a.ts", text: "it('x', (t) => { t.after(() => { process.exit(1) }) })" }])).toEqual(["a.ts"]);
  });

  it("finds no hook in the fix, in a comment, in a named hook or in afterEach", () => {
    const clean: SourceFile[] = [
      { name: "mqtt.ts", text: MQTT_CLEAN_HOOK },
      { name: "abstract_client.ts", text: MQTT_NAMED_HOOK },
      { name: "each.ts", text: "afterEach(() => { process.exit(0) })" },
    ];
    expect(exitHookFiles(clean)).toEqual([]);
    expect(exitHookValues(clean)).toEqual([NO_EXIT_HOOK]);
    expect(MQTT_CLEAN_HOOK).not.toContain("process.exit");
  });
});

describe("the scan of the ports", () => {
  it("reads a number, a constant and a constant plus a number", () => {
    const constants = new Map([["PORT", 50132]]);
    expect(portValue("50121", constants)).toBe(50121);
    expect(portValue(" PORT ", constants)).toBe(50132);
    expect(portValue("PORT + 4", constants)).toBe(50136);
    expect(portValue("OTHER", constants)).toBeUndefined();
    expect(portValue("someOption.value", constants)).toBeUndefined();
  });

  it("gives each fixed port of a file once, with no free port", () => {
    expect(boundPorts(INTEGRATION_PORTS)).toEqual([50132, 50133, 50134, 50135, 50136]);
    expect(boundPorts(EDGE_CASE_PORTS)).toEqual([50136]);
    expect(boundPorts(OTHER_PORTS)).toEqual([50145, 50170]);
  });

  it("finds the port that 2 files bind", () => {
    const files: SourceFile[] = [
      { name: "integration.test.ts", text: INTEGRATION_PORTS },
      { name: "edge-cases.test.ts", text: EDGE_CASE_PORTS },
      { name: "react-hooks.test.tsx", text: OTHER_PORTS },
    ];
    expect(sharedPorts(files)).toEqual([{ port: 50136, files: ["edge-cases.test.ts", "integration.test.ts"] }]);
    expect(sharedPortValues(files)).toEqual(["port 50136: edge-cases.test.ts, integration.test.ts"]);
  });

  it("finds no shared port when the fix moves the edge cases to port 50160", () => {
    const files: SourceFile[] = [
      { name: "integration.test.ts", text: INTEGRATION_PORTS },
      { name: "edge-cases.test.ts", text: EDGE_CASE_PORTS.replace("50136", "50160") },
    ];
    expect(sharedPorts(files)).toEqual([]);
    expect(sharedPortValues(files)).toEqual([NO_SHARED_PORT]);
  });
});

describe("the replay files of C055", () => {
  it("put the after hook with process.exit only in the bad files", () => {
    expect(replayText("last test of a file", true)).toContain("process.exit(0)");
    expect(replayText("only test of a file", true)).toContain("process.exit(0)");
    expect(replayText("last test of a file", false)).not.toContain("after(");
    expect(replayText("only test of a file", false)).not.toContain("after(");
  });

  it("make the failing test the last test of the file", () => {
    const last = replayText("last test of a file", false);
    expect(last.indexOf('it("first test"')).toBeLessThan(last.indexOf('it("last test"'));
    expect(last.lastIndexOf("it(")).toBe(last.indexOf('it("last test"'));
    expect(replayText("only test of a file", true).match(/\bit\(/g)).toHaveLength(1);
  });

  it("start the child process with no NODE_OPTIONS and no NODE_TEST_CONTEXT", () => {
    expect(Object.keys(replayEnv({ PATH: "/bin", NODE_OPTIONS: "--x", node_test_context: "child" }))).toEqual(["PATH"]);
  });
});

describe("the oracle of C055", () => {
  /** The TAP output of `node --test` for a file with the hook: the runner counts the file as one test that passes. */
  const hookTap = "TAP version 13\nok 1 - suite.test.mjs\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n";
  /** The TAP output for the control file: the last test fails. */
  const controlTap = "TAP version 13\n    not ok 2 - last test\nnot ok 1 - suite\n1..1\n# tests 2\n# suites 1\n# pass 1\n# fail 1\n# cancelled 0\n";

  it("reads the exit code and the fail count of a run", () => {
    expect(replayValues(1, controlTap)).toEqual(["exit code non-zero", "fail count 1"]);
    expect(replayValues(0, hookTap)).toEqual(["exit code 0", "fail count 0"]);
    expect(replayValues(null, "")).toEqual(["no exit code", "no fail count"]);
  });

  it("passes a run that fails with 1 fail, and fails a run that exits 0", () => {
    expect(exactValue({ kind: "value", values: replayValues(1, controlTap) }, FAILED_RUN)).toBe("pass");
    expect(exactValue({ kind: "value", values: replayValues(0, hookTap) }, FAILED_RUN)).toBe("fail");
    expect(exactValue({ kind: "value", values: replayValues(1, hookTap) }, FAILED_RUN)).toBe("fail");
  });

  it("fails a scan that finds a fault or an error, and gives no verdict on a timeout", () => {
    expect(exactValue({ kind: "value", values: [NO_EXIT_HOOK] }, [NO_EXIT_HOOK])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["after hook calls process.exit: client.ts"] }, [NO_EXIT_HOOK])).toBe("fail");
    expect(exactValue({ kind: "error", name: "Error", code: "", message: "no checkout" }, [NO_SHARED_PORT])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, FAILED_RUN)).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C055 on the replay files", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(replayTargets);
    writeReport(results, "c055-replay");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(replayTargets));
  }, 120_000);
});

describe.runIf(sourcesEnabled)("C055 on the fetched commits", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(sourceTargets);
    writeReport(results, "c055-sources");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(sourceTargets));
  }, 60_000);

  it("finds the 5 files of F0123 and the port 50136 of F0071", async () => {
    const results = await runProbe(sourceTargets);
    const outcome = (target: string, commit: string): string | undefined =>
      results.find((one) => one.target === target && one.detail.includes(` at ${commit.slice(0, 7)} `))?.outcome;
    const files = ["client.ts", "client_mqtt5.ts", "secure_client.ts", "unique_message_id_provider_client.ts", "websocket_client.ts"];
    expect(outcome("mqtt/exit-hooks", MQTT_RELEASE.commit)).toBe(`value ${JSON.stringify(files.map((name) => `after hook calls process.exit: ${name}`))}`);
    expect(outcome("partysocket/test-ports", PARTYKIT_RELEASE.commit)).toBe(`value ${JSON.stringify(["port 50136: edge-cases.test.ts, integration.test.ts"])}`);
  }, 60_000);
});
