import express from "express";
import postsRouter from "./posts";
import notificationsRouter from "./notifications";
import { getUserFromRequest } from "./session";
import { createUser } from "./testUtils/db/fixtures";
import { request } from "./testUtils/testApi";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import { errorMiddleware } from "./utils/errorHandler";

jest.mock("./session", () =>
  jest.requireActual("./testUtils/mockSessionModule").mockSessionModule(),
);
jest.mock("./queue/queues", () => ({}));
jest.mock("./utils/redis", () => ({}));

const app = express();
app.use("/api/posts", postsRouter);
app.use("/api/notifications", notificationsRouter);
app.use(errorMiddleware);

beforeEach(async () => {
  await resetDb();
  jest.mocked(getUserFromRequest).mockResolvedValue(null);
});
afterAll(closeDatabase);

describe.each([
  { path: "/api/posts", authenticated: false, defaultLimit: 10 },
  { path: "/api/posts/history", authenticated: true, defaultLimit: 20 },
  { path: "/api/notifications", authenticated: true, defaultLimit: 20 },
])("GET $path pagination", ({ path, authenticated, defaultLimit }) => {
  beforeEach(async () => {
    if (!authenticated) return;
    const viewer = await createUser("viewer");
    jest.mocked(getUserFromRequest).mockResolvedValue({
      userId: viewer.id,
      public_id: viewer.publicId,
      username: viewer.name,
      email: "viewer@test.local",
      role: "user",
      joined_at: new Date("2026-01-01T00:00:00Z"),
    });
  });

  it.each([
    "limit=-1",
    "page=0",
    "limit=10000",
    "limit=0",
    "page=-1",
    "page=1.5",
    "limit=1.5",
    "page=abc",
    "limit=10abc",
    "page=",
    "limit=",
    "page=1&page=2",
    "limit=1&limit=2",
    "page[]=1",
    "limit[value]=1",
  ])("rejects %s with INVALID_REQUEST", async (query) => {
    const res = await request(app).get(`${path}?${query}`);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
  });

  it("accepts a valid page and the maximum limit", async () => {
    const res = await request(app).get(`${path}?page=2&limit=50`);

    expect(res.status).toBe(200);
    if (path === "/api/notifications") {
      expect(res.body).toEqual({ notifications: [], unreadCount: 0 });
    } else {
      expect(res.body.pagination).toMatchObject({
        currentPage: 2,
        postsPerPage: 50,
      });
    }
  });

  it("preserves the default pagination when parameters are omitted", async () => {
    const res = await request(app).get(path);

    expect(res.status).toBe(200);
    if (path === "/api/notifications") {
      expect(res.body).toEqual({ notifications: [], unreadCount: 0 });
    } else {
      expect(res.body.pagination).toMatchObject({
        currentPage: 1,
        postsPerPage: defaultLimit,
      });
    }
  });
});
