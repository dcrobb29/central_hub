import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import sql from "mssql";
import nextEnv from "@next/env";

const enabled = process.env.RUN_DB_TESTS === "1";
let customerModule;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/app/lib/")) return nextResolve(new URL(`./${specifier.slice("@/app/lib/".length)}.ts`, import.meta.url).href, context);
    if (specifier.startsWith("./") && !/\.[^/]+$/.test(specifier) && context.parentURL?.includes("/app/lib/")) {
      return nextResolve(new URL(`${specifier}.ts`, context.parentURL).href, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === new URL("./db.ts", import.meta.url).href) return {
      format: "module", shortCircuit: true,
      source: "export const getPool = async () => globalThis.customerImportTestPool; export const sql = globalThis.customerImportTestSql;",
    };
    return nextLoad(url, context);
  },
});

async function fixture(run) {
  nextEnv.loadEnvConfig(process.cwd());
  const pool = await new sql.ConnectionPool({
    server: process.env.DB_SERVER, port: Number(process.env.DB_PORT || 1433),
    database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    options: { encrypt: process.env.DB_ENCRYPT !== "false", trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE === "true" },
  }).connect();
  const transaction = new sql.Transaction(pool);
  let rolledBack = false;
  transaction.on("rollback", () => { rolledBack = true; });
  await transaction.begin();
  const facade = {
    request: () => transaction.request(),
    begin: async () => {},
    commit: async () => {},
    rollback: async () => {},
  };
  globalThis.customerImportTestPool = facade;
  globalThis.customerImportTestSql = { ...sql, Transaction: class { constructor() { return facade; } } };
  try {
    customerModule ??= await import("./customers.ts");
    const org = await transaction.request().query("SELECT TOP (1) OrganizationID AS organizationId FROM dbo.Organizations ORDER BY OrganizationID");
    if (!org.recordset[0]) throw new Error("Customer import integration tests require at least one organization.");
    await run({ transaction, organizationId: org.recordset[0].organizationId, ...customerModule });
  } finally {
    if (!rolledBack) await transaction.rollback();
    await pool.close();
    delete globalThis.customerImportTestPool;
    delete globalThis.customerImportTestSql;
  }
}

test("customer import creates rows together and rejects existing or in-file duplicates atomically", { skip: !enabled }, async () => fixture(async ({ transaction, organizationId, importNewCustomers, CustomerImportDuplicateError }) => {
  const token = randomUUID();
  const makeCustomer = (firstName, companyName, email) => ({
    firstName, lastName: null, companyName, email, phone: null,
    billingAddressLine1: null, billingAddressLine2: null, billingAddressCity: null,
    billingAddressState: null, billingAddressZip: null, shippingAddressLine1: null,
    shippingAddressLine2: null, shippingAddressCity: null, shippingAddressState: null, shippingAddressZip: null,
  });
  const imported = [
    { sourceRow: 2, customer: makeCustomer("Import fixture", `Import ${token} One`, `one-${token}@example.test`) },
    { sourceRow: 3, customer: makeCustomer("Import fixture", `Import ${token} Two`, `two-${token}@example.test`) },
  ];
  assert.equal(await importNewCustomers(imported, organizationId), 2);
  const existing = await transaction.request().input("organizationId", sql.Int, organizationId)
    .input("email", sql.NVarChar(254), `one-${token}@example.test`)
    .query("SELECT COUNT(*) AS count FROM dbo.Customers WHERE OrganizationID=@organizationId AND Email=@email");
  assert.equal(existing.recordset[0].count, 1);

  const newEmail = `new-${token}@example.test`;
  await assert.rejects(() => importNewCustomers([
    { sourceRow: 5, customer: makeCustomer("New", `New ${token}`, newEmail) },
    { sourceRow: 6, customer: makeCustomer("Duplicate", `Duplicate ${token}`, `one-${token}@example.test`) },
  ], organizationId), (error) => error instanceof CustomerImportDuplicateError && error.duplicates.some((duplicate) => duplicate.sourceRow === 6));
  await assert.rejects(() => importNewCustomers([
    { sourceRow: 8, customer: makeCustomer("Same", `Same ${token}`, `same-${token}@example.test`) },
    { sourceRow: 9, customer: makeCustomer("Same", `Same ${token}`, `same-${token}@example.test`) },
  ], organizationId), (error) => error instanceof CustomerImportDuplicateError && error.duplicates.some((duplicate) => duplicate.sourceRow === 9));

  const notPartiallyInserted = await transaction.request().input("organizationId", sql.Int, organizationId)
    .input("email", sql.NVarChar(254), newEmail)
    .query("SELECT COUNT(*) AS count FROM dbo.Customers WHERE OrganizationID=@organizationId AND Email=@email");
  assert.equal(notPartiallyInserted.recordset[0].count, 0);
}));
