// Where the operator CLI finds Keycloak and the services on the local infrastructure, and its
// secret from .env (docs/adr/0038). The secret is a value to send to Keycloak, never to print.
import type { ComposeContext } from '../infra/compose.ts';
import { localServiceUrls } from '../web/local-services.ts';

export interface OperatorSettings {
  readonly issuer: string;
  readonly clientSecret: string;
  readonly tenancyUrl: string;
  readonly entitlementUrl: string;
}

/** The settings; throws with a hint when .env lacks the operator's secret. */
export function operatorSettings(
  context: Pick<ComposeContext, 'ports'> & {
    readonly config: Pick<ComposeContext['config'], 'name'>;
  },
  dotenv: Readonly<Record<string, string>>,
): OperatorSettings {
  const clientSecret = dotenv['OPERATOR_CLIENT_SECRET'] ?? '';
  if (clientSecret === '') {
    throw new Error('.env lacks OPERATOR_CLIENT_SECRET. Run `pnpm env:init` first.');
  }
  const urls = localServiceUrls(context);
  return {
    // KC_HOSTNAME in infra/compose.yaml makes this the issuer of every token.
    issuer: `http://localhost:${String(context.ports.KEYCLOAK_PORT)}/realms/${context.config.name}`,
    clientSecret,
    tenancyUrl: urls.TENANCY_URL,
    entitlementUrl: urls.ENTITLEMENT_URL,
  };
}
