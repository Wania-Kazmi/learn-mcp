// The find_products tool: find a product by what it is for, or by its name.
//
// A user rarely knows a product's exact name. "Something to wash clothes
// with" should find Laundry Detergent 3kg. Each product has one sentence of
// description, and that sentence has an embedding. The question is embedded
// by the same model, and the database returns the products of this one
// company whose descriptions are nearest in meaning.
//
// TWO SEARCHES, MERGED. Meaning is poor at one thing: a pack size or a code,
// such as "950g" or "x10". Those are marks to match exactly, not words with
// a meaning. So the tool also looks for the words inside the product names
// (every word, in any order), and lists those products first. The measurement that led to this is in
// NOTES.md ("Search by words beside search by meaning").
//
// A PRODUCT FOUND BY MEANING IS A CANDIDATE. One sentence is little to
// compare with, and the line that keeps every right product also lets a few
// wrong ones through. So the description comes back with each product, and
// the model is told to read it before it offers the product to anyone.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { EmbeddingFailed, SearchNotReady, embedder, searchFailure } from "./embed";
import { asVector } from "./embedding-check";
import { COULD_NOT_ANSWER, DID_NOT_ANSWER, didNotAnswer } from "./failures";
import { forTenant } from "./for-tenant";
import { modelsOfProducts, nearestProducts, productsNamed, shown } from "./policies";
import { READS_ONLY, result, tableAsText } from "./results";
import { MOST_PRODUCTS, closeEnough } from "./search-sql";
import type { TenantContext } from "./tenant";
import { runTool } from "./tool-call";
import { NO_CONTROL_CHARACTERS, noControlCharacters, onlyTakes } from "./tool-inputs";

// The input is not called "query": a test keeps every tool free of inputs
// whose name suggests SQL, a table or a price.
const LOOKING_FOR_HELP = "looking_for must say what the product is for, or a part of its name, in 2 to 200 characters.";

/** What the model is told when no product is close enough. */
export const NO_PRODUCT_FITS =
  "No product in your company's catalogue fits this closely, by its name or by what it is for. Tell the user that, and do not guess a product. They can try other words.";

/** Registers find_products on a server, for the tenant a request was verified for. */
export function registerFindProducts(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning or name",
      description: `Find products of the signed-in user's company by what they are for, in the user's own words, such as "something to wash clothes with" or "a cold drink for a party", or by a part of the name or pack size, such as "950g". Use it when the user does not know a product's exact name. It returns up to ${MOST_PRODUCTS} products with name, category, list price in rupees and description. Products whose NAME holds every word, in any order, come first (matched: "name"). Then come products whose DESCRIPTION is closest in meaning (matched: "meaning"), closest first, each with a similarity from 0 to 1. A product matched by meaning is only a candidate: read its description, offer it only if it really fits what the user asked for, and say that nothing fits when none does. When found is false nothing is close: say so, and do not guess a product. For the sales of a product use list_orders or get_sales_summary. It only searches the company the user connected as.`,
      inputSchema: z.strictObject(
        {
          looking_for: z
            .string({ error: LOOKING_FOR_HELP })
            .trim()
            .min(2, LOOKING_FOR_HELP)
            .max(200, LOOKING_FOR_HELP)
            .regex(NO_CONTROL_CHARACTERS, noControlCharacters("looking_for"))
            .describe('What the product is for, in the user\'s own words, such as "something to wash clothes with", or a part of its name, such as "950g".'),
        },
        { error: onlyTakes("find_products", ["looking_for"], "The company always comes from the signed-in user.") },
      ),
      outputSchema: z.object({
        found: z.boolean().describe("False when no product is close enough. Then products is empty."),
        products: z
          .array(
            z.object({
              name: z.string(),
              category: z.string(),
              list_price: z.number().describe("What the product costs today, in rupees."),
              description: z.string().describe("What the product is and what it is for. Read it before offering the product."),
              matched: z.enum(["name", "meaning"]).describe('Why it is listed: its name contains the words, or its description is close in meaning.'),
              similarity: z.number().nullable().describe("How close the description is in meaning, from 0 to 1. Null for a product matched by its name."),
            }),
          )
          .describe("The products found: those matched by name first, then those matched by meaning, closest first."),
        threshold: z.number().describe("The lowest similarity that counts as close in meaning."),
        message: z.string().describe("What to do with this result."),
      }),
      annotations: READS_ONLY,
    },
    ({ looking_for }) =>
      runTool(
        "find_products",
        tenant,
        async () => {
          // Embedded first, with no transaction open (see search-policy-tool.ts).
          const ai = embedder();
          const [embedding] = await ai.embed([looking_for]);
          if (!embedding) throw new EmbeddingFailed("The model returned no embedding for what was asked for.");
          const threshold = ai.thresholds.products;

          const { named, nearest, embedded } = await forTenant(tenant, async (db) => {
            const named = await productsNamed(db, tenant.orgId, looking_for);
            const nearest = await nearestProducts(db, tenant.orgId, asVector(embedding), ai.model);
            // Nothing came back by meaning. Find out why, to say the right thing.
            return { named, nearest, embedded: nearest.length === 0 ? await modelsOfProducts(db, tenant.orgId) : [] };
          }, "search");

          if (nearest.length === 0 && embedded.length === 0) {
            const message = "Your company has no products yet, so there is nothing to search. Tell the user that.";
            return result(message, { found: false, products: [], threshold, message });
          }
          if (nearest.length === 0 && named.length === 0) {
            // There are products, but none has an embedding from this model, and no name matched.
            throw new SearchNotReady(
              "The company's catalogue has not been prepared for search by meaning with this server's model. It is a fault in how the server was set up, not in what was asked. Tell the user that finding products by what they are for is not available until the operator has embedded the catalogue (npm run embed). A product can still be found by a part of its name.",
            );
          }

          // Names first. Then meaning, for what is at or above the line and not listed already.
          const byName = named.map((product) => ({ ...product, matched: "name" as const, similarity: null }));
          const listed = new Set(named.map((product) => product.name));
          const byMeaning = closeEnough(nearest, threshold)
            .filter((product) => !listed.has(product.name))
            .map((product) => ({ ...product, matched: "meaning" as const, similarity: shown(product.similarity) }));
          const products = [...byName, ...byMeaning].slice(0, MOST_PRODUCTS);

          if (products.length === 0) {
            return result(NO_PRODUCT_FITS, { found: false, products: [], threshold, message: NO_PRODUCT_FITS });
          }

          const message =
            'Products matched by name come first, then products matched by meaning, closest first. One matched by meaning is only a candidate: read its description before you offer it. Prices are list prices in rupees.';
          return result(
            [
              `${products.length} ${products.length === 1 ? "product" : "products"} found. ${message}`,
              ...tableAsText({ columns: ["name", "category", "list_price", "matched", "similarity", "description"], rows: products }),
            ].join("\n"),
            { found: true, products, threshold, message },
          );
        },
        (error) => searchFailure(error) ?? (didNotAnswer(error) ? DID_NOT_ANSWER : COULD_NOT_ANSWER),
      ),
  );
}
