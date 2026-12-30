/**
 * The price of one run of each rung. The query `rig map gaps` sorts the gaps of a class by these prices.
 *
 * A price is the time of a job in a CI run, and never a time of one computer of a person. A rung with no run has no price.
 */

/** The basis of a price: a run of this rig, a run of a neighbor repository, or no run. */
export const PRICE_BASES = ["measured", "neighbor", "none"] as const;

/** The price of one run of a rung with each of its classes. */
export interface RungPrice {
  readonly rung: string;
  /** The time of the job in seconds, or null when no run exists. */
  readonly seconds: number | null;
  readonly basis: (typeof PRICE_BASES)[number];
  /** The URL of the run. */
  readonly source?: string | undefined;
  readonly text: string;
}

/** The price of one run of each rung. */
export const RUNG_PRICES: readonly RungPrice[] = [
  {
    rung: "process",
    seconds: 410,
    basis: "measured",
    source: "https://github.com/mark1russell7/wirelab/actions/runs/52679308714",
    text: "The longest of the three jobs of the suite. Each class of the map is in the suite.",
  },
  {
    rung: "container",
    seconds: 260,
    basis: "measured",
    source: "https://github.com/mark1russell7/wirelab/actions/runs/52679308714",
    text: "The job of the container rung: 39 classes, one after the other.",
  },
  {
    rung: "kind",
    seconds: 693,
    basis: "measured",
    source: "https://github.com/mark1russell7/wirelab/actions/runs/52679308714",
    text: "The job of the kind rung: the start of the cluster, and 39 classes, one after the other.",
  },
  {
    rung: "fabric",
    seconds: 882,
    basis: "neighbor",
    source: "https://github.com/metrograph-labs/systems/actions/runs/52640392669",
    text: "The fabric job of the network labs. It includes the build of an image that this rig does not need.",
  },
  {
    rung: "vm",
    seconds: 1270,
    basis: "neighbor",
    source: "https://github.com/metrograph-labs/systems/actions/runs/52623421474",
    text: "The VM job of the network labs. This rig has no VM rung.",
  },
  {
    rung: "vendor",
    seconds: null,
    basis: "none",
    text: "No run exists. The network labs start no image of a router vendor.",
  },
  {
    rung: "hardware",
    seconds: null,
    basis: "none",
    text: "No run exists. This rung needs real devices, and a hosted runner has none.",
  },
];
