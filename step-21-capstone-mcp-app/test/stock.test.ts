// The stock module (src/stock.ts) on its own: the figures it works out, the
// pages it reads, and how it finds a product from what a person typed.
//
// These tests call the module the way a tool does, inside forTenant, for a
// company that holds the sample distributor (see test/sample.ts for its
// known figures).

import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/for-tenant";
import { type StockFilters, findProducts, listStock, onHandOf, productDetails } from "../src/stock";
import type { TenantContext } from "../src/tenant";
import { DISTRIBUTOR, RETAILER } from "./sample";
import { seedCompany, sql, tenantFor } from "./sales-db";

const shop: TenantContext = tenantFor("stock-test-distributor");
const corner: TenantContext = tenantFor("stock-test-retailer");
const empty: TenantContext = tenantFor("stock-test-empty");

const EVERYTHING: StockFilters = { search: null, category: null, supplier: null, onlyLow: false, includeInactive: false };

beforeAll(async () => {
  await seedCompany(shop.orgId);
  await seedCompany(corner.orgId, { sample: "retailer" });
});

describe("the figures", () => {
  it("adds up what is on hand for every product, from its movement lines", async () => {
    const page = await forTenant(shop, (db) => listStock(db, shop.orgId, EVERYTHING, null, 50));

    expect(Object.fromEntries(page.products.map((product) => [product.sku, product.on_hand]))).toEqual(DISTRIBUTOR.onHand);
    expect(page.matching).toEqual({ products: DISTRIBUTOR.products, units: DISTRIBUTOR.units, value: DISTRIBUTOR.value, low: DISTRIBUTOR.low.length });
    expect(page.more).toBe(false);
  });

  it("counts as on order what was ordered and has not arrived, on every order that is not cancelled", async () => {
    const page = await forTenant(shop, (db) => listStock(db, shop.orgId, EVERYTHING, null, 50));
    const onOrder = Object.fromEntries(page.products.filter((product) => product.on_order > 0).map((product) => [product.sku, product.on_order]));

    // The waiting order counts (rice and sugar), and so does what is still to come on the order that came in
    // two parts (green tea). The cancelled order of ghee does not.
    expect(onOrder).toEqual(DISTRIBUTOR.onOrder);
  });

  it("calls a product low when it is at or below its reorder level", async () => {
    const low = await forTenant(shop, (db) => listStock(db, shop.orgId, { ...EVERYTHING, onlyLow: true }, null, 50));

    expect(low.products.map((product) => product.sku).sort()).toEqual([...DISTRIBUTOR.low].sort());
    for (const product of low.products) expect(product.on_hand).toBeLessThanOrEqual(product.reorder_level);
    expect(low.matching.products).toBe(DISTRIBUTOR.low.length);
  });

  it("values the stock at each product's cost, worked out by the database", async () => {
    const page = await forTenant(shop, (db) => listStock(db, shop.orgId, { ...EVERYTHING, search: "RICE-BAS-5" }, null, 50));

    expect(page.products).toHaveLength(1);
    expect(page.products[0]).toMatchObject({ name: "Basmati Rice 5kg", unit: "bag", unit_cost: 1550, on_hand: 224, value: 224 * 1550, category: "Staples", supplier: "Ravi Rice Mills" });
  });

  it("gives a company with nothing an empty list, and zeros", async () => {
    const page = await forTenant(empty, (db) => listStock(db, empty.orgId, EVERYTHING, null, 50));
    expect(page).toEqual({ products: [], more: false, last: null, matching: { products: 0, units: 0, value: 0, low: 0 } });
  });

  it("gives each company its own figures, though both have a product with the same number, code and name", async () => {
    const [ours, theirs] = [
      await forTenant(shop, (db) => productDetails(db, shop.orgId, "DAAL-CH-1")),
      await forTenant(corner, (db) => productDetails(db, corner.orgId, "DAAL-CH-1")),
    ];
    if ("problem" in ours || "problem" in theirs) throw new Error("Daal Chana 1kg was not found.");

    expect(ours.product).toMatchObject({ name: "Daal Chana 1kg", unit_cost: 320, on_hand: 158, supplier: "Ravi Rice Mills" });
    expect(theirs.product).toMatchObject({ name: "Daal Chana 1kg", unit_cost: 345, on_hand: 40, supplier: "Saddar Wholesale Mart" });
    expect((await forTenant(corner, (db) => listStock(db, corner.orgId, EVERYTHING, null, 50))).matching).toEqual({ products: RETAILER.products, units: RETAILER.units, value: RETAILER.value, low: RETAILER.low.length });
  });
});

describe("narrowing the list", () => {
  const skus = async (filters: Partial<StockFilters>) => (await forTenant(shop, (db) => listStock(db, shop.orgId, { ...EVERYTHING, ...filters }, null, 50))).products.map((product) => product.sku);

  it("finds products by a part of the name or of the code, whatever the capitals", async () => {
    expect(await skus({ search: "tea" })).toEqual(["TEA-BLK-950", "TEA-GRN-100"]);
    expect(await skus({ search: "tea-" })).toEqual(["TEA-BLK-950", "TEA-GRN-100"]);
    expect(await skus({ search: "POWDER" })).toEqual(["CHILLI-400", "TURM-400"]);
  });

  it("finds them by a part of the category's name, and of the supplier's", async () => {
    expect(await skus({ category: "house" })).toEqual(["SOAP-DISH-1", "DET-3", "MATCH-10"]);
    expect(await skus({ supplier: "indus" })).toEqual(["GHEE-2-5", "OIL-5L"]);
    expect(await skus({ supplier: "indus", search: "ghee" })).toEqual(["GHEE-2-5"]);
  });

  it("treats a % or a _ as the character it is, not as 'anything'", async () => {
    expect(await skus({ search: "%" })).toEqual([]);
    expect(await skus({ search: "_" })).toEqual([]);
  });

  it("leaves out a product that was switched off, unless they are asked for", async () => {
    await sql("update products set active = false where org_id = $1 and sku = 'MATCH-10'", [shop.orgId]);
    try {
      expect(await skus({ category: "household" })).toEqual(["SOAP-DISH-1", "DET-3"]);
      expect(await skus({ category: "household", includeInactive: true })).toEqual(["SOAP-DISH-1", "DET-3", "MATCH-10"]);
      // Switched off is never "low": nobody is going to reorder it.
      await sql("update products set reorder_level = 500 where org_id = $1 and sku = 'MATCH-10'", [shop.orgId]);
      expect(await skus({ onlyLow: true, includeInactive: true })).not.toContain("MATCH-10");
    } finally {
      await sql("update products set active = true, reorder_level = 20 where org_id = $1 and sku = 'MATCH-10'", [shop.orgId]);
    }
  });
});

describe("paging", () => {
  it("goes through every product once, by name, a page at a time", async () => {
    const seen: string[] = [];
    let after = null as Awaited<ReturnType<typeof listStock>>["last"];
    for (let pages = 0; pages < 10; pages++) {
      const page = await forTenant(shop, (db) => listStock(db, shop.orgId, EVERYTHING, after, 4));
      seen.push(...page.products.map((product) => product.name));
      // Every page carries the totals of the whole search, not of the page.
      expect(page.matching.products).toBe(DISTRIBUTOR.products);
      if (!page.more) break;
      after = page.last;
    }

    expect(seen).toHaveLength(DISTRIBUTOR.products);
    expect(new Set(seen).size).toBe(DISTRIBUTOR.products);
    expect(seen).toEqual([...seen].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), "en")));
  });
});

describe("one product", () => {
  it("is found by its code or by its exact name, whatever the capitals", async () => {
    for (const asked of ["TEA-GRN-100", "tea-grn-100", "Green Tea 100 Bags", "green tea 100 bags"]) {
      const found = await forTenant(shop, (db) => productDetails(db, shop.orgId, asked));
      expect("product" in found && found.product.sku, asked).toBe("TEA-GRN-100");
    }
  });

  it("comes with the orders it is still to come on, and its newest movements", async () => {
    const found = await forTenant(shop, (db) => productDetails(db, shop.orgId, "TEA-GRN-100"));
    if ("problem" in found) throw new Error(found.problem);

    // Half of the order that came in two parts is still open.
    expect(found.product.open_orders).toEqual([{ po_number: DISTRIBUTOR.partReceivedOrder, ordered_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), waiting: false, ordered: 80, arrived: 40 }]);
    expect(found.product.on_order).toBe(40);
    expect(found.product.lead_time_days).toBe(5);
    expect(found.product.recent_movements).toHaveLength(10);
    // Newest first, and the newest things that happened to it are goods out and that half delivery.
    const days = found.product.recent_movements.map((movement) => movement.moved_on);
    expect(days).toEqual([...days].sort().reverse());
    expect(found.product.recent_movements.some((movement) => movement.kind === "delivery" && movement.change === 40 && movement.po_number === DISTRIBUTOR.partReceivedOrder)).toBe(true);
  });

  it("says so, with the products that come close, when nothing fits exactly", async () => {
    const found = await forTenant(shop, (db) => productDetails(db, shop.orgId, "tea"));
    expect(found).toEqual({
      problem:
        'No product has the code or the exact name "tea". Products whose name or code contains "tea": Black Tea 950g (TEA-BLK-950), Green Tea 100 Bags (TEA-GRN-100). list_stock shows every product with its code.',
    });
    const nothing = await forTenant(shop, (db) => productDetails(db, shop.orgId, "Saffron 1g"));
    expect("problem" in nothing && nothing.problem).toContain('No product\'s name or code contains "Saffron 1g".');
  });

  it("says 'not found' in the same words for another company's product and for one nobody has", async () => {
    const theirs = await forTenant(shop, (db) => productDetails(db, shop.orgId, "MILK-1L-12"));
    const nobodys = await forTenant(shop, (db) => productDetails(db, shop.orgId, "MILK-9L-99"));
    expect("problem" in theirs && theirs.problem.replaceAll("MILK-1L-12", "X")).toBe("problem" in nobodys && nobodys.problem.replaceAll("MILK-9L-99", "X"));
  });
});

describe("finding products for a tool that writes", () => {
  it("returns them in the order they were asked for, by code or by name", async () => {
    const found = await forTenant(shop, (db) => findProducts(db, shop.orgId, ["sugar 5kg", "OIL-5L", "Matchboxes x10"]));
    expect("products" in found && found.products.map((product) => product.sku)).toEqual(["SUGAR-5", "OIL-5L", "MATCH-10"]);
    expect("products" in found && found.products[1]).toMatchObject({ name: "Cooking Oil 5L", unit: "tin", unitCost: 2680, reorderLevel: 60, active: true });
  });

  it("refuses the whole list when one of them fits no product, and says which", async () => {
    const found = await forTenant(shop, (db) => findProducts(db, shop.orgId, ["SUGAR-5", "oil", "Saffron 1g"]));
    expect("problem" in found && found.problem).toBe(
      'No product has the code or the exact name "oil", "Saffron 1g". Send each product\'s code, or its full name exactly. Products whose name or code contains "oil": Cooking Oil 5L (OIL-5L). No product\'s name or code contains "Saffron 1g". list_stock shows every product with its code.',
    );
  });

  it("refuses a product that is listed twice, also once by its code and once by its name", async () => {
    const found = await forTenant(shop, (db) => findProducts(db, shop.orgId, ["SUGAR-5", "Sugar 5kg"]));
    expect(found).toEqual({ problem: "Sugar 5kg (SUGAR-5) is listed twice. Put each product once, with the whole quantity." });
  });

  it("reads what is on hand of some products, and 0 for one that never moved", async () => {
    await sql("insert into products (org_id, product_id, sku, name, category_id, supplier_id, unit, unit_cost, reorder_level, reorder_quantity, updated_by) values ($1, 99, 'NEW-1', 'Never Moved', 1, 1, 'pack', 10, 1, 1, 'the-test')", [shop.orgId]);
    try {
      const onHand = await forTenant(shop, (db) => onHandOf(db, shop.orgId, [1, 8, 99]));
      expect([...onHand.entries()].sort((a, b) => a[0] - b[0])).toEqual([[1, 224], [8, 20], [99, 0]]);
    } finally {
      await sql("delete from products where org_id = $1 and product_id = 99", [shop.orgId]);
    }
  });
});
