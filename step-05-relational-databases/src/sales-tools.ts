// The three sales tools. All of them only read.
//
// No tool takes a company or a user as input, and no tool takes SQL. Each one
// works for the caller that the Worker's front door verified, and runs
// queries that are written in this project.

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Caller } from "./caller";
import { COMPARISONS, COMPARISON_NAMES, compare } from "./compare";
import { connect } from "./db";
import { PERIODS, periodRange } from "./periods";
import { MOST_ROWS, QUESTIONS, QUESTION_NAMES, answer } from "./questions";
import { READS_ONLY, type Table, type ToolResult, errorResult, result, tableAsText } from "./results";
import { DESIGN_NOTES, describeSchema } from "./schema";

const LIMIT_HELP = "limit must be a whole number from 1 to 50.";

/** A table of results, as the tools return it. */
const tableSchema = z.object({
  columns: z.array(z.string()).describe("The column names, in order."),
  rows: z
    .array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
    .describe("One object for each row, with a value for each column."),
});

/** The list of choices for a description: "- name: what it is". */
function choices(items: Record<string, string>): string {
  return Object.entries(items)
    .map(([name, meaning]) => `- ${name}: ${meaning}`)
    .join("\n");
}

/**
 * Runs a tool's work, and turns a failure into a message the model can act on.
 * The model is never shown SQL or a connection error, which could leak how
 * the database is set up. The log gets the kind of error and the database's
 * error code, and nothing else: an error's message can quote a row.
 */
async function safely(work: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await work();
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
    console.error(JSON.stringify({ event: "sales_tool_failed", kind: error instanceof Error ? error.name : "unknown", code }));
    return errorResult(
      "The sales database could not be read right now. Try again in a moment. If it keeps failing, the database may be waking up or out of its free allowance.",
    );
  }
}

/**
 * Registers the sales tools on a server. The factory calls this for every
 * request, with the caller that request was verified for.
 */
export function registerSalesTools(server: McpServer, caller: Caller): void {
  const db = connect(env);

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the sales database: its five tables (customers, categories, products, orders, order_items), each column, the keys that link the tables, the rules the database enforces, and how many rows the signed-in user's company has in each table. Use it to explain how the data is organized, why it is designed that way, or before answering a question about the tables themselves. It returns no sales figures: use answer_business_question for those.",
      inputSchema: z.object({}),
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
          }),
        ),
        designNotes: z.array(z.string()).describe("Why the tables are designed this way."),
      }),
      annotations: READS_ONLY,
    },
    () =>
      safely(async () => {
        const tables = await describeSchema(db, caller.orgId);

        const lines = tables.flatMap((table) => [
          "",
          `${table.name} (${table.rowsInYourCompany.toLocaleString("en-US")} rows in your company): ${table.description}`,
          `  columns: ${table.columns.map((column) => `${column.name} ${column.type}`).join(", ")}`,
          `  key: ${table.primaryKey}`,
          ...table.foreignKeys.map((key) => `  link: ${key}`),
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
      description: `Answer one question about the sales of the signed-in user's company, from the sales database. Choose the question by name:\n${choices(
        Object.fromEntries(QUESTION_NAMES.map((name) => [name, QUESTIONS[name].answers])),
      )}\nEach question is a fixed query: you cannot change what it asks, only the period and the number of rows. No answer is longer than ${MOST_ROWS} rows, and moreRows says when rows were left out. Amounts are in rupees. Months and years are calendar ones, in UTC. If no question fits, say so instead of guessing.`,
      inputSchema: z.object({
        question: z
          .enum(QUESTION_NAMES, { error: `question must be one of: ${QUESTION_NAMES.join(", ")}.` })
          .describe("The name of the question to answer."),
        period: z
          .enum(PERIODS, { error: `period must be one of: ${PERIODS.join(", ")}.` })
          .default("all_time")
          .describe(
            'The time to look at. "last_month" is the calendar month before this one, and "last_3_months" is the three full months before this one. The server knows today\'s date, so never work out dates yourself.',
          ),
        limit: z
          .number({ error: LIMIT_HELP })
          .int(LIMIT_HELP)
          .min(1, LIMIT_HELP)
          .max(50, LIMIT_HELP)
          .default(10)
          .describe(
            "How many rows to return, from 1 to 50, for the questions that give a list (top_products, best_customers, recent_orders, repeat_customers, slow_products). The other questions ignore it.",
          ),
      }),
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
      safely(async () => {
        const range = periodRange(period, new Date());
        const { moreRows, ...table } = await answer(db, caller.orgId, question, range, limit);
        const { title } = QUESTIONS[question];
        const asked: { takesLimit: boolean; newestKept?: boolean } = QUESTIONS[question];

        const when = range.from ? `from ${range.from} to the day before ${range.to}` : "for all time";
        const heading = `${title}, ${when}:`;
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

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the tidy tables",
      description: `Ask the same question of the old flat spreadsheet (one table that repeats the customer and the product on every row) and of the normalized tables, for the signed-in user's company, and show where the answers differ and why. Use it when someone asks why the data was reorganized, what normalization is for, or why the old spreadsheet gave a strange answer, such as a customer with two cities. Choose the comparison by name:\n${choices(
        Object.fromEntries(COMPARISON_NAMES.map((name) => [name, COMPARISONS[name].shows])),
      )}\nFor real figures, trust the tidy tables and use answer_business_question.`,
      inputSchema: z.object({
        comparison: z
          .enum(COMPARISON_NAMES, { error: `comparison must be one of: ${COMPARISON_NAMES.join(", ")}.` })
          .describe("The name of the comparison to run."),
      }),
      outputSchema: z.object({
        comparison: z.enum(COMPARISON_NAMES),
        title: z.string(),
        flat: tableSchema.describe(`The answer from the flat spreadsheet. It may be wrong. At most ${MOST_ROWS} rows.`),
        normalized: tableSchema.describe(`The answer from the tidy tables. This one is right. At most ${MOST_ROWS} rows.`),
        rowCounts: z
          .object({ flat: z.number(), normalized: z.number(), differences: z.number() })
          .describe("How many rows each answer has in all, and how many differences, also when not all are listed."),
        rowsTheFlatTableCouldNotCount: z
          .number()
          .describe("Rows of the flat spreadsheet that hold several values in one cell, so they cannot be added up."),
        differences: z.array(z.string()).describe(`The places where the two answers differ. At most ${MOST_ROWS}.`),
        why: z.string().describe("The reason the flat spreadsheet gives a different answer."),
      }),
      annotations: READS_ONLY,
    },
    ({ comparison }) =>
      safely(async () => {
        const outcome = await compare(db, caller.orgId, comparison);
        const { title, why } = COMPARISONS[comparison];

        // The comparison itself reads every row. What is sent back is kept
        // short: the counts, and at most MOST_ROWS of each list.
        const rowCounts = {
          flat: outcome.flat.rows.length,
          normalized: outcome.normalized.rows.length,
          differences: outcome.differences.length,
        };
        const firstRows = (table: Table): Table => ({ columns: table.columns, rows: table.rows.slice(0, MOST_ROWS) });
        const listed = outcome.differences.slice(0, MOST_ROWS);

        const differences =
          listed.length > 0
            ? [
                ...listed.map((difference) => `- ${difference}`),
                ...(rowCounts.differences > listed.length
                  ? [`- And ${(rowCounts.differences - listed.length).toLocaleString("en-US")} more differences that are not listed.`]
                  : []),
              ]
            : ["- None. For this question both designs give the same answer."];
        const uncounted =
          outcome.rowsTheFlatTableCouldNotCount > 0
            ? [
                `${outcome.rowsTheFlatTableCouldNotCount} rows of the flat spreadsheet hold two products in one cell and could not be added up.`,
              ]
            : [];

        const text =
          rowCounts.flat === 0 && rowCounts.normalized === 0
            ? "Your company has no sales data yet, so there is nothing to compare."
            : [`${title}`, "", "Where the two designs differ:", ...differences, ...uncounted, "", `Why: ${why}`].join("\n");

        return result(text, {
          comparison,
          title,
          flat: firstRows(outcome.flat),
          normalized: firstRows(outcome.normalized),
          rowCounts,
          rowsTheFlatTableCouldNotCount: outcome.rowsTheFlatTableCouldNotCount,
          differences: listed,
          why,
        });
      }),
  );
}
