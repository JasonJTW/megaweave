// POST /api/signup against real MySQL (ADR 0011); only the session store is mocked.
import express, { NextFunction, Request, Response } from "express";
import { RowDataPacket } from "mysql2";
import { inspect } from "util";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import signupRouter from "./signup";
import { errorMiddleware } from "./utils/errorHandler";
import { closeDatabase, resetDb } from "./testUtils/db/reset";

jest.mock("./session", () => ({
  createUserSession: jest.fn().mockResolvedValue("session-1"),
  sendSession: jest.fn(() => null),
}));
jest.mock("./queue/queues", () => ({
  enqueueSendEmail: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("./middleware/rateLimiter", () => ({
  authRateLimiter: [
    (_req: Request, _res: Response, next: NextFunction) => next(),
  ],
}));

const EMAIL = "newcomer@test.local";
const app = express();
app.use(express.json());
app.use("/api/signup", signupRouter);
app.use(errorMiddleware);

let logged: string;

beforeEach(async () => {
  await resetDb();
  logged = "";
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged += args.map((arg) => inspect(arg, { depth: null })).join(" ");
    });
  }
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

const signUp = (username = "newcomer") =>
  request(app)
    .post("/api/signup")
    .send({ username, email: EMAIL, password: "password-123" });

async function accounts() {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    `SELECT u.username, u.email, up.custom_name, up.contact_email
     FROM users u LEFT JOIN user_profiles up ON up.user_id = u.id`,
  );
  return rows;
}

it("creates the account and its profile, without publishing the email", async () => {
  const username = "u".repeat(30);

  const res = await signUp(username);

  expect(res.status).toBe(200);
  expect(res.body.user).toEqual({
    id: 0,
    username,
    email: EMAIL,
    public_id: expect.any(String),
    created_at: expect.any(String),
  });
  expect(await accounts()).toEqual([
    { username, email: EMAIL, custom_name: username, contact_email: null },
  ]);
});

it("counts an emoji in a username as one character", async () => {
  const username = "🧶".repeat(30);

  expect((await signUp(username)).status).toBe(200);
  expect(await accounts()).toEqual([
    expect.objectContaining({ username, custom_name: username }),
  ]);
  expect((await signUp("🧶".repeat(31))).status).toBe(400);
  expect((await signUp("🧶")).status).toBe(400);
});

it("rejects a username over 30 characters and writes nothing", async () => {
  const res = await signUp("u".repeat(31));

  expect(res.status).toBe(400);
  expect(res.body.code).toBe("VALIDATION_FAILED");
  expect(await accounts()).toEqual([]);
});

it("leaves no account behind when the profile cannot be written", async () => {
  await dbPool.query(
    `CREATE TRIGGER fail_profile BEFORE INSERT ON user_profiles FOR EACH ROW
     SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'no profile today'`,
  );
  try {
    expect((await signUp()).status).toBe(500);
  } finally {
    await dbPool.query("DROP TRIGGER fail_profile");
  }

  expect(await accounts()).toEqual([]);
  expect((await signUp()).status).toBe(200);
});

it("logs no email when an account is created", async () => {
  expect((await signUp()).status).toBe(200);

  expect(logged).not.toContain(EMAIL);
});

it("rejects a registered email without logging that account's hash or salt", async () => {
  await signUp();
  const [[user]] = await dbPool.execute<RowDataPacket[]>(
    "SELECT password, salt FROM users WHERE email = ?",
    [EMAIL],
  );
  expect(user.password).toBeTruthy();
  logged = "";

  const res = await signUp();

  expect(res.status).toBe(400);
  expect(res.body.code).toBe("ACCOUNT_EXISTS");
  expect(logged).not.toContain(user.password);
  expect(logged).not.toContain(user.salt);
});
