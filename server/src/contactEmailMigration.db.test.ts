// Runs migration 20270102183359 on seeded rows in real MySQL (ADR 0011).
import type { RowDataPacket } from "mysql2";
import dbPool from "./utils/db";
import { createUser } from "./testUtils/db/fixtures";
import { migrationUpdateSql } from "./testUtils/db/migration";
import { closeDatabase, resetDb } from "./testUtils/db/reset";

const sql = migrationUpdateSql(
  "20270102183359_blank_published_login_emails.sql",
);

const CUTOFF = Date.parse("2026-12-24T06:17:03Z") / 1000;
const BIO_UPDATED_AT = new Date("2026-01-02T03:04:05Z");
const PHONE = "0912345678";

async function createAccount(
  name: string,
  createdAt: number,
  contactEmail: (loginEmail: string) => string | null,
): Promise<void> {
  const { id } = await createUser(name);
  const email = `${name}@test.local`;
  await dbPool.execute(
    "UPDATE users SET email = ?, created_at = FROM_UNIXTIME(?) WHERE id = ?",
    [email, createdAt, id],
  );
  await dbPool.execute(
    `INSERT INTO user_profiles (user_id, contact_email, contact_phone, bio_updated_at)
     VALUES (?, ?, ?, ?)`,
    [id, contactEmail(email), PHONE, BIO_UPDATED_AT],
  );
}

beforeEach(resetDb);
afterAll(closeDatabase);

//* dbmate's session time zone is the server's, so the cutoff must hold in any
it.each(["+00:00", "+08:00", "-08:00"])(
  "blanks only older accounts' published login email (session time zone %s)",
  async (timeZone) => {
    const sameAsLogin = (email: string) => email;
    await createAccount("old-same", CUTOFF - 1, sameAsLogin);
    await createAccount("old-case", CUTOFF - 1, (email) => email.toUpperCase());
    await createAccount("old-other", CUTOFF - 1, () => "shop@test.local");
    await createAccount("old-accent", CUTOFF - 1, (email) =>
      email.replace("old", "öld"),
    );
    await createAccount("old-null", CUTOFF - 1, () => null);
    await createAccount("new-same", CUTOFF + 1, sameAsLogin);

    const connection = await dbPool.getConnection();
    try {
      await connection.query("SET time_zone = ?", [timeZone]);
      await connection.query(sql);
    } finally {
      //* Not released: the pool expects its connections in UTC
      connection.destroy();
    }

    const [rows] = await dbPool.execute<RowDataPacket[]>(
      `SELECT u.username, up.contact_email, up.contact_phone, up.bio_updated_at
       FROM user_profiles up JOIN users u ON u.id = up.user_id ORDER BY u.id`,
    );
    const untouched = { contact_phone: PHONE, bio_updated_at: BIO_UPDATED_AT };
    expect(rows).toEqual([
      { username: "old-same", contact_email: null, ...untouched },
      { username: "old-case", contact_email: null, ...untouched },
      { username: "old-other", contact_email: "shop@test.local", ...untouched },
      {
        username: "old-accent",
        contact_email: "öld-accent@test.local",
        ...untouched,
      },
      { username: "old-null", contact_email: null, ...untouched },
      {
        username: "new-same",
        contact_email: "new-same@test.local",
        ...untouched,
      },
    ]);
    const [notifications] = await dbPool.execute<RowDataPacket[]>(
      "SELECT id FROM notifications",
    );
    expect(notifications).toEqual([]);
  },
);
