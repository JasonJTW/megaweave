//* emailOwnership.ts
//* Whether an account has proven that its login email belongs to it (ADR 0017), and the links
//* that prove it. Sign-up takes any address, so until then the account may be someone else's
//* idea of the owner. accountService marks an account proven; this module only reads that.
import { createHash, randomBytes } from "crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { EmailStatus } from "../schema";
import dbPool from "../utils/db";
import { HttpError } from "../utils/httpError";

/** The `users` columns that decide it; select them with EMAIL_PROOF_COLUMNS. */
export interface EmailProof {
  email_verified_at: Date | null;
  must_verify_email: boolean | number;
  google_id: string | null;
  facebook_id: string | null;
  providers: unknown;
}

export const EMAIL_PROOF_COLUMNS =
  "u.email_verified_at, u.must_verify_email, u.google_id, u.facebook_id, u.providers";

//* mysql2 parses JSON columns, but older rows hold a JSON string
export function parseProviders(value: unknown): string[] {
  if (typeof value === "string") {
    try {
      return parseProviders(JSON.parse(value));
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value.map(String) : [];
}

/** By a link we sent there, or by Google or Facebook, which report only verified addresses. */
export function isEmailProven(account: EmailProof): boolean {
  return (
    account.email_verified_at !== null ||
    account.google_id !== null ||
    account.facebook_id !== null ||
    parseProviders(account.providers).some((provider) => provider !== "native")
  );
}

export function emailStatus(account: EmailProof): EmailStatus {
  if (isEmailProven(account)) return "verified";
  return account.must_verify_email ? "restricted" : "unverified";
}

/** The status in the database; undefined when the account is gone. */
export async function findEmailStatus(
  userId: number,
): Promise<EmailStatus | undefined> {
  const [rows] = await dbPool.execute<(EmailProof & RowDataPacket)[]>(
    `SELECT ${EMAIL_PROOF_COLUMNS} FROM users u WHERE u.id = ?`,
    [userId],
  );
  return rows[0] && emailStatus(rows[0]);
}

/**
 * Throws EMAIL_NOT_VERIFIED for an account that may not act towards others yet. Asks the
 * database: a session is a copy, and its user can change it (#257).
 */
export async function assertMayInteract(userId: number): Promise<void> {
  if ((await findEmailStatus(userId)) === "restricted") {
    throw new HttpError(
      403,
      "EMAIL_NOT_VERIFIED",
      "Verify your email address first",
    );
  }
}

type EmailTokenPurpose = "verify-email";

const LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/** A token for a link in an email to the user. Earlier ones stay valid: mails arrive late. */
export async function createEmailToken(
  userId: number,
  purpose: EmailTokenPurpose,
): Promise<string> {
  const token = randomBytes(32).toString("hex");
  //* Everyone's expired ones: most users never ask for a second link
  await dbPool.execute(
    "DELETE FROM email_tokens WHERE expires_at < ? LIMIT 100",
    [new Date()],
  );
  await dbPool.execute(
    "INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)",
    [
      hashToken(token),
      userId,
      purpose,
      new Date(Date.now() + LINK_LIFETIME_MS),
    ],
  );
  return token;
}

/** Whether the token came from a link sent to this user and still works. */
export async function isEmailTokenFor(
  db: Pick<PoolConnection, "execute">,
  userId: number,
  purpose: EmailTokenPurpose,
  token: string,
): Promise<boolean> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT 1 FROM email_tokens
     WHERE token_hash = ? AND user_id = ? AND purpose = ? AND expires_at > ?`,
    [hashToken(token), userId, purpose, new Date()],
  );
  return rows.length > 0;
}
