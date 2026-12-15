import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import express from "express";
import type { RowDataPacket } from "mysql2/promise";
import mirrorRouter from "./mirror";
import dbPool from "./utils/db";
import { errorMiddleware } from "./utils/errorHandler";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import { createPost, createUser, type TestUser } from "./testUtils/db/fixtures";
import { request } from "./testUtils/testApi";
import {
  mirrorService,
  SOURCE_CLOSED_NOTE,
} from "./services/mirror/mirrorService";
import { postService } from "./services/postService";

jest.mock("./session", () =>
  jest.requireActual("./testUtils/mockSessionModule").mockSessionModule(),
);
jest.mock("./queue/queues", () => ({
  enqueuePostUploadImages: jest.fn().mockResolvedValue(undefined),
  enqueuePostEmbedding: jest.fn().mockResolvedValue(undefined),
  enqueuePostDeleteImages: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("./utils/redis", () => {
  const client = {
    exists: async () => 0,
    zAdd: async () => 0,
    zRem: async () => 0,
    del: async () => 0,
  };
  return {
    getCacheRedisClient: () => client,
    getVectorRedisClient: () => client,
  };
});
jest.mock("./utils/failureReporter", () => ({ reportFailure: jest.fn() }));
jest.mock("./storage/ImageStorage", () => ({
  defaultImageStorage: {
    getPresignedUploadUrl: jest.fn(
      async (key: string) => `https://s3.test/${key}?signed`,
    ),
  },
}));

const TOKEN = "test-mirror-token";
const SOURCE_ID = "4592163771097435";
const SOURCE_URL = `https://www.facebook.com/groups/1596603907320118/posts/${SOURCE_ID}/`;

let bot: TestUser;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/mirror", mirrorRouter);
  app.use(errorMiddleware);
  return app;
}

const auth = { Authorization: `Bearer ${TOKEN}` };

const body = {
  sourceUrl: SOURCE_URL,
  title: "贈 塑合板一片與磁磚兩片",
  content: "台北市士林區面交自取不寄送，請在留言區填寫要拿的物品。",
  type: "share",
  categoryId: 1,
  conditionLevel: 3,
  stagingKeys: ["staging/posts/mirror-1-abc.jpg"],
  location: {
    placeId: "ChIJ-z9oHnSuQjQR_iPcXEDU4bk",
    fullAddress: "111台灣臺北市士林區",
    lat: 25.095,
    lng: 121.5246,
    city: "士林區",
    province: "臺北市",
  },
};

function mirror(sourceId = SOURCE_ID, payload: object = body) {
  return request(makeApp())
    .put(`/api/mirror/posts/${sourceId}`)
    .set(auth)
    .send(payload);
}

async function postRow(publicId: string) {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT id, user_id, status, content, expires_at, deleted_at FROM posts WHERE public_id = ?",
    [publicId],
  );
  return rows[0];
}

beforeEach(async () => {
  await resetDb();
  bot = await createUser("megabot");
  process.env.MIRROR_API_TOKEN_SHA256 = createHash("sha256")
    .update(TOKEN)
    .digest("hex");
  process.env.MIRROR_BOT_USER_ID = String(bot.id);
});
afterAll(closeDatabase);

describe("auth", () => {
  it.each([
    ["no header", {}],
    ["wrong token", { Authorization: "Bearer nope" }],
    ["not bearer", { Authorization: TOKEN }],
  ])("rejects %s with 401", async (_label, headers) => {
    const response = await request(makeApp())
      .get("/api/mirror/posts?due=true")
      .set(headers);
    expect(response.status).toBe(401);
    expect(response.body.code).toBe("UNAUTHENTICATED");
  });

  it("is disabled while no token digest is configured", async () => {
    delete process.env.MIRROR_API_TOKEN_SHA256;
    const response = await request(makeApp())
      .get("/api/mirror/posts?due=true")
      .set(auth);
    expect(response.status).toBe(401);
  });
});

describe("PUT /posts/:sourceId", () => {
  it("creates the Mirrored Post once as MegaBot, then returns the same one", async () => {
    const first = await mirror();
    expect(first.status).toBe(201);
    expect(first.body.source).toMatchObject({
      sourceId: SOURCE_ID,
      sourceUrl: SOURCE_URL,
      sourceStatus: "open",
      lastCheckedAt: null,
    });

    const post = await postRow(first.body.source.postId);
    expect(post.user_id).toBe(bot.id);
    expect(post.status).toBe("active");
    const ttlDays =
      (new Date(post.expires_at).getTime() - Date.now()) / 86_400_000;
    expect(ttlDays).toBeCloseTo(14, 1);

    const again = await mirror();
    expect(again.status).toBe(200);
    expect(again.body.source.postId).toBe(first.body.source.postId);
    const [[{ n }]] = await dbPool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM posts",
    );
    expect(n).toBe(1);
  });

  it.each([
    ["a non-numeric source id", "abc", body],
    [
      "a title over 60 characters",
      SOURCE_ID,
      { ...body, title: "長".repeat(61) },
    ],
    [
      "content over 1000 characters",
      SOURCE_ID,
      { ...body, content: "長".repeat(1001) },
    ],
    ["a commons type", SOURCE_ID, { ...body, type: "commons" }],
    [
      "a staging key outside staging/posts",
      SOURCE_ID,
      { ...body, stagingKeys: ["posts/someone-elses.webp"] },
    ],
    [
      "a non-Facebook source url",
      SOURCE_ID,
      { ...body, sourceUrl: "https://evil.test/x" },
    ],
    ["unknown fields", SOURCE_ID, { ...body, status: "inactive" }],
  ])("rejects %s as INVALID_REQUEST", async (_label, sourceId, payload) => {
    const response = await mirror(sourceId, payload);
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INVALID_REQUEST");
  });

  it("leaves no untracked post when the ledger insert fails", async () => {
    await expect(
      mirrorService.mirror(bot.id, "9".repeat(40), { ...body, type: "share" }),
    ).rejects.toThrow();
    const [rows] = await dbPool.query<RowDataPacket[]>("SELECT id FROM posts");
    expect(rows).toHaveLength(0);
  });

  it("exposes the Source Post URL and author on the Mirrored Post's detail", async () => {
    const { body: created } = await mirror(SOURCE_ID, {
      ...body,
      sourceAuthor: "  王小明 ",
    });
    const detail = await postService.getPostByPublicId(created.source.postId);
    expect(detail?.source_url).toBe(SOURCE_URL);
    expect(detail?.source_author).toBe("王小明");
  });

  it("leaves the author empty when the job did not read one", async () => {
    const { body: created } = await mirror();
    const detail = await postService.getPostByPublicId(created.source.postId);
    expect(detail?.source_author).toBeNull();
  });

  it("accepts location fields at the column limits and rejects one character more", async () => {
    const atLimit = {
      ...body.location,
      province: "省".repeat(50),
      city: "市".repeat(50),
      route: "路".repeat(100),
      zip: "1".repeat(10),
    };
    expect(
      (await mirror(SOURCE_ID, { ...body, location: atLimit })).status,
    ).toBe(201);
    for (const [field, length] of [
      ["province", 51],
      ["city", 51],
      ["route", 101],
      ["zip", 11],
    ] as const) {
      const response = await mirror("200001", {
        ...body,
        location: { ...body.location, [field]: "x".repeat(length) },
      });
      expect(response.status).toBe(400);
    }
  });

  it("rejects an inactive or unknown category as INVALID_CATEGORY", async () => {
    const response = await mirror(SOURCE_ID, { ...body, categoryId: 9999 });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INVALID_CATEGORY");
  });
});

describe("PATCH /posts/:sourceId", () => {
  function recheck(sourceStatus: string, sourceId = SOURCE_ID) {
    return request(makeApp())
      .patch(`/api/mirror/posts/${sourceId}`)
      .set(auth)
      .send({ sourceStatus });
  }

  it("records an open re-check without touching the post", async () => {
    const { body: created } = await mirror();
    const response = await recheck("open");
    expect(response.status).toBe(200);
    expect(response.body.source.sourceStatus).toBe("open");
    expect(response.body.source.lastCheckedAt).not.toBeNull();
    expect((await postRow(created.source.postId)).status).toBe("active");
  });

  it("takes the post down and notes Source Closed once, even when repeated", async () => {
    const { body: created } = await mirror();
    const first = await recheck("closed");
    expect(first.status).toBe(200);
    expect(first.body.source.sourceStatus).toBe("closed");
    await recheck("closed");
    await recheck("open");

    const post = await postRow(created.source.postId);
    expect(post.status).toBe("inactive");
    expect(post.content).toBe(`${body.content}\n\n${SOURCE_CLOSED_NOTE}`);
    const [[ledger]] = await dbPool.query<RowDataPacket[]>(
      "SELECT closed_at FROM post_sources",
    );
    expect(ledger.closed_at).not.toBeNull();
  });

  it("appends the Source Closed note once when two closes overlap", async () => {
    const { body: created } = await mirror();
    const responses = await Promise.all([
      recheck("closed"),
      recheck("closed"),
      recheck("closed"),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.body.source.sourceStatus).toBe("closed");
    }
    const post = await postRow(created.source.postId);
    expect(post.content).toBe(`${body.content}\n\n${SOURCE_CLOSED_NOTE}`);
  });

  it("keeps an edit committed before the close and only touches status and content", async () => {
    const { body: created } = await mirror();
    await dbPool.execute(
      "UPDATE posts SET title = ?, content = ? WHERE public_id = ?",
      ["Edited by an admin", "Edited content", created.source.postId],
    );
    await recheck("closed");
    const [[row]] = await dbPool.query<RowDataPacket[]>(
      "SELECT title, content, status FROM posts WHERE public_id = ?",
      [created.source.postId],
    );
    expect(row).toMatchObject({
      title: "Edited by an admin",
      content: `Edited content\n\n${SOURCE_CLOSED_NOTE}`,
      status: "inactive",
    });
  });

  it("closes the ledger when the Mirrored Post was already deleted", async () => {
    const { body: created } = await mirror();
    await dbPool.execute(
      "UPDATE posts SET deleted_at = NOW() WHERE public_id = ?",
      [created.source.postId],
    );
    const response = await recheck("closed");
    expect(response.status).toBe(200);
    expect(response.body.source.sourceStatus).toBe("closed");
  });

  it("404s for a Source Post that was never mirrored", async () => {
    const response = await recheck("closed", "1234567890");
    expect(response.status).toBe(404);
    expect(response.body.code).toBe("POST_NOT_FOUND");
  });

  it("rejects an unknown sourceStatus", async () => {
    await mirror();
    const response = await recheck("reopened");
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INVALID_REQUEST");
  });
});

describe("GET /posts", () => {
  async function seedSource(
    sourceId: string,
    mirroredHoursAgo: number,
    checkedHoursAgo: number | null,
  ) {
    await mirror(sourceId, {
      ...body,
      sourceUrl: SOURCE_URL.replace(SOURCE_ID, sourceId),
    });
    await dbPool.execute(
      `UPDATE post_sources SET created_at = NOW() - INTERVAL ? HOUR,
         last_checked_at = IF(? IS NULL, NULL, NOW() - INTERVAL ? HOUR)
       WHERE source_id = ?`,
      [mirroredHoursAgo, checkedHoursAgo, checkedHoursAgo ?? 0, sourceId],
    );
  }

  it("lists due re-checks: never-checked first, daily for 3 days, then every 44 hours", async () => {
    await seedSource("100001", 30, null); // never checked → due, first
    await seedSource("100002", 30, 21); // recent, checked 21h ago → due
    await seedSource("100003", 30, 10); // recent, checked 10h ago → not due
    await seedSource("100004", 120, 30); // older, checked 30h ago → not due
    await seedSource("100005", 120, 50); // older, checked 50h ago → due, least recent
    await seedSource("100006", 30, null);
    await request(makeApp())
      .patch("/api/mirror/posts/100006")
      .set(auth)
      .send({ sourceStatus: "closed" });

    const response = await request(makeApp())
      .get("/api/mirror/posts?due=true")
      .set(auth);
    expect(response.status).toBe(200);
    expect(
      response.body.sources.map((s: { sourceId: string }) => s.sourceId),
    ).toEqual(["100001", "100005", "100002"]);
  });

  it("caps due re-checks at the limit", async () => {
    await seedSource("100001", 30, null);
    await seedSource("100002", 30, null);
    const response = await request(makeApp())
      .get("/api/mirror/posts?due=true&limit=1")
      .set(auth);
    expect(response.body.sources).toHaveLength(1);
  });

  it("lists Source Posts mirrored since a time, newest first", async () => {
    await seedSource("100001", 50, null);
    await seedSource("100002", 2, null);
    await seedSource("100003", 1, null);
    const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const response = await request(makeApp())
      .get(`/api/mirror/posts?mirroredSince=${encodeURIComponent(since)}`)
      .set(auth);
    expect(
      response.body.sources.map((s: { sourceId: string }) => s.sourceId),
    ).toEqual(["100003", "100002"]);
  });

  it("accepts mirroredSince with a timezone offset", async () => {
    await seedSource("100001", 1, null);
    const since = encodeURIComponent("2000-01-01T08:00:00+08:00");
    const response = await request(makeApp())
      .get(`/api/mirror/posts?mirroredSince=${since}`)
      .set(auth);
    expect(response.status).toBe(200);
    expect(response.body.sources).toHaveLength(1);
  });

  it.each([
    "",
    "due=false",
    "mirroredSince=yesterday",
    "due=true&limit=501",
    "due=true&mirroredSince=2026-01-01T00:00:00Z",
  ])("rejects query %p as INVALID_REQUEST", async (query) => {
    const response = await request(makeApp())
      .get(`/api/mirror/posts?${query}`)
      .set(auth);
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INVALID_REQUEST");
  });
});

describe("POST /image-uploads", () => {
  it("returns presigned staging URLs whose keys PUT accepts", async () => {
    const response = await request(makeApp())
      .post("/api/mirror/image-uploads")
      .set(auth)
      .send({ files: [{ filename: "1.jpg", contentType: "image/jpeg" }] });
    expect(response.status).toBe(201);
    const [{ stagingKey, presignedUrl }] = response.body.uploads;
    expect(presignedUrl).toContain(stagingKey);

    const created = await mirror(SOURCE_ID, {
      ...body,
      stagingKeys: [stagingKey],
    });
    expect(created.status).toBe(201);
  });

  it("rejects non-image content types", async () => {
    const response = await request(makeApp())
      .post("/api/mirror/image-uploads")
      .set(auth)
      .send({ files: [{ filename: "x.svg", contentType: "image/svg+xml" }] });
    expect(response.status).toBe(400);
  });
});

describe("source link cleanup (migration 20261212084047)", () => {
  const migration = readFileSync(
    path.resolve(
      __dirname,
      "../db/migrations/20261212084047_mirrored_posts_remove_link_line.sql",
    ),
    "utf8",
  );
  const cleanup = migration
    .slice(
      migration.indexOf("UPDATE `posts`"),
      migration.indexOf("-- migrate:down"),
    )
    .trim();
  const urlOf = (sourceId: string) =>
    `https://www.facebook.com/groups/1596603907320118/posts/${sourceId}/`;
  const withLink = (text: string, url: string) => `${text}\n\n原文：${url}`;

  it("removes each Mirrored Post's own link line, keeps the Source Closed note, and leaves other posts alone", async () => {
    const open = await mirror("200001", {
      ...body,
      sourceUrl: urlOf("200001"),
      content: withLink("贈送 書櫃\n板橋自取", urlOf("200001")),
    });
    const closed = await mirror("200002", {
      ...body,
      sourceUrl: urlOf("200002"),
      content: withLink("贈送 紙箱", urlOf("200002")),
    });
    await request(makeApp())
      .patch("/api/mirror/posts/200002")
      .set(auth)
      .send({ sourceStatus: "closed" });
    //* A link to some other Source Post is the author's text, not the footer
    const otherLink = await mirror("200003", {
      ...body,
      sourceUrl: urlOf("200003"),
      content: withLink("贈送 椅子", urlOf("999999")),
    });
    const ordinary = await createPost(bot);
    await dbPool.execute("UPDATE posts SET content = ? WHERE id = ?", [
      withLink("自己的貼文", urlOf("200001")),
      ordinary.id,
    ]);

    await dbPool.query(cleanup);

    expect((await postRow(open.body.source.postId)).content).toBe(
      "贈送 書櫃\n板橋自取",
    );
    expect((await postRow(closed.body.source.postId)).content).toBe(
      `贈送 紙箱\n\n${SOURCE_CLOSED_NOTE}`,
    );
    expect((await postRow(otherLink.body.source.postId)).content).toBe(
      withLink("贈送 椅子", urlOf("999999")),
    );
    const [rows] = await dbPool.execute<RowDataPacket[]>(
      "SELECT content FROM posts WHERE id = ?",
      [ordinary.id],
    );
    expect(rows[0].content).toBe(withLink("自己的貼文", urlOf("200001")));
  });
});
