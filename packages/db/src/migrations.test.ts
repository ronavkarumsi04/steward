/**
 * Migration integrity tests. Every schema change has to be provable in two ways: the journal and the SQL
 * files agree, and the invariants a migration claims to create actually exist in a live database.
 *
 * The last check is the one that earns its keep. It fails when a new tenant table is added without the
 * composite foreign key, which is precisely how the tenancy gaps that migration 0009 fixes were introduced
 * — a promise in a document is not enforcement, and a test that reads the live catalog is.
 *
 * Live checks explicitly skip when the database is unreachable outside CI; CI requires a live database.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const drizzleDir = path.resolve(here, "../drizzle");
const url = process.env.DATABASE_URL ?? "postgres://steward:steward@localhost:5432/steward";

const journal = JSON.parse(readFileSync(path.join(drizzleDir, "meta", "_journal.json"), "utf8")) as { entries: Array<{ idx: number; tag: string }> };

/**
 * Tables that own data by company but deliberately have no foreign key to companies:
 * suppression records exist to keep an opt-out honored *after* an organization is deleted, so they must
 * survive the cascade. Everything else with both columns must be constrained.
 */
const TENANT_FK_EXCEPTIONS = ["suppression_list"];

describe("migration journal", () => {
  it("numbers entries from zero without gaps", () => {
    expect(journal.entries.map((e) => e.idx)).toEqual(journal.entries.map((_, i) => i));
  });

  it("has a SQL file for every journal entry", () => {
    const files = readdirSync(drizzleDir);
    for (const entry of journal.entries) expect(files, `${entry.tag}.sql must exist`).toContain(`${entry.tag}.sql`);
  });

  it("has no SQL file that the journal does not know about", () => {
    const known = new Set(journal.entries.map((e) => e.tag));
    const orphans = readdirSync(drizzleDir)
      .filter((f) => f.endsWith(".sql"))
      .map((f) => f.replace(/\.sql$/, ""))
      .filter((tag) => !known.has(tag));
    expect(orphans).toEqual([]);
  });
});

let pool: pg.Pool | null = null;
beforeAll(async () => {
  const probe = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 1500 });
  try {
    await probe.query("select 1");
    pool = probe;
  } catch (error) {
    await probe.end();
    if (process.env.CI) throw error;
  }
});
afterAll(async () => {
  await pool?.end();
});

/** Runs only when a database is reachable; skipped (not silently passed) otherwise. */
const live = (name: string, fn: () => Promise<void>) =>
  it(name, async (context) => {
    if (!pool) return context.skip();
    await fn();
  });

async function fixture() {
  const suffix = Math.random().toString(36).slice(2, 10);
  const orgA = `org_a_${suffix}`;
  const orgB = `org_b_${suffix}`;
  const companyA = `co_a_${suffix}`;
  const q = pool!;
  await q.query(`insert into organizations (id, name, slug) values ($1,$2,$3), ($4,$5,$6)`, [orgA, "Tenant A", orgA, orgB, "Tenant B", orgB]);
  await q.query(`insert into companies (id, organization_id, name, slug) values ($1,$2,$3,$4)`, [companyA, orgA, "Tenant A Co", companyA]);
  return {
    orgA,
    orgB,
    companyA,
    async cleanup() {
      await q.query(`delete from companies where id = $1`, [companyA]).catch(() => undefined);
      await q.query(`delete from organizations where id = any($1)`, [[orgA, orgB]]).catch(() => undefined);
    },
  };
}

describe("migration invariants", () => {
  live("leaves historical calls and charges unverified even when a stub credential exists", async () => {
    const client = await pool!.connect();
    try {
      await client.query("BEGIN");
      await client.query(`
        CREATE TEMP TABLE provider_credentials (organization_id text, company_id text, provider_type text, base_url text, created_at timestamptz DEFAULT '2026-01-01');
        CREATE TEMP TABLE ai_calls (organization_id text, company_id text, run_id text, provider text, model text, created_at timestamptz DEFAULT '2026-01-02');
        CREATE TEMP TABLE budget_ledger (organization_id text, company_id text, category text, kind text, ref_type text, ref_id text);
        INSERT INTO provider_credentials (organization_id, company_id, provider_type, base_url) VALUES
          ('org', NULL, 'openai', 'http://127.0.0.1:4599/v1/'),
          ('org', 'other-company', 'openai', 'https://api.openai.com/v1');
        INSERT INTO ai_calls (organization_id, company_id, run_id, provider, model) VALUES
          ('org', 'company', 'stub', 'openai', 'gpt-5'),
          ('org', 'company', 'mixed', 'openai', 'gpt-5'),
          ('org', 'company', 'mixed', 'anthropic', 'claude'),
          ('org', 'other-company', 'ambiguous', 'openai', 'gpt-5');
        INSERT INTO budget_ledger VALUES
          ('org', 'company', 'ai', 'charge', 'ai_call', 'stub'),
          ('org', 'company', 'ai', 'charge', 'ai_call', 'mixed'),
          ('org', 'other-company', 'ai', 'charge', 'ai_call', 'ambiguous'),
          ('foreign-org', 'company', 'ai', 'charge', 'ai_call', 'stub');
      `);
      await client.query(readFileSync(path.join(drizzleDir, "0025_simulated_finance.sql"), "utf8"));
      const { rows: calls } = await client.query("SELECT run_id, simulated FROM ai_calls ORDER BY run_id");
      expect(calls).toEqual([
        { run_id: "ambiguous", simulated: null },
        { run_id: "mixed", simulated: null },
        { run_id: "mixed", simulated: null },
        { run_id: "stub", simulated: null },
      ]);
      const { rows } = await client.query("SELECT organization_id, ref_id, simulated FROM budget_ledger ORDER BY organization_id, ref_id");
      expect(rows).toEqual([
        { organization_id: "foreign-org", ref_id: "stub", simulated: null },
        { organization_id: "org", ref_id: "ambiguous", simulated: null },
        { organization_id: "org", ref_id: "mixed", simulated: null },
        { organization_id: "org", ref_id: "stub", simulated: null },
      ]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  live("canonicalises legacy MCP grants, dedupes and is idempotent", async () => {
    const client = await pool!.connect();
    try {
      await client.query("BEGIN");
      await client.query("CREATE TEMP TABLE agents (id text, company_id text DEFAULT 'unique', tool_allowlist jsonb) ON COMMIT DROP");
      await client.query("CREATE TEMP TABLE mcp_servers (id text, company_id text, slug text) ON COMMIT DROP");
      await client.query("CREATE TEMP TABLE mcp_tools (server_id text, company_id text, tool_name text) ON COMMIT DROP");
      await client.query("INSERT INTO mcp_servers VALUES ('c1', 'collision', 'a-b'), ('c2', 'collision', 'a_b'), ('unique', 'unique', 'local-protocol-check')");
      await client.query("INSERT INTO mcp_tools VALUES ('unique', 'unique', 'mcp.local_protocol_check.delete_customer')");
      const before = ["web.*", "mcp.local-protocol-check.*", "mcp.local_protocol_check.*", "mcp.local-protocol-check.delete_customer", "mcp.local-protocol-check.mcp.local_protocol_check.delete_customer", "mcp.a-b.mcp.other.tool"];
      await client.query("INSERT INTO agents (id, tool_allowlist) VALUES ('legacy', $1), ('empty', '[]')", [JSON.stringify(before)]);
      await client.query("INSERT INTO agents VALUES ('collision', 'collision', '[\"mcp.a-b.*\",\"mcp.a-b.lookup_invoice\"]')");
      const migration = readFileSync(path.join(drizzleDir, "0024_mcp_canonical_grants.sql"), "utf8");
      const expected = ["web.*", "mcp.local_protocol_check.*", "mcp.local_protocol_check.delete_customer"];
      for (let pass = 0; pass < 2; pass++) {
        await client.query(migration);
        const { rows } = await client.query("SELECT id, tool_allowlist FROM agents ORDER BY id");
        expect(rows).toEqual([{ id: "collision", tool_allowlist: ["__steward_no_tools__"] }, { id: "empty", tool_allowlist: [] }, { id: "legacy", tool_allowlist: expected }]);
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  live("preserves every reading of ambiguous denies, including unknown tools and installed aliases", async () => {
    const client = await pool!.connect();
    try {
      await client.query("BEGIN");
      await client.query("CREATE TEMP TABLE agents (id text, company_id text, tool_allowlist jsonb) ON COMMIT DROP");
      await client.query("CREATE TEMP TABLE mcp_servers (id text, company_id text, slug text) ON COMMIT DROP");
      await client.query("CREATE TEMP TABLE mcp_tools (server_id text, company_id text, tool_name text) ON COMMIT DROP");
      for (const company of ["ambiguous", "missing", "collision", "literal", "collapsed", "deny_only"]) {
        await client.query("INSERT INTO mcp_servers VALUES ($1, $1, 'a-b')", [company]);
        const entries = company === "deny_only" ? ["!mcp.a-b.mcp.a_b.x"] : ["*", "!mcp.a-b.mcp.a_b.x", "!mcp.a-b.billing.*", "!web.*"];
        await client.query("INSERT INTO agents VALUES ($1, $1, $2)", [company, JSON.stringify(entries)]);
      }
      await client.query("INSERT INTO mcp_servers VALUES ('alias', 'collision', 'a_b')");
      await client.query("INSERT INTO mcp_tools VALUES ('ambiguous','ambiguous','mcp.a_b.x'), ('ambiguous','ambiguous','mcp.a_b.mcp.a_b.x'), ('literal','literal','mcp.a_b.mcp.a_b.x'), ('collapsed','collapsed','mcp.a_b.x')");
      const migration = readFileSync(path.join(drizzleDir, "0024_mcp_canonical_grants.sql"), "utf8");
      for (let pass = 0; pass < 2; pass++) {
        await client.query(migration);
        for (const row of (await client.query("SELECT id, tool_allowlist FROM agents ORDER BY id")).rows) {
          expect(row.tool_allowlist).toEqual(row.id === "deny_only" ? ["__steward_no_tools__", "!mcp.a_b.mcp.a_b.x", "!mcp.a_b.x"] : ["*", "!mcp.a_b.mcp.a_b.x", "!mcp.a_b.x", "!mcp.a_b.billing.*", "!web.*"]);
        }
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  live("migrates only the unique recorded interpretation of legacy per-tool grants", async () => {
    const client = await pool!.connect();
    try {
      await client.query("BEGIN");
      await client.query("CREATE TEMP TABLE agents (id text, company_id text, tool_allowlist jsonb) ON COMMIT DROP");
      await client.query("CREATE TEMP TABLE mcp_servers (id text, company_id text, slug text) ON COMMIT DROP");
      await client.query("CREATE TEMP TABLE mcp_tools (server_id text, company_id text, tool_name text) ON COMMIT DROP");
      for (const company of ["collapsed", "literal", "ambiguous", "missing"]) {
        await client.query("INSERT INTO mcp_servers VALUES ($1, $1, 'a-b')", [company]);
        await client.query("INSERT INTO agents VALUES ($1, $1, '[\"mcp.a-b.mcp.a_b.x\"]')", [company]);
      }
      await client.query("INSERT INTO mcp_tools VALUES ('collapsed','collapsed','mcp.a_b.x'), ('literal','literal','mcp.a_b.mcp.a_b.x'), ('ambiguous','ambiguous','mcp.a_b.x'), ('ambiguous','ambiguous','mcp.a_b.mcp.a_b.x'), ('missing','collapsed','mcp.a_b.x')");
      const migration = readFileSync(path.join(drizzleDir, "0024_mcp_canonical_grants.sql"), "utf8");
      for (let pass = 0; pass < 2; pass++) {
        await client.query(migration);
        expect((await client.query("SELECT id, tool_allowlist FROM agents ORDER BY id")).rows).toEqual([
          { id: "ambiguous", tool_allowlist: ["__steward_no_tools__"] },
          { id: "collapsed", tool_allowlist: ["mcp.a_b.x"] },
          { id: "literal", tool_allowlist: ["mcp.a_b.mcp.a_b.x"] },
          { id: "missing", tool_allowlist: ["__steward_no_tools__"] },
        ]);
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  live("repairs nested wildcard scopes with matchTool prefix semantics and drops ambiguous interpretations", async () => {
    const client = await pool!.connect();
    try {
      await client.query("BEGIN");
      await client.query("CREATE TEMP TABLE agents (id text, company_id text, tool_allowlist jsonb) ON COMMIT DROP");
      await client.query("CREATE TEMP TABLE mcp_servers (id text, company_id text, slug text) ON COMMIT DROP");
      await client.query("CREATE TEMP TABLE mcp_tools (server_id text, company_id text, tool_name text) ON COMMIT DROP");
      for (const company of ["nested", "collapsed", "literal", "ambiguous", "collision"]) {
        await client.query("INSERT INTO mcp_servers VALUES ($1, $1, 'a-b')", [company]);
        const grants = company === "nested" || company === "collision" ? ["mcp.a-b.billing.*", "mcp.a-b.billing.invoices.*"] : ["mcp.a-b.mcp.a_b.billing.*"];
        await client.query("INSERT INTO agents VALUES ($1, $1, $2)", [company, JSON.stringify(grants)]);
      }
      await client.query("INSERT INTO mcp_servers VALUES ('alias', 'collision', 'a_b')");
      for (const company of ["collapsed", "ambiguous"]) {
        for (const tool of ["mcp.a_b.billing.read", "mcp.a_b.billing.write"]) await client.query("INSERT INTO mcp_tools VALUES ($1, $1, $2)", [company, tool]);
      }
      for (const company of ["literal", "ambiguous"]) await client.query("INSERT INTO mcp_tools VALUES ($1, $1, 'mcp.a_b.mcp.a_b.billing.read')", [company]);
      const migration = readFileSync(path.join(drizzleDir, "0024_mcp_canonical_grants.sql"), "utf8");
      for (let pass = 0; pass < 2; pass++) {
        await client.query(migration);
        expect((await client.query("SELECT id, tool_allowlist FROM agents ORDER BY id")).rows).toEqual([
          { id: "ambiguous", tool_allowlist: ["__steward_no_tools__"] },
          { id: "collapsed", tool_allowlist: ["mcp.a_b.billing.*"] },
          { id: "collision", tool_allowlist: ["__steward_no_tools__"] },
          { id: "literal", tool_allowlist: ["mcp.a_b.mcp.a_b.billing.*"] },
          { id: "nested", tool_allowlist: ["mcp.a_b.billing.*", "mcp.a_b.billing.invoices.*"] },
        ]);
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  live("has applied every migration in the journal", async () => {
    const { rows } = await pool!.query<{ n: string }>(`select count(*)::text as n from drizzle.__drizzle_migrations`);
    expect(Number(rows[0]!.n)).toBeGreaterThanOrEqual(journal.entries.length);
  });

  live("constrains every company-owned table to one organization at the database level", async () => {
    const { rows } = await pool!.query<{ table_name: string }>(`
      select c.table_name
      from information_schema.columns c
      join information_schema.columns o
        on o.table_name = c.table_name and o.column_name = 'organization_id' and o.is_nullable = 'NO' and o.table_schema = 'public'
      where c.table_schema = 'public' and c.table_name <> 'companies' and c.column_name = 'company_id' and c.is_nullable = 'NO'
      order by c.table_name
    `);
    const tables = rows.map((r) => r.table_name).filter((t) => !TENANT_FK_EXCEPTIONS.includes(t));
    const { rows: constrained } = await pool!.query<{ conname: string }>(`select conname from pg_constraint where conname like '%\\_tenant\\_fk'`);
    const have = new Set(constrained.map((c) => c.conname.replace(/_tenant_fk$/, "")));
    expect(tables.length).toBeGreaterThan(20);
    expect(tables.filter((t) => !have.has(t))).toEqual([]);
  });

  live("rejects a row whose company belongs to a different organization", async () => {
    const f = await fixture();
    try {
      // organization_id says tenant B, company_id belongs to tenant A: unrepresentable after 0009.
      await expect(
        pool!.query(`insert into tasks (organization_id, company_id, title, created_by) values ($1,$2,$3,$4::jsonb)`, [f.orgB, f.companyA, "cross-tenant", '{"type":"user"}']),
      ).rejects.toThrow(/tenant_fk|foreign key/i);
    } finally {
      await f.cleanup();
    }
  });

  live("deduplicates signals per company rather than globally", async () => {
    const f = await fixture();
    const suffix = Math.random().toString(36).slice(2, 8);
    try {
      const insert = `insert into business_signals (organization_id, company_id, provider, external_id, kind, title) values ($1,$2,$3,$4,$5,$6)`;
      await pool!.query(insert, [f.orgA, f.companyA, `test_${suffix}`, "evt-1", "test", "first"]);
      // Same provider + external id inside the same company is a duplicate and must be rejected.
      await expect(pool!.query(insert, [f.orgA, f.companyA, `test_${suffix}`, "evt-1", "test", "duplicate"])).rejects.toThrow(/unique|duplicate key/i);
      // A different company may legitimately see the same external id; unique index must not be global.
      const { rows } = await pool!.query<{ indexdef: string }>(`select indexdef from pg_indexes where indexname = 'business_signals_company_provider_external_idx'`);
      expect(rows[0]?.indexdef).toContain("company_id");
    } finally {
      await f.cleanup();
    }
  });

  live("keeps suppression records after their organization is deleted", async () => {
    const f = await fixture();
    const suffix = Math.random().toString(36).slice(2, 8);
    const address = `opt-out-${suffix}@example.com`;
    try {
      await pool!.query(`insert into suppression_list (organization_id, company_id, channel, address, reason) values ($1,$2,$3,$4,$5)`, [f.orgA, f.companyA, "email", address, "test"]);
      await pool!.query(`delete from organizations where id = $1`, [f.orgA]);
      const { rows } = await pool!.query<{ n: string }>(`select count(*)::text as n from suppression_list where address = $1`, [address]);
      expect(Number(rows[0]!.n)).toBe(1);
    } finally {
      await pool!.query(`delete from suppression_list where address = $1`, [address]).catch(() => undefined);
      await f.cleanup();
    }
  });
});
