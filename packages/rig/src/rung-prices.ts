/**
 * The price of one run of each rung. The query `rig map gaps` sorts the gaps of a class by these prices.
 *
 * A price is the time of a job in a CI run. A time from a local computer is not a price. A rung with no run has no price.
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
    seconds: 96,
    basis: "measured",
    source: "https://github.com/mark1russell7/wirelab/actions/runs/52722748613",
    text: "The time that the rung adds to the job of the container rung: the start of the fabric, and 39 classes on four lanes.",
  },
  {
    rung: "vm",
    seconds: 1270,
    basis: "neighbor",
    source: "https://github.com/metrograph-labs/systems/actions/runs/52623421474",
    text: "The VM job of the network labs. The command rig vm run is ready, and it has no run in a guest yet.",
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
