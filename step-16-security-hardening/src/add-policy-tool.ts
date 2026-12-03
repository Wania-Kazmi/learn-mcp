// The add_policy_document tool: an admin loads a policy of their company.
//
// WHAT HAPPENS, IN ORDER.
//   1. The role is checked. Only an admin of the company may load a policy:
//      what it says becomes what the assistant tells everybody.
//   2. The text is split into one passage for each numbered rule (see
//      policy-text.ts). A document that is too large, or has no rules, is
//      turned away here with words that say what to send instead.
//   3. The rules are embedded, by the model, with no transaction open.
//   4. In ONE transaction the earlier version of the document, if there is
//      one, is removed and the new one is stored. A search never finds half
//      a document, or two versions of one rule.
//
// LOADING A DOCUMENT AGAIN REPLACES IT. So doing the same call twice leaves
// the same result, and trying again after a failure is always safe.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { refusalUnlessAdmin } from "./admin-only";
import { EmbeddingFailed, embedder } from "./embed";
import { asVector } from "./embedding-check";
import { SaveNotConfirmed, didNotAnswer } from "./failures";
import { forTenant } from "./for-tenant";
import { documentOf, storeDocument } from "./policies";
import { LONGEST_RULE, MOST_DOCUMENT_CHARACTERS, MOST_RULES, splitIntoPassages } from "./policy-text";
import { CHANGES_WHAT_WAS_THERE, errorResult, result } from "./results";
import type { TenantContext } from "./tenant";
import { runWriteTool } from "./tool-call";
import { NO_CONTROL_CHARACTERS, noControlCharacters, onlyTakes } from "./tool-inputs";
import { type ConfirmedWith, withAudit } from "./audit";
import { confirmFirst, confirmationInput } from "./confirmations";

const DOCUMENT_ID_HELP = 'document_id must be a short name in small letters, digits and dashes, such as "discounts" or "credit-terms", at most 63 characters.';
const TITLE_HELP = 'title must be the name people read in a citation, such as "Discount policy", from 1 to 120 characters.';
const TEXT_HELP = `text must be the whole document as plain text, at most ${MOST_DOCUMENT_CHARACTERS.toLocaleString("en-US")} characters. A longer document is too large: split it into several documents, one for each subject.`;

/**
 * What the model is told when a document could not be loaded. Each message
 * says what is known about what was stored. Loading again replaces the
 * document, so trying again is safe whatever went wrong.
 */
export const NOT_EMBEDDED =
  "The document was not stored: the model that reads the text did not answer. Nothing was changed, and the earlier version, if there was one, is still in place. Try again in a moment.";
const NOT_STORED_IN_TIME =
  "The document was not stored: the database did not answer in time. Nothing was changed, and the earlier version, if there was one, is still in place. Loading it again is safe.";
export const NOT_STORED =
  "The document may not have been stored: the database could not confirm it. Load it again: that is safe, because loading a document replaces its earlier version.";

/** Registers add_policy_document on a server, for the tenant a request was verified for. */
export function registerAddPolicyDocument(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "add_policy_document",
    {
      title: "Add a policy document",
      description: `Load one policy document of the signed-in user's company, so that search_sales_policy can find its rules. Only an admin of the company may use it. Send the whole document as plain text, with each rule on a line of its own that starts with its number, such as "1. A discount above 15% needs approval." A line directly below a rule continues it. Headings and other lines are kept out. Each rule becomes one passage, cited by the line it starts on. Loading a document under a document_id that already exists REPLACES that document and all its rules: before that, the user is asked to confirm by typing the document's id, in a form in a chat app that can show one, or else by calling again with the confirmation the first answer gives, once the user has agreed. A document may hold at most ${MOST_RULES} rules of at most ${LONGEST_RULE} characters each, and ${MOST_DOCUMENT_CHARACTERS.toLocaleString("en-US")} characters in all. It always loads into the company the user connected as.`,
      inputSchema: z.strictObject(
        {
          document_id: z
            .string({ error: DOCUMENT_ID_HELP })
            .trim()
            .toLowerCase()
            .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, DOCUMENT_ID_HELP)
            .describe('A short name for the document, such as "discounts". Loading under a name that exists replaces that document.'),
          title: z.string({ error: TITLE_HELP }).trim().min(1, TITLE_HELP).max(120, TITLE_HELP).regex(NO_CONTROL_CHARACTERS, noControlCharacters("title")).describe('The name people read in a citation, such as "Discount policy".'),
          text: z
            .string({ error: TEXT_HELP })
            .min(1, TEXT_HELP)
            .max(MOST_DOCUMENT_CHARACTERS, TEXT_HELP)
            .regex(NO_CONTROL_CHARACTERS, noControlCharacters("text"))
            .describe('The whole document as plain text. Each rule on a line of its own, starting with its number, such as "1. ...".'),
          confirmation: confirmationInput(),
        },
        { error: onlyTakes("add_policy_document", ["document_id", "title", "text", "confirmation"], "The company and the person who loads the document always come from the signed-in user.") },
      ),
      outputSchema: z.object({
        document: z.object({
          document_id: z.string(),
          title: z.string(),
          passages: z.number().describe("How many rules were stored, each as one passage."),
          replaced: z.boolean().describe("True when an earlier version of this document was replaced."),
          lines: z.array(z.number()).describe("The line each rule starts on, as citations will give it."),
        }),
        ignoredLines: z.number().describe("Lines that are no rule and no heading, such as an owner's name. They were not stored."),
      }),
      annotations: CHANGES_WHAT_WAS_THERE,
    },
    ({ document_id, title, text, confirmation }, ctx) =>
      runWriteTool(
        "add_policy_document",
        tenant,
        async () => {
          // The role check comes first, before anything of the company's is read, embedded or written. Only the count of the person's own calls comes before it (see runWriteTool).
          const refusal = refusalUnlessAdmin(tenant, "add or replace its policy documents");
          if (refusal) return refusal;

          const split = splitIntoPassages(text);
          if ("problem" in split) return errorResult(`${split.problem} Nothing was stored.`);

          // The person confirms first when this replaces a document (step 16): the old rules are gone once replaced.
          // Asked before anything is embedded, so that a "no" costs nothing.
          const existing = await forTenant(tenant, (db) => documentOf(db, tenant.orgId, document_id));
          let confirmedWith: ConfirmedWith | undefined;
          if (existing) {
            const decision = await confirmFirst(
              ctx,
              tenant,
              {
                tool: "add_policy_document",
                // Bound to the document it replaces too: one replaced again meanwhile asks again.
                args: { document_id, title, text, replacing: existing },
                whatHappens: `This replaces the policy document "${existing.title}" (${document_id}) and its ${existing.passages} ${existing.passages === 1 ? "rule" : "rules"} with the text sent, which holds ${split.passages.length}. The old rules are gone once replaced.`,
                word: document_id,
                wordIs: "the document's id",
              },
              confirmation,
            );
            if (!decision.go) return decision.answer;
            confirmedWith = decision.confirmedWith;
          }

          // Embedded with no transaction open: a call to the model must never
          // hold a database connection while it waits.
          const ai = embedder();
          const embeddings = await ai.embed(split.passages.map((passage) => passage.content));

          const outcome = await forTenant(
            tenant,
            (db) =>
              storeDocument(db, tenant.orgId, tenant.userId, {
                id: document_id,
                title,
                model: ai.model,
                passages: split.passages.map((passage, index) => ({ ...passage, embedding: asVector(embeddings[index] ?? []) })),
              }),
            "write",
          );
          if ("problem" in outcome) return errorResult(`${outcome.problem} Nothing was stored.`);

          const rules = outcome.passages === 1 ? "1 rule, stored as one passage" : `${outcome.passages} rules, each stored as one passage`;
          const answer = result(
            [
              `Loaded "${title}" (${document_id}): ${rules}.${outcome.replaced ? " It replaced the earlier version of this document." : ""}`,
              ...(split.ignoredLines > 0
                ? [`${split.ignoredLines} ${split.ignoredLines === 1 ? "line that is" : "lines that are"} no rule and no heading ${split.ignoredLines === 1 ? "was" : "were"} not stored.`]
                : []),
              "search_sales_policy can find these rules now.",
            ].join("\n"),
            {
              document: { document_id, title, passages: outcome.passages, replaced: outcome.replaced, lines: split.passages.map((passage) => passage.line) },
              ignoredLines: split.ignoredLines,
            },
          );
          return withAudit(answer, { target: `policy ${document_id}`, confirmedWith });
        },
        (error) => {
          // The model failed before anything was written.
          if (error instanceof EmbeddingFailed) return NOT_EMBEDDED;
          // The COMMIT was sent and its answer never came: the new version may be there.
          if (error instanceof SaveNotConfirmed) return NOT_STORED;
          return didNotAnswer(error) ? NOT_STORED_IN_TIME : NOT_STORED;
        },
      ),
  );
}
