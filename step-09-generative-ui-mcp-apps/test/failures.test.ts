// Telling a slow database apart from a database error, and what may be logged.

import { describe, expect, it } from "vitest";
import { SaveNotConfirmed, ServerFault, didNotAnswer, safeToLog } from "../src/failures";

const databaseError = (code: string, more: object = {}) => Object.assign(new Error("the database's own words"), { code, ...more });

describe("a database that did not answer", () => {
  it("is one that was too slow, could not be reached or is not ready", () => {
    // 57014 stopped for taking too long. 08... connection lost. 53300 too many connections. 57P03 still starting up.
    for (const code of ["57014", "08006", "08001", "53300", "57P03", "57P01"]) expect(didNotAnswer(databaseError(code)), code).toBe(true);
  });

  it("is also any failure that never reached the database", () => {
    expect(didNotAnswer(new Error("connect ECONNREFUSED"))).toBe(true);
    expect(didNotAnswer(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }))).toBe(true);
    expect(didNotAnswer("something odd")).toBe(true);
    expect(didNotAnswer(null)).toBe(true);
  });

  it("is not a fault of the server's own, although such a fault has no database code", () => {
    expect(didNotAnswer(new ServerFault("a query returned the wrong kind of value"))).toBe(false);
  });

  it("is not a save whose answer was lost: the statements did reach the database, and the change may be there", () => {
    // "Did not answer" is reported as "nothing was changed, try again". For this failure that could record an order twice.
    expect(didNotAnswer(new SaveNotConfirmed())).toBe(false);
  });

  it("is not one that answered with an error", () => {
    // 23505 a value that must be unique was repeated. 42703 no such column. 42501 not allowed. 25006 a write in a read-only transaction.
    for (const code of ["23505", "42703", "42501", "25006", "XX000"]) expect(didNotAnswer(databaseError(code)), code).toBe(false);
  });
});

describe("what may be logged about a failure", () => {
  it("keeps the kind, the code and the names of the rule and the table", () => {
    const error = databaseError("23505", { constraint: "customers_org_id_email_key", table: "customers" });
    expect(safeToLog(error)).toEqual({ kind: "Error", code: "23505", rule: "customers_org_id_email_key", table: "customers" });
  });

  it("drops the message, the detail and anything else, because they can quote a row", () => {
    const error = databaseError("23505", {
      detail: "Key (org_id, email)=(some-company, somebody@customer.example) already exists.",
      where: "SQL statement ...",
      query: "insert into customers ...",
      parameters: ["some-company", "somebody@customer.example"],
    });
    const logged = JSON.stringify(safeToLog(error));

    expect(logged).toBe('{"kind":"Error","code":"23505"}');
    expect(logged).not.toMatch(/customer\.example|own words|insert/);
  });

  it("drops a code that is not a database code, which could be anything", () => {
    expect(safeToLog(Object.assign(new Error("x"), { code: "connect ECONNREFUSED ep-secret-host.neon.tech:5432" }))).toEqual({ kind: "Error" });
  });

  it("copes with something that is not an error at all", () => {
    expect(safeToLog("a string")).toEqual({});
    expect(safeToLog(undefined)).toEqual({});
  });
});
