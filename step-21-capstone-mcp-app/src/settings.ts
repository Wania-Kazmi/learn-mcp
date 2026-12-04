// A company's own settings.
//
// The settings live in the database, in the table company_settings, one row
// for each company, under the same row-level security as every other table
// (see db/migrations/0001_roles_and_base.sql). The database is the only
// place they are kept: nothing holds a copy.
//
// WHERE A SETTING DECIDES SOMETHING, the database decides it. The amount
// from which a purchase order waits for a manager is compared with the order
// by a statement that reads this row in the order's own transaction (see
// APPROVE_UNDER_LIMIT_SQL in purchase-orders.ts). So the decision is never
// made on a value that has changed since, and never by the model.

import { z } from "zod";
import type { Database } from "./db";
import { ServerFault } from "./failures";
import { forTenant } from "./for-tenant";
import type { TenantContext } from "./tenant";

/** The currencies a company may choose from: the ones Stockroom's customers trade in. */
export const CURRENCIES = ["PKR", "USD", "AED", "SAR", "GBP", "EUR"] as const;

/** The largest approval limit that may be set: a thousand million. */
export const HIGHEST_LIMIT = 1_000_000_000;

export const settingsSchema = z.object({
  currency: z.enum(CURRENCIES).describe("The three-letter code of the currency the company's costs are in."),
  approvalThreshold: z
    .number()
    .positive()
    .max(HIGHEST_LIMIT)
    .nullable()
    .describe("A purchase order worth this much or more waits for a manager's approval; one worth less is approved at once. One person's orders to one supplier on one day count together against it. Null: there is no such limit, and every order waits for a manager."),
  lowStockEmail: z.boolean().describe("Whether the server emails the company's managers when a product falls to its reorder level. Off until a manager turns it on."),
  updatedAt: z.string().describe("When the settings were last changed, in UTC (ISO 8601)."),
});
export type Settings = z.infer<typeof settingsSchema>;

/** What a manager sends to set them. */
export type NewSettings = Pick<Settings, "currency" | "approvalThreshold" | "lowStockEmail">;

const SETTINGS_COLUMNS = `
         currency,
         approval_threshold::float8 as approval_threshold,
         low_stock_email::int as low_stock_email,
         to_char(updated_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at`;

export const READ_SETTINGS_SQL = `
  select ${SETTINGS_COLUMNS}
  from company_settings
  where org_id = $1`;

/** Replaces the company's one row. $4 is whether low-stock emails are on. */
export const WRITE_SETTINGS_SQL = `
  insert into company_settings (org_id, currency, approval_threshold, low_stock_email, updated_by)
  values ($1, $2, $3, $4::boolean, $5)
  on conflict (org_id) do update
    set currency           = excluded.currency,
        approval_threshold = excluded.approval_threshold,
        low_stock_email    = excluded.low_stock_email,
        updated_by         = excluded.updated_by,
        updated_at         = now()
  returning ${SETTINGS_COLUMNS}`;

/**
 * The company's settings, locked until the transaction ends: a change waits
 * for another one that is under way, and then sees its result.
 */
export const LOCK_SETTINGS_SQL = `
  select ${SETTINGS_COLUMNS}
  from company_settings
  where org_id = $1
  for update`;

/** A company's first settings, only while it has none: two first settings at once cannot overwrite each other. */
export const WRITE_FIRST_SETTINGS_SQL = `
  insert into company_settings (org_id, currency, approval_threshold, low_stock_email, updated_by)
  values ($1, $2, $3, $4::boolean, $5)
  on conflict (org_id) do nothing
  returning ${SETTINGS_COLUMNS}`;

/** Every query in this file, by name (see STOCK_QUERIES in stock.ts). */
export const SETTINGS_QUERIES = { READ_SETTINGS_SQL, WRITE_SETTINGS_SQL, LOCK_SETTINGS_SQL, WRITE_FIRST_SETTINGS_SQL };

/** The settings' values, without when they were last changed: what a confirmation holds to. */
export type SettingsValues = Omit<Settings, "updatedAt">;
export function valuesOf(settings: Settings): SettingsValues {
  const { updatedAt: _changedAt, ...values } = settings;
  return values;
}

function fromRow(row: Record<string, unknown> | undefined): Settings | null {
  if (!row) return null;
  const settings = settingsSchema.safeParse({ currency: row.currency, approvalThreshold: row.approval_threshold ?? null, lowStockEmail: Number(row.low_stock_email) === 1, updatedAt: row.updated_at });
  if (!settings.success) throw new ServerFault("The settings in the database are not what this server writes.");
  return settings.data;
}

/** The company's settings straight from the database, or null when none were set yet. */
export async function settingsFromDatabase(db: Database, orgId: string): Promise<Settings | null> {
  return fromRow((await db(READ_SETTINGS_SQL, [orgId])).rows[0]);
}

/** The company's settings, from the database. Null when no manager has set them yet. */
export function readSettings(tenant: TenantContext): Promise<Settings | null> {
  return forTenant(tenant, (db) => settingsFromDatabase(db, tenant.orgId));
}

/**
 * Sets the company's settings. Only while they are still `expected`: the
 * values the caller read, and the person confirmed replacing (null: there
 * were none). Settings that somebody else changed meanwhile are not
 * overwritten.
 */
export async function writeSettings(
  tenant: TenantContext,
  values: NewSettings,
  expected: SettingsValues | null,
): Promise<{ kind: "written"; settings: Settings } | { kind: "changed-meanwhile"; current: Settings | null }> {
  const params = [tenant.orgId, values.currency, values.approvalThreshold, values.lowStockEmail, tenant.userId];
  return forTenant(
    tenant,
    async (db) => {
      if (expected === null) {
        const first = fromRow((await db(WRITE_FIRST_SETTINGS_SQL, params)).rows[0]);
        if (first) return { kind: "written" as const, settings: first };
        return { kind: "changed-meanwhile" as const, current: fromRow((await db(READ_SETTINGS_SQL, [tenant.orgId])).rows[0]) };
      }
      const now = fromRow((await db(LOCK_SETTINGS_SQL, [tenant.orgId])).rows[0]);
      if (now === null || JSON.stringify(valuesOf(now)) !== JSON.stringify(expected)) return { kind: "changed-meanwhile" as const, current: now };
      const settings = fromRow((await db(WRITE_SETTINGS_SQL, params)).rows[0]);
      if (!settings) throw new ServerFault("The settings were not written.");
      return { kind: "written" as const, settings };
    },
    "write",
  );
}

/** An amount with the company's currency in front when it has set one: PKR 100,000. */
export function money(amount: number, settings: Pick<Settings, "currency"> | null): string {
  const figure = amount.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return settings ? `${settings.currency} ${figure}` : figure;
}
