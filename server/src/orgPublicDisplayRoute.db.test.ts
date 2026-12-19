/**
 * Public 組織物品的發文者顯示（#140，PRD 0001 §5.1「公開層顯示」；ADR 0004）
 *
 * 透過 HTTP 測 `/api/weaves` 與通知：民眾申請 Public 的組織物品後，
 * - Weave 畫面裡的 Giver 與發文者是組織名義，不出現窗口的名稱、頭像或帳號
 * - 核可等通知與 Email 以組織名義送出，通知不記窗口為寄件人
 * - 申請開的是組織對話（和窗口的個人對話分開），民眾的申請與私訊由經手窗口的帳號接收
 * - 同組織的同事（Internal 認領）照舊看到彼此
 * MySQL 與組織對話使用 test:db 的真實資料表；向量索引、熱門排行、通知、Email 換成 jest.fn。
 */

import express from "express";
import { request } from "./testUtils/testApi";
import orgItemsRouter from "./orgItems";
import weavesRouter from "./weaves";
import * as sessionModule from "./session";
import { errorMiddleware } from "./utils/errorHandler";
import { createNotification } from "./utils/notificationService";
import { enqueueSendEmail } from "./queue/queues";
import { messageService } from "./utils/messageService";
import { runPendingPublic } from "./services/orgPendingPublicService";
import type { RowDataPacket } from "mysql2/promise";
import dbPool from "./utils/db";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import {
  addMember,
  createOrg,
  createUnit,
  createUser,
} from "./testUtils/db/fixtures";

jest.mock("./utils/redis", () => ({
  getVectorRedisClient: () => ({ exists: async () => 1, hSet: async () => 1 }),
  getCacheRedisClient: () => ({
    exists: async () => 0,
    zAdd: async () => 1,
    zRem: async () => 1,
  }),
}));

jest.mock("./session", () =>
  jest.requireActual("./testUtils/mockSessionModule").mockSessionModule(),
);

jest.mock("./queue/queues", () => ({
  enqueuePostUploadImages: jest.fn().mockResolvedValue(undefined),
  enqueuePostEmbedding: jest.fn().mockResolvedValue(undefined),
  enqueueUserVectorUpdate: jest.fn().mockResolvedValue(undefined),
  enqueueSendEmail: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("./utils/notificationService", () => ({
  createNotification: jest.fn().mockResolvedValue(true),
}));

jest.mock("./utils/updateUserStats", () => ({
  updateUserStats: jest.fn().mockResolvedValue(undefined),
}));

let ORG: string;
let orgId: number;
let ORG_ADMIN: number;
let GA_CONTACT: number;
let IT_CONTACT: number;
let PUBLIC_USER: number;
let GENERAL_AFFAIRS: number;
let IT_DEPT: number;

//* 窗口的名稱、users.public_id 與頭像都不能出現在公開介面。
let CONTACT_TRACES: RegExp;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.io = { to: () => ({ emit: () => {} }) };
    next();
  });
  app.use("/api/orgs", orgItemsRouter);
  app.use("/api/weaves", weavesRouter);
  app.use(errorMiddleware);
  return app;
}

function signInAs(userId: number) {
  (sessionModule.getUserFromRequest as jest.Mock).mockResolvedValue({
    userId,
    role: "user",
    username: `user-${userId}`,
    email: `user${userId}@example.com`,
    public_id: `u-${userId}`,
    joined_at: new Date(),
  });
}

function api() {
  return request(makeApp());
}

async function listItem() {
  signInAs(GA_CONTACT);
  const res = await api().post(`/api/orgs/${ORG}/items`).send({
    unitId: GENERAL_AFFAIRS,
    title: "27 吋螢幕",
    content: "汰換下來，功能正常",
    orgCategory: "display",
    quantity: 3,
    unitWeightKg: 5,
    conditionLevel: 2,
  });
  expect(res.status).toBe(201);
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT id FROM posts WHERE public_id = ?",
    [res.body.item.id],
  );
  return { postId: Number(rows[0].id), publicId: String(res.body.item.id) };
}

async function listPublicItem() {
  const item = await listItem();
  signInAs(ORG_ADMIN);
  const listing = {
    categoryId: 3,
    expiresAt: new Date(Date.now() + 30 * 24 * 3600_000).toISOString(),
    location: {
      place_id: "place-e2e",
      full_address: "台北市信義區",
      lat: 25.03,
      lng: 121.56,
    },
  };
  expect(
    (
      await api()
        .post(`/api/orgs/${ORG}/items/${item.publicId}/pending-public`)
        .send({ listing })
    ).status,
  ).toBe(200);
  await runPendingPublic(new Date(Date.now() + 11 * 60_000));
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT audience_tier FROM posts WHERE id = ?",
    [item.postId],
  );
  expect(rows[0].audience_tier).toBe("public");
  return item;
}

async function requestAs(
  userId: number,
  postId: number,
  extra: Record<string, unknown> = {},
) {
  signInAs(userId);
  const [items] = await dbPool.execute<RowDataPacket[]>(
    "SELECT id FROM items WHERE post_id = ?",
    [postId],
  );
  const res = await api()
    .post("/api/weaves")
    .send({
      postId,
      items: [{ itemId: Number(items[0].id), quantity: 1 }],
      ...extra,
    });
  expect(res.status).toBe(201);
  return Number(res.body.weaveId);
}

async function weaveAs(userId: number, weaveId: number) {
  signInAs(userId);
  const res = await api().get(`/api/weaves/${weaveId}`);
  expect(res.status).toBe(200);
  return res.body.weave;
}

beforeEach(async () => {
  jest.clearAllMocks();
  await resetDb();
  const org = await createOrg("甲公司");
  ORG = org.publicId;
  orgId = org.id;
  const admin = await createUser("user-1");
  const ga = await createUser("user-2", {
    avatarUrl: "https://cdn/avatar-2.png",
  });
  const it = await createUser("user-3");
  const outsider = await createUser("user-5");
  ORG_ADMIN = admin.id;
  GA_CONTACT = ga.id;
  IT_CONTACT = it.id;
  PUBLIC_USER = outsider.id;
  CONTACT_TRACES = new RegExp(`user-2|${ga.publicId}|avatar-2`);
  GENERAL_AFFAIRS = await createUnit(org, "總務部");
  IT_DEPT = await createUnit(org, "資訊部");
  await addMember(org, admin, { admin: true });
  await addMember(org, ga, { contactOf: [GENERAL_AFFAIRS] });
  await addMember(org, it, { contactOf: [IT_DEPT] });
});
afterAll(closeDatabase);

describe("a member of the public claims a Public org item", () => {
  it("sees the org as the giver and poster, never the Unit Contact", async () => {
    const { postId, publicId } = await listPublicItem();
    const weaveId = await requestAs(PUBLIC_USER, postId);

    const weave = await weaveAs(PUBLIC_USER, weaveId);

    expect(weave).toMatchObject({
      giver_name: "甲公司",
      giver_avatar: null,
      giver_id: null,
      post: {
        username: "甲公司",
        avatar_url: null,
        user_id: null,
        author_user_id: null,
        author_public_id: `org-post:${publicId}`,
      },
    });
    expect(JSON.stringify(weave)).not.toMatch(CONTACT_TRACES);
  });

  it("follows the org's display setting", async () => {
    await dbPool.execute(
      "UPDATE organizations SET publisher_display = ? WHERE id = ?",
      ["org_unit", orgId],
    );
    const { postId } = await listPublicItem();
    const weaveId = await requestAs(PUBLIC_USER, postId);

    expect((await weaveAs(PUBLIC_USER, weaveId)).giver_name).toBe(
      "甲公司 · 總務部",
    );
  });

  it("opens an org conversation that the handling contact receives", async () => {
    const { postId } = await listPublicItem();
    const personalConversation = await messageService.getConversationId(
      PUBLIC_USER,
      GA_CONTACT,
    );
    const weaveId = await requestAs(PUBLIC_USER, postId);

    const [rows] = await dbPool.execute<RowDataPacket[]>(
      `SELECT c.id, c.org_id, c.org_user_id, c.user1_id, c.user2_id
       FROM weaves w JOIN conversations c ON c.id = w.conversation_id WHERE w.id = ?`,
      [weaveId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ org_id: orgId, org_user_id: GA_CONTACT });
    expect([rows[0].user1_id, rows[0].user2_id]).toEqual(
      expect.arrayContaining([PUBLIC_USER, GA_CONTACT]),
    );
    expect(rows[0].id).not.toBe(personalConversation);
    const [participants] = await dbPool.execute<RowDataPacket[]>(
      "SELECT user_id FROM conversation_users WHERE conversation_id = ? ORDER BY user_id",
      [rows[0].id],
    );
    expect(participants.map((row) => row.user_id)).toEqual([
      GA_CONTACT,
      PUBLIC_USER,
    ]);
  });

  it("gets the approval notification and email in the org's name, with no personal sender", async () => {
    const { postId } = await listPublicItem();
    const weaveId = await requestAs(PUBLIC_USER, postId);
    jest.clearAllMocks();

    signInAs(GA_CONTACT);
    const res = await api()
      .patch(`/api/weaves/${weaveId}/status`)
      .send({ status: "approved" });
    expect(res.status).toBe(200);

    expect(createNotification).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        recipient_id: PUBLIC_USER,
        sender_id: null,
        params: expect.objectContaining({ actorName: "甲公司" }),
      }),
    );
    expect(enqueueSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientId: PUBLIC_USER,
        actorName: "甲公司",
      }),
    );
    expect(
      JSON.stringify((createNotification as jest.Mock).mock.calls),
    ).not.toMatch(CONTACT_TRACES);
  });

  it("still shows the contact the requester as a person", async () => {
    const { postId } = await listPublicItem();
    const weaveId = await requestAs(PUBLIC_USER, postId);

    const weave = await weaveAs(GA_CONTACT, weaveId);
    expect(weave).toMatchObject({
      giver_name: "user-2",
      giver_avatar: "https://cdn/avatar-2.png",
      receiver_name: "user-5",
    });
  });
});

describe("colleagues inside the org", () => {
  it("still see each other on an Internal claim", async () => {
    const { postId } = await listItem();
    const weaveId = await requestAs(IT_CONTACT, postId, {
      actingUnitId: IT_DEPT,
    });

    const weave = await weaveAs(IT_CONTACT, weaveId);
    expect(weave).toMatchObject({ giver_name: "user-2", giver_id: GA_CONTACT });
  });
});
