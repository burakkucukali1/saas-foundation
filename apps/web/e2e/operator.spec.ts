import { expect, test, type Locator } from '@playwright/test';
import { assignPlan, signInAsAlice, SOUTH } from './support.ts';

// The operator through the whole stack (docs/adr/0038): `pnpm cli plan change` gets a token of the
// operator's own Keycloak client, looks the tenant up by its slug in the tenancy service and puts it
// on a plan in the entitlement service. Both record the action in the tenant's audit trail, which
// the activity page reads back from the audit service. South stays on Free, which plan.spec.ts reads:
// an action that changes nothing is audited all the same.

/** Whether one of the records occurred at or after `since`. */
async function anySince(records: Locator, since: number): Promise<boolean> {
  for (const time of await records.locator('time').all()) {
    const at = Date.parse((await time.getAttribute('datetime')) ?? '');
    if (at >= since) return true;
  }
  return false;
}

test("an operator's plan change shows up in the tenant's activity as an operator action", async ({
  page,
}) => {
  // The services' clocks are this machine's; a second's slack for rounding.
  const since = Date.now() - 1000;
  assignPlan(SOUTH.slug, 'free');

  await signInAsAlice(page, `/t/${SOUTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
  await expect(page.getByTestId('tenant-plan')).toHaveText('Free');
  await page.goto(`/t/${SOUTH.slug}/activity`);
  const activity = page.getByTestId('tenant-activity');
  const changed = activity.locator('li[data-event-type="entitlement.operator.acted.v1"]', {
    hasText: 'Support changed the plan.',
  });
  const lookedUp = activity.locator('li[data-event-type="tenancy.operator.acted.v1"]', {
    hasText: 'Support looked at the workspace’s details.',
  });
  // Eventually consistent: outbox, broker and the audit service's consumer take a moment.
  // The list shows the newest records only. Other tests act in this workspace meanwhile, and may push
  // the two off it before a reload looks, so what was seen once counts.
  const seen = { changed: false, lookedUp: false };
  await expect(async () => {
    await page.reload();
    await expect(activity.getByRole('listitem').first()).toBeVisible({ timeout: 2_000 });
    seen.changed ||= await anySince(changed, since);
    seen.lookedUp ||= await anySince(lookedUp, since);
    expect(seen).toEqual({ changed: true, lookedUp: true });
  }).toPass({ timeout: 30_000 });
});
