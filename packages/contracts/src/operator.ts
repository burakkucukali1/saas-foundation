// The operator (docs/adr/0038): a Keycloak client of its own, `operator-service`, used by `pnpm cli`
// with the client credentials grant. Services recognize it as the calling service `operator`
// (`callingService` in @workspace/auth, docs/adr/0034) and record each of its actions as an event.

/** The calling service of an operator's token: its client is `operator-service`. */
export const OPERATOR_SERVICE = 'operator';
