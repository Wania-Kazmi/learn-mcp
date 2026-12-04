// The two tools from step 5 that explain the database and answer fixed questions.
//
// No tool takes a company or a user as input, and no tool takes SQL. Each one
// works for the caller that the Worker's front door verified, runs queries
// that are written in this project, and runs them inside forTenant: one
// transaction, for that caller's company only (see for-tenant.ts).

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";
import { forTenant } from "./for-tenant";
import { PERIODS, describeRange, periodRange } from "./periods";
import { MOST_ROWS, QUESTIONS, QUESTION_NAMES, answer } from "./questions";
import { READS_ONLY, result, tableAsText } from "./results";
import { DESIGN_NOTES, describeSchema } from "./schema";
import { runTool } from "./tool-call";
import { choices, limitInput, onlyTakes, tableSchema } from "./tool-inputs";

/**
 * Registers the two tools on a server. The factory calls this for every
 * request, with the caller that request was verified for.
 */
export function registerSalesTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the sales database: its five tables (customers, categories, products, orders, order_items), each column, the keys that link the tables, the rules the database enforces, whether row-level security is on and what its policies say, and how many rows the signed-in user's company has in each table. Use it to explain how the data is organized, how one company's rows are kept apart from another's, or before answering a question about the tables themselves. It returns no sales figures: use get_sales_summary, list_orders or answer_business_question for those.",
      // A field that is not on a tool's list is refused, not quietly dropped. So
      // a company or a user sent as input gets an answer that says it had no effect.
      inputSchema: z.strictObject({}, { error: onlyTakes("describe_schema", [], "The company always comes from the signed-in user.") }),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            description: z.string().describe("What one row of this table is."),
            rowsInYourCompany: z.number().describe("How many rows the signed-in user's company has in this table."),
            columns: z.array(
              z.object({
                name: z.string(),
                type: z.string(),
                required: z.boolean().describe("True when the column may not be empty."),
                description: z.string().nullable(),
              }),
            ),
            primaryKey: z.string().describe("The columns that identify one row."),
            foreignKeys: z.array(z.string()).describe("The links to other tables."),
            uniqueRules: z.array(z.string()).describe("Columns whose values may not repeat inside a company."),
            checks: z.array(z.string()).describe("Rules every row must pass."),
            rowLevelSecurity: z
              .string()
              .describe('"forced" when the database itself filters every query on this table by company, for every role.'),
            policies: z.array(z.string()).describe("The row-level security policies on this table, as the database states them."),
          }),
        ),
        designNotes: z.array(z.string()).describe("Why the tables are designed this way."),
      }),
      annotations: READS_ONLY,
    },
    () =>
      runTool("describe_schema", tenant, async () => {
        const tables = await forTenant(tenant, (db) => describeSchema(db, tenant.orgId));

        const lines = tables.flatMap((table) => [
          "",
          `${table.name} (${table.rowsInYourCompany.toLocaleString("en-US")} rows in your company): ${table.description}`,
          `  columns: ${table.columns.map((column) => `${column.name} ${column.type}`).join(", ")}`,
          `  key: ${table.primaryKey}`,
          ...table.foreignKeys.map((key) => `  link: ${key}`),
          `  row-level security: ${table.rowLevelSecurity}`,
          ...table.policies.map((policy) => `  policy: ${policy}`),
        ]);

        return result(["The sales database has five tables.", ...lines, "", ...DESIGN_NOTES].join("\n"), {
          tables,
          designNotes: DESIGN_NOTES,
        });
      }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description: `Answer one ready-made question about the sales of the signed-in user's company, in words: it shows no screen. When the person asks to see something, such as a chart, a table or a list on screen, use show_dashboard instead, or get_sales_summary for one breakdown by month, product or customer. Choose the question by name:\n${choices(
        Object.fromEntries(QUESTION_NAMES.map((name) => [name, QUESTIONS[name].answers])),
      )}\nEach question is a fixed query: you cannot change what it asks, only the period and the number of rows. No answer is longer than ${MOST_ROWS} rows, and moreRows says when rows were left out. Amounts are in rupees. Months and years are calendar ones, in UTC. For totals between two dates of your choice use get_sales_summary, and to see the orders themselves use list_orders. If no question fits, say so instead of guessing.`,
      inputSchema: z.strictObject(
        {
          question: z
            .enum(QUESTION_NAMES, { error: `question must be one of: ${QUESTION_NAMES.join(", ")}.` })
            .describe("The name of the question to answer."),
          period: z
            .enum(PERIODS, { error: `period must be one of: ${PERIODS.join(", ")}.` })
            .default("all_time")
            .describe(
              'The time to look at. "last_month" is the calendar month before this one, "last_3_months" is the three full months before this one, and "last_quarter" is the calendar quarter before this one. The server knows today\'s date, so never work out dates yourself.',
            ),
          limit: limitInput(
            10,
            "How many rows to return, from 1 to 50, for the questions that give a list (top_products, best_customers, recent_orders, repeat_customers, slow_products). The other questions ignore it.",
          ),
        },
        { error: onlyTakes("answer_business_question", ["question", "period", "limit"], "The company always comes from the signed-in user.") },
      ),
      outputSchema: tableSchema.extend({
        question: z.enum(QUESTION_NAMES),
        title: z.string(),
        period: z.object({
          name: z.enum(PERIODS),
          from: z.string().nullable().describe("The first day counted, or null for no start."),
          to: z.string().nullable().describe("The first day no longer counted, or null for no end."),
        }),
        rowCount: z.number(),
        moreRows: z.boolean().describe("True when the question has more rows than this answer holds."),
      }),
      annotations: READS_ONLY,
    },
    ({ question, period, limit }) =>
      runTool("answer_business_question", tenant, async () => {
        const range = periodRange(period, new Date());
        const { moreRows, ...table } = await forTenant(tenant, (db) => answer(db, tenant.orgId, question, range, limit));
        const { title } = QUESTIONS[question];
        const asked: { takesLimit: boolean; newestKept?: boolean } = QUESTIONS[question];

        const heading = `${title}, ${describeRange(range)}:`;
        // An empty answer still has to say something the model can act on.
        const nothing =
          period === "all_time"
            ? "No rows. Your company has no sales data for this question yet. describe_schema shows how many rows your company has in each table."
            : "No rows. Your company has no sales in this period. Try a longer period, such as all_time.";
        const body = table.rows.length > 0 ? tableAsText(table) : [nothing];
        // An answer that was cut short must say so, and say how to see the rest.
        const cutShort = !moreRows
          ? []
          : asked.takesLimit && limit < MOST_ROWS
            ? [`There are more rows. Raise limit, up to ${MOST_ROWS}, to see them.`]
            : asked.newestKept
              ? [`Only the newest ${MOST_ROWS} months are shown. Choose a shorter period for the others.`]
              : [`Only the first ${MOST_ROWS} rows are shown. Choose a shorter period to see fewer at a time.`];

        return result([heading, ...body, ...cutShort].join("\n"), {
          question,
          title,
          period: { name: period, ...range },
          ...table,
          rowCount: table.rows.length,
          moreRows,
        });
      }),
  );
}
