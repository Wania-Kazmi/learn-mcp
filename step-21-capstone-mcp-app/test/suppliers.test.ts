// The suppliers module (src/suppliers.ts) on its own: listing suppliers,
// finding one from what was typed, and saving one. Called the way a tool
// does, inside forTenant.

import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/for-tenant";
import { findSupplier, listSuppliers, saveSupplier } from "../src/suppliers";
import type { TenantContext } from "../src/tenant";
import { seedCompany, sql, tenantFor } from "./sales-db";

const shop: TenantContext = tenantFor("suppliers-test-distributor", { userId: "the-manager" });
const corner: TenantContext = tenantFor("suppliers-test-retailer");

const stored = (orgId: string, name: string) =>
  sql("select name, contact_name, phone, city, lead_time_days, minimum_order::float8 as minimum_order, payment_terms, note, active, updated_by from suppliers where org_id = $1 and lower(name) = lower($2)", [orgId, name]);

beforeAll(async () => {
  await seedCompany(shop.orgId);
  await seedCompany(corner.orgId, { sample: "retailer" });
});

describe("listing suppliers", () => {
  it("lists the company's suppliers by name, with their products and the orders that still have goods to come", async () => {
    const { suppliers, more } = await forTenant(shop, (db) => listSuppliers(db, shop.orgId, null, false));

    expect(more).toBe(false);
    expect(suppliers.map((supplier) => [supplier.name, supplier.products, supplier.open_orders])).toEqual([
      ["Clifton Household Supplies", 3, 0],
      // No order of ghee is open: the one that was cancelled does not count.
      ["Indus Oil Traders", 2, 0],
      ["Khyber Spice House", 3, 1],
      ["Margalla Tea Importers", 3, 1],
      ["Ravi Rice Mills", 4, 1],
    ]);
    expect(suppliers[4]).toEqual({
      name: "Ravi Rice Mills",
      contact_name: "Imran Qureshi",
      phone: "042 5550 141",
      city: "Lahore",
      lead_time_days: 4,
      minimum_order: 100_000,
      payment_terms: "30 days",
      note: "Delivers on Tuesdays and Fridays only.",
      active: true,
      products: 4,
      open_orders: 1,
    });
  });

  it("narrows by a part of the name, and leaves out a supplier that was switched off unless asked", async () => {
    const names = async (search: string | null, inactiveToo = false) => (await forTenant(shop, (db) => listSuppliers(db, shop.orgId, search, inactiveToo))).suppliers.map((supplier) => supplier.name);
    expect(await names("RA")).toEqual(["Indus Oil Traders", "Ravi Rice Mills"]);
    await sql("update suppliers set active = false where org_id = $1 and name = 'Indus Oil Traders'", [shop.orgId]);
    try {
      expect(await names("RA")).toEqual(["Ravi Rice Mills"]);
      expect(await names("RA", true)).toEqual(["Indus Oil Traders", "Ravi Rice Mills"]);
    } finally {
      await sql("update suppliers set active = true where org_id = $1 and name = 'Indus Oil Traders'", [shop.orgId]);
    }
  });

  it("shows each company its own supplier of a name both have", async () => {
    const [ours, theirs] = [await forTenant(shop, (db) => findSupplier(db, shop.orgId, "clifton household supplies")), await forTenant(corner, (db) => findSupplier(db, corner.orgId, "Clifton Household Supplies"))];
    expect("supplier" in ours && ours.supplier).toMatchObject({ name: "Clifton Household Supplies", lead_time_days: 1, supplierId: 5 });
    expect("supplier" in theirs && theirs.supplier).toMatchObject({ name: "Clifton Household Supplies", lead_time_days: 2, supplierId: 3 });
  });

  it("says so, with the suppliers that come close, when no supplier has that exact name", async () => {
    expect(await forTenant(shop, (db) => findSupplier(db, shop.orgId, "Ravi"))).toEqual({
      problem: 'No supplier is named "Ravi". Send the supplier\'s full name exactly. Suppliers whose name contains "Ravi": "Ravi Rice Mills". list_suppliers shows them all.',
    });
    // The corner shop's supplier: for this company it is a name nobody has.
    const theirs = await forTenant(shop, (db) => findSupplier(db, shop.orgId, "Saddar Wholesale Mart"));
    expect("problem" in theirs && theirs.problem).toContain('No supplier\'s name contains "Saddar Wholesale Mart".');
  });
});

describe("saving a supplier", () => {
  it("adds a supplier, numbered as the company's next one, and says who did", async () => {
    const outcome = await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Bolan Dates Co", city: "Quetta", lead_time_days: 8, payment_terms: "Cash on delivery" }), "write");

    expect(outcome).toEqual({
      added: true,
      supplier: { name: "Bolan Dates Co", contact_name: null, phone: null, city: "Quetta", lead_time_days: 8, minimum_order: null, payment_terms: "Cash on delivery", note: null, active: true },
    });
    expect(await sql("select supplier_id, updated_by from suppliers where org_id = $1 and name = 'Bolan Dates Co'", [shop.orgId])).toEqual([{ supplier_id: 6, updated_by: "the-manager" }]);
  });

  it("asks for the lead time before it adds a supplier", async () => {
    expect(await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Hunza Dry Fruit" }), "write")).toEqual({
      problem: 'No supplier is named "Hunza Dry Fruit" yet. To add it, also send lead_time_days: how many days usually pass between ordering and the delivery (0 for the same day).',
    });
    expect(await stored(shop.orgId, "Hunza Dry Fruit")).toEqual([]);
  });

  it("changes only the fields that were sent, and clears one that is sent as null", async () => {
    const outcome = await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "margalla tea importers", lead_time_days: 3, minimum_order: null, note: "Asks for payment before unloading." }), "write");

    expect("supplier" in outcome && outcome.added).toBe(false);
    expect(await stored(shop.orgId, "Margalla Tea Importers")).toEqual([
      // The name keeps its own capitals, and what was not sent is as it was.
      { name: "Margalla Tea Importers", contact_name: "Hira Abbasi", phone: "051 5550 193", city: "Islamabad", lead_time_days: 3, minimum_order: null, payment_terms: "30 days", note: "Asks for payment before unloading.", active: true, updated_by: "the-manager" },
    ]);
  });

  it("switches a supplier off and on again", async () => {
    await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Bolan Dates Co", active: false }), "write");
    expect((await stored(shop.orgId, "Bolan Dates Co"))[0]).toMatchObject({ active: false, city: "Quetta" });
    await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Bolan Dates Co", active: true }), "write");
    expect((await stored(shop.orgId, "Bolan Dates Co"))[0]).toMatchObject({ active: true });
  });

  it("renames a supplier, and refuses a name another supplier has", async () => {
    const renamed = await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Bolan Dates Co", new_name: "Bolan Dates & Dry Fruit" }), "write");
    expect("supplier" in renamed && renamed.supplier.name).toBe("Bolan Dates & Dry Fruit");
    expect(await stored(shop.orgId, "Bolan Dates Co")).toEqual([]);

    expect(await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Bolan Dates & Dry Fruit", new_name: "RAVI RICE MILLS" }), "write")).toEqual({
      problem: 'Another supplier is already named "Ravi Rice Mills". Two suppliers cannot share a name.',
    });
    // The same name in other capitals is the same supplier: it may be saved.
    const recased = await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Bolan Dates & Dry Fruit", new_name: "BOLAN Dates & Dry Fruit" }), "write");
    expect("supplier" in recased && recased.supplier.name).toBe("BOLAN Dates & Dry Fruit");
  });

  it("says so when there is nothing to change, or nothing to rename", async () => {
    expect(await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Ravi Rice Mills" }), "write")).toEqual({
      problem: 'Nothing to change: send at least one field of "Ravi Rice Mills" with its new value.',
    });
    expect(await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Nobody Traders", new_name: "Somebody Traders" }), "write")).toEqual({
      problem: 'No supplier is named "Nobody Traders", so there is nothing to rename. To add a supplier, send its name as name and leave new_name out.',
    });
  });

  it("changes one company's supplier and leaves the other company's supplier of the same name alone", async () => {
    await forTenant(shop, (db) => saveSupplier(db, shop.orgId, shop.userId, { name: "Clifton Household Supplies", phone: "021 5550 999" }), "write");
    expect((await stored(shop.orgId, "Clifton Household Supplies"))[0]?.phone).toBe("021 5550 999");
    expect((await stored(corner.orgId, "Clifton Household Supplies"))[0]).toMatchObject({ phone: "021 5550 126", updated_by: "sample-data" });
  });
});
