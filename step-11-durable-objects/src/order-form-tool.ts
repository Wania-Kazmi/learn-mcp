// The open_order_form tool: it opens a form in the chat for entering an order.
//
// The tool itself only READS. It returns the company's customers and
// products, and the chat app shows them in the order form (the screen in
// widgets/screens/order-form.tsx). Nothing is recorded until the person
// presses the button on the form, and then the form asks the chat app to call
// create_order, like any other call: with the user's own token, through the
// same front door, checked for the same company.
//
// In a chat app that shows no screens, the same result reads as two lists,
// and the model is told to ask for the order in words instead.

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./for-tenant";
import { MOST_CHOICES, formChoices } from "./order-form";
import { allowedOrderDays } from "./orders";
import { asDay } from "./periods";
import { READS_ONLY, result, tableAsText } from "./results";
import type { TenantContext } from "./tenant";
import { runTool } from "./tool-call";
import { onlyTakes, partOfName } from "./tool-inputs";
import { orderFormSchema } from "./widget-contract";
import { screenUri } from "./widgets";

/** How many customers, and how many products, the words for the model list at most. The form itself gets up to MOST_CHOICES. */
export const MOST_IN_WORDS = 25;

/** Registers open_order_form on a server, for the caller a request was verified for. */
export function registerOpenOrderForm(server: McpServer, tenant: TenantContext): void {
  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      description: `Open an order form on screen, for the user to enter a new order by hand: they choose the customer, the products and the quantities, see what it comes to, and record it themselves with a button on the form. Use it when the user wants to enter, type in or fill in an order, or asks to record an order without saying what is on it. When the user has already given the customer and every product with its quantity, use create_order instead, which records the order at once. This tool only reads: it returns the company's customers and products for the form to offer (at most ${MOST_CHOICES} of each), and records nothing. If the user named a customer, send a part of the name as customer and the form starts with them. In an app that shows no form, ask the user for the customer, the products and the quantities, and record the order with create_order. It always works for the company the user connected as.`,
      inputSchema: z.strictObject(
        {
          customer: partOfName("customer").optional().describe("Part of the name of the customer the order is for, if the user named one. Capitals do not matter."),
        },
        { error: onlyTakes("open_order_form", ["customer"], "The company always comes from the signed-in user.") },
      ),
      outputSchema: orderFormSchema,
      annotations: READS_ONLY,
      // The screen that goes with this tool (see widgets.ts).
      _meta: { ui: { resourceUri: screenUri("order-form") } },
    },
    ({ customer }) =>
      runTool("open_order_form", tenant, async () => {
        const choices = await forTenant(tenant, (db) => formChoices(db, tenant.orgId, customer ?? null));
        const today = new Date();
        const { earliest, latest } = allowedOrderDays(today);

        // The form starts with a customer only when the name the user gave fits exactly one.
        const named = customer !== undefined && choices.customers.length === 1 ? (choices.customers[0] ?? null) : null;

        // The words are for the model, so they stay short: the first names of
        // each list. The form on screen gets every choice, in the data.
        const listed = (many: number, shown: number, more: boolean, how: string): string =>
          many > shown || more ? ` (the first ${shown} by name of ${more ? `more than ${many}` : many}. ${how})` : many === 1 ? " (the only one)" : ` (all ${many})`;
        const someCustomers = choices.customers.slice(0, MOST_IN_WORDS).map(({ name, city }) => ({ name, city }));
        const someProducts = choices.products.slice(0, MOST_IN_WORDS);

        const words =
          choices.customers.length === 0
            ? [customer !== undefined ? `Your company has no customer whose name contains "${customer}". Call open_order_form without a customer to offer all of them.` : "Your company has no customers yet, so there is no order to enter."]
            : choices.products.length === 0
              ? ["Your company has no products yet, so there is no order to enter."]
              : [
                  "The order form is open on screen: the user chooses the customer, the products and the quantities there, and records the order with its button. If you see no form in this app, ask the user for those three things and record the order with create_order.",
                  named ? `The form starts with the customer ${named.name} (${named.city}).` : "",
                  `Customers to choose from${listed(choices.customers.length, someCustomers.length, choices.moreCustomers, "Call open_order_form with a part of a customer's name to find one.")}:`,
                  ...tableAsText({ columns: ["name", "city"], rows: someCustomers }),
                  `Products to choose from, with today's list price in rupees${listed(choices.products.length, someProducts.length, choices.moreProducts, "find_products finds one by name.")}:`,
                  ...tableAsText({ columns: ["name", "category", "list_price"], rows: someProducts }),
                ].filter((line) => line !== "");

        return result(words.join("\n"), {
          ...choices,
          customer: named?.email ?? null,
          customerSearch: customer ?? null,
          orderedOn: { today: asDay(today), earliest, latest },
        });
      }),
  );
}
