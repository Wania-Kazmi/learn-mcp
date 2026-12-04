// npm run db:seed -- <company id> --sample distributor
// npm run db:seed -- <company id> --sample retailer --as-of 2026-12-01
// npm run db:seed -- <company id> --sample distributor --reset <the same company id>
//
// Gives a company a stockroom to ask about: a sample company's products,
// suppliers, purchase orders and months of stock movements, and its settings
// and playbook when the company has set none (see scripts/sample-data.ts).
// NOTES.md shows how to find your company id.
//
//   --sample    which sample: distributor (a grocery distributor, half a year
//               of history) or retailer (a corner shop, eight weeks).
//   --as-of     the last day of the history, as YYYY-MM-DD. Today, if left out.
//   --manager   the user id to write on what a manager did. With it, the
//   --staff     sample's orders show a real person's name. Likewise for staff.
//   --reset     empties the company's stockroom first. It deletes rows, so it
//               wants the company id a second time: a slip of the hand then
//               empties nothing. For a test company only.
//
// It writes to the Neon branch that MIGRATION_DATABASE_URL points at, as the
// owner. A company that already has products is left as it is.

import { asOwner } from "./owner.ts";
import { COMPANY_ID, SAMPLES, emptyCompany, isDay, isSampleName, seedSample } from "./sample-data.ts";

const USAGE = `Usage: npm run db:seed -- <company id> --sample ${Object.keys(SAMPLES).join("|")} [--as-of YYYY-MM-DD] [--manager <user id>] [--staff <user id>] [--reset <company id again>]
(MIGRATION_DATABASE_URL must be set in .env)`;

function stop(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(1);
}

/** The value after a flag such as --sample, or undefined when the flag is not there. */
function valueOf(args: string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  if (at < 0) return undefined;
  const value = args[at + 1];
  if (value === undefined || value.startsWith("--")) stop(`${flag} needs a value.`);
  return value;
}

const args = process.argv.slice(2);
const FLAGS = ["--sample", "--as-of", "--manager", "--staff", "--reset"];
const unknown = args.find((arg) => arg.startsWith("--") && !FLAGS.includes(arg));
if (unknown) stop(`${unknown} is not an option of this command.`);
// The company id is the one word that is neither a flag nor a flag's value.
const words = args.filter((arg, at) => !arg.startsWith("--") && !FLAGS.includes(args[at - 1] ?? ""));
const companyId = words[0] ?? "";
if (words.length !== 1 || !COMPANY_ID.test(companyId)) stop("Give one company id.");

const sample = valueOf(args, "--sample") ?? "";
if (!isSampleName(sample)) stop("Say which sample with --sample.");
const asOf = valueOf(args, "--as-of") ?? new Date().toISOString().slice(0, 10);
if (!isDay(asOf)) stop("--as-of must be a day such as 2026-12-04.");
const [manager, staff] = [valueOf(args, "--manager"), valueOf(args, "--staff")];
for (const id of [manager, staff]) if (id !== undefined && !/^[A-Za-z0-9_-]{1,100}$/.test(id)) stop("A user id holds only letters, digits, _ and -.");

const reset = valueOf(args, "--reset");
if (reset !== undefined && reset !== companyId) stop("--reset must be followed by the same company id, to show that emptying it is meant. Nothing was changed.");

if (reset !== undefined) {
  const gone = await asOwner((db) => emptyCompany(db, companyId));
  const total = Object.values(gone).reduce((sum, rows) => sum + rows, 0);
  console.log(
    total === 0
      ? `Company ${companyId} had no stockroom to empty.`
      : `Emptied the stockroom of company ${companyId}: ${Object.entries(gone)
          .filter(([, rows]) => rows > 0)
          .map(([table, rows]) => `${rows} from ${table}`)
          .join(", ")}.`,
  );
}

const outcome = await asOwner((db) => seedSample(db, companyId, sample, { asOf, manager, staff }));
console.log(
  outcome === "seeded"
    ? `Company ${companyId} now has the sample "${sample}": ${SAMPLES[sample].about} Its history ends on ${asOf}.`
    : `Company ${companyId} already has products. Nothing was changed. (To start it again from the sample, add: --reset ${companyId})`,
);
