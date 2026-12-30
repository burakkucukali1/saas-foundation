import 'server-only';
import { ApiError, apiPath } from '@workspace/web-core';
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
import {
  RECENT_SIGN_IN_S,
  SIGN_IN_AGAIN,
  type RecoveryCodes,
  type TwoFactorStatus,
} from '../lib/two-factor.ts';
import { currentAccessToken } from './access-token.ts';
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
 * Keeps the language of the emails about the account, in its `locale` attribute. A failure is logged
 * only: the emails then go out in the language it held before, or the default one.
 */
export async function saveEmailLanguage(locale: PasswordResetRequest['locale']): Promise<void> {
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
}

/** Has the email with the link to a new password sent to the user's own verified address. */
export async function requestPasswordReset({ locale }: PasswordResetRequest): Promise<void> {
  // Keycloak writes the email in the account's language.
  await saveEmailLanguage(locale);
  const notification = await client('notification', RESET_TIMEOUT_MS);
  await notification.request('POST', '/me/password-reset-emails', { body: { locale } });
}

/** What Keycloak keeps about recovery codes besides their hashes: a JSON text in the credential. */
const recoveryCodesSchema = z
  .string()
  .transform((text, context): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      context.addIssue({ code: 'custom', message: 'not JSON' });
      return z.NEVER;
    }
  })
  .pipe(
    z.object({
      totalCodes: z.number().int().nonnegative(),
      remainingCodes: z.number().int().nonnegative(),
    }),
  );

const credentialsSchema = z.array(
  z.object({
    type: z.string(),
    userCredentialMetadatas: z
      .array(
        z.object({
          credential: z.object({ id: z.string().min(1), credentialData: z.string().optional() }),
        }),
      )
      .default([]),
  }),
);

interface SecondFactors {
  readonly apps: readonly string[];
  readonly recoveryCodes: readonly { readonly id: string; readonly data: string | undefined }[];
}

/** The user's second factors. Keycloak's answer holds neither secrets nor codes. */
async function readSecondFactors(): Promise<SecondFactors> {
  const all = await (await client('identity')).get('/account/credentials', credentialsSchema);
  const of = (type: string): SecondFactors['recoveryCodes'] =>
    all
      .filter((each) => each.type === type)
      .flatMap((each) => each.userCredentialMetadatas)
      .map(({ credential: { id, credentialData } }) => ({ id, data: credentialData }));
  return { apps: of('otp').map(({ id }) => id), recoveryCodes: of('recovery-authn-codes') };
}

const tokenClaims = z.object({ auth_time: z.number().int().positive() });

/**
 * Whether the user signed in, with everything Keycloak asks for, within the last minutes. The access
 * token says when; it came from Keycloak straight to this server, so its signature adds nothing.
 */
async function signedInRecently(): Promise<boolean> {
  const [, payload = ''] = (await currentAccessToken()).split('.');
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return false;
  }
  const parsed = tokenClaims.safeParse(claims);
  return parsed.success && Date.now() / 1000 - parsed.data.auth_time <= RECENT_SIGN_IN_S;
}

/** Whether two-factor authentication is on, and how many recovery codes are left (docs/adr/0053). */
export async function twoFactorStatus(): Promise<TwoFactorStatus> {
  const { apps, recoveryCodes } = await readSecondFactors();
  const [codes] = recoveryCodes;
  return {
    enabled: apps.length + recoveryCodes.length > 0,
    recoveryCodes: codes === undefined ? undefined : countOf(codes.data),
    signedInRecently: await signedInRecently(),
  };
}

function countOf(data: string | undefined): RecoveryCodes {
  const parsed = recoveryCodesSchema.safeParse(data);
  if (!parsed.success) throw new ApiError(502, undefined, 'The recovery codes are malformed.');
  return { remaining: parsed.data.remainingCodes, total: parsed.data.totalCodes };
}

/**
 * Turns two-factor authentication off: removes the user's recovery codes and authenticator apps at
 * Keycloak. The codes go first: if the second step fails, the app still protects the account.
 */
export async function disableTwoFactor(): Promise<void> {
  if (!(await signedInRecently())) throw new ApiError(403, { code: SIGN_IN_AGAIN });
  const { apps, recoveryCodes } = await readSecondFactors();
  const identity = await client('identity');
  for (const id of [...recoveryCodes.map((codes) => codes.id), ...apps]) {
    try {
      await identity.request('DELETE', apiPath`/account/credentials/${id}`);
    } catch (error) {
      // Gone already, such as from another tab.
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
  }
}
