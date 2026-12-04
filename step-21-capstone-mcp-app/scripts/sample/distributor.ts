// A sample company: a grocery distributor.
//
// It sells rice, flour, oil, spices, tea and household goods by the bag and
// the carton to shops and restaurants, buys from five suppliers, and has
// been trading for half a year. Every name here is made up.
//
// This file is the whole description. scripts/sample-data.ts works the
// history out from it: the same description always gives the same history.

import type { SampleCompany } from "../sample-data.ts";

export const distributor: SampleCompany = {
  about: "A grocery distributor: 15 products from five suppliers, and 26 weeks of history.",

  // Costs are in rupees. An order worth Rs 100,000 or more waits for a manager.
  settings: { currency: "PKR", approvalThreshold: 100_000 },

  playbook: {
    reorderRules: [
      "Never let rice or flour drop below two weeks of sales.",
      "One order for each supplier in a week, not several small ones.",
      "Do not order oil in the last week of a month: its price changes on the 1st.",
      "Order spices early: Khyber Spice House needs a week to deliver.",
    ],
    stockTerms: [
      "A bag of rice or flour is one sealed sack, never loose kilos.",
      "Short means a delivery had fewer units than its delivery note says.",
      "Written off means damaged or expired stock that was thrown away.",
    ],
    signOffSteps: [
      "The store keeper checks the suggested order against the shelf.",
      "A manager approves every order above the limit.",
      "The owner sees the weekly review on Saturday.",
    ],
  },

  categories: ["Staples", "Oil & Ghee", "Spices", "Tea & Drinks", "Household"],

  suppliers: [
    {
      name: "Ravi Rice Mills",
      contactName: "Imran Qureshi",
      phone: "042 5550 141",
      city: "Lahore",
      leadTimeDays: 4,
      minimumOrder: 100_000,
      paymentTerms: "30 days",
      note: "Delivers on Tuesdays and Fridays only.",
      notePrefix: "RRM",
    },
    {
      name: "Indus Oil Traders",
      contactName: "Sana Mirza",
      phone: "021 5550 172",
      city: "Karachi",
      leadTimeDays: 2,
      minimumOrder: 50_000,
      paymentTerms: "15 days",
      note: "The price changes at the start of each month. Ask before a large order.",
      notePrefix: "IOT",
    },
    {
      name: "Khyber Spice House",
      contactName: "Gul Rahman",
      phone: "091 5550 118",
      city: "Peshawar",
      leadTimeDays: 7,
      minimumOrder: null,
      paymentTerms: "Cash on delivery",
      note: null,
      notePrefix: "KSH",
    },
    {
      name: "Margalla Tea Importers",
      contactName: "Hira Abbasi",
      phone: "051 5550 193",
      city: "Islamabad",
      leadTimeDays: 5,
      minimumOrder: 40_000,
      paymentTerms: "30 days",
      note: null,
      notePrefix: "MTI",
    },
    {
      name: "Clifton Household Supplies",
      contactName: "Bilal Sheikh",
      phone: "021 5550 126",
      city: "Karachi",
      leadTimeDays: 1,
      minimumOrder: null,
      paymentTerms: "7 days",
      note: "Same-day delivery inside Karachi for orders placed before noon.",
      notePrefix: "CHS",
    },
  ],

  products: [
    { sku: "RICE-BAS-5", name: "Basmati Rice 5kg", category: "Staples", supplier: "Ravi Rice Mills", unit: "bag", unitCost: 1550, reorderLevel: 120, reorderQuantity: 300, opening: 280, weeklyOut: 60 },
    { sku: "FLOUR-10", name: "Wheat Flour 10kg", category: "Staples", supplier: "Ravi Rice Mills", unit: "bag", unitCost: 1290, reorderLevel: 80, reorderQuantity: 200, opening: 180, weeklyOut: 40 },
    { sku: "SUGAR-5", name: "Sugar 5kg", category: "Staples", supplier: "Ravi Rice Mills", unit: "bag", unitCost: 680, reorderLevel: 100, reorderQuantity: 250, opening: 220, weeklyOut: 50 },
    { sku: "DAAL-CH-1", name: "Daal Chana 1kg", category: "Staples", supplier: "Ravi Rice Mills", unit: "pack", unitCost: 320, reorderLevel: 90, reorderQuantity: 240, opening: 200, weeklyOut: 45 },
    { sku: "OIL-5L", name: "Cooking Oil 5L", category: "Oil & Ghee", supplier: "Indus Oil Traders", unit: "tin", unitCost: 2680, reorderLevel: 60, reorderQuantity: 150, opening: 140, weeklyOut: 30 },
    { sku: "GHEE-2-5", name: "Banaspati Ghee 2.5kg", category: "Oil & Ghee", supplier: "Indus Oil Traders", unit: "tin", unitCost: 1400, reorderLevel: 40, reorderQuantity: 100, opening: 90, weeklyOut: 18 },
    { sku: "MAS-BIR-12", name: "Biryani Masala x12", category: "Spices", supplier: "Khyber Spice House", unit: "carton", unitCost: 920, reorderLevel: 30, reorderQuantity: 80, opening: 70, weeklyOut: 14 },
    { sku: "CHILLI-400", name: "Red Chilli Powder 400g", category: "Spices", supplier: "Khyber Spice House", unit: "pack", unitCost: 440, reorderLevel: 50, reorderQuantity: 120, opening: 110, weeklyOut: 22 },
    { sku: "TURM-400", name: "Turmeric Powder 400g", category: "Spices", supplier: "Khyber Spice House", unit: "pack", unitCost: 355, reorderLevel: 40, reorderQuantity: 100, opening: 90, weeklyOut: 16 },
    { sku: "TEA-BLK-950", name: "Black Tea 950g", category: "Tea & Drinks", supplier: "Margalla Tea Importers", unit: "pack", unitCost: 1490, reorderLevel: 45, reorderQuantity: 120, opening: 100, weeklyOut: 24 },
    { sku: "TEA-GRN-100", name: "Green Tea 100 Bags", category: "Tea & Drinks", supplier: "Margalla Tea Importers", unit: "box", unitCost: 550, reorderLevel: 30, reorderQuantity: 80, opening: 70, weeklyOut: 12 },
    { sku: "JUICE-MNG-12", name: "Mango Juice 1L x12", category: "Tea & Drinks", supplier: "Margalla Tea Importers", unit: "carton", unitCost: 2040, reorderLevel: 25, reorderQuantity: 60, opening: 55, weeklyOut: 10 },
    { sku: "SOAP-DISH-1", name: "Dish Soap 1L", category: "Household", supplier: "Clifton Household Supplies", unit: "bottle", unitCost: 365, reorderLevel: 40, reorderQuantity: 120, opening: 100, weeklyOut: 20 },
    { sku: "DET-3", name: "Laundry Detergent 3kg", category: "Household", supplier: "Clifton Household Supplies", unit: "bag", unitCost: 1150, reorderLevel: 30, reorderQuantity: 80, opening: 70, weeklyOut: 12 },
    // Matchboxes sold for the first six weeks and then stopped: slow-moving stock that sits on the shelf.
    { sku: "MATCH-10", name: "Matchboxes x10", category: "Household", supplier: "Clifton Household Supplies", unit: "pack", unitCost: 125, reorderLevel: 20, reorderQuantity: 100, opening: 150, weeklyOut: 8, stopsSellingInWeek: 6 },
  ],

  weeks: 26,

  events: [
    { week: 9, day: 3, kind: "correction", by: "staff", note: "3 tins leaking, written off", lines: [{ sku: "OIL-5L", quantity: -3 }] },
    {
      week: 13,
      day: 6,
      kind: "count",
      by: "manager",
      note: "Quarterly count of the whole store",
      lines: [
        { sku: "RICE-BAS-5", quantity: -2 },
        { sku: "TEA-BLK-950", quantity: 1 },
        { sku: "DET-3", quantity: -1 },
      ],
    },
    { week: 18, day: 4, kind: "correction", by: "manager", note: "2 cartons found behind the rack", lines: [{ sku: "JUICE-MNG-12", quantity: 2 }] },
    { week: 22, day: 3, kind: "correction", by: "staff", note: "5 packs torn by rats, written off", lines: [{ sku: "DAAL-CH-1", quantity: -5 }] },
  ],

  // One order was cancelled two days after it was sent, and one came in two parts, the second still on its way.
  cancelled: [{ week: 20, supplier: "Indus Oil Traders", afterDays: 2, reason: "The supplier had no stock until next month" }],
  inTwoParts: [{ week: 24, supplier: "Margalla Tea Importers", firstShare: 0.5, secondAfterDays: 21 }],

  lastDayOrder: {
    supplier: "Ravi Rice Mills",
    by: "staff",
    note: "Extra rice and sugar ahead of the wedding season",
    lines: [
      { sku: "RICE-BAS-5", quantity: 200 },
      { sku: "SUGAR-5", quantity: 150 },
    ],
  },
};
