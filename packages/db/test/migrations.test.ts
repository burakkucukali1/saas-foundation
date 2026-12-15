import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertSqlMigrations, runMigrations } from '../src/migrations.ts';

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'migrations-'));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function write(file: string, content = 'SELECT 1;\n'): void {
  writeFileSync(path.join(directory, file), content);
}

function check(): void {
  assertSqlMigrations(directory);
}

describe('assertSqlMigrations', () => {
  it('accepts timestamped SQL files, plpgsql blocks and dot files', () => {
    write('1765800000000_create-tenants.sql');
    write(
      '1765800000001_add_index.sql',
      'DO $$\nBEGIN\n  PERFORM 1;\nEND;\n$$;\n-- Migration notes are fine as comments\n',
    );
    write('.gitkeep', '');
    expect(check).not.toThrow();
  });

  it.each([
    '1765800000000_create-tenants.js',
    '1765800000000_create-tenants.ts',
    '1_create.sql',
    '17658000000000_too-long.sql',
    '1765800000000_Create.sql',
    'create.sql',
    'notes.md',
  ])('rejects the file name %s', (file) => {
    write(file);
    expect(check).toThrow(`${file}: name must be <13-digit timestamp>_<name>.sql`);
  });

  it('rejects two migrations with the same timestamp', () => {
    write('1765800000000_a.sql');
    write('1765800000000_b.sql');
    expect(check).toThrow(/1765800000000_b\.sql: same timestamp as 1765800000000_a\.sql/);
  });

  it.each(['-- Down Migration', '--- down migration'])(
    'rejects a down section (%s): migrations are forward-only',
    (marker) => {
      write('1765800000000_a.sql', `SELECT 1;\n${marker}\nSELECT 2;\n`);
      expect(check).toThrow('1765800000000_a.sql: migrations are forward-only');
    },
  );

  it.each(['-- Up Migration', '--up migration'])(
    'rejects an up marker (%s), above which SQL would be dropped',
    (marker) => {
      write('1765800000000_a.sql', `SELECT 1;\n${marker}\nSELECT 2;\n`);
      expect(check).toThrow('1765800000000_a.sql: remove the up marker');
    },
  );

  it.each([
    'BEGIN;',
    'commit;',
    '  ROLLBACK ;',
    'START TRANSACTION;',
    'END TRANSACTION;',
    'BEGIN WORK;',
    'BEGIN ISOLATION LEVEL SERIALIZABLE;',
    'COMMIT AND CHAIN;',
    'ABORT;',
    'END;',
    "PREPARE TRANSACTION 'x';",
    'SELECT 2; COMMIT;',
    'COMMIT',
  ])('rejects transaction control %s', (statement) => {
    write('1765800000000_a.sql', `SELECT 1;\n${statement}\n`);
    expect(check).toThrow('1765800000000_a.sql: must not control the transaction');
  });

  it.each([
    "SET search_path = 'other';",
    'SET lock_timeout = 0;',
    'set statement_timeout to 0;',
    'SET SESSION ROLE other;',
    'SET ROLE other;',
    'SET SESSION AUTHORIZATION other;',
    'SET LOCAL ROLE other;',
    'RESET lock_timeout;',
    'RESET ALL;',
    'DISCARD ALL;',
    "SELECT set_config('search_path', 'other', false);",
    "SELECT set_config('search_path', current_setting('search_path') || ',ext', false);",
    "SELECT set_config('search_path', 'other', 'f');",
    "SELECT set_config('search_path', 'other', NOT true);",
    "SELECT set_config('search_path', 'other', 0::boolean);",
  ])('rejects session state that would leak into later migrations: %s', (statement) => {
    write('1765800000000_a.sql', `SELECT 1;\n${statement}\n`);
    expect(check).toThrow('1765800000000_a.sql: must not change session state');
  });

  it('refuses a BEGIN ATOMIC body and asks for dollar quotes', () => {
    write(
      '1765800000000_a.sql',
      'CREATE FUNCTION add(a int, b int) RETURNS int LANGUAGE sql\nBEGIN ATOMIC\n  SELECT a + b;\nEND;\n',
    );
    expect(check).toThrow(
      '1765800000000_a.sql: BEGIN ATOMIC bodies are not supported; write the body with dollar quotes',
    );
  });

  it.each([
    ["SET LOCAL lock_timeout = '10s';", 'transaction-scoped SET LOCAL'],
    ["SELECT set_config('app.flag', 'x', true);", 'transaction-scoped set_config'],
    [
      "SELECT set_config('search_path', current_setting('search_path') || ',ext', TRUE);",
      'transaction-scoped set_config with a nested call',
    ],
    ['SAVEPOINT a; ROLLBACK TO SAVEPOINT a; RELEASE SAVEPOINT a;', 'savepoints'],
    [
      'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $fn$\nBEGIN\n  COMMIT;\n  RETURN 1;\nEND;\n$fn$;',
      'a dollar-quoted body',
    ],
    ["COMMENT ON TABLE t IS 'never COMMIT; or SET role here';", 'string literals'],
    ['-- COMMIT;\n/* SET ROLE x; /* nested */ END; */ SELECT 1;', 'comments'],
    ['ALTER TABLE t ALTER COLUMN c SET DEFAULT 1;', 'SET inside another statement'],
  ])('accepts %s (%s)', (sql) => {
    write('1765800000000_a.sql', sql);
    expect(check).not.toThrow();
  });
});

describe('assertSqlMigrations: FORCE row-level security around backfills (docs/adr/0011)', () => {
  it.each([
    [
      'ALTER TABLE notes NO FORCE ROW LEVEL SECURITY;\nUPDATE notes SET body = trim(body);\nALTER TABLE notes FORCE ROW LEVEL SECURITY;',
    ],
    [
      'alter table only public.notes no force row level security;\nupdate notes set body = lower(body);\nALTER TABLE IF EXISTS notes FORCE ROW LEVEL SECURITY;',
    ],
    ['ALTER TABLE notes ENABLE ROW LEVEL SECURITY;\nALTER TABLE notes FORCE ROW LEVEL SECURITY;'],
    ['ALTER TABLE notes DISABLE ROW LEVEL SECURITY;\nALTER TABLE notes ENABLE ROW LEVEL SECURITY;'],
  ])('accepts a migration that restores FORCE: %s', (sql) => {
    write('1765800000000_a.sql', sql);
    expect(check).not.toThrow();
  });

  it('refuses DISABLE without a later ENABLE on the same table', () => {
    write(
      '1765800000000_a.sql',
      'ALTER TABLE notes DISABLE ROW LEVEL SECURITY;\nUPDATE notes SET body = lower(body);\n',
    );
    expect(check).toThrow(
      '1765800000000_a.sql: DISABLE ROW LEVEL SECURITY on notes needs a later ENABLE in the same migration',
    );
  });

  it('refuses NO FORCE without a later FORCE on the same table', () => {
    write(
      '1765800000000_a.sql',
      'ALTER TABLE notes FORCE ROW LEVEL SECURITY;\nALTER TABLE notes NO FORCE ROW LEVEL SECURITY;\nALTER TABLE other FORCE ROW LEVEL SECURITY;\n',
    );
    expect(check).toThrow(
      '1765800000000_a.sql: NO FORCE ROW LEVEL SECURITY on notes needs a later FORCE in the same migration',
    );
  });

  it.each([
    'ALTER TABLE "Notes" NO FORCE ROW LEVEL SECURITY;\nALTER TABLE "Notes" FORCE ROW LEVEL SECURITY;',
    'ALTER TABLE notes NO FORCE ROW LEVEL SECURITY, ADD COLUMN x int;\nALTER TABLE notes FORCE ROW LEVEL SECURITY;',
  ])('refuses a NO FORCE it cannot follow: %s', (sql) => {
    write('1765800000000_a.sql', sql);
    expect(check).toThrow('write NO FORCE ROW LEVEL SECURITY as its own ALTER TABLE statement');
  });
});

describe('runMigrations', () => {
  it('rejects an invalid service name before connecting', async () => {
    await expect(
      runMigrations({
        service: 'Tenancy; DROP',
        connectionString: 'postgres://nobody@127.0.0.1:1/none',
        directory,
        logger: createLogger({ name: 'test', level: 'silent' }),
      }),
    ).rejects.toThrow('Invalid service name');
  });

  it('rejects invalid migrations before connecting', async () => {
    write('create.sql');
    await expect(
      runMigrations({
        service: 'tenancy',
        connectionString: 'postgres://nobody@127.0.0.1:1/none',
        directory,
        logger: createLogger({ name: 'test', level: 'silent' }),
      }),
    ).rejects.toThrow('create.sql: name must be');
  });
});
