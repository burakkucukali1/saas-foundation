import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  createPool,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { OUTBOX_RELAY_SETTING } from '@workspace/messaging';
import {
  backendPid,
  startTestPostgres,
  untilBlockedBy,
  type TestPostgres,
} from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CreateResult, NewInvitation } from '../src/application/invitations.ts';
import { SERVICE_NAME } from '../src/config.ts';
import { INVITATION_BUDGET_WINDOW_MS, INVITATIONS_PER_DAY } from '../src/domain/invitation.ts';
import type { Tenant } from '../src/domain/tenant.ts';
import { postgresInvitationStore } from '../src/infrastructure/postgres-invitation-store.ts';
import { postgresMemberStore } from '../src/infrastructure/postgres-member-store.ts';
import { ALICE, ATLAS, BOB, BOREAS, NOBODY } from '../test/support/fixtures.ts';

// The invitation store against a real database, migrated by the service's own migrations and used
// through the app role, as in production (docs/adr/0035). Each test starts from Atlas with alice as
// its only member, and Boreas with bob, and no invitations.

const logger = createLogger({ name: 'tenancy-invitations-it', level: 'silent' });
const NOW = new Date('2026-12-27T10:00:00.000Z');
const LATER = new Date('2027-01-03T10:00:00.000Z');
const AFTER = new Date('2027-01-04T10:00:00.000Z');
const BOB_EMAIL = 'bob@example.test';
let postgres: TestPostgres | undefined;
let appPool: pg.Pool | undefined;
let migratorPool: pg.Pool | undefined;

function app(): pg.Pool {
  if (appPool === undefined) throw new Error('no app pool');
  return appPool;
}

function migrator(): pg.Pool {
  if (migratorPool === undefined) throw new Error('no migrator pool');
  return migratorPool;
}

async function provision(tenant: Tenant, members: readonly string[]): Promise<void> {
  await withTenantTransaction(app(), tenant.id, async (client) => {
    await client.query(
      'INSERT INTO tenants (id, slug, name, placement, created_at) VALUES ($1, $2, $3, $4, $5)',
      [tenant.id, tenant.slug, tenant.name, tenant.placement, tenant.createdAt],
    );
    for (const subject of members) {
      await client.query(
        'INSERT INTO memberships (tenant_id, subject, created_at) VALUES ($1, $2, $3)',
        [tenant.id, subject, NOW],
      );
    }
  });
}

/** The outbox as the relay sees it (all tenants). */
async function outbox(): Promise<{ tenant_id: string; type: string; payload: unknown }[]> {
  return withSettingsTransaction(app(), { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<{ tenant_id: string; type: string; payload: unknown }>(
      'SELECT tenant_id, type, payload FROM outbox ORDER BY occurred_at, id',
    );
    return rows;
  });
}

type OutboxEvent = Awaited<ReturnType<typeof outbox>>[number];

/** The events' types, sorted: one transaction's events share their time, so their order is not kept. */
const types = (events: readonly OutboxEvent[]): string[] =>
  events.map((event) => event.type).toSorted();

const payloadOf = (events: readonly OutboxEvent[], type: string): unknown =>
  events.find((event) => event.type === type)?.payload;

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  const migratorUrl = postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME);
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: migratorUrl,
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  migratorPool = createPool({
    connectionString: migratorUrl,
    applicationName: 'tenancy-it',
    logger,
  });
  appPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'tenancy-invitations-it',
    logger,
  });
});

afterAll(async () => {
  await appPool?.end();
  await migratorPool?.end();
  await postgres?.stop();
});

beforeEach(async () => {
  await migrator().query('TRUNCATE tenants, memberships, invitations, outbox CASCADE');
  await provision(ATLAS, [ALICE]);
  await provision(BOREAS, [BOB]);
});

const store = () => postgresInvitationStore(app());
const members = () => postgresMemberStore(app());

const hashOf = (secret: string): Uint8Array => createHash('sha256').update(secret).digest();

function invitation(email: string, secret = `secret-of-${email}`): NewInvitation {
  return {
    email,
    tokenHash: hashOf(secret),
    invitedBy: ALICE,
    createdAt: NOW,
    expiresAt: LATER,
  };
}

async function invite(email: string, limit: number | null = null): Promise<CreateResult> {
  return store().create(ATLAS.id, invitation(email), limit, 'req-1');
}

async function invitedId(email: string): Promise<string> {
  const result = await invite(email);
  if (result.status !== 'created') throw new Error(`not created: ${result.status}`);
  return result.id;
}

const accept = (email: string, subject = BOB, at = NOW, secret = `secret-of-${email}`) =>
  store().accept(ATLAS.id, hashOf(secret), { subject, email }, 'req-2', at);

describe('postgresInvitationStore', () => {
  it('stores an invitation with only the token’s hash, writes its event, and lists it', async () => {
    const id = await invitedId(BOB_EMAIL);
    await expect(store().list(ATLAS.id, NOW)).resolves.toEqual([
      { id, email: BOB_EMAIL, invitedBy: ALICE, createdAt: NOW, expiresAt: LATER },
    ]);
    await expect(store().list(BOREAS.id, NOW)).resolves.toEqual([]);
    const { rows } = await withTenantTransaction(app(), ATLAS.id, (client) =>
      client.query<{ token_hash: Buffer }>('SELECT * FROM invitations WHERE id = $1', [id]),
    );
    // No column holds the secret itself: only its hash is stored.
    expect(rows.map((row) => row.token_hash.toString('hex'))).toEqual([
      Buffer.from(hashOf(`secret-of-${BOB_EMAIL}`)).toString('hex'),
    ]);
    expect(JSON.stringify(rows)).not.toContain(`secret-of-${BOB_EMAIL}`);
    expect(await outbox()).toEqual([
      {
        tenant_id: ATLAS.id,
        type: 'tenancy.invitation.created.v1',
        payload: { invitationId: id, invitedBy: ALICE, expiresAt: LATER.toISOString() },
      },
    ]);
  });

  it('names the role it offers in its event', async () => {
    const role = { kind: 'tenant', roleId: '0c0c0c0c-0000-4000-8000-00000000000c' } as const;
    await store().create(ATLAS.id, { ...invitation(BOB_EMAIL), role }, null, 'req-1');
    expect((await outbox()).map(({ payload }) => payload)).toMatchObject([
      { invitedBy: ALICE, role },
    ]);
  });

  it('leaves a system role out of its event that the contract does not have', async () => {
    const role = { kind: 'system', key: 'gone' } as const;
    await store().create(ATLAS.id, { ...invitation(BOB_EMAIL), role }, null, 'req-1');
    const [event] = await outbox();
    expect(event?.payload).toMatchObject({ invitedBy: ALICE });
    expect(event?.payload).not.toHaveProperty('role');
  });

  it('counts open invitations as seats, and frees the seat of one withdrawn or expired', async () => {
    await expect(invite('first@example.test', 3)).resolves.toMatchObject({ status: 'created' });
    const second = await invitedId('second@example.test');
    // Alice and two open invitations fill the three seats.
    await expect(invite('third@example.test', 3)).resolves.toEqual({ status: 'limit' });
    await expect(store().revoke(ATLAS.id, second, ALICE, 'withdrawn', 'r', NOW)).resolves.toBe(
      true,
    );
    await expect(invite('third@example.test', 3)).resolves.toMatchObject({ status: 'created' });
    // Once they expire, the invitations hold no seat.
    await expect(
      store().create(
        ATLAS.id,
        {
          ...invitation('fourth@example.test'),
          createdAt: AFTER,
          expiresAt: new Date('2027-01-11T10:00:00.000Z'),
        },
        3,
        'r',
      ),
    ).resolves.toMatchObject({ status: 'created' });
  });

  it('refuses a second open invitation of one address, without an event', async () => {
    await invitedId(BOB_EMAIL);
    await expect(invite(BOB_EMAIL)).resolves.toEqual({ status: 'invited' });
    expect(await outbox()).toHaveLength(1);
  });

  it('makes only one of two invitations of one address sent at once', async () => {
    // Different secrets: the address alone must refuse the second, not the hash's unique key.
    const results = await Promise.all(
      ['one', 'two'].map((secret) =>
        store().create(ATLAS.id, invitation(BOB_EMAIL, secret), null, secret),
      ),
    );
    expect(results.map((result) => result.status).toSorted()).toEqual(['created', 'invited']);
    expect(await outbox()).toHaveLength(1);
  });

  it('lets two invitations for the last free seat not both pass the limit', async () => {
    const results = await Promise.all([
      invite('first@example.test', 2),
      invite('second@example.test', 2),
    ]);
    expect(results.map((result) => result.status).toSorted()).toEqual(['created', 'limit']);
    await expect(store().list(ATLAS.id, NOW)).resolves.toHaveLength(1);
  });

  it('counts the seats only after another change holding the tenant has committed', async () => {
    // Deterministic: another transaction holds the tenant row and fills the last seat meanwhile.
    // Without the lock the invitation would count one seat, and pass.
    let inviting: Promise<CreateResult> | undefined;
    await withTenantTransaction(app(), ATLAS.id, async (client) => {
      await client.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [ATLAS.id]);
      inviting = invite(BOB_EMAIL, 2);
      await untilBlockedBy(migrator(), await backendPid(client), inviting);
      await client.query(
        'INSERT INTO memberships (tenant_id, subject, created_at) VALUES ($1, $2, $3)',
        [ATLAS.id, NOBODY, NOW],
      );
    });
    await expect(inviting).resolves.toEqual({ status: 'limit' });
  });

  it('invites to no tenant that is not active, and to no tenant id it does not hold', async () => {
    await withTenantTransaction(app(), ATLAS.id, (client) =>
      client.query("UPDATE tenants SET status = 'provisioning' WHERE id = $1", [ATLAS.id]),
    );
    await expect(invite(BOB_EMAIL)).resolves.toEqual({ status: 'inactive' });
    const unknown = 'c3c3c3c3-0000-4000-8000-0000000000c3';
    await expect(store().create(unknown, invitation(BOB_EMAIL), null, 'r')).resolves.toEqual({
      status: 'inactive',
    });
    expect(await outbox()).toEqual([]);
  });

  it('makes the invited user a member once, with both events', async () => {
    const id = await invitedId('nobody@example.test');
    await expect(accept('nobody@example.test', NOBODY)).resolves.toEqual({
      status: 'accepted',
      tenant: ATLAS,
    });
    await expect(members().has(ATLAS.id, NOBODY)).resolves.toBe(true);
    // Used up: the same link makes nobody a member again.
    await expect(accept('nobody@example.test', NOBODY)).resolves.toEqual({ status: 'invalid' });
    await expect(store().list(ATLAS.id, NOW)).resolves.toEqual([]);
    const events = await outbox();
    expect(types(events)).toEqual([
      'tenancy.invitation.accepted.v1',
      'tenancy.invitation.created.v1',
      'tenancy.member.added.v1',
    ]);
    expect(payloadOf(events, 'tenancy.invitation.accepted.v1')).toEqual({
      invitationId: id,
      subject: NOBODY,
    });
  });

  it('keeps the role offered, and hands it on with who offered it when the user joins', async () => {
    const roleId = '0c0c0c0c-0000-4000-8000-00000000000c';
    const roles = {
      'tenant@example.test': { kind: 'tenant', roleId },
      'system@example.test': { kind: 'system', key: 'owner' },
      'dropped@example.test': { kind: 'system', key: 'no-longer-a-role' },
    } as const;
    for (const [email, role] of Object.entries(roles)) {
      await store().create(ATLAS.id, { ...invitation(email), role }, null, 'r');
    }
    const listed = await store().list(ATLAS.id, NOW);
    expect(Object.fromEntries(listed.map((each) => [each.email, each.role]))).toEqual(roles);
    const joinedAs = async (email: string, subject: string): Promise<unknown> => {
      await migrator().query('TRUNCATE outbox');
      await expect(accept(email, subject)).resolves.toMatchObject({ status: 'accepted' });
      return payloadOf(await outbox(), 'tenancy.member.added.v1');
    };
    expect(await joinedAs('tenant@example.test', BOB)).toMatchObject({
      subject: BOB,
      grant: { role: { kind: 'tenant', roleId }, grantedBy: ALICE },
    });
    expect(await joinedAs('system@example.test', NOBODY)).toMatchObject({
      grant: { role: { kind: 'system', key: 'owner' }, grantedBy: ALICE },
    });
    // A role the contract no longer knows does not keep the user out: they join without one.
    expect(await joinedAs('dropped@example.test', 'user-late')).not.toHaveProperty('grant');
  });

  it('stores no invitation with two roles, or a key that is none', async () => {
    const insert = (systemRole: string | null, roleId: string | null) =>
      withTenantTransaction(app(), ATLAS.id, (client) =>
        client.query(
          `INSERT INTO invitations
             (tenant_id, id, email, token_hash, invited_by, created_at, expires_at, system_role, role_id)
           VALUES ($1, gen_random_uuid(), $2, $3, $4, $5, $6, $7, $8)`,
          [ATLAS.id, BOB_EMAIL, Buffer.from(hashOf('s')), ALICE, NOW, LATER, systemRole, roleId],
        ),
      );
    await expect(insert('owner', '0c0c0c0c-0000-4000-8000-00000000000c')).rejects.toThrow(
      /invitations_one_role/,
    );
    await expect(insert('Owner!', null)).rejects.toThrow(/invitations_one_role/);
  });

  it('uses the invitation up for a member already, without a second membership', async () => {
    await invitedId('alice@example.test');
    await expect(accept('alice@example.test', ALICE)).resolves.toEqual({
      status: 'member',
      tenant: ATLAS,
    });
    await expect(members().list(ATLAS.id)).resolves.toHaveLength(1);
    expect(types(await outbox())).toEqual([
      'tenancy.invitation.accepted.v1',
      'tenancy.invitation.created.v1',
    ]);
  });

  it('leaves the invitation open for a user with another address', async () => {
    await invitedId(BOB_EMAIL);
    await expect(
      store().accept(
        ATLAS.id,
        hashOf(`secret-of-${BOB_EMAIL}`),
        { subject: NOBODY, email: 'nobody@example.test' },
        'r',
        NOW,
      ),
    ).resolves.toEqual({ status: 'other-address' });
    await expect(members().has(ATLAS.id, NOBODY)).resolves.toBe(false);
    await expect(accept(BOB_EMAIL)).resolves.toMatchObject({ status: 'accepted' });
  });

  it('accepts no expired, withdrawn or unknown invitation, nor one through another tenant', async () => {
    const id = await invitedId(BOB_EMAIL);
    await expect(accept(BOB_EMAIL, BOB, AFTER)).resolves.toEqual({ status: 'invalid' });
    await expect(accept(BOB_EMAIL, BOB, NOW, 'another-secret')).resolves.toEqual({
      status: 'invalid',
    });
    await expect(
      store().accept(
        BOREAS.id,
        hashOf(`secret-of-${BOB_EMAIL}`),
        { subject: BOB, email: BOB_EMAIL },
        'r',
        NOW,
      ),
    ).resolves.toEqual({ status: 'invalid' });
    await expect(store().revoke(ATLAS.id, id, ALICE, 'withdrawn', 'r', NOW)).resolves.toBe(true);
    await expect(store().revoke(ATLAS.id, id, ALICE, 'withdrawn', 'r', NOW)).resolves.toBe(false);
    await expect(accept(BOB_EMAIL)).resolves.toEqual({ status: 'invalid' });
    await expect(members().has(ATLAS.id, BOB)).resolves.toBe(false);
    const events = await outbox();
    expect(types(events)).toEqual([
      'tenancy.invitation.created.v1',
      'tenancy.invitation.revoked.v1',
    ]);
    expect(payloadOf(events, 'tenancy.invitation.revoked.v1')).toEqual({
      invitationId: id,
      revokedBy: ALICE,
      reason: 'withdrawn',
    });
  });

  it('lets one of two accepts of the same link at once succeed', async () => {
    const id = await invitedId(BOB_EMAIL);
    const results = await Promise.all([accept(BOB_EMAIL, BOB), accept(BOB_EMAIL, NOBODY)]);
    expect(results.map((result) => result.status).toSorted()).toEqual(['accepted', 'invalid']);
    const joined = (await members().list(ATLAS.id)).filter((member) => member.subject !== ALICE);
    expect(joined).toHaveLength(1);
    const events = await outbox();
    expect(types(events)).toEqual([
      'tenancy.invitation.accepted.v1',
      'tenancy.invitation.created.v1',
      'tenancy.member.added.v1',
    ]);
    expect(payloadOf(events, 'tenancy.invitation.accepted.v1')).toMatchObject({ invitationId: id });
  });

  it('puts a new invitation in the place of an open one, or leaves that one as it was', async () => {
    const id = await invitedId(BOB_EMAIL);
    const again = (limit: number | null, replaces: string, tenant = ATLAS) =>
      store().create(tenant.id, invitation(BOB_EMAIL, 'another secret'), limit, 'r', replaces);
    const openIds = async () => (await store().list(ATLAS.id, NOW)).map((each) => each.id);
    // No seat for it: alice alone fills the plan. The withdrawal is rolled back, its event too.
    const before = (await outbox()).length;
    await expect(again(1, id)).resolves.toEqual({ status: 'limit' });
    await expect(again(null, id, BOREAS)).resolves.toEqual({ status: 'gone' });
    expect(await openIds()).toEqual([id]);
    expect((await outbox()).length).toBe(before);
    // With two seats, alice's and the one it takes over, it goes.
    const made = await again(2, id);
    expect(made.status).toBe('created');
    expect(await openIds()).toEqual([made.status === 'created' ? made.id : '']);
    expect(types(await outbox())).toEqual([
      'tenancy.invitation.created.v1',
      'tenancy.invitation.created.v1',
      'tenancy.invitation.revoked.v1',
    ]);
    await expect(again(null, id)).resolves.toEqual({ status: 'gone' });
  });

  it('makes no more than a day’s invitations of a tenant, the withdrawn ones counted', async () => {
    for (let each = 0; each < INVITATIONS_PER_DAY; each += 1) {
      const id = await invitedId(`guest-${String(each)}@example.test`);
      await store().revoke(ATLAS.id, id, ALICE, 'withdrawn', 'r', NOW);
    }
    await expect(invite('one-more@example.test')).resolves.toEqual({ status: 'budget' });
    // Another tenant has its own day; a day later, this one has a new one.
    await expect(
      store().create(BOREAS.id, invitation('one-more@example.test'), null, 'r'),
    ).resolves.toMatchObject({ status: 'created' });
    const tomorrow = new Date(NOW.getTime() + INVITATION_BUDGET_WINDOW_MS);
    await expect(
      store().create(
        ATLAS.id,
        { ...invitation('one-more@example.test'), createdAt: tomorrow, expiresAt: AFTER },
        null,
        'r',
      ),
    ).resolves.toMatchObject({ status: 'created' });
  });

  it('withdraws no expired invitation: it holds no seat and its link works no more', async () => {
    const id = await invitedId(BOB_EMAIL);
    await expect(store().revoke(ATLAS.id, id, ALICE, 'withdrawn', 'r', AFTER)).resolves.toBe(false);
    expect(types(await outbox())).toEqual(['tenancy.invitation.created.v1']);
  });

  it('gives the app role no way to reopen, rewrite or delete an invitation', async () => {
    const id = await invitedId(BOB_EMAIL);
    await accept(BOB_EMAIL);
    const attempts = [
      'UPDATE invitations SET accepted_at = NULL, accepted_by = NULL WHERE id = $1',
      "UPDATE invitations SET email = 'eve@example.test' WHERE id = $1",
      "UPDATE invitations SET token_hash = '\\x00'::bytea WHERE id = $1",
      'DELETE FROM invitations WHERE id = $1',
    ];
    for (const sql of attempts) {
      await expect(
        withTenantTransaction(app(), ATLAS.id, (client) => client.query(sql, [id])),
      ).rejects.toMatchObject({ code: '42501' });
    }
    await expect(accept(BOB_EMAIL, NOBODY)).resolves.toEqual({ status: 'invalid' });
  });

  it('cannot reach another tenant’s invitations through row-level security', async () => {
    const id = await invitedId(BOB_EMAIL);
    await expect(store().revoke(BOREAS.id, id, BOB, 'withdrawn', 'r', NOW)).resolves.toBe(false);
    const { rows } = await withTenantTransaction(app(), BOREAS.id, (client) =>
      client.query('SELECT id FROM invitations'),
    );
    expect(rows).toEqual([]);
  });
});
