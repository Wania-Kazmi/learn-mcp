// The two tools for a company's own settings: read them, and (managers only) set them.
//
// Like every tool here, they take no company and no user as input. Each
// works for the tenant that the front door verified. The settings themselves
// are in settings.ts.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { refusalUnlessManager } from "./admin-only";
import { NO_SENDER_YET, senderAddress } from "./alert-sender";
import { type ConfirmedWith, withAudit } from "./audit";
import { confirmFirst, confirmationInput } from "./confirmations";
import { forTenant } from "./for-tenant";
import { managersOf } from "./people";
import { CHANGES_WHAT_WAS_THERE, READS_ONLY, errorResult, result } from "./results";
import { CURRENCIES, HIGHEST_LIMIT, type NewSettings, type Settings, readSettings, settingsFromDatabase, settingsSchema, valuesOf, writeSettings } from "./settings";
import type { TenantContext } from "./tenant";
import { runTool, runWriteTool } from "./tool-call";
import { onlyTakes } from "./tool-inputs";
import { ORDERS_COUNT_TOGETHER } from "./widget-contract";

const SETTINGS_FIELDS = ["currency", "approval_threshold", "low_stock_email", "confirmation"];

const amount = (value: number) => value.toLocaleString("en-US");

/** What the approval limit means, in a line a person can read. */
const limitLine = (limit: number | null): string =>
  limit === null ? "every purchase order waits for a manager's approval (no limit is set)" : `a purchase order worth ${amount(limit)} or more waits for a manager's approval; one worth less is approved at once`;

/** What the low-stock email switch means, in a line a person can read. */
const emailLine = (on: boolean): string =>
  !on
    ? "off (nobody is emailed when a product falls to its reorder level)"
    : senderAddress() === null
      ? `on, but ${NO_SENDER_YET}`
      : "on (when a product falls to its reorder level, the company's managers are emailed)";

/** The settings as a few lines a person can read. */
function describeSettings(settings: Settings): string[] {
  return [`- Currency: ${settings.currency}`, `- Approval: ${limitLine(settings.approvalThreshold)}${settings.approvalThreshold === null ? "" : `. ${ORDERS_COUNT_TOGETHER.replace(/\.$/, "")}`}`, `- Low-stock emails: ${emailLine(settings.lowStockEmail)}`, `- Last changed: ${settings.updatedAt.slice(0, 10)}`];
}

const LIMIT_HELP = `approval_threshold must be a number above 0 and up to ${amount(HIGHEST_LIMIT)}, with at most two decimals, or null for no limit.`;
/** Money has two decimals. 0.1 + 0.2 is not exactly 0.3 in a computer, so allow for that. */
const twoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

/** What a change of settings would change, in words, one item for each setting. Empty when nothing would. */
function whatChanges(now: Settings | null, wanted: NewSettings): string[] {
  const limit = (value: number | null | undefined) => (value === null || value === undefined ? "none (every order waits for a manager)" : amount(value));
  const changes: string[] = [];
  if (now?.currency !== wanted.currency) changes.push(`the currency from ${now?.currency ?? "none"} to ${wanted.currency}`);
  if ((now?.approvalThreshold ?? null) !== wanted.approvalThreshold) changes.push(`the amount from which a purchase order waits for a manager from ${limit(now?.approvalThreshold)} to ${limit(wanted.approvalThreshold)}`);
  if ((now?.lowStockEmail ?? false) !== wanted.lowStockEmail) changes.push(`low-stock emails to the company's managers from ${now?.lowStockEmail ? "on" : "off"} to ${wanted.lowStockEmail ? "on" : "off"}`);
  return changes;
}

/** Registers the settings tools on a server, for the tenant a request was verified for. */
export function registerSettingsTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show the settings of the signed-in user's company: the currency its costs are in, the amount from which a purchase order waits for a manager's approval (one person's orders to one supplier on one day count together against it), and whether its managers are emailed when a product falls to its reorder level. Everybody in the company may read them. It returns settings: null when no manager has set any yet; every purchase order then waits for a manager, and nobody is emailed. Use it when the user asks about the company's currency, approval limit or low-stock emails, or before update_company_settings.",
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
          : ["Your company has no settings yet, so every purchase order waits for a manager's approval. A manager of your company can set them with update_company_settings."];
        return result(text.join("\n"), { settings });
      }),
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Set the settings of the signed-in user's company. Only a manager of the company may use it. currency and approval_threshold are sent together, and they replace the ones that were there: to change one, call get_company_settings first and send the other as it is. low_stock_email turns the emails to the company's managers on or off: with true, the server emails every manager of the company when a stock change takes a product to its reorder level or below. Use it when a manager asks to be emailed, messaged or told when stock runs low, or to stop those emails; leave it out to keep it as it is. A change to settings that are there, a company's first approval limit, and turning the emails on, ask the user to confirm first. The approval limit is a rule the server enforces on every new purchase order: nothing else changes it.",
      inputSchema: z.strictObject(
        {
          currency: z.enum(CURRENCIES, { error: `currency must be one of: ${CURRENCIES.join(", ")}.` }).describe("The three-letter code of the currency the company's costs are in."),
          approval_threshold: z
            .number({ error: LIMIT_HELP })
            .positive(LIMIT_HELP)
            .max(HIGHEST_LIMIT, LIMIT_HELP)
            .refine(twoDecimals, LIMIT_HELP)
            .nullable()
            .describe("A purchase order worth this much or more waits for a manager's approval; one worth less is approved at once. One person's orders to one supplier on one day count together against it. null: no limit, so every purchase order waits for a manager."),
          low_stock_email: z
            .boolean({ error: "low_stock_email must be true or false." })
            .optional()
            .describe("true: email the company's managers when a product falls to its reorder level or below. false: no such emails. Leave it out to keep it as it is (off, for a company's first settings)."),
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
        const refusal = refusalUnlessManager(tenant, "change its settings");
        if (refusal) return refusal;

        // The person confirms first: settings count for everybody in the company. When settings that are there would
        // change, and also when a company's FIRST settings set an approval limit or turn the emails on: until then
        // every order waits for a manager and nobody is mailed. The same values again change nothing, and first
        // settings without a limit or emails let nothing through and send nothing: neither needs anybody's yes. The
        // person is asked about the settings as they are in the database now.
        const current = await forTenant(tenant, (db) => settingsFromDatabase(db, tenant.orgId));
        const wanted: NewSettings = {
          currency: input.currency,
          approvalThreshold: input.approval_threshold === null ? null : Math.round(input.approval_threshold * 100) / 100,
          // Left out, the switch stays as it is.
          lowStockEmail: input.low_stock_email ?? current?.lowStockEmail ?? false,
        };
        const changes = whatChanges(current, wanted);
        const firstLimit = current === null && wanted.approvalThreshold !== null;
        const turnsEmailsOn = wanted.lowStockEmail && current?.lowStockEmail !== true;
        // Who the emails would go to, named in the question: the company's managers as they are now.
        const mailed = turnsEmailsOn ? (await managersOf(tenant)).map((manager) => manager.email) : [];
        let confirmedWith: ConfirmedWith | undefined;
        if ((current !== null && changes.length > 0) || firstLimit || turnsEmailsOn) {
          const decision = await confirmFirst(
            ctx,
            tenant,
            // Bound to the values it replaces too, the ones the person read: a yes to "from PKR to USD" does not
            // change settings that another manager changed since. (Their time of change is left out: values changed
            // and changed back are the same values, and the yes was used once already.)
            {
              tool: "update_company_settings",
              args: { ...input, replacing: current === null ? null : valuesOf(current) },
              whatHappens: `This ${current === null ? "sets your company's first settings" : "changes your company's settings"}, for everybody in it: ${changes.join("; ")}.${
                wanted.approvalThreshold === null ? "" : ` From then on, ${limitLine(wanted.approvalThreshold)}, without anybody being asked.`
              }${
                turnsEmailsOn
                  ? ` With low-stock emails on, the server emails the company's managers each time a stock change takes a product to its reorder level or below: ${mailed.length === 0 ? "nobody yet" : mailed.join(", ")}, and whoever is a manager when it happens.${senderAddress() === null ? ` Not yet, though: ${NO_SENDER_YET}.` : ""}`
                  : ""
              }`,
              word: "change",
              wordIs: "the word change",
            },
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
              "Your company's settings were changed meanwhile, by another manager or another call, so nothing was written. They are now:",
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
