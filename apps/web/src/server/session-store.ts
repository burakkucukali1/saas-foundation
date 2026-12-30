import { createHash, randomBytes } from 'node:crypto';
import type { RedisClient } from './redis.ts';
import { z } from 'zod';
import { twoFactorActionSchema } from '../lib/two-factor.ts';
import { seal, unseal, type SessionKey } from './session-crypto.ts';

// Server-side sessions in Redis (docs/adr/0009). The browser holds only a random session id; Redis
// holds the tokens, encrypted, under a key derived from a hash of the id, so neither a copy of
// Redis nor its keys gives anyone a working cookie. Deleting the key ends the session at once.
//
// Keys, all under `<project name>:web:` (the Redis ACL of the `web` user, docs/adr/0008):
//   session:<sha256(id)>      sealed SessionData, expires with the refresh token
//   user:<sha256(subject)>    sorted set of the user's session hashes, scored by expiry (epoch ms),
//                             for revoking all of them at once; expired members are pruned
//                             on every login, so it holds at most the live sessions
//   login:<sha256(id)>        sealed PendingLogin, single use, 10 minutes
//   lock:<sha256(id)>         refresh lock of one session

const sessionSchema = z.object({
  subject: z.string().min(1),
  username: z.string(),
  idToken: z.string().min(1),
  accessToken: z.string().min(1),
  /** Epoch milliseconds. */
  accessTokenExpiresAt: z.number().int(),
  refreshToken: z.string().min(1),
  refreshTokenExpiresAt: z.number().int(),
  createdAt: z.number().int(),
});
export type SessionData = z.infer<typeof sessionSchema>;

const pendingLoginSchema = z.object({
  state: z.string().min(1),
  nonce: z.string().min(1),
  codeVerifier: z.string().min(1),
  returnTo: z.string().startsWith('/'),
  /** What the user goes to Keycloak for besides signing in (docs/adr/0053). */
  action: twoFactorActionSchema.optional(),
});
export type PendingLogin = z.infer<typeof pendingLoginSchema>;

export const PENDING_LOGIN_TTL_MS = 10 * 60 * 1000;
/**
 * Longer than the slowest refresh (Keycloak timeout 10 s, auth-service.ts) with a wide margin.
 * Writes under the lock are fenced anyway: a holder whose lock expired cannot write.
 */
export const REFRESH_LOCK_TTL_MS = 30_000;

/** Deletes the lock only if it still holds this caller's token (it may have expired and moved on). */
const RELEASE_LOCK = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

/**
 * Deletes every session in the user's set, then the set; atomic, so a revocation sees a
 * consistent set. The session keys are built in the script: standalone Redis or Sentinel only,
 * never Cluster (the flag makes Cluster refuse it). The ACL of the `web` user still applies.
 */
const REVOKE_USER = `#!lua flags=no-cluster
local deleted = 0
for _, digest in ipairs(redis.call('ZRANGE', KEYS[1], 0, -1)) do
  deleted = deleted + redis.call('DEL', ARGV[1] .. digest)
end
redis.call('DEL', KEYS[1])
return deleted`;

/**
 * Replaces a session only while the caller still holds its refresh lock (fencing) and only if the
 * session still exists (a refresh never revives a logout or a revocation).
 * KEYS: lock, session, user set. ARGV: lock token, sealed value, TTL ms, session hash, expiry.
 */
const REPLACE_LOCKED = `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 'lock-lost' end
if not redis.call('SET', KEYS[2], ARGV[2], 'XX', 'PX', ARGV[3]) then return 'ended' end
redis.call('ZADD', KEYS[3], 'XX', ARGV[5], ARGV[4])
redis.call('PEXPIRE', KEYS[3], ARGV[3], 'GT')
return 'replaced'`;

/** Ends a session only while the caller still holds its refresh lock. KEYS and ARGV as above. */
const END_LOCKED = `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('ZREM', KEYS[3], ARGV[2])
return redis.call('DEL', KEYS[2])`;

export interface SessionStoreOptions {
  readonly redis: RedisClient;
  /** `<project name>:web:`; must match the ACL of the Redis user. */
  readonly keyPrefix: string;
  readonly key: SessionKey;
  readonly now?: () => number;
}

export type LockResult<T> =
  { readonly acquired: true; readonly value: T } | { readonly acquired: false };

/** What a lock holder may do to the session; both fail once the lock has expired. */
export interface RefreshLock {
  /** 'lock-lost': the lock expired and someone else may be refreshing; 'ended': logged out meanwhile. */
  replace(data: SessionData): Promise<'replaced' | 'ended' | 'lock-lost'>;
  /** Ends the session (refresh token refused); false if the lock was lost. */
  end(data: SessionData): Promise<boolean>;
}

export interface SessionStore {
  /** Stores a new session under a fresh random id and returns the id (the cookie value). */
  createSession(data: SessionData): Promise<string>;
  readSession(sessionId: string): Promise<SessionData | undefined>;
  /** Deletes the session at once and returns what it held. */
  deleteSession(sessionId: string): Promise<SessionData | undefined>;
  /**
   * Ends every session of the user at once (for example after a password change or a block) and
   * returns how many were still active. It is not a block: a login that Keycloak already
   * accepted can still create a session afterwards, so block the user in Keycloak first.
   */
  revokeUserSessions(subject: string): Promise<number>;
  /** Keeps state, nonce and PKCE verifier of a login that went to Keycloak; returns its id. */
  savePendingLogin(login: PendingLogin): Promise<string>;
  /** Returns and deletes the pending login: each one can finish once. */
  takePendingLogin(loginId: string): Promise<PendingLogin | undefined>;
  /** Runs `task` while holding the session's refresh lock, or reports that someone else holds it. */
  withRefreshLock<T>(
    sessionId: string,
    task: (lock: RefreshLock) => Promise<T>,
  ): Promise<LockResult<T>>;
}

/** 32 random bytes, base64url: the value of the session and login cookies. */
export function newOpaqueId(): string {
  return randomBytes(32).toString('base64url');
}

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('base64url');
}

function parseSealed<T>(
  schema: z.ZodType<T>,
  key: SessionKey,
  sealed: string | null,
  redisKey: string,
): T | undefined {
  if (sealed === null) return undefined;
  const json = unseal(key, sealed, redisKey);
  if (json === undefined) return undefined;
  try {
    const result = schema.safeParse(JSON.parse(json));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export function createSessionStore(options: SessionStoreOptions): SessionStore {
  const { redis, keyPrefix, key } = options;
  const now = options.now ?? Date.now;
  const sessionKey = (sessionId: string): string => `${keyPrefix}session:${digest(sessionId)}`;
  const userKey = (subject: string): string => `${keyPrefix}user:${digest(subject)}`;
  const loginKey = (loginId: string): string => `${keyPrefix}login:${digest(loginId)}`;
  const lockKey = (sessionId: string): string => `${keyPrefix}lock:${digest(sessionId)}`;
  /** Milliseconds until the refresh token expires; at least 1, Redis refuses 0. */
  const ttl = (data: SessionData): number => Math.max(1, data.refreshTokenExpiresAt - now());
  const sealSession = (redisKey: string, data: SessionData): string =>
    seal(key, JSON.stringify(data), redisKey);

  return {
    async createSession(data) {
      const sessionId = newOpaqueId();
      const redisKey = sessionKey(sessionId);
      const users = userKey(data.subject);
      const lifetime = ttl(data);
      await redis
        .multi()
        .set(redisKey, sealSession(redisKey, data), {
          expiration: { type: 'PX', value: lifetime },
        })
        .zRemRangeByScore(users, '-inf', now())
        .zAdd(users, { score: data.refreshTokenExpiresAt, value: digest(sessionId) })
        // The set lives as long as the user's longest session: NX sets a first expiry, GT extends it.
        .pExpire(users, lifetime, 'NX')
        .pExpire(users, lifetime, 'GT')
        .exec();
      return sessionId;
    },

    async readSession(sessionId) {
      const redisKey = sessionKey(sessionId);
      return parseSealed(sessionSchema, key, await redis.get(redisKey), redisKey);
    },

    async deleteSession(sessionId) {
      const redisKey = sessionKey(sessionId);
      const data = parseSealed(sessionSchema, key, await redis.getDel(redisKey), redisKey);
      if (data !== undefined) await redis.zRem(userKey(data.subject), digest(sessionId));
      return data;
    },

    async revokeUserSessions(subject) {
      const reply = await redis.eval(REVOKE_USER, {
        keys: [userKey(subject)],
        arguments: [`${keyPrefix}session:`],
      });
      return typeof reply === 'number' ? reply : 0;
    },

    async savePendingLogin(login) {
      const loginId = newOpaqueId();
      const redisKey = loginKey(loginId);
      await redis.set(redisKey, seal(key, JSON.stringify(login), redisKey), {
        expiration: { type: 'PX', value: PENDING_LOGIN_TTL_MS },
      });
      return loginId;
    },

    async takePendingLogin(loginId) {
      const redisKey = loginKey(loginId);
      return parseSealed(pendingLoginSchema, key, await redis.getDel(redisKey), redisKey);
    },

    async withRefreshLock(sessionId, task) {
      const redisKey = lockKey(sessionId);
      const token = newOpaqueId();
      const acquired = await redis.set(redisKey, token, {
        condition: 'NX',
        expiration: { type: 'PX', value: REFRESH_LOCK_TTL_MS },
      });
      if (acquired !== 'OK') return { acquired: false };
      const keys = (data: SessionData): string[] => [
        redisKey,
        sessionKey(sessionId),
        userKey(data.subject),
      ];
      const lock: RefreshLock = {
        async replace(data) {
          const reply = await redis.eval(REPLACE_LOCKED, {
            keys: keys(data),
            arguments: [
              token,
              sealSession(sessionKey(sessionId), data),
              String(ttl(data)),
              digest(sessionId),
              String(data.refreshTokenExpiresAt),
            ],
          });
          return reply === 'replaced' || reply === 'ended' ? reply : 'lock-lost';
        },
        async end(data) {
          const reply = await redis.eval(END_LOCKED, {
            keys: keys(data),
            arguments: [token, digest(sessionId)],
          });
          return reply === 1;
        },
      };
      try {
        return { acquired: true, value: await task(lock) };
      } finally {
        await redis.eval(RELEASE_LOCK, { keys: [redisKey], arguments: [token] });
      }
    },
  };
}
