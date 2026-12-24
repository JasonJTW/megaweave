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
  createUserSession: jest.fn().mockResolvedValue(null),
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

const signUp = (email = EMAIL) =>
  request(app)
    .post("/api/signup")
    .send({ username: "newcomer", email, password: "password-123" });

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
