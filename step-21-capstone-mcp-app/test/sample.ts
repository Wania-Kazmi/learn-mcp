// What the sample companies hold on the last day of their history, for
// tests to compare with. The figures follow from scripts/sample/ by plain
// arithmetic (see scripts/sample-data.ts), and they are written out here on
// purpose: a change to a sample, or to the way its history is worked out,
// then shows up as a test that no longer agrees.

/** The grocery distributor (scripts/sample/distributor.ts). */
export const DISTRIBUTOR = {
  products: 15,
  suppliers: 5,
  /** Every product's code with what is on hand, in the order of the sample. */
  onHand: {
    "RICE-BAS-5": 224,
    "FLOUR-10": 144,
    "SUGAR-5": 165,
    "DAAL-CH-1": 158,
    "OIL-5L": 100,
    "GHEE-2-5": 124,
    "MAS-BIR-12": 27,
    "CHILLI-400": 20,
    "TURM-400": 76,
    "TEA-BLK-950": 79,
    "TEA-GRN-100": 39,
    "JUICE-MNG-12": 28,
    "SOAP-DISH-1": 62,
    "DET-3": 78,
    "MATCH-10": 103,
  } as Record<string, number>,
  units: 1427,
  /** What is on hand, at each product's cost. */
  value: 1_519_425,
  /** At or below their reorder level: the first has nothing on order, the second has 120 on their way. */
  low: ["MAS-BIR-12", "CHILLI-400"],
  onOrder: { "RICE-BAS-5": 200, "SUGAR-5": 150, "CHILLI-400": 120, "TEA-GRN-100": 40 } as Record<string, number>,
  orders: { all: 44, received: 40, cancelled: 1, partReceived: 1, ordered: 1, waiting: 1 },
  /** The orders that are not finished, by what they are. */
  cancelledOrder: 1031,
  partReceivedOrder: 1040,
  orderedOrder: 1043,
  waitingOrder: 1044,
  movements: 98,
  approvalThreshold: 100_000,
  /** How often a product became low in the whole history (see alertsOf in scripts/sample-data.ts). */
  alerts: 64,
  /** The newest of them: two days before the last day, by the last goods out. Nothing of it is on order. */
  lastAlert: { alert: 64, sku: "MAS-BIR-12", onHand: 27, reorderLevel: 30, movement: 98 },
};

/** The corner shop (scripts/sample/retailer.ts). */
export const RETAILER = {
  products: 10,
  suppliers: 3,
  units: 324,
  value: 104_510,
  low: ["MILK-1L-12"],
  onOrder: { "MILK-1L-12": 4 } as Record<string, number>,
  orders: { all: 11, received: 10, waiting: 1 },
  waitingOrder: 1011,
  movements: 29,
  alerts: 19,
};
