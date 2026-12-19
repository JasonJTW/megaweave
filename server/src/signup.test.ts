// signup.test.ts
import express, { NextFunction, Request, Response } from "express";
import { request } from "./testUtils/testApi";
import dbPool from "./utils/db";
import { createUserSession } from "./session";
import { errorMiddleware } from "./utils/errorHandler";
import signupRouter from "./signup";

jest.mock("./utils/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

jest.mock("./session", () => ({
  createUserSession: jest.fn(),
}));

jest.mock("./middleware/rateLimiter", () => ({
  authRateLimiter: [
    (_req: Request, _res: Response, next: NextFunction) => next(),
  ],
}));

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/signup", signupRouter);
  app.use(errorMiddleware);
  return app;
}

//* A new email: no existing user, then the user insert, the profile insert and created_at
function mockNewAccount() {
  (dbPool.query as jest.Mock)
    .mockResolvedValueOnce([[], []])
    .mockResolvedValueOnce([{ insertId: 42 }, []])
    .mockResolvedValueOnce([{}, []])
    .mockResolvedValueOnce([
      [{ created_at: new Date("2026-01-01T00:00:00Z") }],
      [],
    ]);
}

const signup = () =>
  request(makeApp()).post("/signup").send({
    username: "newcomer",
    email: "newcomer@example.com",
    password: "password-123",
  });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "log").mockImplementation(() => {});
});

describe("POST /signup", () => {
  it("returns the session token for a native app sign-up", async () => {
    mockNewAccount();
    jest.mocked(createUserSession).mockResolvedValueOnce("c0ffee");

    const res = await signup().set("X-Session-Transport", "bearer");

    expect(res.status).toBe(200);
    expect(res.body.token).toBe("c0ffee");
    expect(createUserSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 42, email: "newcomer@example.com" }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("leaves the token out for a cookie sign-up and never returns the password", async () => {
    mockNewAccount();
    jest.mocked(createUserSession).mockResolvedValueOnce(null);

    const res = await signup();

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("token");
    expect(res.body.user).not.toHaveProperty("password");
    expect(res.body.user).not.toHaveProperty("salt");
  });
});
