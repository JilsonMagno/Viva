import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";

let failed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => console.log(`ok  ${name}`)).catch((error) => {
    failed += 1;
    console.error(`FAIL ${name}\n     ${error.message}`);
  });
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const dir = new URL("../supabase/migrations/", import.meta.url);
const files = fs.readdirSync(dir).filter((file) => file.endsWith(".sql")).sort();
const has = (name) => files.includes(name);

const setup = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;
  create function auth.role() returns text language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '')
  $$;
  grant usage on schema public to anon, authenticated, service_role;
  grant usage on schema auth to authenticated, service_role;
`;

async function fresh() {
  const db = new PGlite();
  await db.exec(setup);
  return db;
}

async function apply(db, names) {
  for (const name of names) await db.exec(fs.readFileSync(new URL(name, dir), "utf8"));
}

console.log("\nMigrations da Viva (PostgreSQL via PGlite (WASM))\n");

await check("ordem completa em banco vazio", async () => {
  const db = await fresh();
  try {
    await apply(db, files);
    const tables = await db.query(`
      select relname from pg_class
      where relnamespace = 'public'::regnamespace
        and relname in ('viva_data', 'viva_foods', 'viva_reports')
      order by relname
    `);
    assert(tables.rows.some((row) => row.relname === "viva_data"), "viva_data deve existir");
    if (has("20261122150000_food_cache.sql")) assert(tables.rows.some((row) => row.relname === "viva_foods"), "viva_foods deve existir");
    if (has("20261122180000_reports.sql") || has("20261122210000_harden_reports.sql")) assert(tables.rows.some((row) => row.relname === "viva_reports"), "viva_reports deve existir");
  } finally {
    await db.close();
  }
});

await check("execução repetida é idempotente", async () => {
  const db = await fresh();
  try {
    await apply(db, files);
    await apply(db, files);
  } finally {
    await db.close();
  }
});

if (has("20261122200000_harden_food_cache.sql")) {
  await check("cache falha claramente sem a migration-base", async () => {
    const db = await fresh();
    let error = null;
    try {
      await apply(db, ["20261122200000_harden_food_cache.sql"]);
    } catch (caught) {
      error = caught;
    } finally {
      await db.close();
    }
    assert(error, "a migration de hardening não deve passar sem viva_foods");
    assert(error.message.includes("20261122150000"), "o erro deve indicar a migration-base");
  });

  await check("cache sobre a migration-base", async () => {
    const db = await fresh();
    try {
      await apply(db, ["20261122090000_init.sql", "20261122150000_food_cache.sql", "20261122200000_harden_food_cache.sql"]);
      const funcs = await db.query(`
        select proname, prosecdef from pg_proc
        where pronamespace = 'public'::regnamespace
          and proname in ('viva_save_food', 'viva_touch_food')
        order by proname
      `);
      assert(funcs.rows.length === 2, "as duas funções devem existir");
      assert(funcs.rows.every((row) => row.prosecdef === false), "as funções devem ser SECURITY INVOKER");
    } finally {
      await db.close();
    }
  });
}

if (has("20261122210000_harden_reports.sql")) {
  await check("relatórios falham claramente sem a migration inicial", async () => {
    const db = await fresh();
    let error = null;
    try {
      await apply(db, ["20261122210000_harden_reports.sql"]);
    } catch (caught) {
      error = caught;
    } finally {
      await db.close();
    }
    assert(error, "a migration de relatórios não deve passar sem viva_data");
    assert(error.message.includes("20261122090000"), "o erro deve indicar a migration inicial");
  });

  await check("relatórios sobre tabela preexistente", async () => {
    const db = await fresh();
    try {
      await apply(db, ["20261122090000_init.sql", "20261122180000_reports.sql", "20261122210000_harden_reports.sql"]);
      const constraints = await db.query("select count(*)::int as n from pg_constraint where conrelid = 'public.viva_reports'::regclass");
      const policies = await db.query("select count(*)::int as n from pg_policies where schemaname = 'public' and tablename = 'viva_reports'");
      assert(constraints.rows[0].n >= 7, "as constraints devem existir");
      assert(policies.rows[0].n === 0, "não deve haver policy de insert direto para authenticated");
    } finally {
      await db.close();
    }
  });
}

if (failed) {
  console.error(`\n${failed} falha(s).`);
  process.exit(1);
}
console.log(`\n${files.length} migrations verificadas, 0 falha(s).\n`);
