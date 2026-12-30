import 'server-only';
import { ApiError } from '@workspace/web-core';
import { setTimeout as wait } from 'node:timers/promises';
import { cache } from 'react';
import { z } from 'zod';
import {
  joinName,
  splitName,
  type PasswordResetRequest,
  type Profile,
  type ProfileUpdate,
} from '../lib/profile.ts';
import { client } from './service-client.ts';
import { reportFailure } from './tenant-data.ts';

// The signed-in user's own account, kept by Keycloak (docs/adr/0050): read and changed through its
// Account API with the user's own token, so nobody reaches another account. It returns data, never a
// token (.dependency-cruiser.mjs: pages-get-no-tokens).

/** The account as Keycloak represents it; what this app does not use is kept and sent back. */
const accountSchema = z.looseObject({
  username: z.string(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().optional(),
  emailVerified: z.boolean().default(false),
  attributes: z.record(z.string(), z.array(z.string())).default({}),
});

type Account = z.infer<typeof accountSchema>;

const ACCOUNT = '/account/?userProfileMetadata=false';

async function readAccount(): Promise<Account> {
  return (await client('identity')).get(ACCOUNT, accountSchema);
}

/** Keycloak replaces the whole account, attributes included: a change starts from what it holds now. */
async function writeAccount(account: Account): Promise<void> {
  try {
    await (await client('identity')).request('POST', ACCOUNT, { body: account });
  } catch (error) {
    // Keycloak says 400 for a value it does not accept; the services and the browser say 422.
    if (error instanceof ApiError && error.status === 400) throw new ApiError(422);
    throw error;
  }
}

function profileOf(account: Account): Profile {
  return {
    username: account.username,
    name: joinName(account.firstName, account.lastName),
    ...(account.email === undefined || account.email === '' ? {} : { email: account.email }),
    emailVerified: account.emailVerified,
  };
}

/** The signed-in user's profile, asked once per server render (React's cache). */
export const myProfile = cache(async (): Promise<Profile> => profileOf(await readAccount()));

/** A page does not wait longer than this for the name in its header. */
const HEADER_WAIT_MS = 2_000;

/**
 * The profile for the header's menu (docs/adr/0051), or undefined when Keycloak fails or takes too
 * long: the menu then shows the username of the session, and the page is not held up.
 */
export async function headerProfile(waitMs = HEADER_WAIT_MS): Promise<Profile | undefined> {
  const profile = myProfile().catch(async (error: unknown) => {
    await reportFailure('header profile failed', error);
    return undefined;
  });
  return Promise.race([profile, wait(waitMs, undefined, { ref: false })]);
}

/** Changes the user's full name in Keycloak. The email address and the username stay as they are. */
export async function updateProfile({ name }: ProfileUpdate): Promise<Profile> {
  const account = { ...(await readAccount()), ...splitName(name) };
  await writeAccount(account);
  return profileOf(account);
}

/**
 * The notification service waits up to 15 s while Keycloak sends the email. Giving up sooner would
 * show a failure for an email that goes out.
 */
const RESET_TIMEOUT_MS = 25_000;

/**
 * Has the email with the link to a new password sent to the user's own verified address. Keycloak
 * writes it in the language of the account's `locale` attribute, so that is set first; without it the
 * email still goes out, in the realm's default language.
 */
export async function requestPasswordReset({ locale }: PasswordResetRequest): Promise<void> {
  try {
    const account = await readAccount();
    if (account.attributes['locale']?.[0] !== locale) {
      await writeAccount({
        ...account,
        attributes: { ...account.attributes, locale: [locale] },
      });
    }
  } catch (error) {
    await reportFailure('saving the email language failed', error);
  }
  const notification = await client('notification', RESET_TIMEOUT_MS);
  await notification.request('POST', '/me/password-reset-emails', { body: { locale } });
}
