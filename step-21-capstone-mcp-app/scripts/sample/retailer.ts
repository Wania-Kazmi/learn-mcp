// A sample company: a corner shop.
//
// It sells small packs over the counter, buys from three suppliers, and has
// been keeping its stock here for eight weeks. Every name here is made up.
//
// It is small on purpose, and it differs from the distributor where two
// companies can differ: it has set no approval limit, so every order waits
// for the owner. Some of its names are the same as the distributor's (a
// product, a supplier), as two real companies' would be. The rows are not.

import type { SampleCompany } from "../sample-data.ts";

export const retailer: SampleCompany = {
  about: "A corner shop: 10 products from three suppliers, and 8 weeks of history.",

  // No limit: the owner approves every order.
  settings: { currency: "PKR", approvalThreshold: null },

  playbook: {
    reorderRules: ["Order on the first day of the week, for delivery the next morning.", "Always keep one carton of milk for the weekend."],
    stockTerms: ["A piece is one pack, as it is sold over the counter."],
    signOffSteps: ["The owner approves every order."],
  },

  categories: ["Staples", "Cooking", "Drinks", "Household"],

  suppliers: [
    {
      name: "Saddar Wholesale Mart",
      contactName: "Nadeem Baig",
      phone: "021 5550 164",
      city: "Karachi",
      leadTimeDays: 1,
      minimumOrder: 15_000,
      paymentTerms: "Cash on delivery",
      note: "Closed on Fridays.",
      notePrefix: "SWM",
    },
    {
      name: "Lyari Dairy & Drinks",
      contactName: null,
      phone: "021 5550 109",
      city: "Karachi",
      leadTimeDays: 1,
      minimumOrder: null,
      paymentTerms: "Paid weekly",
      note: null,
      notePrefix: "LDD",
    },
    {
      name: "Clifton Household Supplies",
      contactName: "Bilal Sheikh",
      phone: "021 5550 126",
      city: "Karachi",
      leadTimeDays: 2,
      minimumOrder: null,
      paymentTerms: "7 days",
      note: null,
      notePrefix: "CHS",
    },
  ],

  products: [
    { sku: "RICE-1", name: "Basmati Rice 1kg", category: "Staples", supplier: "Saddar Wholesale Mart", unit: "pack", unitCost: 330, reorderLevel: 20, reorderQuantity: 60, opening: 50, weeklyOut: 14 },
    { sku: "FLOUR-5", name: "Wheat Flour 5kg", category: "Staples", supplier: "Saddar Wholesale Mart", unit: "bag", unitCost: 680, reorderLevel: 10, reorderQuantity: 30, opening: 24, weeklyOut: 7 },
    { sku: "SUGAR-1", name: "Sugar 1kg", category: "Staples", supplier: "Saddar Wholesale Mart", unit: "pack", unitCost: 145, reorderLevel: 25, reorderQuantity: 80, opening: 60, weeklyOut: 18 },
    { sku: "DAAL-CH-1", name: "Daal Chana 1kg", category: "Staples", supplier: "Saddar Wholesale Mart", unit: "pack", unitCost: 345, reorderLevel: 12, reorderQuantity: 36, opening: 30, weeklyOut: 8 },
    { sku: "OIL-1L", name: "Cooking Oil 1L", category: "Cooking", supplier: "Saddar Wholesale Mart", unit: "bottle", unitCost: 560, reorderLevel: 12, reorderQuantity: 36, opening: 30, weeklyOut: 9 },
    { sku: "CHILLI-100", name: "Red Chilli Powder 100g", category: "Cooking", supplier: "Saddar Wholesale Mart", unit: "pack", unitCost: 120, reorderLevel: 10, reorderQuantity: 40, opening: 30, weeklyOut: 6 },
    { sku: "TEA-BLK-250", name: "Black Tea 250g", category: "Drinks", supplier: "Lyari Dairy & Drinks", unit: "pack", unitCost: 410, reorderLevel: 10, reorderQuantity: 30, opening: 24, weeklyOut: 7 },
    { sku: "MILK-1L-12", name: "Milk 1L x12", category: "Drinks", supplier: "Lyari Dairy & Drinks", unit: "carton", unitCost: 3100, reorderLevel: 3, reorderQuantity: 8, opening: 8, weeklyOut: 4 },
    { sku: "SOAP-DISH-500", name: "Dish Soap 500ml", category: "Household", supplier: "Clifton Household Supplies", unit: "bottle", unitCost: 190, reorderLevel: 8, reorderQuantity: 24, opening: 20, weeklyOut: 4 },
    { sku: "MATCH-10", name: "Matchboxes x10", category: "Household", supplier: "Clifton Household Supplies", unit: "pack", unitCost: 130, reorderLevel: 5, reorderQuantity: 20, opening: 20, weeklyOut: 3 },
  ],

  weeks: 8,

  events: [
    { week: 3, day: 6, kind: "correction", by: "staff", note: "1 bottle broken on the shelf", lines: [{ sku: "OIL-1L", quantity: -1 }] },
    {
      week: 5,
      day: 7,
      kind: "count",
      by: "manager",
      note: "Sunday count",
      lines: [
        { sku: "SUGAR-1", quantity: -1 },
        { sku: "MATCH-10", quantity: 2 },
      ],
    },
  ],

  cancelled: [],
  inTwoParts: [],

  lastDayOrder: {
    supplier: "Lyari Dairy & Drinks",
    by: "staff",
    note: "Extra milk for the weekend",
    lines: [{ sku: "MILK-1L-12", quantity: 4 }],
  },
};
