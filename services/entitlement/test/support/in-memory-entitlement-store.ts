import type { EntitlementStore } from '../../src/application/entitlements.ts';
import type { MembershipWriter } from '../../src/application/memberships.ts';
import type { OutgoingEvent } from '../../src/application/events.ts';

interface TenantState {
  planKey: string | undefined;
  members: number;
  /** subject → last applied version and whether it is a member after it. */
  readonly memberships: Map<string, { version: number; member: boolean }>;
  /** `<meter>@<periodStart>` → used. */
  readonly counters: Map<string, number>;
}

/**
 * The stores' ports in memory, for the use case and HTTP tests. Calls run one at a time here, which
 * is what the PostgreSQL adapter's row locks give (covered in test-integration/). Like a
 * transaction, a decision that throws writes nothing.
 */
export function inMemoryEntitlements(): {
  readonly store: EntitlementStore;
  readonly writerFor: (tenantId: string) => MembershipWriter;
  readonly events: { tenantId: string; event: OutgoingEvent }[];
  readonly tenant: (tenantId: string) => TenantState;
  /** Forgets every tenant and event, for a test that starts from nothing. */
  readonly reset: () => void;
  /** Set `recording` to make every write of an operator's record fail, as a broken outbox would. */
  readonly faults: { recording: boolean };
} {
  const tenants = new Map<string, TenantState>();
  const events: { tenantId: string; event: OutgoingEvent }[] = [];
  const faults = { recording: false };
  const refusesRecord = (list: readonly OutgoingEvent[]): boolean =>
    faults.recording && list.some((event) => event.type === 'entitlement.operator.acted.v1');
  const tenant = (tenantId: string): TenantState => {
    let state = tenants.get(tenantId);
    if (state === undefined) {
      state = { planKey: undefined, members: 0, memberships: new Map(), counters: new Map() };
      tenants.set(tenantId, state);
    }
    return state;
  };
  const publish = (tenantId: string, list: readonly OutgoingEvent[] = []): void => {
    for (const event of list) events.push({ tenantId, event });
  };

  const store: EntitlementStore = {
    read(tenantId, periodStart, record = []) {
      if (refusesRecord(record)) return Promise.reject(new Error('fictional outbox failure'));
      publish(tenantId, record);
      const state = tenants.get(tenantId);
      const counters: Record<string, number> = {};
      for (const [key, used] of state?.counters ?? []) {
        const [meter, period] = key.split('@');
        if (meter !== undefined && period === periodStart) counters[meter] = used;
      }
      return Promise.resolve({
        planKey: state?.planKey,
        members: state?.members ?? 0,
        counters,
      });
    },
    recordUsage(tenantId, counter, decide) {
      try {
        const state = tenant(tenantId);
        const key = `${counter.meter}@${counter.periodStart}`;
        const decision = decide({ planKey: state.planKey, used: state.counters.get(key) ?? 0 });
        if (decision.write !== undefined) {
          state.counters.set(key, decision.write.value);
          publish(tenantId, decision.write.events);
        }
        return Promise.resolve(decision.result);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },
    async assignPlan(tenantId, periodStart, decide) {
      try {
        const { counters } = await store.read(tenantId, periodStart, []);
        const state = tenant(tenantId);
        const decision = decide({ planKey: state.planKey, members: state.members, counters });
        if (decision.write !== undefined) {
          if (refusesRecord(decision.write.events)) throw new Error('fictional outbox failure');
          state.planKey = decision.write.value;
          publish(tenantId, decision.write.events);
        }
        return decision.result;
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    },
  };

  const writerFor = (tenantId: string): MembershipWriter => {
    let locked = false;
    const lockedTenant = (): TenantState => {
      if (!locked)
        throw new Error('lockTenant comes first (the PostgreSQL adapter needs its lock).');
      return tenant(tenantId);
    };
    return {
      lockTenant() {
        locked = true;
        const state = tenant(tenantId);
        return Promise.resolve({ planKey: state.planKey, members: state.members });
      },
      applyMembership(subject, version, member) {
        const state = lockedTenant();
        const last = state.memberships.get(subject);
        const wasMember = last?.member ?? false;
        if (last !== undefined && last.version >= version) {
          return Promise.resolve({ applied: false, wasMember });
        }
        state.memberships.set(subject, { version, member });
        return Promise.resolve({ applied: true, wasMember });
      },
      addMembers(delta) {
        const state = lockedTenant();
        state.members += delta;
        if (state.members < 0) throw new Error('members >= 0 (the CHECK of the migration)');
        return Promise.resolve(state.members);
      },
      publish(event) {
        publish(tenantId, [event]);
        return Promise.resolve();
      },
    };
  };

  const reset = (): void => {
    tenants.clear();
    events.length = 0;
  };
  return { store, writerFor, events, tenant, reset, faults };
}
