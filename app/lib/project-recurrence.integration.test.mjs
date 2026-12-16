import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import sql from "mssql";
import nextEnv from "@next/env";

test("recurrence edit project lookup runs on SQL Server", {
  skip: process.env.RUN_DB_TESTS !== "1",
}, async () => {
  nextEnv.loadEnvConfig(process.cwd());
  const pool = await new sql.ConnectionPool({
    server: process.env.DB_SERVER, port: Number(process.env.DB_PORT || 1433),
    database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    options: { encrypt: process.env.DB_ENCRYPT !== "false", trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE === "true" },
  }).connect();
  globalThis.recurrenceLookupTestDb = { pool, sql };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("./") && !/\.[a-z]+$/.test(specifier) && context.parentURL?.includes("/app/lib/")) {
        return nextResolve(`${specifier}.ts`, context);
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === new URL("./db.ts", import.meta.url).href) return {
        format: "module", shortCircuit: true,
        source: "export const getPool = async () => globalThis.recurrenceLookupTestDb.pool; export const sql = globalThis.recurrenceLookupTestDb.sql;",
      };
      return nextLoad(url, context);
    },
  });
  try {
    const { changeProjectRecurrence } = await import("./project-recurrence.ts");
    const year = new Date().getUTCFullYear() + 2;
    const effectiveDate = `${year}-01-01`;
    await assert.rejects(changeProjectRecurrence(-1, -1, {
      effectiveDate, startDate: effectiveDate, endDate: `${year}-12-31`,
      expectedPlan: null, rule: { kind: "daily", interval: 1 },
    }), error => error.status === 404 && error.message === "Project not found.");
  } finally {
    hooks.deregister();
    delete globalThis.recurrenceLookupTestDb;
    await pool.close();
  }
});
