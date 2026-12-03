// The two tools of a bulk import: start one, and see how far it has got.
//
//   bulk_import_orders   takes a CSV file of orders, checks it as a whole,
//                        records the import, puts its rows on the queue in
//                        messages of 50, and answers at once with the
//                        import's id. The rows are imported in the
//                        background (see import-consumer.ts).
//   get_import_status    how far one of the caller's imports has got: rows
//                        imported, rows failed with the reasons, finished
//                        or not.
//
// Like every tool here, they take no company and no user as input. Each
// message carries the tenant envelope of the request, and the background
// work looks the person up again before it writes anything.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { refusalUnlessAdmin } from "./admin-only";
import { MOST_IMPORT_CHARACTERS, MOST_IMPORT_ROWS, ROWS_IN_A_MESSAGE, fingerprintOf, inMessages, readImportCsv } from "./csv";
import { safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import { importMessages, inCalls, sendImportMessages } from "./import-queue";
import { type ImportSummary, QUIET_MINUTES, failedRows, importSummary, markNotQueued, myImports, startImport } from "./imports";
import { ADDS_ONCE, READS_ONLY, errorResult, result } from "./results";
import { type TenantContext, envelopeOf, tenantKey } from "./tenant";
import { runTool, runWriteTool } from "./tool-call";
import { onlyTakes } from "./tool-inputs";
import { withAudit } from "./audit";
import { confirmFirst, confirmationInput } from "./confirmations";
import { costOf, giveBack, spendSized } from "./plan-check";
import { IMPORT_ROWS_PER_UNIT, importUnits } from "./plans";

/** The failed rows that are shown of one import. The rest are counted. */
const FAILURES_SHOWN = 20;
/** The imports that are listed when no import is named. */
const IMPORTS_LISTED = 5;

/** The rows of an import could not be put on the queue. */
export const notQueued = (importId: string): string =>
  `Import ${importId} was recorded, but its rows could not all be put on the queue. Any that were put on it are imported. Send the same file again in a minute: rows that were imported are skipped, and the rest are sent.`;

/** What the model is told to do about rows that failed. */
const FAILED_ROWS_HINT = "To import the failed rows, put them right and send only those rows, in a new file. A file that also holds rows imported before imports them a second time.";

const importShape = z.object({
  import_id: z.string().describe("The import's id. get_import_status takes it."),
  status: z
    .enum(["queued", "running", "finished", "refused", "stalled", "not-queued"])
    .describe(
      `queued: waiting, no row dealt with yet. running: some rows dealt with. finished: every row imported or failed. refused: stopped because the person who started it may no longer import, see stopped_why; an admin can send the same file again to go on. stalled: it stopped making progress (a message kept failing, or nothing happened for ${QUIET_MINUTES} minutes), see stopped_why; sending the same file again goes on. not-queued: its rows could not all be put on the queue; sending the same file again goes on.`,
    ),
  finished: z.boolean().describe("True once every row has been imported or has failed with a reason."),
  total_rows: z.number().describe("The rows of the file, not counting its header and empty lines."),
  rows_done: z.number().describe("Rows imported as orders."),
  rows_failed: z.number().describe("Rows that failed, each with a reason."),
  stopped_why: z.string().nullable().describe("Why the import stopped, for an import that was refused or stalled."),
  started_at: z.string().describe("When it was started, in UTC (ISO 8601)."),
});

const failureShape = z.object({ row_no: z.number().describe("1 is the first row under the header. Empty lines are not counted."), reason: z.string() });

/** How an import stands, in words. Also the dashboard's (step 19). */
export function importInWords(summary: ImportSummary): string {
  const left = summary.total_rows - summary.rows_done - summary.rows_failed;
  const how: Record<ImportSummary["status"], string> = {
    queued: "waiting on the queue: no row has been dealt with yet",
    running: "running",
    finished: "finished",
    refused: `stopped. ${summary.stopped_why ?? ""}`.trim(),
    stalled: `stalled. ${summary.stopped_why ?? ""}`.trim(),
    "not-queued": "its rows could not all be put on the queue. Send the same file again to go on",
  };
  return [
    `Import ${summary.import_id}, started ${summary.started_at.slice(0, 16).replace("T", " ")} UTC: ${how[summary.status]}.`,
    `${summary.rows_done} of ${summary.total_rows} rows imported as orders, ${summary.rows_failed} failed${left > 0 && summary.status !== "refused" ? `, ${left} not dealt with yet` : ""}.`,
  ].join("\n");
}

/** Registers the import tools on a server, for the caller a request was verified for. */
export function registerImportTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from a CSV file",
      description: `Import many orders at once from a CSV file, in the background. Only an admin of the company may use it. The first line must name the columns, exactly: ordered_on,customer,product,quantity. Each row under it is one order for one product: the day as YYYY-MM-DD, the customer's full name or email, the product's full name, and a whole number of units. A field that holds a comma is written in double quotes. The file may hold at most ${MOST_IMPORT_ROWS} rows. Send the whole file as it is, in csv. No tool can take an imported order back, so before anything is imported the user is asked to confirm by typing the number of rows: in a form, in a chat app that can show one, or else by calling again with the confirmation the first answer gives, once the user has agreed. The tool checks the file as a whole, answers at once with an import_id, and imports the rows in the background, ${ROWS_IN_A_MESSAGE} at a time: a row whose customer or product is not found, or whose day or quantity is not right, fails on its own with a reason, and the others go on. Then call get_import_status with the import_id to see how far it has got and which rows failed. Sending the same file again never imports a row twice: while its import is still going, nothing is sent again; one that stalled or stopped goes on where it stopped; and one that has finished is not imported again. To import rows that failed, put them right and send only those rows, in a new file: a file with other rows in it is a new import, and every row in it is imported, including rows that were imported before. Orders are recorded for existing customers and products, at each product's list price of today. An import uses 1 unit of the company's plan for each ${IMPORT_ROWS_PER_UNIT} rows, and only the Pro and Team plans include imports (step 20).`,
      inputSchema: z.strictObject(
        {
          csv: z
            .string({ error: "csv must be the text of the CSV file." })
            .min(1, "csv must be the text of the CSV file.")
            .max(MOST_IMPORT_CHARACTERS, `csv may hold at most ${MOST_IMPORT_CHARACTERS.toLocaleString("en-US")} characters. Split the file into smaller files of at most ${MOST_IMPORT_ROWS} rows each.`)
            .describe("The whole CSV file, header line included."),
          confirmation: confirmationInput(),
        },
        { error: onlyTakes("bulk_import_orders", ["csv", "confirmation"], "The company and the person who imports always come from the signed-in user.") },
      ),
      outputSchema: z.object({
        import: importShape,
        sent: z.boolean().describe("True when the rows were put on the queue by this call. False when the file had been imported in full already, or is being imported now."),
      }),
      annotations: ADDS_ONCE,
    },
    ({ confirmation, ...input }, ctx) =>
      runWriteTool("bulk_import_orders", tenant, async () => {
        // The role check comes first, before anything of the company's is read or written. Only the count of the person's own calls comes before it (see runWriteTool).
        const refusal = refusalUnlessAdmin(tenant, "import orders");
        if (refusal) return refusal;

        const file = readImportCsv(input.csv);
        if ("problem" in file) return errorResult(`${file.problem} Nothing was imported.`);
        const fingerprint = await fingerprintOf(file.rows);

        // The person confirms first (step 16): no tool can take an imported order back. Asked once the file is known
        // to be right as a whole, and before the import is even recorded.
        const rows = file.rows.length;
        // The plan's units (step 20): an import costs one unit for each 10 rows. Refused before the person is asked
        // when they are not left, and named in the question when they are.
        const cost = await costOf(tenant, importUnits(rows));
        if (!cost.fits) return errorResult(cost.message);
        const decision = await confirmFirst(
          ctx,
          tenant,
          {
            tool: "bulk_import_orders",
            args: input,
            whatHappens: `This imports the ${rows} ${rows === 1 ? "row" : "rows"} of the file as new orders of your company, in the background, at today's list prices. No tool can take an order back. A file that was imported before is never imported twice.${cost.words ? ` The import ${cost.words}.` : ""}`,
            word: String(rows),
            wordIs: "the number of rows",
          },
          confirmation,
        );
        if (!decision.go) return decision.answer;
        const spent = await spendSized(tenant, importUnits(rows));
        if (!spent.go) return errorResult(spent.message);

        let started: Awaited<ReturnType<typeof startImport>>;
        try {
          started = await forTenant(tenant, (db) => startImport(db, tenant.orgId, tenant.userId, fingerprint, file.rows.length), "write");
        } catch (error) {
          await giveBack(tenant, spent.spent);
          throw error;
        }
        // Only an import that sends rows uses the units: a file being imported, or imported, already gives them back.
        if (started.how === "under-way" || started.how === "finished") await giveBack(tenant, spent.spent);
        const { summary } = started;
        if (started.how === "under-way") {
          return result(
            [
              started.yours
                ? `This file is being imported already, as import ${summary.import_id}. Nothing was sent again.`
                : `This file is being imported already, as import ${summary.import_id}, which another admin of your company started. Nothing was sent again.`,
              importInWords(summary),
              started.yours
                ? "Call get_import_status with this import_id to see how far it has got."
                : `It is theirs, so get_import_status shows it to them. If nothing happens to it for ${QUIET_MINUTES} minutes, it counts as stalled, and sending the same file again goes on with it as your import.`,
            ].join("\n"),
            { import: summary, sent: false },
          );
        }
        if (started.how === "finished") {
          return result(
            [
              started.yours
                ? `This file was imported already, as import ${summary.import_id}. Nothing was imported again.`
                : `This file was imported already, as import ${summary.import_id}, which another admin of your company started. Nothing was imported again.`,
              importInWords(summary),
              ...(summary.rows_failed > 0 ? [FAILED_ROWS_HINT] : []),
            ].join("\n"),
            { import: summary, sent: false },
          );
        }

        const groups = inMessages(file.rows);
        try {
          // Usually one call. If a later call fails, the messages of the earlier ones are imported anyway, and sending the file again sends the rest.
          for (const call of inCalls(importMessages(envelopeOf(tenant), summary.import_id, groups))) await sendImportMessages(call);
        } catch (error) {
          console.error(JSON.stringify({ event: "import_not_queued", tenant: tenantKey(tenant), user: tenant.userId, import: summary.import_id, request: tenant.requestId, ...safeToLog(error) }));
          await forTenant(tenant, (db) => markNotQueued(db, tenant.orgId, summary.import_id), "write").catch(() => undefined);
          await giveBack(tenant, spent.spent).catch(() => undefined);
          return errorResult(notQueued(summary.import_id));
        }

        const opening =
          started.how === "new"
            ? `Started import ${summary.import_id}: ${file.rows.length} row${file.rows.length === 1 ? "" : "s"}, sent in ${groups.length} message${groups.length === 1 ? "" : "s"} of up to ${ROWS_IN_A_MESSAGE} rows.`
            : `This file was sent before, as import ${summary.import_id}, and had not finished. It goes on now where it stopped, as your import: rows that were imported are skipped.`;
        return withAudit(
          result(
            [
              opening,
              "The rows are imported in the background, usually within a minute. Call get_import_status with this import_id to see how far it has got and which rows failed.",
            ].join("\n"),
            { import: summary, sent: true },
          ),
          { target: `import ${summary.import_id}`, confirmedWith: decision.confirmedWith },
        );
      }),
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Get the status of an import",
      description: `See how far one of the signed-in user's own imports has got: how many rows were imported as orders, how many failed, the first ${FAILURES_SHOWN} failed rows with their numbers and reasons, and whether it has finished or was stopped. Send import_id, as bulk_import_orders returned it. Without import_id, it lists the user's ${IMPORTS_LISTED} newest imports. An import that is still running is worth asking about again a little later. It only ever shows the user's own imports, in the company they connected as.`,
      inputSchema: z.strictObject(
        {
          import_id: z
            .uuid({ error: "import_id must be the id that bulk_import_orders returned, such as 0f5c2b0e-4e1a-4d6e-9a59-3c0b7e8c1d2f." })
            .optional()
            .describe("The import's id, as bulk_import_orders returned it. Leave it out to list your newest imports."),
        },
        { error: onlyTakes("get_import_status", ["import_id"], "The imports shown are always the signed-in user's own.") },
      ),
      outputSchema: z.object({
        imports: z.array(
          importShape.extend({
            failures: z.array(failureShape).describe(`The first ${FAILURES_SHOWN} failed rows, when one import is asked for. Empty in a list.`),
            more_failures: z.number().describe("How many failed rows are not in failures."),
          }),
        ),
      }),
      annotations: READS_ONLY,
    },
    (input) =>
      runTool("get_import_status", tenant, async () => {
        const importId = input.import_id;
        if (importId === undefined) {
          const mine = await forTenant(tenant, (db) => myImports(db, tenant.orgId, tenant.userId, IMPORTS_LISTED));
          if (mine.length === 0) return result("You have started no imports. bulk_import_orders starts one.", { imports: [] });
          return result([`Your ${mine.length} newest import${mine.length === 1 ? "" : "s"}:`, ...mine.map(importInWords)].join("\n"), {
            imports: mine.map((summary) => ({ ...summary, failures: [], more_failures: summary.rows_failed })),
          });
        }

        const found = await forTenant(tenant, async (db) => {
          const summary = await importSummary(db, tenant.orgId, importId, tenant.userId);
          return summary ? { summary, failures: summary.rows_failed > 0 ? await failedRows(db, tenant.orgId, importId, FAILURES_SHOWN) : [] } : null;
        });
        if (!found) {
          return errorResult(`You have no import ${importId}. An import is shown to the person who started it, in the company they started it in. Call get_import_status with no import_id to list your imports.`);
        }
        const { summary, failures } = found;
        const more = summary.rows_failed - failures.length;
        const text = [
          importInWords(summary),
          ...(failures.length > 0 ? ["Failed rows:", ...failures.map((failure) => `row ${failure.row_no}: ${failure.reason}`)] : []),
          ...(more > 0 ? [`... and ${more} more failed row${more === 1 ? "" : "s"}.`] : []),
          ...(summary.rows_failed > 0 && summary.finished ? [FAILED_ROWS_HINT] : []),
          ...(summary.status === "queued" || summary.status === "running" ? ["Ask again in a little while to see more."] : []),
        ];
        return result(text.join("\n"), { imports: [{ ...summary, failures, more_failures: more }] });
      }),
  );
}
