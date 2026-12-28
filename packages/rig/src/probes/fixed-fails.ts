/**
 * The bad cases that a release of a target passes since its fix. The rig installs the release with the fix. Each case
 * stays in its probe, so a fault that comes back gives a fail that no table of known fails has.
 *
 * An arm builds a target from a base commit before the fix. On such an arm, the case fails again.
 */

/** A bad case with a fix in a release: the finding of the case, and the first release that passes it. */
export interface FixedFail {
  readonly finding: string;
  readonly release: string;
}

/** This function gives the record of a case that `mqtt` 5.17.0 passes. */
const mqttFix = (finding: string): FixedFail => ({ finding, release: "5.17.0" });

/** The bad cases with a fix in the release of the rig, by the line of the case in its probe. */
export const FIXED_FAILS: Readonly<Record<string, FixedFail>> = {
  "mqtt/topic-alias | a QoS 1 publish with a Topic Alias above the maximum": mqttFix("F0090"),
  "mqtt/resend-flags | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 1": mqttFix("F0085"),
  "mqtt/resend-flags | publish QoS 1/2 | QoS 2 with no PUBREC, Session Present 1": mqttFix("F0085"),
  "mqtt/session-state | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 0": mqttFix("F0086"),
  'mqtt/publish-fields | publish options | DUP flag on QoS 0 | publish("c029/t", "c029", {"qos":0,"dup":true})': mqttFix("F0088"),
  'mqtt/publish-fields | publish options | Subscription Identifier in PUBLISH | publish("c029/t", "c029", {"qos":0,"properties":{"subscriptionIdentifier":5}})': mqttFix("F0089"),
  'mqtt/publish-fields | publish options | Subscription Identifier in PUBLISH | publish("c029/t", "c029", {"qos":1,"properties":{"subscriptionIdentifier":5}})': mqttFix("F0089"),
  'mqtt/publish-fields | publish options | Topic Alias 0 | publish("c029/t", "c029", {"qos":0,"properties":{"topicAlias":0}})': mqttFix("F0084"),
  'mqtt/publish-fields | publish options | Topic Alias 0 | publish("c029/t", "c029", {"qos":1,"properties":{"topicAlias":0}})': mqttFix("F0084"),
  "mqtt/connack-limits | maximum packet size | limit + 1 | a PUBLISH of 65 bytes, Maximum Packet Size 64": mqttFix("F0083"),
  "mqtt/connack-limits | maximum QoS | limit + 1 | a publish at QoS 2, Maximum QoS 1": mqttFix("F0118"),
  "mqtt/connack-limits | retain available | 1 | a publish with retain true, Retain Available 0": mqttFix("F0119"),
  "mqtt/packet-identifiers | reply missing | one PUBACK held, then 65534 ids taken and a new QoS 1 PUBLISH": mqttFix("F0087"),
  "mqtt/suback-partial | SUBACK [0, 0x80] for the topics a and b, then a reconnect with a new session": mqttFix("F0115"),
  "mqtt/unsuback-failure | UNSUBACK with the reason code 0x87 (not authorized)": mqttFix("F0121"),
  "mqtt/topic-alias-qos | topic alias | QoS 0/1 vs QoS 2 | Topic Alias 1, then an empty topic with the alias, at QoS 2": mqttFix("F0114"),
};

/** This function tells if the line of a case is a bad case that the release of the rig passes. */
export const isFixedFail = (line: string): boolean => Object.hasOwn(FIXED_FAILS, line);
