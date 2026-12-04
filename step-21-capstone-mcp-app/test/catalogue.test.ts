// The catalogue module (src/catalogue.ts) on its own: adding a product and
// changing one. Called the way a tool does, inside forTenant.

import { beforeAll, describe, expect, it } from "vitest";
import { type ProductChanges, saveProduct } from "../src/catalogue";
import { forTenant } from "../src/for-tenant";
import type { TenantContext } from "../src/tenant";
import { seedCompany, sql, tenantFor } from "./sales-db";

const shop: TenantContext = tenantFor("catalogue-test-distributor", { userId: "the-manager" });
const corner: TenantContext = tenantFor("catalogue-test-retailer", { userId: "the-owner" });

const save = (tenant: TenantContext, changes: ProductChanges) => forTenant(tenant, (db) => saveProduct(db, tenant.orgId, tenant.userId, changes), "write");
const problemOf = async (tenant: TenantContext, changes: ProductChanges): Promise<string> => {
  const outcome = await save(tenant, changes);
  return "problem" in outcome ? outcome.problem : "(it was saved)";
};
const productsOf = async (orgId: string): Promise<number> => Number((await sql("select count(*)::int as n from products where org_id = $1", [orgId]))[0]?.n);
const SALT: ProductChanges = { name: "Iodised Salt 800g", category: "Staples", supplier: "Ravi Rice Mills", unit: "pack", unit_cost: 45, reorder_level: 30, reorder_quantity: 100 };

beforeAll(async () => {
  await seedCompany(shop.orgId);
  await seedCompany(corner.orgId, { sample: "retailer" });
});

describe("adding a product", () => {
  it("adds it with the code that was sent, numbered as the company's next product, with nothing on hand", async () => {
    const outcome = await save(shop, { ...SALT, sku: "salt-800" });

    expect(outcome).toEqual({
      added: true,
      newCategory: null,
      product: {
        sku: "SALT-800",
        name: "Iodised Salt 800g",
        category: "Staples",
        supplier: "Ravi Rice Mills",
        unit: "pack",
        on_hand: 0,
        on_order: 0,
        reorder_level: 30,
        reorder_quantity: 100,
        // Nothing on hand is at or below any reorder level.
        low: true,
        unit_cost: 45,
        value: 0,
        active: true,
      },
    });
    expect(await sql("select product_id, updated_by from products where org_id = $1 and sku = 'SALT-800'", [shop.orgId])).toEqual([{ product_id: 16, updated_by: "the-manager" }]);
  });

  it("gives a product that was sent no code the company's own, and the next free one when that is taken", async () => {
    const first = await save(shop, { ...SALT, name: "Pink Salt 1kg" });
    expect("product" in first && first.product.sku).toBe("P-0017");
    // Somebody has used the next code by hand.
    await save(shop, { ...SALT, name: "Rock Salt 1kg", sku: "P-0019" });
    const second = await save(shop, { ...SALT, name: "Sea Salt 500g" });
    expect("product" in second && second.product.sku).toBe("P-0019-2");
  });

  it("makes a category when the company has none of that name, and says so with the others", async () => {
    const outcome = await save(shop, { ...SALT, name: "Dates 500g", sku: "DATES-500", category: "Dry Fruit" });
    expect("product" in outcome && outcome.newCategory).toEqual({ name: "Dry Fruit", others: ["Household", "Oil & Ghee", "Spices", "Staples", "Tea & Drinks"] });
    // The next product under it finds it, whatever the capitals, and makes no second one.
    const next = await save(shop, { ...SALT, name: "Almonds 250g", sku: "ALM-250", category: "dry fruit" });
    expect("product" in next && next.newCategory).toBeNull();
    expect("product" in next && next.product.category).toBe("Dry Fruit");
    expect(await sql("select count(*)::int as n from categories where org_id = $1", [shop.orgId])).toEqual([{ n: 6 }]);
  });

  it("says which fields a new product still needs", async () => {
    expect(await problemOf(shop, { name: "Vinegar 500ml", unit: "bottle" })).toBe(
      "To add a product, also send: category, supplier, unit_cost, reorder_level, reorder_quantity. To change a product instead, send its code as sku: list_stock shows every product with its code.",
    );
    expect(await problemOf(shop, { sku: "vin-500", unit_cost: 90 })).toBe(
      "No product has the code VIN-500 yet. To add it, also send: name, category, supplier, unit, reorder_level, reorder_quantity. To change a product instead, send its code as sku: list_stock shows every product with its code.",
    );
  });

  it("refuses a name another product has, a supplier the company does not have, and one that was switched off", async () => {
    const products = await productsOf(shop.orgId);
    expect(await problemOf(shop, { ...SALT, name: "BASMATI RICE 5KG" })).toBe(
      'A product named "Basmati Rice 5kg" is there already, with the code RICE-BAS-5. To change it, send that code as sku. Two products cannot share a name.',
    );
    expect(await problemOf(shop, { ...SALT, name: "Vinegar 500ml", supplier: "Saddar Wholesale Mart" })).toContain('No supplier is named "Saddar Wholesale Mart".');
    await sql("update suppliers set active = false where org_id = $1 and name = 'Khyber Spice House'", [shop.orgId]);
    try {
      expect(await problemOf(shop, { ...SALT, name: "Vinegar 500ml", supplier: "Khyber Spice House" })).toBe(
        "Khyber Spice House is switched off: your company no longer buys from it. Switch it on again with save_supplier, or name another supplier.",
      );
    } finally {
      await sql("update suppliers set active = true where org_id = $1 and name = 'Khyber Spice House'", [shop.orgId]);
    }
    expect(await productsOf(shop.orgId)).toBe(products);
  });
});

describe("changing a product", () => {
  it("changes only the fields that were sent, for the product with that code", async () => {
    const outcome = await save(shop, { sku: "oil-5l", unit_cost: 2750, reorder_level: 70 });

    expect("product" in outcome && outcome.added).toBe(false);
    expect("product" in outcome && outcome.product).toMatchObject({ sku: "OIL-5L", name: "Cooking Oil 5L", unit: "tin", unit_cost: 2750, reorder_level: 70, reorder_quantity: 150, on_hand: 100, value: 275_000, supplier: "Indus Oil Traders" });
    expect(await sql("select updated_by from products where org_id = $1 and sku = 'OIL-5L'", [shop.orgId])).toEqual([{ updated_by: "the-manager" }]);
  });

  it("renames a product, moves it to another supplier and category, and switches it off and on", async () => {
    const moved = await save(shop, { sku: "MATCH-10", name: "Safety Matches x10", supplier: "Ravi Rice Mills", category: "Staples" });
    expect("product" in moved && moved.product).toMatchObject({ name: "Safety Matches x10", supplier: "Ravi Rice Mills", category: "Staples", on_hand: 103 });

    const off = await save(shop, { sku: "MATCH-10", active: false });
    // Switched off with stock on the shelf: the stock is still there, and it is never "low".
    expect("product" in off && off.product).toMatchObject({ active: false, on_hand: 103, low: false });
    const on = await save(shop, { sku: "MATCH-10", active: true });
    expect("product" in on && on.product.active).toBe(true);
  });

  it("refuses a name another product has, and lets a product keep its own name in other capitals", async () => {
    expect(await problemOf(shop, { sku: "SUGAR-5", name: "daal chana 1kg" })).toBe('Another product is already named "Daal Chana 1kg" (code DAAL-CH-1). Two products cannot share a name.');
    const recased = await save(shop, { sku: "SUGAR-5", name: "SUGAR 5kg" });
    expect("product" in recased && recased.product.name).toBe("SUGAR 5kg");
  });

  it("says so when there is nothing to change", async () => {
    expect(await problemOf(shop, { sku: "DET-3" })).toBe("Nothing to change: send at least one field of Laundry Detergent 3kg (DET-3) with its new value.");
  });

  it("changes one company's product and leaves the other company's product of the same code alone", async () => {
    await save(shop, { sku: "DAAL-CH-1", unit_cost: 333 });
    expect(await sql("select org_id, unit_cost::int as cost from products where sku = 'DAAL-CH-1' and org_id in ($1, $2) order by cost", [shop.orgId, corner.orgId])).toEqual([
      { org_id: shop.orgId, cost: 333 },
      { org_id: corner.orgId, cost: 345 },
    ]);
    // And a code only the other company has is, here, a new product: the tool asks for its fields.
    expect(await problemOf(shop, { sku: "MILK-1L-12", unit_cost: 1 })).toContain("No product has the code MILK-1L-12 yet.");
  });
});
