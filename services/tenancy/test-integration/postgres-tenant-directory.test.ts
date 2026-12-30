import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invitationUseCases } from '../src/application/invitations.ts';
import { memberUseCases, type MemberChecks } from '../src/application/members.ts';
import { operatorUseCases } from '../src/application/operator.ts';
import { tenantUseCases } from '../src/application/tenants.ts';
import { SERVICE_NAME } from '../src/config.ts';
import type { Tenant } from '../src/domain/tenant.ts';
import {
  postgresTenantDirectory,
  withSubjectTransaction,
} from '../src/infrastructure/postgres-tenant-directory.ts';
import { invitationSecrets } from '../src/infrastructure/invitation-secrets.ts';
import { noMemberDirectory } from '../src/infrastructure/keycloak-member-directory.ts';
import { postgresInvitationStore } from '../src/infrastructure/postgres-invitation-store.ts';
import { postgresMemberStore } from '../src/infrastructure/postgres-member-store.ts';
import { postgresOperatorDirectory } from '../src/infrastructure/postgres-operator-directory.ts';
import { createServiceApp } from '../src/presentation/http/app.ts';
import { fakeAccessClient } from '../test/support/fake-members.ts';
import { unusedSelfService } from '../test/support/fake-self-service.ts';
import { bearer, fakeVerifier } from '../test/support/fake-verifier.ts';
import { ALICE, ATLAS, BOB, BOREAS, MEMBERSHIPS, NOBODY } from '../test/support/fixtures.ts';

// The PostgreSQL adapter against a real database, migrated by the service's own migrations and used
// through the app role, as in production. Tenants and memberships are written the way provisioning
// will write them: by the app role, in a transaction scoped to the tenant.

const logger = createLogger({ name: 'tenancy-it', level: 'silent' });
let postgres: TestPostgres | undefined;
let appPool: pg.Pool | undefined;

function database(): TestPostgres {
  if (postgres === undefined) throw new Error('PostgreSQL did not start');
  return postgres;
}

function app(): pg.Pool {
  if (appPool === undefined) throw new Error('no app pool');
  return appPool;
}

async function provision(tenant: Tenant, members: readonly string[]): Promise<void> {
  await withTenantTransaction(app(), tenant.id, async (client) => {
    await client.query(
      'INSERT INTO tenants (id, slug, name, placement, created_at) VALUES ($1, $2, $3, $4, $5)',
      [tenant.id, tenant.slug, tenant.name, tenant.placement, tenant.createdAt],
    );
    for (const subject of members) {
      await client.query('INSERT INTO memberships (tenant_id, subject) VALUES ($1, $2)', [
        tenant.id,
        subject,
      ]);
    }
  });
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: database().connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME),
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  // One connection: every transaction reuses it, so a leaked setting would show.
  appPool = createPool({
    connectionString: database().connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'tenancy-it',
    logger,
    max: 1,
  });
  for (const tenant of [ATLAS, BOREAS]) {
    await provision(
      tenant,
      MEMBERSHIPS.filter((m) => m.tenantId === tenant.id).map((m) => m.subject),
    );
  }
});

afterAll(async () => {
  await appPool?.end();
  await postgres?.stop();
});

describe('postgresTenantDirectory', () => {
  it('finds a tenant for a member, unchanged', async () => {
    await expect(postgresTenantDirectory(app()).findForMember(BOB, BOREAS.slug)).resolves.toEqual(
      BOREAS,
    );
  });

  it('finds nothing for a non-member or an unknown slug', async () => {
    const directory = postgresTenantDirectory(app());
    await expect(directory.findForMember(BOB, ATLAS.slug)).resolves.toBeUndefined();
    await expect(directory.findForMember(BOB, 'no-such-tenant')).resolves.toBeUndefined();
  });

  it("lists a user's tenants by slug, up to the limit", async () => {
    const directory = postgresTenantDirectory(app());
    await expect(directory.listForMember(ALICE, 10)).resolves.toEqual([ATLAS, BOREAS]);
    await expect(directory.listForMember(ALICE, 1)).resolves.toEqual([ATLAS]);
    await expect(directory.listForMember(NOBODY, 10)).resolves.toEqual([]);
  });

  it.each(['provisioning', 'failed'])(
    'neither finds nor lists a %s tenant, even for its member',
    async (status) => {
      const hidden: Tenant = { ...ATLAS, id: 'c3c3c3c3-0000-4000-8000-0000000000c3', slug: 'cove' };
      await provision(hidden, [ALICE]);
      try {
        await withTenantTransaction(app(), hidden.id, (client) =>
          client.query('UPDATE tenants SET status = $2 WHERE id = $1', [hidden.id, status]),
        );
        const directory = postgresTenantDirectory(app());
        await expect(directory.findForMember(ALICE, 'cove')).resolves.toBeUndefined();
        await expect(directory.listForMember(ALICE, 10)).resolves.toEqual([ATLAS, BOREAS]);
      } finally {
        await withTenantTransaction(app(), hidden.id, (client) =>
          client.query('DELETE FROM tenants WHERE id = $1', [hidden.id]),
        );
      }
    },
  );
});

describe('row-level security on tenants and memberships', () => {
  // Two queries one after the other: a client runs one query at a time.
  const unfiltered = async (client: pg.PoolClient | pg.Pool) => {
    const tenants = await client.query<{ slug: string }>('SELECT slug FROM tenants ORDER BY slug');
    const memberships = await client.query<{ subject: string }>(
      'SELECT subject FROM memberships ORDER BY subject',
    );
    return {
      tenants: tenants.rows.map((row) => row.slug),
      subjects: memberships.rows.map((row) => row.subject),
    };
  };

  it('is read by a runtime role that is neither the table owner nor BYPASSRLS', async () => {
    const { rows } = await app().query<{ superuser: boolean; bypassrls: boolean }>(
      'SELECT rolsuper AS superuser, rolbypassrls AS bypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(rows).toEqual([{ superuser: false, bypassrls: false }]);
    expect(await rowSecurityProblems(app())).toEqual([]);
  });

  it('shows a user only their own memberships and tenants, to queries without filters', async () => {
    expect(await withSubjectTransaction(app(), BOB, (client) => unfiltered(client))).toEqual({
      tenants: [BOREAS.slug],
      subjects: [BOB],
    });
    expect(await withSubjectTransaction(app(), NOBODY, (client) => unfiltered(client))).toEqual({
      tenants: [],
      subjects: [],
    });
  });

  it("shows one tenant's registry entry and memberships in its tenant context, to queries without filters", async () => {
    expect(await withTenantTransaction(app(), ATLAS.id, (client) => unfiltered(client))).toEqual({
      tenants: [ATLAS.slug],
      subjects: [ALICE],
    });
  });

  it('shows nothing without a context, and leaks nothing between users on one connection', async () => {
    const expected: Readonly<Record<string, { tenants: string[]; subjects: string[] }>> = {
      [ALICE]: { tenants: [ATLAS.slug, BOREAS.slug], subjects: [ALICE, ALICE] },
      [BOB]: { tenants: [BOREAS.slug], subjects: [BOB] },
      [NOBODY]: { tenants: [], subjects: [] },
    };
    for (const subject of [ALICE, BOB, NOBODY, ALICE, BOB]) {
      expect(await withSubjectTransaction(app(), subject, (client) => unfiltered(client))).toEqual(
        expected[subject],
      );
      expect(await unfiltered(app())).toEqual({ tenants: [], subjects: [] });
    }
  });

  it('lets a user write nothing: no membership for themselves, no tenant', async () => {
    await expect(
      withSubjectTransaction(app(), BOB, (client) =>
        client.query('INSERT INTO memberships (tenant_id, subject) VALUES ($1, $2)', [
          ATLAS.id,
          BOB,
        ]),
      ),
    ).rejects.toThrow(/row-level security policy/);
    await expect(
      withSubjectTransaction(app(), BOB, (client) =>
        client.query(
          "INSERT INTO tenants (id, slug, name) VALUES (gen_random_uuid(), 'bobs-own', 'Bob''s own')",
        ),
      ),
    ).rejects.toThrow(/row-level security policy/);
    const renamed = await withSubjectTransaction(app(), BOB, (client) =>
      client.query("UPDATE tenants SET name = 'Taken over'"),
    );
    const removed = await withSubjectTransaction(app(), BOB, (client) =>
      client.query('DELETE FROM memberships'),
    );
    expect([renamed.rowCount, removed.rowCount]).toEqual([0, 0]);
    await expect(postgresTenantDirectory(app()).findForMember(ALICE, BOREAS.slug)).resolves.toEqual(
      BOREAS,
    );
  });

  it('refuses, in one tenant context, a membership of another tenant', async () => {
    await expect(
      withTenantTransaction(app(), ATLAS.id, (client) =>
        client.query('INSERT INTO memberships (tenant_id, subject) VALUES ($1, $2)', [
          BOREAS.id,
          NOBODY,
        ]),
      ),
    ).rejects.toThrow(/row-level security policy/);
  });
});

const notAsked: MemberChecks = {
  memberLimit: () => Promise.reject(new Error('not asked here')),
  mayGiveRole: () => Promise.reject(new Error('not asked here')),
  beginRemoval: () => Promise.reject(new Error('not asked here')),
};

describe('the HTTP API on the database', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const service = createServiceApp({
      logger,
      tenants: tenantUseCases({ tenants: postgresTenantDirectory(app()) }),
      // Only the tenant operations are asked here: the member and invitation operations are covered
      // by test/http.test.ts, postgres-member-store.test.ts and postgres-invitation-store.test.ts.
      members: memberUseCases({
        store: postgresMemberStore(app()),
        checks: notAsked,
        directory: noMemberDirectory,
        clock: () => new Date(),
      }),
      invitations: invitationUseCases({
        store: postgresInvitationStore(app()),
        checks: notAsked,
        secrets: invitationSecrets,
        mailer: { send: () => Promise.reject(new Error('not asked here')) },
        acceptUrl: () => 'http://localhost/not-asked-here',
        clock: () => new Date(),
      }),
      // Covered by postgres-operator-directory.test.ts.
      operator: operatorUseCases({
        directory: postgresOperatorDirectory(app()),
        clock: () => new Date(),
      }),
      // Covered by postgres-self-service.test.ts.
      selfService: unusedSelfService,
      access: fakeAccessClient(() => false),
      verifier: fakeVerifier,
      readiness: {},
    });
    server = service.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('answers 200 to a member and 403 to a non-member or for an unknown tenant', async () => {
    const statuses = await Promise.all(
      [
        [BOB, BOREAS.slug],
        [BOB, ATLAS.slug],
        [NOBODY, ATLAS.slug],
        [ALICE, 'no-such-tenant'],
      ].map(
        async ([subject = '', slug = '']) =>
          (await fetch(`${base}/tenants/${slug}`, { headers: bearer(subject) })).status,
      ),
    );
    expect(statuses).toEqual([200, 403, 403, 403]);
  });
});
