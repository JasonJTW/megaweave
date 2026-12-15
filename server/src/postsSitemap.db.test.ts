import express from "express";
import { request } from "./testUtils/testApi";
import postsRouter from "./posts";
import dbPool from "./utils/db";
import { errorMiddleware } from "./utils/errorHandler";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import {
  createOrg,
  createPost,
  createUnit,
  createUser,
} from "./testUtils/db/fixtures";

jest.mock("./session", () =>
  jest.requireActual("./testUtils/mockSessionModule").mockSessionModule(),
);
jest.mock("./queue/queues", () => ({}));
jest.mock("./utils/redis", () => ({}));

beforeEach(resetDb);
afterAll(closeDatabase);

function makeApp() {
  const app = express();
  app.use("/api/posts", postsRouter);
  app.use(errorMiddleware);
  return app;
}

it("lists only active, undeleted public posts, with UUIDs and update times across pages", async () => {
  const author = await createUser("author");
  const org = await createOrg("Organization");
  const unitId = await createUnit(org, "Unit");
  const personal = await createPost(author);
  const publicOrg = await createPost(author, {
    org: { orgId: org.id, unitId },
  });
  await createPost(author, {
    org: { orgId: org.id, unitId },
    audienceTier: "members",
  });
  await createPost(author, {
    org: { orgId: org.id, unitId },
    audienceTier: "internal",
  });
  const inactive = await createPost(author);
  const deleted = await createPost(author);
  await dbPool.execute("UPDATE posts SET status = 'inactive' WHERE id = ?", [
    inactive.id,
  ]);
  await dbPool.execute("UPDATE posts SET deleted_at = NOW() WHERE id = ?", [
    deleted.id,
  ]);
  await dbPool.execute(
    "UPDATE posts SET updated_at = '2026-02-03 04:05:06' WHERE id IN (?, ?)",
    [personal.id, publicOrg.id],
  );

  const first = await request(makeApp()).get("/api/posts/sitemap?limit=1");
  expect(first.status).toBe(200);
  expect(first.body.posts).toHaveLength(1);
  expect(first.body.nextCursor).toEqual(first.body.posts[0].public_id);
  const second = await request(makeApp()).get(
    `/api/posts/sitemap?limit=1&cursor=${first.body.nextCursor}`,
  );
  expect(second.status).toBe(200);
  expect(second.body.posts).toHaveLength(1);
  expect(second.body.nextCursor).toBeNull();
  const rows = [...first.body.posts, ...second.body.posts];
  expect(rows.map((post) => post.public_id).sort()).toEqual(
    [personal.publicId, publicOrg.publicId].sort(),
  );
  for (const row of rows) {
    expect(Object.keys(row).sort()).toEqual(["public_id", "updated_at"]);
    expect(row.updated_at).toBe("2026-02-03T04:05:06.000Z");
  }
});

it.each([
  "limit=0",
  "limit=10001",
  "limit=1.5",
  "cursor=123",
  "limit=1&limit=2",
])("rejects invalid pagination (%s) as INVALID_REQUEST", async (query) => {
  const response = await request(makeApp()).get(`/api/posts/sitemap?${query}`);
  expect(response.status).toBe(400);
  expect(response.body.code).toBe("INVALID_REQUEST");
});
