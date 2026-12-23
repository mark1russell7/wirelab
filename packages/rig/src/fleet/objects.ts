/**
 * The Kubernetes objects of the fleet: a Deployment with some copies of `fleet-server.ts`, and two Services of type
 * NodePort in front of the same pods. The Service `sticky` has the session affinity `ClientIP`, so it sends each
 * connection of one client to one pod. The Service `spread` has no affinity, so it chooses a pod for each connection.
 *
 * The pods use the image of the fault proxy, because each node of the cluster has it already. A ConfigMap puts the file
 * of the server into the folder of the image, next to the packages that it imports.
 */

/** The name of the ConfigMap and of the Deployment, and the value of the label `app` of each pod. */
export const FLEET_APP = "rig-fleet";

/** The names of the two Services. */
export const FLEET_SERVICES: { readonly sticky: string; readonly spread: string } = { sticky: `${FLEET_APP}-sticky`, spread: `${FLEET_APP}-spread` };

/** The number of the servers. */
export const FLEET_SIZE = 3;

/** The port of the server in each pod. */
export const FLEET_PORT = 8080;

/** The settings of the objects of the fleet. */
export interface FleetSettings {
  /** The tag of an image with the packages of the fault proxy. Each node has it already, so no node pulls it. */
  readonly image: string;
  /** The text of `fleet-server.ts`. */
  readonly source: string;
  /** The node port of each Service. */
  readonly nodePorts: { readonly sticky: number; readonly spread: number };
}

/** This function gives the ConfigMap, the Deployment and the two Services of the fleet. */
export function fleetObjects(settings: FleetSettings): unknown[] {
  const labels = { app: FLEET_APP };
  const service = (name: string, nodePort: number, sessionAffinity: "ClientIP" | "None"): unknown => ({
    apiVersion: "v1",
    kind: "Service",
    metadata: { name, labels },
    spec: { type: "NodePort", selector: labels, sessionAffinity, ports: [{ protocol: "TCP", port: FLEET_PORT, targetPort: FLEET_PORT, nodePort }] },
  });
  return [
    { apiVersion: "v1", kind: "ConfigMap", metadata: { name: FLEET_APP, labels }, data: { "fleet-server.ts": settings.source } },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: FLEET_APP, labels },
      spec: {
        replicas: FLEET_SIZE,
        selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec: {
            terminationGracePeriodSeconds: 5,
            containers: [
              {
                name: "server",
                image: settings.image,
                imagePullPolicy: "Never",
                command: ["node", "fleet-server.ts"],
                env: [{ name: "PORT", value: String(FLEET_PORT) }],
                ports: [{ containerPort: FLEET_PORT, protocol: "TCP" }],
                readinessProbe: { httpGet: { path: "/healthz", port: FLEET_PORT }, periodSeconds: 1, failureThreshold: 1 },
                volumeMounts: [{ name: "source", mountPath: "/proxy/fleet-server.ts", subPath: "fleet-server.ts" }],
              },
            ],
            volumes: [{ name: "source", configMap: { name: FLEET_APP } }],
          },
        },
      },
    },
    service(FLEET_SERVICES.sticky, settings.nodePorts.sticky, "ClientIP"),
    service(FLEET_SERVICES.spread, settings.nodePorts.spread, "None"),
  ];
}
