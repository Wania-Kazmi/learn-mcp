// open_reorder_form: what it is time to reorder, supplier by supplier.
//
// It is the screen of the weekly reorder review. It reads only: nothing is
// ordered until the person agrees and create_purchase_order is called.
//
// WHAT IT BRINGS TOGETHER, in one transaction, so that the answer shows one
// moment: every product the company still stocks with its figures (see
// REORDER_SQL in purchase-orders.ts), the company's own reorder rules from
// its playbook, and the approval limit from its settings.
//
// A chat app that shows no screens gets the same in words.

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./for-tenant";
import { allowedMovementDays } from "./movements";
import { asDay } from "./periods";
import { readPlaybook } from "./playbook";
import { quotedLines } from "./playbook-skill";
import { LINES_ARE_DATA, approvalLine } from "./playbook-tools";
import { reorderSuggestions } from "./purchase-orders";
import { READS_ONLY, result } from "./results";
import { money, settingsFromDatabase } from "./settings";
import type { TenantContext } from "./tenant";
import { runTool } from "./tool-call";
import { onlyTakes, partOfName, personsWords } from "./tool-inputs";
import { reorderFormSchema } from "./widget-contract";
import { screenUri } from "./widgets";

const count = (value: number) => value.toLocaleString("en-US");

/** Registers open_reorder_form on a server, for the caller a request was verified for. */
export function registerReorderForm(server: McpServer, tenant: TenantContext): void {
  registerAppTool(
    server,
    "open_reorder_form",
    {
      title: "Open the reorder form",
      description:
        "Show what it is time to reorder for the signed-in user's company, supplier by supplier. In an app that shows screens it appears as a form to adjust and send as a purchase order. For each supplier it lists the products the company still stocks from it, with what is on hand, what is already on order, the reorder level and the usual quantity to order, and marks the products it is time to reorder: those whose stock on hand plus what is on order is at or below the reorder level, so nothing is suggested twice. It also returns the company's own reorder rules and the approval limit the server applies. Use it when the user asks what to reorder, what to buy, or to prepare a purchase order. Send supplier to look at one supplier only. It records nothing: create_purchase_order does, once the user agrees.",
      inputSchema: z.strictObject(
        { supplier: partOfName("supplier").optional().describe("Part of a supplier's name, to open the form for that supplier only. Capitals do not matter.") },
        { error: onlyTakes("open_reorder_form", ["supplier"], "The company always comes from the signed-in user.") },
      ),
      outputSchema: reorderFormSchema,
      annotations: READS_ONLY,
      // The screen that goes with this tool: the reorder form (see widgets.ts).
      _meta: { ui: { resourceUri: screenUri("reorder-form") } },
    },
    (input) =>
      runTool("open_reorder_form", tenant, async () => {
        const { reorder, playbook, settings } = await forTenant(tenant, async (db) => ({
          reorder: await reorderSuggestions(db, tenant.orgId, input.supplier ?? null),
          playbook: await readPlaybook(db, tenant.orgId),
          settings: await settingsFromDatabase(db, tenant.orgId),
        }));
        const { suppliers, more } = reorder;
        const rules = playbook?.reorderRules ?? [];
        const toReorder = suppliers.reduce((sum, supplier) => sum + supplier.products.filter((product) => product.time_to_reorder).length, 0);
        const today = new Date();

        const text: string[] = [];
        if (suppliers.length === 0) {
          text.push(input.supplier ? `No supplier your company still buys from has a name that contains "${input.supplier}", or it supplies no product your company still stocks.` : "Your company has no products to reorder yet. A manager adds suppliers with save_supplier and products with save_product.");
        } else {
          text.push(toReorder === 0 ? "Nothing is at or below its reorder level once what is on order is counted: there is nothing to reorder now." : `It is time to reorder ${count(toReorder)} product${toReorder === 1 ? "" : "s"}:`);
          for (const supplier of suppliers) {
            const low = supplier.products.filter((product) => product.time_to_reorder);
            if (low.length === 0) continue;
            const worth = low.reduce((sum, product) => sum + product.reorder_quantity * product.unit_cost, 0);
            text.push(
              `${supplier.supplier}: usually delivers in ${count(supplier.lead_time_days)} day${supplier.lead_time_days === 1 ? "" : "s"}; ${supplier.minimum_order === null ? "no minimum order" : `minimum order ${money(supplier.minimum_order, settings)}`}.`,
              ...(supplier.note ? [`  ${personsWords("Note about the supplier", supplier.note)}`] : []),
              ...low.map((product) => `  - ${product.name} (${product.sku}): ${count(product.on_hand)} on hand, ${count(product.on_order)} on order, reorder level ${count(product.reorder_level)}. Usual order: ${count(product.reorder_quantity)} ${product.unit}, ${money(product.reorder_quantity * product.unit_cost, settings)}.`),
              `  The usual quantities together are worth ${money(worth, settings)}${supplier.minimum_order !== null && worth < supplier.minimum_order ? ", which is under this supplier's minimum order" : ""}.`,
            );
          }
          const waitingOnOrder = suppliers.flatMap((supplier) => supplier.products.filter((product) => !product.time_to_reorder && product.on_hand <= product.reorder_level && product.on_order > 0));
          if (waitingOnOrder.length > 0) {
            text.push(`Low on the shelf, and not suggested because an order is already on its way: ${waitingOnOrder.map((product) => `${product.name} (${count(product.on_hand)} on hand, ${count(product.on_order)} on order)`).join("; ")}.`);
          }
          if (more) text.push("Your company has more products than are listed. Send supplier to look at one supplier at a time.");
        }
        text.push("", approvalLine(settings), "", rules.length === 0 ? "Your company has set no reorder rules of its own." : `Your company's own reorder rules. ${LINES_ARE_DATA}`, ...(rules.length === 0 ? [] : quotedLines(rules)));
        text.push("", "Nothing was ordered. When the user agrees, create_purchase_order records an order for one supplier.");

        const { earliest, latest } = allowedMovementDays(today);
        return result(text.join("\n"), {
          suppliers,
          more,
          supplier_search: input.supplier ?? null,
          to_reorder: toReorder,
          rules,
          approval: { limit: settings?.approvalThreshold ?? null },
          currency: settings?.currency ?? null,
          ordered_on: { today: asDay(today), earliest, latest },
        });
      }),
  );
}
