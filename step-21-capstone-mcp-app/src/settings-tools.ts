// The two tools for a company's own settings: read them, and (admins only) set them.
//
// Like every tool here, they take no company and no user as input. Each
// works for the tenant that the front door verified. The settings themselves,
// and the copy of them in Workers KV, are in settings.ts.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { refusalUnlessAdmin } from "./admin-only";
import { CHANGES_WHAT_WAS_THERE, READS_ONLY, errorResult, result } from "./results";
import { CURRENCIES, HIGHEST_THRESHOLD, MONTH_NAMES, type NewSettings, type Settings, readSettings, settingsFromDatabase, settingsSchema, valuesOf, writeSettings } from "./settings";
import type { TenantContext } from "./tenant";
import { runTool, runWriteTool } from "./tool-call";
import { onlyTakes } from "./tool-inputs";
import { type ConfirmedWith, withAudit } from "./audit";
import { forTenant } from "./for-tenant";
import { confirmFirst, confirmationInput } from "./confirmations";

const SETTINGS_FIELDS = ["currency", "fiscal_year_start_month", "sales_threshold", "monthly_sales_target", "confirmation"];

/** The settings as a few lines a person can read. */
function describeSettings(settings: Settings): string[] {
  return [
    `- Currency: ${settings.currency}`,
    `- Fiscal year starts in: ${MONTH_NAMES[settings.fiscalYearStartMonth - 1]}`,
    `- A large sale is an order worth more than: ${settings.salesThreshold.toLocaleString("en-US")}`,
    `- Monthly sales target: ${settings.monthlySalesTarget === null ? "none" : settings.monthlySalesTarget.toLocaleString("en-US")}`,
    `- Last changed: ${settings.updatedAt.slice(0, 10)}`,
  ];
}

const THRESHOLD_HELP = `sales_threshold must be a number from 0 to ${HIGHEST_THRESHOLD.toLocaleString("en-US")}, with at most two decimals.`;
const TARGET_HELP = `monthly_sales_target must be a number above 0 and up to ${HIGHEST_THRESHOLD.toLocaleString("en-US")}, with at most two decimals, or null for no target.`;
/** Money has two decimals. 0.1 + 0.2 is not exactly 0.3 in a computer, so allow for that. */
const twoDecimals = (amount: number) => Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6;

/** What a change of settings would change, in words, one item for each setting. Empty when nothing would. */
function whatChanges(now: Settings | null, wanted: NewSettings): string[] {
  const money = (amount: number | null | undefined) => (amount === null || amount === undefined ? "none" : amount.toLocaleString("en-US"));
  const month = (number: number | undefined) => (number === undefined ? "none" : (MONTH_NAMES[number - 1] ?? String(number)));
  const changes: string[] = [];
  if (now?.currency !== wanted.currency) changes.push(`the currency from ${now?.currency ?? "none"} to ${wanted.currency}`);
  if (now?.fiscalYearStartMonth !== wanted.fiscalYearStartMonth) changes.push(`the first month of the fiscal year from ${month(now?.fiscalYearStartMonth)} to ${month(wanted.fiscalYearStartMonth)}`);
  if (now?.salesThreshold !== wanted.salesThreshold) changes.push(`the threshold of a large sale from ${money(now?.salesThreshold)} to ${money(wanted.salesThreshold)}`);
  if (wanted.monthlySalesTarget !== undefined && (now?.monthlySalesTarget ?? null) !== wanted.monthlySalesTarget) {
    changes.push(`the monthly sales target from ${money(now?.monthlySalesTarget)} to ${money(wanted.monthlySalesTarget)}`);
  }
  return changes;
}

/** Registers the settings tools on a server, for the tenant a request was verified for. */
export function registerSettingsTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show the settings of the signed-in user's company: its currency, the month its fiscal year starts, the amount above which an order counts as a large sale, and its monthly sales target. Every member may read them. It returns settings: null when no admin has set them yet. It reads a remembered copy, so for up to a minute after an admin changes the settings it may still show the old ones. It always shows the company the user connected as, and takes no input.",
      inputSchema: z.strictObject({}, { error: onlyTakes("get_company_settings", [], "The company always comes from the signed-in user.") }),
      outputSchema: z.object({
        settings: settingsSchema.nullable().describe("The company's settings, or null when none were set yet."),
      }),
      annotations: READS_ONLY,
    },
    () =>
      runTool("get_company_settings", tenant, async () => {
        const settings = await readSettings(tenant);
        const text = settings
          ? ["Your company's settings:", ...describeSettings(settings)]
          : ["Your company has no settings yet. An admin of your company can set them with update_company_settings."];
        return result(text.join("\n"), { settings });
      }),
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Set the settings of the signed-in user's company. Only an admin of the company may use it. currency, fiscal_year_start_month and sales_threshold are sent together, and they replace the ones that were there: to change one, call get_company_settings first and send the other two unchanged. monthly_sales_target may be left out, and then stays as it is. Before anything changes, the user is asked to confirm by typing the word change: in a form, in a chat app that can show one, or else by calling again with the confirmation the first answer gives, once the user has agreed. Calling it with the values that are there already changes nothing, and asks nothing; nor does a company's first setting of them. The sales threshold takes effect on the next order that is recorded. Changing the currency converts nothing: it records which currency the company's amounts are in, and the sales tools keep reporting amounts as they were recorded. It always sets the company the user connected as.",
      inputSchema: z.strictObject(
        {
          currency: z
            .enum(CURRENCIES, { error: `currency must be one of: ${CURRENCIES.join(", ")}.` })
            .describe("The three-letter code of the currency the company's amounts are in."),
          fiscal_year_start_month: z
            .number({ error: "fiscal_year_start_month must be a whole number from 1 (January) to 12 (December)." })
            .int("fiscal_year_start_month must be a whole number from 1 (January) to 12 (December).")
            .min(1, "fiscal_year_start_month must be a whole number from 1 (January) to 12 (December).")
            .max(12, "fiscal_year_start_month must be a whole number from 1 (January) to 12 (December).")
            .describe("The month the company's fiscal year starts: 1 for January to 12 for December. In Pakistan it is 7, July."),
          sales_threshold: z
            .number({ error: THRESHOLD_HELP })
            .min(0, THRESHOLD_HELP)
            .max(HIGHEST_THRESHOLD, THRESHOLD_HELP)
            .refine(twoDecimals, THRESHOLD_HELP)
            .describe("An order worth more than this amount counts as a large sale. 0 means every order does."),
          monthly_sales_target: z
            .number({ error: TARGET_HELP })
            .positive(TARGET_HELP)
            .max(HIGHEST_THRESHOLD, TARGET_HELP)
            .refine(twoDecimals, TARGET_HELP)
            .nullable()
            .optional()
            .describe(
              "When a month's sales reach this amount, the event sales.threshold_reached happens, once for that month, and the members who subscribed to it are told. Leave it out to keep the target as it is; null removes it.",
            ),
          confirmation: confirmationInput(),
        },
        { error: onlyTakes("update_company_settings", SETTINGS_FIELDS, "The company and the user who changes the settings always come from the signed-in user.") },
      ),
      outputSchema: z.object({ settings: settingsSchema.describe("The settings as they are now.") }),
      annotations: CHANGES_WHAT_WAS_THERE,
    },
    ({ confirmation, ...input }, ctx) =>
      runWriteTool("update_company_settings", tenant, async () => {
        // The role check comes first, before anything of the company's is read or written. Only the count of the person's own calls comes before it (see runWriteTool).
        const refusal = refusalUnlessAdmin(tenant, "change its settings");
        if (refusal) return refusal;

        const wanted = {
          currency: input.currency,
          fiscalYearStartMonth: input.fiscal_year_start_month,
          salesThreshold: Math.round(input.sales_threshold * 100) / 100,
          monthlySalesTarget: input.monthly_sales_target === undefined || input.monthly_sales_target === null ? input.monthly_sales_target : Math.round(input.monthly_sales_target * 100) / 100,
        };

        // The person confirms first (step 16): settings count for everybody in the company. Only when settings that
        // are there would change: the same values again change nothing, and a company's first settings replace
        // nothing. Neither needs anybody's yes. Read from the database itself: the copy in KV can be a minute old in
        // another place, and the person must be asked about the settings as they are.
        const current = await forTenant(tenant, (db) => settingsFromDatabase(db, tenant.orgId));
        const changes = whatChanges(current, wanted);
        let confirmedWith: ConfirmedWith | undefined;
        if (current !== null && changes.length > 0) {
          const decision = await confirmFirst(
            ctx,
            tenant,
            // Bound to the values it replaces too, the ones the person read: a yes to "from PKR to USD" does not
            // change settings that another admin changed since. (Their time of change is left out: values changed
            // and changed back are the same values, and the yes was used once already.)
            { tool: "update_company_settings", args: { ...input, replacing: valuesOf(current) }, whatHappens: `This changes your company's settings, for everybody in it: ${changes.join("; ")}.`, word: "change", wordIs: "the word change" },
            confirmation,
          );
          if (!decision.go) return decision.answer;
          confirmedWith = decision.confirmedWith;
        }

        // Written only while the settings are still the ones read above: a change by somebody else meanwhile is kept.
        const written = await writeSettings(tenant, wanted, current === null ? null : valuesOf(current));
        if (written.kind === "changed-meanwhile") {
          return errorResult(
            [
              "Your company's settings were changed meanwhile, by another admin or another call, so nothing was written. They are now:",
              ...(written.current ? describeSettings(written.current) : ["(none)"]),
              "If the user still wants their change, call update_company_settings again: it asks them again if anything would change.",
            ].join("\n"),
          );
        }
        const { settings } = written;
        return withAudit(result(["Your company's settings are now:", ...describeSettings(settings)].join("\n"), { settings }), { target: "settings", confirmedWith });
      }),
  );
}
