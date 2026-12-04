// The tools that read the stock: list it, look at one product, and read the
// history of what moved.
//
// Like every tool here, they take no company and no user as input, and no
// SQL. Each works for the caller that the front door verified, and does its
// database work inside forTenant (see for-tenant.ts). The queries are in
// stock.ts and movements.ts, and the note for a next page in cursor.ts.

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { cursorInput, cursorSchema, whichPage, writeCursor } from "./cursor";
import { forTenant } from "./for-tenant";
import { KIND_MEANINGS, MOVEMENT_KINDS, type MovementKind, listMovements } from "./movements";
import { named, namesOfPeople } from "./people";
import { type DateRange, PERIODS, addDays, describeRange, isRealDay, rangeOf } from "./periods";
import { poName } from "./purchase-orders";
import { READS_ONLY, errorResult, result, tableAsText } from "./results";
import { money, settingsFromDatabase } from "./settings";
import { type StockRow, findProducts, listStock, productDetails } from "./stock";
import type { TenantContext } from "./tenant";
import { runTool } from "./tool-call";
import { choices, limitInputWithoutUsual, onlyTakes, partOfName, personsWords, productInput, whenInputs } from "./tool-inputs";
import { movementsPageSchema, productSchema, stockPageSchema } from "./widget-contract";
import { screenUri } from "./widgets";

const count = (value: number) => value.toLocaleString("en-US");

/** The columns of a product, as the tools write them in words. */
const STOCK_TEXT_COLUMNS = ["sku", "name", "category", "supplier", "unit", "on_hand", "on_order", "reorder_level", "low", "unit_cost", "value"];
const asTextRow = (product: StockRow) => ({ ...product, low: product.low ? "LOW" : "", active: product.active ? "" : "switched off" });

// ---------------------------------------------------------------------------
// list_stock
// ---------------------------------------------------------------------------

const LIST_STOCK_FIELDS = ["search", "category", "supplier", "only_low", "include_inactive", "limit", "cursor"];
export const USUAL_PRODUCTS_ON_A_PAGE = 20;

const day = z.string().refine(isRealDay);
const filterText = z.string().min(1).max(80);
const stockSearchSchema = z.strictObject({
  search: filterText.optional(),
  category: filterText.optional(),
  supplier: filterText.optional(),
  only_low: z.boolean().optional(),
  include_inactive: z.boolean().optional(),
});
const stockCursorSchema = cursorSchema(stockSearchSchema, z.strictObject({ name: z.string().min(1).max(80), productId: z.number().int().min(1) }), z.null());

function registerListStock(server: McpServer, tenant: TenantContext): void {
  registerAppTool(
    server,
    "list_stock",
    {
      title: "List stock",
      description:
        "List the products of the signed-in user's company with what is on hand of each, by name, one page at a time. In an app that shows screens they appear as a table on screen, with a button for the next page. Use it when the user asks what is in stock, how much of something there is, what is running low, or what the stock is worth. Each product comes with its code, its units on hand and on order, its reorder level, whether it is low, its cost and what the units on hand are worth. Narrow the list by a part of the product's name or code (search), of the category or of the supplier, or to low stock only (only_low). Every answer also has the totals of everything the search matches, so there is no need to add pages up. For one product in detail use get_product, and for what to order use open_reorder_form.",
      inputSchema: z.strictObject(
        {
          search: partOfName("search").optional().describe("Part of a product's name or of its code. Capitals do not matter."),
          category: partOfName("category").optional().describe("Part of a category's name, such as Spices."),
          supplier: partOfName("supplier").optional().describe("Part of a supplier's name."),
          only_low: z.boolean({ error: "only_low must be true or false." }).optional().describe("true: only products that are at or below their reorder level."),
          include_inactive: z.boolean({ error: "include_inactive must be true or false." }).optional().describe("true: also products the company switched off. They are left out otherwise."),
          limit: limitInputWithoutUsual(`How many products to return on a page, from 1 to 50. A first page holds ${USUAL_PRODUCTS_ON_A_PAGE} unless you say otherwise. A next page is as long as the page before it.`),
          cursor: cursorInput("list_stock"),
        },
        { error: onlyTakes("list_stock", LIST_STOCK_FIELDS, "The company always comes from the signed-in user.") },
      ),
      outputSchema: stockPageSchema,
      annotations: READS_ONLY,
      // The screen that goes with this tool: the stock table (see widgets.ts).
      _meta: { ui: { resourceUri: screenUri("stock-table") } },
    },
    (input) =>
      runTool("list_stock", tenant, async () => {
        const page = await whichPage(tenant, "list_stock", stockCursorSchema, {
          sent: { search: input.search, category: input.category, supplier: input.supplier, only_low: input.only_low, include_inactive: input.include_inactive },
          cursor: input.cursor,
          limit: input.limit,
          usual: USUAL_PRODUCTS_ON_A_PAGE,
        });
        if ("problem" in page) return errorResult(page.problem);
        const { search } = page;
        const filters = { search: search.search ?? null, category: search.category ?? null, supplier: search.supplier ?? null, onlyLow: search.only_low === true, includeInactive: search.include_inactive === true };

        // The stock and the company's currency are read in one transaction: the answer shows one moment.
        const { stock, settings } = await forTenant(tenant, async (db) => ({ stock: await listStock(db, tenant.orgId, filters, page.after, page.limit), settings: await settingsFromDatabase(db, tenant.orgId) }));

        const nextCursor = stock.more && stock.last ? await writeCursor(tenant, "list_stock", { search, fixed: null, after: stock.last, shown: page.shown + stock.products.length, limit: page.limit }) : null;
        const narrowedBy = [
          ...(filters.search ? [`name or code contains "${filters.search}"`] : []),
          ...(filters.category ? [`category contains "${filters.category}"`] : []),
          ...(filters.supplier ? [`supplier contains "${filters.supplier}"`] : []),
          ...(filters.onlyLow ? ["low stock only"] : []),
          ...(filters.includeInactive ? ["switched-off products too"] : []),
        ].join(", ");
        const of = narrowedBy ? ` (${narrowedBy})` : "";
        const { matching } = stock;

        let text: string[];
        if (matching.products === 0) {
          text = [
            `No products match${of}.`,
            narrowedBy ? "Try a wider search: a shorter part of the name, or leave a filter out." : "Your company has no products yet. A manager adds one with save_product, and its opening stock goes in with record_stock_count.",
          ];
        } else if (stock.products.length === 0) {
          text = [`No more products. All ${count(matching.products)} matching products have been shown.`];
        } else {
          const left = matching.products - page.shown - stock.products.length;
          text = [
            `Products ${page.shown + 1} to ${page.shown + stock.products.length} of ${count(matching.products)}, by name${of}:`,
            ...tableAsText({ columns: STOCK_TEXT_COLUMNS, rows: stock.products.map(asTextRow) }),
            `All ${count(matching.products)} matching products together: ${count(matching.units)} units on hand, worth ${money(matching.value, settings)} at cost. ${matching.low === 0 ? "None of them is low." : `${count(matching.low)} of them ${matching.low === 1 ? "is" : "are"} at or below ${matching.low === 1 ? "its" : "their"} reorder level.`}`,
            nextCursor ? `${count(Math.max(left, 1))} more. For the next page call list_stock with only this cursor: ${nextCursor}` : "This is the last page.",
          ];
        }

        return result(text.join("\n"), {
          products: stock.products,
          returned: stock.products.length,
          nextCursor,
          matching,
          search: { search: filters.search, category: filters.category, supplier: filters.supplier, only_low: filters.onlyLow, include_inactive: filters.includeInactive },
          currency: settings?.currency ?? null,
        });
      }),
  );
}

// ---------------------------------------------------------------------------
// get_product
// ---------------------------------------------------------------------------

function registerGetProduct(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "get_product",
    {
      title: "Get a product",
      description:
        "Show one product of the signed-in user's company in detail: what is on hand and on order, its reorder level and usual order quantity, its cost, its supplier and how long that supplier takes to deliver, the purchase orders it is still to come on, and its ten newest stock movements. Use it when the user asks about one product by its code or its full name. To find a product by a part of its name, use list_stock first.",
      inputSchema: z.strictObject({ product: productInput() }, { error: onlyTakes("get_product", ["product"], "The company always comes from the signed-in user.") }),
      outputSchema: productSchema,
      annotations: READS_ONLY,
    },
    (input) =>
      runTool("get_product", tenant, async () => {
        const { found, settings } = await forTenant(tenant, async (db) => ({ found: await productDetails(db, tenant.orgId, input.product), settings: await settingsFromDatabase(db, tenant.orgId) }));
        if ("problem" in found) return errorResult(found.problem);
        const { product } = found;
        const shown = {
          ...product,
          open_orders: product.open_orders.map((order) => ({ ...order, po_number: poName(order.po_number) })),
          recent_movements: product.recent_movements.map((movement) => ({ ...movement, po_number: movement.po_number === null ? null : poName(movement.po_number) })),
        };

        const text = [
          `${product.name} (${product.sku})${product.active ? "" : ": switched off, your company no longer stocks it"}`,
          `- Category: ${product.category}. Supplier: ${product.supplier}, which usually delivers in ${count(product.lead_time_days)} day${product.lead_time_days === 1 ? "" : "s"}.`,
          `- On hand: ${count(product.on_hand)} ${product.unit}, worth ${money(product.value, settings)} at ${money(product.unit_cost, settings)} each.`,
          `- On order: ${count(product.on_order)} ${product.unit}.`,
          `- Reorder level: ${count(product.reorder_level)}. Usual order: ${count(product.reorder_quantity)}.${product.low ? " It is LOW: at or below its reorder level." : ""}`,
          shown.open_orders.length === 0
            ? "- It is on no purchase order that still has goods to come."
            : `- Still to come: ${shown.open_orders.map((order) => `${count(order.ordered - order.arrived)} on ${order.po_number} of ${order.ordered_on}${order.waiting ? " (waiting for a manager's approval)" : ""}`).join("; ")}.`,
          shown.recent_movements.length === 0 ? "It has no stock movements yet." : "Its newest movements:",
          ...shown.recent_movements.map((movement) => {
            const what = `${movement.moved_on}  ${movement.kind}  ${movement.change > 0 ? "+" : ""}${count(movement.change)}${movement.po_number ? `  ${movement.po_number}` : ""}`;
            return movement.note ? `${what}  ${personsWords("Note", movement.note)}` : what;
          }),
        ];
        return result(text.join("\n"), { product: shown, currency: settings?.currency ?? null });
      }),
  );
}

// ---------------------------------------------------------------------------
// list_stock_movements
// ---------------------------------------------------------------------------

const LIST_MOVEMENTS_FIELDS = ["product", "kind", "period", "from_date", "to_date", "limit", "cursor"];
export const USUAL_MOVEMENTS_ON_A_PAGE = 10;

const movementSearchSchema = z.strictObject({
  product: z.string().min(1).max(80).optional(),
  kind: z.enum(MOVEMENT_KINDS).optional(),
  period: z.enum(PERIODS).optional(),
  from_date: day.optional(),
  to_date: day.optional(),
});
const movementCursorSchema = cursorSchema(
  movementSearchSchema,
  z.strictObject({ day, movement: z.number().int().min(1) }),
  // The dates and the product the search was first run with. Every page uses the same ones.
  z.strictObject({ from: day.nullable(), to: day.nullable(), productId: z.number().int().min(1).nullable(), sku: z.string().nullable() }),
);

function registerListMovements(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "list_stock_movements",
    {
      title: "List stock movements",
      description: `List what happened to the stock of the signed-in user's company, newest first, one page at a time: every delivery, every time goods went out, every correction and every count. Use it when the user asks what moved, what came in or went out, what happened to a product, or how fast something sells. Narrow the list to one product (then each movement shows that product's line only, and the totals are its units in and out), to one kind, or by time (a period, or from_date and to_date). The kinds are:\n${choices(KIND_MEANINGS)}\nEvery answer also has the totals of everything the search matches.`,
      inputSchema: z.strictObject(
        {
          product: productInput().optional(),
          kind: z.enum(MOVEMENT_KINDS, { error: `kind must be one of: ${MOVEMENT_KINDS.join(", ")}.` }).optional().describe("Only movements of this kind."),
          ...whenInputs,
          limit: limitInputWithoutUsual(`How many movements to return on a page, from 1 to 50. A first page holds ${USUAL_MOVEMENTS_ON_A_PAGE} unless you say otherwise. A next page is as long as the page before it.`),
          cursor: cursorInput("list_stock_movements"),
        },
        { error: onlyTakes("list_stock_movements", LIST_MOVEMENTS_FIELDS, "The company always comes from the signed-in user.") },
      ),
      outputSchema: movementsPageSchema,
      annotations: READS_ONLY,
    },
    (input) =>
      runTool("list_stock_movements", tenant, async () => {
        const page = await whichPage(tenant, "list_stock_movements", movementCursorSchema, {
          sent: { product: input.product, kind: input.kind, period: input.period, from_date: input.from_date, to_date: input.to_date },
          cursor: input.cursor,
          limit: input.limit,
          usual: USUAL_MOVEMENTS_ON_A_PAGE,
        });
        if ("problem" in page) return errorResult(page.problem);
        const { search } = page;

        // The dates are worked out once, on the first page, and kept in the cursor.
        let range: DateRange;
        if (page.fixed) {
          range = { from: page.fixed.from, to: page.fixed.to };
        } else {
          const when = rangeOf(search, new Date());
          if ("problem" in when) return errorResult(when.problem);
          range = when.range;
        }
        const kind: MovementKind | null = search.kind ?? null;

        const read = await forTenant(tenant, async (db) => {
          // The product, by its code or name, on the first page. A next page uses the product the first one found.
          let product: { productId: number; sku: string } | null = page.fixed?.productId && page.fixed.sku ? { productId: page.fixed.productId, sku: page.fixed.sku } : null;
          if (!page.fixed && search.product !== undefined) {
            const found = await findProducts(db, tenant.orgId, [search.product]);
            if ("problem" in found) return found;
            product = found.products[0] ? { productId: found.products[0].productId, sku: found.products[0].sku } : null;
          }
          return { product, movements: await listMovements(db, tenant.orgId, { kind, range, productId: product?.productId ?? null }, page.after, page.limit) };
        });
        if ("problem" in read) return errorResult(read.problem);
        const { product, movements } = read;
        const nameOf = await namesOfPeople(tenant);

        const nextCursor =
          movements.more && movements.last
            ? await writeCursor(tenant, "list_stock_movements", {
                search,
                fixed: { from: range.from, to: range.to, productId: product?.productId ?? null, sku: product?.sku ?? null },
                after: movements.last,
                shown: page.shown + movements.movements.length,
                limit: page.limit,
              })
            : null;

        const shown = movements.movements.map((movement) => ({
          ...movement,
          po_number: movement.po_number === null ? null : poName(movement.po_number),
          recorded_by: nameOf(movement.recorded_by),
        }));
        const narrowedBy = [describeRange(range), ...(product ? [`product ${product.sku}`] : []), ...(kind ? [`kind ${kind}`] : [])].join(", ");
        const { matching } = movements;

        let text: string[];
        if (matching.movements === 0) {
          text = [`No stock movements match (${narrowedBy}).`, range.from || range.to || product || kind ? "Try a wider search: a longer time, or leave a filter out." : "Your company has recorded no stock movements yet."];
        } else if (shown.length === 0) {
          text = [`No more movements. All ${count(matching.movements)} matching movements have been shown.`];
        } else {
          const left = matching.movements - page.shown - shown.length;
          text = [
            `Movements ${page.shown + 1} to ${page.shown + shown.length} of ${count(matching.movements)}, newest first (${narrowedBy}):`,
            ...shown.flatMap((movement) => {
              const head = `#${movement.movement}  ${movement.moved_on}  ${movement.kind}${movement.po_number ? `  ${movement.po_number}, delivery note ${movement.delivery_note}` : ""}  by ${named(movement.recorded_by)}`;
              const lines = movement.lines.map((line) => `    ${line.change > 0 ? "+" : ""}${count(line.change)} ${line.unit}  ${line.name} (${line.sku})`);
              const more = movement.lines_in_all > movement.lines.length ? [`    and ${count(movement.lines_in_all - movement.lines.length)} more product${movement.lines_in_all - movement.lines.length === 1 ? "" : "s"}`] : [];
              return [head, ...(movement.note ? [`    ${personsWords("Note", movement.note)}`] : []), ...lines, ...more];
            }),
            `All ${count(matching.movements)} matching movements together: ${count(matching.units_in)} units in, ${count(matching.units_out)} units out${product ? ` of ${product.sku}` : ""}.`,
            nextCursor ? `${count(Math.max(left, 1))} more. For the next page call list_stock_movements with only this cursor: ${nextCursor}` : "This is the last page.",
          ];
        }

        return result(text.join("\n"), {
          movements: shown,
          returned: shown.length,
          nextCursor,
          matching,
          search: { product: product?.sku ?? null, kind, from_date: range.from, to_date: range.to ? addDays(range.to, -1) : null },
        });
      }),
  );
}

/** Registers the tools that read the stock on a server, for the caller a request was verified for. */
export function registerStockTools(server: McpServer, tenant: TenantContext): void {
  registerListStock(server, tenant);
  registerGetProduct(server, tenant);
  registerListMovements(server, tenant);
}
