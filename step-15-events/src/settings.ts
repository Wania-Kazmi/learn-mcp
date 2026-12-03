// A company's own settings, and the copy of them kept in Workers KV.
//
// The settings live in the sales database, in the table company_settings,
// one row for each company, under the same row-level security as every other
// table (see db/migrations/0012_company_settings.sql). The database is the
// source of truth.
//
// WORKERS KV HOLDS A COPY, to save a database query each time the settings
// are shown. The key is built by tenantKey, so it starts with the company:
// "org:<orgId>:settings". Setting new values clears the copy, and a copy is
// thrown away by itself after ten minutes in any case.
//
// THE COPY IS FOR SHOWING, NOT FOR DECIDING. Where a setting decides
// something, such as whether an order is a large sale, the query reads the
// row from the database itself, in the same transaction as the order (see
// orders.ts). A decision is never made on a copy that could be minutes old.

import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Database } from "./db";
import { ServerFault } from "./failures";
import { forTenant } from "./for-tenant";
import { type TenantContext, tenantKey } from "./tenant";

/** The currencies a company may choose from: the ones Stockroom's customers trade in. */
export const CURRENCIES = ["PKR", "USD", "AED", "SAR", "GBP", "EUR"] as const;

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** The largest threshold that may be set: a thousand million. */
export const HIGHEST_THRESHOLD = 1_000_000_000;

export const settingsSchema = z.object({
  currency: z.enum(CURRENCIES).describe("The three-letter code of the currency the company's amounts are in."),
  fiscalYearStartMonth: z.number().int().min(1).max(12).describe("The month the company's fiscal year starts: 1 for January to 12 for December."),
  salesThreshold: z.number().min(0).max(HIGHEST_THRESHOLD).describe("An order worth more than this counts as a large sale."),
  monthlySalesTarget: z
    .number()
    .positive()
    .max(HIGHEST_THRESHOLD)
    .nullable()
    .describe("When a month's sales reach this amount, the event sales.threshold_reached happens, once for the month. Null: the company has no target."),
  updatedAt: z.string().describe("When the settings were last changed, in UTC (ISO 8601)."),
});
export type Settings = z.infer<typeof settingsSchema>;

/** What an admin sends to set them. A monthly target left out (undefined) stays as it is; null removes it. */
export type NewSettings = Pick<Settings, "currency" | "fiscalYearStartMonth" | "salesThreshold"> & { monthlySalesTarget?: number | null };

const SETTINGS_COLUMNS = `
         currency,
         fiscal_year_start_month,
         sales_threshold::float8 as sales_threshold,
         monthly_sales_target::float8 as monthly_sales_target,
         to_char(updated_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at`;

export const READ_SETTINGS_SQL = `
  select ${SETTINGS_COLUMNS}
  from company_settings
  where org_id = $1`;

/**
 * Replaces the company's one row, or adds it the first time. The monthly
 * target ($6) replaces the old one only when it was sent ($7 is true): an
 * admin who changes the currency does not lose the target.
 */
export const WRITE_SETTINGS_SQL = `
  insert into company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by, monthly_sales_target)
  values ($1, $2, $3, $4, $5, $6)
  on conflict (org_id) do update
    set currency                = excluded.currency,
        fiscal_year_start_month = excluded.fiscal_year_start_month,
        sales_threshold         = excluded.sales_threshold,
        monthly_sales_target    = case when $7::boolean then excluded.monthly_sales_target else company_settings.monthly_sales_target end,
        updated_by              = excluded.updated_by,
        updated_at              = now()
  returning ${SETTINGS_COLUMNS}`;

/** Every query in this file, by name (see ORDER_QUERIES in orders.ts). */
export const SETTINGS_QUERIES = { READ_SETTINGS_SQL, WRITE_SETTINGS_SQL };

/** How long the copy in KV is kept. */
const REMEMBER_FOR_SECONDS = 600;

function fromRow(row: Record<string, unknown> | undefined): Settings | null {
  if (!row) return null;
  const settings = settingsSchema.safeParse({
    currency: row.currency,
    fiscalYearStartMonth: row.fiscal_year_start_month,
    salesThreshold: row.sales_threshold,
    monthlySalesTarget: row.monthly_sales_target ?? null,
    updatedAt: row.updated_at,
  });
  if (!settings.success) throw new ServerFault("The settings in the database are not what this server writes.");
  return settings.data;
}

/** The company's settings straight from the database, or null when none were set yet. */
export async function settingsFromDatabase(db: Database, orgId: string): Promise<Settings | null> {
  return fromRow((await db(READ_SETTINGS_SQL, [orgId])).rows[0]);
}

/**
 * The company's settings, for showing: from the copy in KV when there is
 * one, otherwise from the database. Null when no admin has set them yet.
 */
export async function readSettings(tenant: TenantContext): Promise<Settings | null> {
  const key = tenantKey(tenant, "settings");

  // The copy is checked like anything else that is read back. If KV cannot
  // be read, or holds something odd, the database is asked instead.
  const remembered = settingsSchema.safeParse(await env.TENANT_KV.get(key, "json").catch(() => null));
  if (remembered.success) return remembered.data;

  const settings = await forTenant(tenant, (db) => settingsFromDatabase(db, tenant.orgId));
  if (settings) await env.TENANT_KV.put(key, JSON.stringify(settings), { expirationTtl: REMEMBER_FOR_SECONDS }).catch(() => undefined);
  return settings;
}

/** Sets the company's settings, and clears the copy so the next reader gets the new ones. */
export async function writeSettings(tenant: TenantContext, values: NewSettings): Promise<Settings> {
  const settings = await forTenant(
    tenant,
    async (db) =>
      fromRow(
        (
          await db(WRITE_SETTINGS_SQL, [
            tenant.orgId,
            values.currency,
            values.fiscalYearStartMonth,
            values.salesThreshold,
            tenant.userId,
            values.monthlySalesTarget ?? null,
            values.monthlySalesTarget !== undefined,
          ])
        ).rows[0],
      ),
    "write",
  );
  if (!settings) throw new ServerFault("The settings were not written.");

  await env.TENANT_KV.delete(tenantKey(tenant, "settings")).catch(() => undefined);
  return settings;
}
