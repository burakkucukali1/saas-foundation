// How the accept page explains a refusal, kept out of the component so it can be tested without a
// browser. The tenancy service answers 404 alike for a used, withdrawn, expired or unknown link
// (docs/adr/0035), and 403 when the signed-in user's verified address is not the invited one.

/** Which message explains a refused acceptance, from the HTTP status the BFF answered. */
export function invitationRefusal(
  status: number | undefined,
): 'invalid' | 'otherAddress' | 'failed' {
  if (status === 404) return 'invalid';
  if (status === 403) return 'otherAddress';
  return 'failed';
}
