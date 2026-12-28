// The invitations' secrets (docs/adr/0035): 32 random bytes, base64url. Only their SHA-256 is
// stored. A secret of that strength needs no slow hash: nobody can guess one to test it.
import { createHash, randomBytes } from 'node:crypto';
import type { InvitationSecrets } from '../application/invitations.ts';

export const invitationSecrets: InvitationSecrets = {
  create() {
    return randomBytes(32).toString('base64url');
  },
  hash(secret) {
    return createHash('sha256').update(secret, 'utf8').digest();
  },
};
