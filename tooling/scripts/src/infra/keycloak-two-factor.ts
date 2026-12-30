// What two-factor authentication needs of the realm (docs/adr/0053), applied by `pnpm infra:up` to the
// running one, new or old: signing in with a recovery code, new codes right after an authenticator app is
// set up, the limit on failed attempts, and the account events the security emails are made from.
// The first two live in Keycloak's built-in browser flow and required actions. A realm file holds those
// completely or not at all, so they are changed here instead of copying Keycloak's defaults into it.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { ComposeContext } from './compose.ts';
import { APPLY_REALM_LOOK_SCRIPT, kcadmScript, realmFile, runKcadm } from './keycloak-realm.ts';

const KCADM = '/opt/keycloak/bin/kcadm.sh';

const realmSecurity = z.object({
  bruteForceProtected: z.literal(true),
  /** Failed attempts, codes included, until an account waits. */
  failureFactor: z.number().int().min(3).max(30),
  eventsEnabled: z.literal(true),
  /** Seconds. The notification service must be back within this time, or a notice is never sent. */
  eventsExpiration: z.number().int().min(86_400).max(2_592_000),
  /** Only changes of credentials: Keycloak would otherwise keep every sign-in, with its IP address. */
  enabledEventTypes: z.array(z.enum(['UPDATE_CREDENTIAL', 'REMOVE_CREDENTIAL'])).length(2),
});
export type RealmSecurity = z.infer<typeof realmSecurity>;

/** The realm file's limit on failed attempts and its account events; fails if one is missing. */
export function readRealmSecurity(realm: unknown): RealmSecurity {
  return realmSecurity.parse(realm);
}

/** The browser flow's step that asks for a recovery code: off in a new realm. */
export const RECOVERY_CODE_STEP = 'auth-recovery-authn-code-form';

const execution = z.looseObject({
  id: z.string(),
  providerId: z.string().optional(),
  requirement: z.string(),
});

/**
 * The browser flow's recovery code step as an alternative to the authenticator app's code, or
 * undefined when it is one already. Fails when the flow has no such step.
 */
export function recoveryCodeStep(
  executions: unknown,
): Readonly<Record<string, unknown>> | undefined {
  const step = z
    .array(execution)
    .parse(executions)
    .find((each) => each.providerId === RECOVERY_CODE_STEP);
  if (step === undefined) throw new Error(`The browser flow has no step ${RECOVERY_CODE_STEP}.`);
  return step.requirement === 'ALTERNATIVE' ? undefined : { ...step, requirement: 'ALTERNATIVE' };
}

export const READ_BROWSER_FLOW_SCRIPT = kcadmScript(
  `${KCADM} get authentication/flows/browser/executions -r "$1" --config "$cfg"`,
);

/** Changes one step of the browser flow to the JSON on stdin. */
export const APPLY_BROWSER_STEP_SCRIPT = kcadmScript(
  `${KCADM} update authentication/flows/browser/executions -r "$1" --config "$cfg" -f -`,
);

/** Setting up an authenticator app goes on to recovery codes, unless the user has some. */
export const APPLY_TOTP_ACTION_SCRIPT = kcadmScript(
  `${KCADM} update authentication/required-actions/CONFIGURE_TOTP/config -r "$1" --config "$cfg" -f -`,
);

/** Applies all of it to the running realm. Idempotent. Returns the exit status. */
export function applyTwoFactor(context: ComposeContext, realmName = context.config.name): number {
  const security = readRealmSecurity(
    JSON.parse(readFileSync(realmFile(context.root, context.config.name), 'utf8')),
  );
  const flow = runKcadm(context, READ_BROWSER_FLOW_SCRIPT, realmName, { capture: true });
  if (flow.status !== 0) {
    process.stderr.write(flow.stderr);
    return flow.status ?? 1;
  }
  const step = recoveryCodeStep(JSON.parse(flow.stdout));
  const changes = [
    { script: APPLY_REALM_LOOK_SCRIPT, input: security },
    ...(step === undefined ? [] : [{ script: APPLY_BROWSER_STEP_SCRIPT, input: step }]),
    { script: APPLY_TOTP_ACTION_SCRIPT, input: { config: { 'add-recovery-codes': 'true' } } },
  ];
  for (const { script, input } of changes) {
    const status =
      runKcadm(context, script, realmName, { input: JSON.stringify(input) }).status ?? 1;
    if (status !== 0) return status;
  }
  return 0;
}
