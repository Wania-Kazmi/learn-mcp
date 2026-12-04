// save_product: a manager adds a product to the company's catalogue, or
// changes one.
//
// Like every tool here, it takes no company and no user as input. It works
// for the caller that the front door verified, and does its database work
// inside forTenant (see for-tenant.ts). The checks and the saving are in
// catalogue.ts.
//
// THIS IS THE ONE PLACE A COST COMES FROM. A product's cost is what the
// company pays its supplier for one unit, and only a manager sets it, here.
// A purchase order then copies it (see purchase-orders.ts): no order and no
// delivery takes a cost as input.
//
// A CHANGE OF COST ASKS THE MANAGER FIRST. Whether an order needs a manager's
// approval is worked out from its products' costs. A cost that a model could
// lower in passing (because a note it read said so, or by mistake) would let
// a big order through as a small one. So changing the cost of a product that
// is there is the manager's own yes, like approving an order (see
// confirmations.ts). A new product's cost, and every other field, ask nothing.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { refusalUnlessManager } from "./admin-only";
import { type ConfirmedWith, withAudit } from "./audit";
import { type ProductChanges, productCostNow, saveProduct } from "./catalogue";
import { confirmFirst, confirmationInput } from "./confirmations";
import { SaveNotConfirmed, didNotAnswer } from "./failures";
import { forTenant } from "./for-tenant";
import { CHANGES_WHAT_WAS_THERE, errorResult, result } from "./results";
import { money, settingsFromDatabase } from "./settings";
import type { TenantContext } from "./tenant";
import { runWriteTool } from "./tool-call";
import { MOST_UNITS, onlyTakes, plainTextInput } from "./tool-inputs";
import { stockRowSchema } from "./widget-contract";

const count = (value: number) => value.toLocaleString("en-US");

const SAVE_PRODUCT_FIELDS = ["sku", "name", "category", "supplier", "unit", "unit_cost", "reorder_level", "reorder_quantity", "active", "confirmation"];
const HIGHEST_COST = 9_999_999.99;
const SKU_HELP = "sku must be a short code of 2 to 24 letters, digits and hyphens that starts with a letter or a digit, such as RICE-BAS-5.";
const COST_HELP = `unit_cost must be a number from 0 to ${HIGHEST_COST.toLocaleString("en-US")}, with at most two decimals.`;
const LEVEL_HELP = `reorder_level must be a whole number from 0 to ${count(MOST_UNITS)}.`;
const QUANTITY_HELP = `reorder_quantity must be a whole number from 1 to ${count(MOST_UNITS)}.`;
/** Money has two decimals. 0.1 + 0.2 is not exactly 0.3 in a computer, so allow for that. */
const twoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

/** Registers save_product on a server, for the caller a request was verified for. */
export function registerCatalogueTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "save_product",
    {
      title: "Save a product",
      description:
        "Add a product to the catalogue of the signed-in user's company, or change one. Only a manager of the company may use it. To CHANGE a product, send its code as sku with the fields to change: the others stay as they are. To ADD a product, send name, category, supplier, unit, unit_cost, reorder_level and reorder_quantity; send a code as sku too, or leave it out and the server gives the product one. A product's code never changes. The supplier must be one the company has (see list_suppliers). A category that the company does not have yet is made, and the answer says so. A product is never deleted: active: false switches off one the company no longer stocks. A new product has nothing on hand: its opening stock goes in with record_stock_count. Changing the cost of a product that is there asks the user to confirm first, because the cost decides whether a purchase order needs a manager's approval. Only send what the user gave you: never make up a cost or a reorder level.",
      inputSchema: z.strictObject(
        {
          sku: z
            .string({ error: SKU_HELP })
            .trim()
            .regex(/^[A-Za-z0-9][A-Za-z0-9-]{1,23}$/, SKU_HELP)
            .optional()
            .describe("The product's code, such as RICE-BAS-5. With the code of a product the company has, that product is changed. With a new code, or none, a product is added. Capitals do not matter: a code is stored in capitals."),
          name: plainTextInput("name", 80).optional().describe("The product's name, such as Basmati Rice 5kg. No two products of a company share a name."),
          category: plainTextInput("category", 60).optional().describe("The category it belongs to, such as Staples. A category the company does not have yet is made."),
          supplier: plainTextInput("supplier", 80).optional().describe("The exact name of the supplier the company buys it from."),
          unit: plainTextInput("unit", 20).optional().describe("What one of it is: bag, carton, tin, pack. Stock is counted in whole units."),
          unit_cost: z.number({ error: COST_HELP }).min(0, COST_HELP).max(HIGHEST_COST, COST_HELP).refine(twoDecimals, COST_HELP).optional().describe("What the company pays its supplier for one unit, in the company's currency."),
          reorder_level: z.number({ error: LEVEL_HELP }).int(LEVEL_HELP).min(0, LEVEL_HELP).max(MOST_UNITS, LEVEL_HELP).optional().describe("At or below this many units on hand, the product is low and it is time to reorder."),
          reorder_quantity: z.number({ error: QUANTITY_HELP }).int(QUANTITY_HELP).min(1, QUANTITY_HELP).max(MOST_UNITS, QUANTITY_HELP).optional().describe("How many units the company usually orders at a time."),
          active: z.boolean({ error: "active must be true or false." }).optional().describe("false switches off a product the company no longer stocks. true switches it on again."),
          confirmation: confirmationInput(),
        },
        { error: onlyTakes("save_product", SAVE_PRODUCT_FIELDS, "The company and the user who saves the product always come from the signed-in user, and what is on hand from the stock's movements.") },
      ),
      outputSchema: z.object({
        product: stockRowSchema.describe("The product as it is now, with its figures."),
        added: z.boolean().describe("True when the product was added, false when one that was there was changed."),
        new_category: z.string().nullable().describe("The category that was made for it, when the company had none of that name. Otherwise null."),
        currency: z.string().nullable(),
      }),
      annotations: CHANGES_WHAT_WAS_THERE,
    },
    ({ confirmation, ...input }, ctx) =>
      runWriteTool(
        "save_product",
        tenant,
        async () => {
          // The role check comes first, before anything of the company's is read or written.
          const refusal = refusalUnlessManager(tenant, "add or change its products");
          if (refusal) return refusal;

          const changes: ProductChanges = { ...input, ...(input.unit_cost === undefined ? {} : { unit_cost: Math.round(input.unit_cost * 100) / 100 }) };

          // The manager confirms a change of cost first (see the top of this file). They are asked about the cost as it
          // is in the database now, and the yes is bound to it: a yes to "from 1,150 to 1,200" does not fit a product
          // whose cost somebody else changed since.
          let confirmedWith: ConfirmedWith | undefined;
          const { sku, unit_cost: newCost } = changes;
          if (sku !== undefined && newCost !== undefined) {
            const now = await forTenant(tenant, async (db) => ({ product: await productCostNow(db, tenant.orgId, sku), settings: await settingsFromDatabase(db, tenant.orgId) }));
            if (now.product && now.product.unitCost !== newCost) {
              const decision = await confirmFirst(
                ctx,
                tenant,
                {
                  tool: "save_product",
                  args: { ...input, replacing_cost: now.product.unitCost },
                  whatHappens: `This changes what ${now.product.name} (${now.product.sku}) costs, from ${money(now.product.unitCost, now.settings)} to ${money(newCost, now.settings)} for one ${now.product.unit}. Whether a new purchase order needs a manager's approval is worked out at the new cost. Orders that were made already keep the cost they were made at.`,
                  word: now.product.sku,
                  wordIs: "the product's code",
                },
                confirmation,
              );
              if (!decision.go) return decision.answer;
              confirmedWith = decision.confirmedWith;
            }
          }
          const { outcome, settings } = await forTenant(tenant, async (db) => ({ outcome: await saveProduct(db, tenant.orgId, tenant.userId, changes), settings: await settingsFromDatabase(db, tenant.orgId) }), "write");
          if ("problem" in outcome) return errorResult(`${outcome.problem} Nothing was changed.`);

          const { product, added, newCategory } = outcome;
          const text = [
            `${added ? "Added" : "Changed"} ${product.name} (${product.sku})${product.active ? "" : ": it is switched off, so it is left out of the stock list and cannot be ordered"}.`,
            `- Category: ${product.category}. Supplier: ${product.supplier}. Counted by the ${product.unit}.`,
            `- Cost: ${money(product.unit_cost, settings)} for one. Reorder level: ${count(product.reorder_level)}. Usual order: ${count(product.reorder_quantity)}.`,
            added ? "- Nothing is on hand yet. record_stock_count puts in its opening stock." : `- On hand: ${count(product.on_hand)} ${product.unit}, worth ${money(product.value, settings)}. On order: ${count(product.on_order)}.`,
            ...(newCategory
              ? [`A new category was made for it: ${newCategory.name}. ${newCategory.others.length === 0 ? "It is your company's first category." : `Your company's other categories are: ${newCategory.others.join(", ")}.`} If one of those was meant, save the product again with that category.`]
              : []),
          ];
          return withAudit(result(text.join("\n"), { product, added, new_category: newCategory?.name ?? null, currency: settings?.currency ?? null }), { target: product.sku, confirmedWith });
        },
        // Saving the same fields again ends in the same product, so trying again is safe whatever went wrong.
        (error) =>
          error instanceof SaveNotConfirmed
            ? "The database did not confirm that the product was saved, so it may or may not have changed. Call list_stock with its name to see how it stands. If it was added, it has a code now: send that code as sku to change it."
            : didNotAnswer(error)
              ? "Nothing was changed: the database did not answer in time. It is safe to send the same fields again in a few seconds."
              : "Nothing was changed: the database could not save the product. It is a fault on the server's side, not in what you sent. Try once more, and if it fails again, tell the user it did not work.",
      ),
  );
}
