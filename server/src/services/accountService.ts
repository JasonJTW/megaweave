//* accountService.ts
//* An account is a `users` row plus its `user_profiles` row. This module owns creating them
//* together, finding the account behind a sign-in, and linking Google and Facebook to it.
//* Each function returns the identity to open a session with; expected failures are HttpErrors.
import { randomUUID } from "crypto";
import type { Pool, PoolConnection } from "mysql2/promise";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { generateSalt, hashPassword, verifyPassword } from "../passwordHasher";
import { userRoles, UserSession } from "../schema";
import {
  createUserSession,
  revokeSessionsForUser,
  type OpenedSession,
} from "../session";
import dbPool from "../utils/db";
import { displayNameSql } from "../utils/displayName";
import { HttpError } from "../utils/httpError";
import { withTransaction } from "../utils/transaction";
import {
  EMAIL_PROOF_COLUMNS,
  emailStatus,
  findEmailTokenUser,
  isEmailProven,
  isEmailTokenFor,
  parseProviders,
  spendEmailToken,
  type EmailProof,
} from "./emailOwnership";
import { removeAllPushDevices } from "./push";
import { USERNAME_MAX_LENGTH, type Locale } from "../validations";

type SocialProvider = "google" | "facebook";
type Provider = "native" | SocialProvider;

//* What a provider's verified token says about the person
export type SocialIdentity = {
  provider: SocialProvider;
  id: string;
  //* Must be an email the provider has verified: it links to an existing account
  email: string;
  name?: string;
};

type AccountRow = RowDataPacket &
  EmailProof & {
    id: number;
    email: string;
    username: string;
    display_name: string;
    password: string | null;
    salt: string | null;
    role: UserSession["role"];
    avatar_url: string | null;
    avatar_key: string | null;
    public_id: string;
    created_at: Date;
    has_profile: 0 | 1;
  };

const PROVIDER_ID_COLUMN = {
  google: "google_id",
  facebook: "facebook_id",
} as const;

//* Brand names stay untranslated; the client puts them into its own message
const PROVIDER_NAMES: Record<string, string> = {
  google: "Google",
  facebook: "Facebook",
};

async function findAccount(
  db: Pool | PoolConnection,
  column: "id" | "email" | "google_id" | "facebook_id",
  value: string | number,
  lock = false,
): Promise<AccountRow | undefined> {
  const [rows] = await db.execute<AccountRow[]>(
    `SELECT u.id, u.email, u.username, u.password, u.salt, u.role,
            ${EMAIL_PROOF_COLUMNS}, u.avatar_url, u.avatar_key, u.public_id,
            u.created_at, ${displayNameSql()} AS display_name,
            up.user_id IS NOT NULL AS has_profile
     FROM users u
     LEFT JOIN user_profiles up ON up.user_id = u.id
     WHERE u.${column} = ?${lock ? " FOR UPDATE OF u" : ""}`,
    [value],
  );
  return rows[0];
}

function toSession(account: AccountRow, provider: Provider): UserSession {
  return {
    userId: Number(account.id),
    role: account.role,
    username: account.display_name,
    email: account.email,
    provider,
    avatar_url: account.avatar_url || null,
    avatar_key: account.avatar_key || null,
    public_id: account.public_id,
    joined_at: account.created_at,
    email_status: emailStatus(account),
  };
}

//* Counts characters, not UTF-16 units: like MySQL's varchar(30), and never half an emoji
function profileName(name: string): string {
  return Array.from(name).slice(0, USERNAME_MAX_LENGTH).join("").trim();
}

//* contact_email stays empty: the profile is public, the login email is not
async function insertProfile(
  connection: PoolConnection,
  userId: number,
  name: string,
) {
  await connection.execute(
    "INSERT INTO user_profiles (user_id, custom_name) VALUES (?, ?)",
    [userId, profileName(name)],
  );
}

async function createAccount(
  connection: PoolConnection,
  account: {
    username: string;
    email: string;
    provider: Provider;
    providerId?: string;
    password?: string;
    salt?: string;
    locale?: Locale;
  },
): Promise<AccountRow> {
  const idFor = (provider: SocialProvider) =>
    account.provider === provider ? (account.providerId ?? null) : null;
  const [result] = await connection.execute<ResultSetHeader>(
    `INSERT INTO users
       (username, email, password, salt, google_id, facebook_id, providers, role, public_id,
        must_verify_email, locale)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, DEFAULT(locale)))`,
    [
      account.username,
      account.email,
      account.password ?? null,
      account.salt ?? null,
      idFor("google"),
      idFor("facebook"),
      JSON.stringify([account.provider]),
      userRoles[0], // default role is 'user'
      randomUUID(),
      account.provider === "native" ? 1 : 0,
      account.locale ?? null,
    ],
  );
  await insertProfile(connection, result.insertId, account.username);
  const created = await findAccount(connection, "id", result.insertId);
  if (!created) throw new Error("Account not found after insert");
  return created;
}

function isDuplicateEntry(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "ER_DUP_ENTRY";
}

/**
 * Runs `work` with the account locked. What gives lasting access to an account (a session, a
 * Push Device) is granted in here, after checking again that the caller may still have it: a
 * takeover (`signInWithProvider`) locks the account too, so it either removes the grant or
 * has already ended what the caller relies on.
 */
export async function withAccountLocked<T>(
  userId: number,
  work: (
    connection: PoolConnection,
    account: AccountRow | undefined,
  ) => Promise<T>,
): Promise<T> {
  return withTransaction(async (connection) =>
    work(connection, await findAccount(connection, "id", userId, true)),
  );
}

//* Called with the account locked and before the commit. The caller sends the session to the
//* client only once this module returned, so a failed commit signs nobody in
async function openSession(
  account: AccountRow,
  provider: Provider,
): Promise<OpenedSession> {
  const user = toSession(account, provider);
  return { user, sessionId: await createUserSession(user) };
}

const invalidCredentials = () =>
  new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password");

//* Opens a session for a password that was already checked, only while it still stands
async function openNativeSession(
  accountId: number,
  passwordHash: string,
): Promise<OpenedSession> {
  return withAccountLocked(accountId, async (_connection, account) => {
    if (account?.password !== passwordHash) throw invalidCredentials();
    return openSession(account, "native");
  });
}

/**
 * ACCOUNT_EXISTS when the email is taken. `onCreated` runs once the account is saved, also when
 * no session can be opened for it afterwards.
 */
export async function registerNative(
  input: {
    username: string;
    email: string;
    password: string;
    locale?: Locale;
  },
  onCreated: (userId: number) => void,
): Promise<OpenedSession> {
  const salt = generateSalt();
  const password = await hashPassword(input.password, salt);
  let account: AccountRow;
  try {
    account = await withTransaction((connection) =>
      createAccount(connection, {
        username: input.username,
        email: input.email,
        provider: "native",
        password,
        salt,
        locale: input.locale,
      }),
    );
  } catch (error) {
    if (isDuplicateEntry(error)) {
      throw new HttpError(400, "ACCOUNT_EXISTS", "User already exists");
    }
    throw error;
  }
  onCreated(account.id);
  return openNativeSession(account.id, password);
}

//* INVALID_CREDENTIALS, or USE_SOCIAL_SIGNIN when the account has no password
export async function signInNative(
  email: string,
  password: string,
): Promise<OpenedSession> {
  const account = await findAccount(dbPool, "email", email);
  if (!account) throw invalidCredentials();

  if (!account.password || !account.salt) {
    const linked = parseProviders(account.providers);
    //* A native account without a password is inconsistent data, not a social account
    if (linked.includes("native")) throw invalidCredentials();
    const providers =
      linked.map((p) => PROVIDER_NAMES[p] ?? p).join(" / ") ||
      "Google / Facebook";
    throw new HttpError(
      400,
      "USE_SOCIAL_SIGNIN",
      `This email is registered with ${providers}. Please use ${providers} to sign in.`,
      { providers },
    );
  }

  if (!(await verifyPassword(password, account.salt, account.password))) {
    throw invalidCredentials();
  }
  return openNativeSession(account.id, account.password);
}

/**
 * Finds the account by the provider's own id, then by email (linking the provider to it),
 * and creates one when neither matches. The account keeps its stored email when the
 * provider reports a new one. INVALID_SOCIAL_TOKEN when the email's account is already
 * linked to a different id of the same provider.
 *
 * Sign-up alone does not prove who owns an email, a provider does. So the first provider linked
 * to an Unproven Account takes it over (ADR 0016): its password, sessions and Push Devices, which may belong to
 * someone else, are gone, and `tookOver` is true. When the session can't be opened nothing is
 * linked, and the next sign-in takes over and says so.
 */
export async function signInWithProvider(
  identity: SocialIdentity,
): Promise<{ session: OpenedSession; tookOver: boolean }> {
  const attempt = () =>
    withTransaction(async (connection) => {
      const { account, tookOver } = await resolveIdentity(connection, identity);
      const session = await openSession(account, identity.provider);
      return { session, tookOver };
    });
  try {
    return await attempt();
  } catch (error) {
    //* A simultaneous first sign-in created the account; the second attempt finds it
    if (!isDuplicateEntry(error)) throw error;
    return attempt();
  }
}

/**
 * Proves the account's email with the token from the link sent there. EMAIL_LINK_INVALID when
 * it expired or was sent to another account. The user has to be signed in to the account
 * (`assertSignedIn` throws otherwise): whoever signed up with someone else's address must not
 * be helped by its owner opening the link.
 */
export async function verifyEmail(
  userId: number,
  token: string,
  assertSignedIn: () => Promise<unknown>,
): Promise<void> {
  await withAccountLocked(userId, async (connection, account) => {
    //* A takeover may have ended the session since; proven now, the account keeps its password
    await assertSignedIn();
    if (!account) throw new HttpError(404, "USER_NOT_FOUND", "User not found");
    if (!(await isEmailTokenFor(connection, userId, "verify-email", token))) {
      throw new HttpError(
        400,
        "EMAIL_LINK_INVALID",
        "The link expired or belongs to another account",
      );
    }
    await markEmailProven(connection, userId);
  });
}

//* Proven twice, it keeps the first time
async function markEmailProven(connection: PoolConnection, userId: number) {
  await connection.execute(
    "UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?",
    [new Date(), userId],
  );
}

/** Whether the account still has to prove its email, so a new link makes sense. */
export async function needsEmailVerification(userId: number): Promise<boolean> {
  const account = await findAccount(dbPool, "id", userId);
  return account !== undefined && !isEmailProven(account);
}

/**
 * Sets or replaces the account's password; the caller proves it is the owner asking.
 * INVALID_REQUEST when `shownPublicId`, the account the user was shown, is another one: tabs
 * share the session cookie, so a form left open may belong to an account signed out since.
 */
export async function setPassword(
  userId: number,
  shownPublicId: string,
  password: string,
): Promise<void> {
  const salt = generateSalt();
  const hashed = await hashPassword(password, salt);
  await withAccountLocked(userId, async (connection, account) => {
    if (!account) throw new HttpError(404, "USER_NOT_FOUND", "User not found");
    if (account.public_id !== shownPublicId) {
      throw new HttpError(
        400,
        "INVALID_REQUEST",
        "public_id is not the signed-in account",
      );
    }
    await savePassword(connection, account, hashed, salt);
  });
}

async function savePassword(
  connection: PoolConnection,
  account: AccountRow,
  hashed: string,
  salt: string,
) {
  await connection.execute(
    "UPDATE users SET password = ?, salt = ?, providers = ? WHERE id = ?",
    [
      hashed,
      salt,
      JSON.stringify([
        ...new Set([...parseProviders(account.providers), "native"]),
      ]),
      account.id,
    ],
  );
}

/** The account a password reset for this email is about; undefined when there is none. */
export async function findUserIdByEmail(
  email: string,
): Promise<number | undefined> {
  return (await findAccount(dbPool, "email", email))?.id;
}

const resetLinkInvalid = () =>
  new HttpError(
    400,
    "RESET_LINK_INVALID",
    "The link expired or was already used",
  );

/**
 * Sets a new password with the token from the link sent to the account's email, once.
 * RESET_LINK_INVALID when it expired or was used. Unlike `verifyEmail`, nobody has to be signed
 * in: the old password stops working, so whoever signed up with someone else's address gains
 * nothing from its owner opening the link. For the same reason all sessions and Push Devices
 * are gone (ADR 0018); reading the mail also proves the address.
 */
export async function resetPassword(
  token: string,
  password: string,
): Promise<void> {
  const userId = await findEmailTokenUser("reset-password", token);
  if (userId === undefined) throw resetLinkInvalid();
  const salt = generateSalt();
  const hashed = await hashPassword(password, salt);
  await withAccountLocked(userId, async (connection, account) => {
    if (
      !account ||
      !(await spendEmailToken(connection, userId, "reset-password", token))
    ) {
      throw resetLinkInvalid();
    }
    await savePassword(connection, account, hashed, salt);
    await markEmailProven(connection, userId);
    await endAllAccess(connection, userId);
  });
}

//* Whoever had access to the account loses it. Called with the account locked, as the last
//* step before the commit: when the sessions can't be ended, nothing else changes either
async function endAllAccess(connection: PoolConnection, userId: number) {
  await removeAllPushDevices(connection, userId);
  await revokeSessionsForUser(userId);
}

async function resolveIdentity(
  connection: PoolConnection,
  identity: SocialIdentity,
): Promise<{ account: AccountRow; tookOver: boolean }> {
  const idColumn = PROVIDER_ID_COLUMN[identity.provider];
  const found =
    (await findAccount(connection, idColumn, identity.id)) ??
    (await findAccount(connection, "email", identity.email));
  if (!found) {
    const account = await createAccount(connection, {
      username: identity.name?.trim() || identity.email.split("@")[0],
      email: identity.email,
      provider: identity.provider,
      providerId: identity.id,
    });
    return { account, tookOver: false };
  }

  //* Locked by id: a locking lookup that finds nothing takes a gap lock, and two of those
  //* followed by inserts deadlock
  const account = await findAccount(connection, "id", found.id, true);
  if (!account) throw new Error("Account disappeared during sign-in");
  if (account[idColumn] !== null && account[idColumn] !== identity.id) {
    throw new HttpError(
      401,
      "INVALID_SOCIAL_TOKEN",
      `This email is linked to another ${PROVIDER_NAMES[identity.provider]} account`,
    );
  }

  const providers = parseProviders(account.providers);
  const tookOver = !isEmailProven(account);
  if (tookOver) {
    //* The lock is held until the commit (withAccountLocked)
    await connection.execute(
      `UPDATE users SET ${idColumn} = ?, providers = ?, password = NULL, salt = NULL
       WHERE id = ?`,
      [identity.id, JSON.stringify([identity.provider]), account.id],
    );
    //* If this fails nothing is linked, and the next sign-in tries again
    await endAllAccess(connection, account.id);
  } else if (
    account[idColumn] === null ||
    !providers.includes(identity.provider)
  ) {
    await connection.execute(
      `UPDATE users SET ${idColumn} = ?, providers = ? WHERE id = ?`,
      [
        identity.id,
        JSON.stringify([...new Set([...providers, identity.provider])]),
        account.id,
      ],
    );
  }
  if (!account.has_profile) {
    await insertProfile(connection, account.id, account.username);
  }
  //* Linked by now, which also proves the email of the row that was read before
  return { account: { ...account, [idColumn]: identity.id }, tookOver };
}
