// How the app's home explains a refused new tenant (docs/adr/0039), kept out of the component so it
// can be tested without a browser. The tenancy service decides: 403 when the user's address is not
// verified, 409 when the slug is taken or the user has a tenant already.

/** Which message explains a refused tenant, from the HTTP status the BFF answered. */
export function newTenantRefusal(
  status: number | undefined,
): 'unverified' | 'conflict' | 'invalid' | 'failed' {
  if (status === 403) return 'unverified';
  if (status === 409) return 'conflict';
  if (status === 422) return 'invalid';
  return 'failed';
}
