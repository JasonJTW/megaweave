/**
 * Auto Release 自動升級（#139，PRD 0001 §5.1 E2-3；ADR 0003；GLOSSARY.md「Auto Release」）
 *
 * - 排程（runAutoRelease）：Internal 物品在目前層級「無人申請」達設定天數 → 系統升到 Members，寫入層級紀錄
 *   - 計時從進入目前層級起算（最新一筆層級紀錄，沒有就是上架時間）
 *   - 有申請在進行中時暫停；婉拒、撤回後繼續累計；有 Approved 的 Weave 時不升級
 *   - 只自動從 Internal 升到 Members，Public 一律手動
 * - 組織設定（Org Admin）：自動（天數）或手動
 * - 單件覆寫（該單位窗口或 Org Admin）：跟組織設定、自動（天數）、手動
 * MySQL 使用 test:db 的真實資料表；向量索引、通知、Email 換成 jest.fn。
 */

import express from "express";
import { request } from "./testUtils/testApi";
import orgAdminRouter from "./orgAdmin";
import orgItemsRouter from "./orgItems";
import * as sessionModule from "./session";
import { errorMiddleware } from "./utils/errorHandler";
import { runAutoRelease } from "./services/orgAutoReleaseService";
import { actOnWeave, requestWeave } from "./services/weave";
import type { RowDataPacket } from "mysql2/promise";
import dbPool from "./utils/db";
import { createNotification } from "./utils/notificationService";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import {
  addMember,
  createOrg,
  createTierEvent,
  createUnit,
  createUser,
  createWeave,
  type TestOrg,
} from "./testUtils/db/fixtures";

const vectorScopes = new Map<string, string>();
jest.mock("./utils/redis", () => ({
  getVectorRedisClient: () => ({
    exists: async () => 1,
    hSet: async (key: string, fields: Record<string, string>) => {
      vectorScopes.set(key, fields.scope);
      return 1;
    },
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

let org: TestOrg;
let ORG: string;
let orgId: number;
let ORG_ADMIN: number;
let GA_CONTACT: number;
let IT_CONTACT: number;
let ORG_MEMBER: number;
let GENERAL_AFFAIRS: number;
let IT_DEPT: number;

const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-01-01T00:00:00Z");
/** 第 n 天（從物品上架那天算起） */
const day = (n: number) => new Date(T0 + n * DAY_MS);

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.io = { to: () => ({ emit: jest.fn() }) };
    next();
  });
  app.use("/api/org-admin", orgAdminRouter);
  app.use("/api/orgs", orgItemsRouter);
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

/** 總務部窗口在第 0 天上架一件 Internal 物品 */
async function listItem(title = "27 吋螢幕", quantity = 1) {
  signInAs(GA_CONTACT);
  const res = await api().post(`/api/orgs/${ORG}/items`).send({
    unitId: GENERAL_AFFAIRS,
    title,
    content: "",
    orgCategory: "display",
    quantity,
    unitWeightKg: 5,
    conditionLevel: 2,
  });
  expect(res.status).toBe(201);
  const [posts] = await dbPool.execute<RowDataPacket[]>(
    "SELECT id FROM posts WHERE public_id = ?",
    [res.body.item.id],
  );
  const postId = Number(posts[0].id);
  await dbPool.execute("UPDATE posts SET created_at = ? WHERE id = ?", [
    day(0),
    postId,
  ]);
  return { postId, publicId: String(res.body.item.id) };
}

/** 資訊部窗口申請 quantity 件，總務部窗口核可，雙方確認完成：庫存由 Weave module 扣除 */
async function giveAway(postId: number, quantity: number) {
  const [items] = await dbPool.execute<RowDataPacket[]>(
    "SELECT id FROM items WHERE post_id = ?",
    [postId],
  );
  const receiver = { id: IT_CONTACT, name: "it-contact" };
  const giver = { id: GA_CONTACT, name: "ga-contact" };
  const { weaveId } = await requestWeave(
    {
      postId,
      items: [{ itemId: Number(items[0].id), quantity }],
      actingUnitId: IT_DEPT,
      initiator: { ...receiver, publicId: `u-${IT_CONTACT}` },
    },
    null,
  );
  await actOnWeave({ weaveId, command: "approve", actor: giver }, null);
  await actOnWeave({ weaveId, command: "confirm", actor: giver }, null);
  const { fullyCompleted } = await actOnWeave(
    { weaveId, command: "confirm", actor: receiver },
    null,
  );
  expect(fullyCompleted).toBe(true);
}

async function tierOf(postId: number) {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT audience_tier FROM posts WHERE id = ?",
    [postId],
  );
  return rows[0].audience_tier as string;
}

async function setOrgSettings(body: Record<string, unknown>, as = ORG_ADMIN) {
  signInAs(as);
  return api().patch(`/api/org-admin/orgs/${ORG}/settings`).send(body);
}

async function setOverride(
  publicId: string,
  body: Record<string, unknown>,
  as = GA_CONTACT,
) {
  signInAs(as);
  return api()
    .patch(`/api/orgs/${ORG}/items/${publicId}/auto-release`)
    .send(body);
}

beforeEach(async () => {
  jest.clearAllMocks();
  vectorScopes.clear();
  await resetDb();
  org = await createOrg("甲公司");
  ORG = org.publicId;
  orgId = org.id;
  const admin = await createUser("org-admin");
  const ga = await createUser("ga-contact");
  const it = await createUser("it-contact");
  const member = await createUser("org-member");
  ORG_ADMIN = admin.id;
  GA_CONTACT = ga.id;
  IT_CONTACT = it.id;
  ORG_MEMBER = member.id;
  GENERAL_AFFAIRS = await createUnit(org, "總務部");
  IT_DEPT = await createUnit(org, "資訊部");
  await addMember(org, admin, { admin: true });
  await addMember(org, ga, { contactOf: [GENERAL_AFFAIRS] });
  await addMember(org, it, { contactOf: [IT_DEPT] });
  await addMember(org, member);
});
afterAll(closeDatabase);

describe("the Auto Release job", () => {
  it("releases a due item beyond a full batch of lower IDs that are not due", async () => {
    const approved = await listItem();
    await createWeave({
      postId: approved.postId,
      giverId: GA_CONTACT,
      receiverId: IT_CONTACT,
      receiverUnitId: IT_DEPT,
      status: "approved",
      createdAt: day(1),
      updatedAt: day(1),
    });
    const demoted = await listItem();
    await createTierEvent({
      postId: demoted.postId,
      orgId,
      fromTier: "members",
      toTier: "internal",
      actorUserId: ORG_ADMIN,
      createdAt: day(20),
    });
    const due = await listItem();

    const result = await runAutoRelease(day(30), 1);

    expect(await tierOf(due.postId)).toBe("members");
    expect(result).toEqual({ checked: 1, released: 1 });
  });

  it("checks every page even when the first page releases nothing", async () => {
    const paused = await listItem();
    await createWeave({
      postId: paused.postId,
      giverId: GA_CONTACT,
      receiverId: IT_CONTACT,
      receiverUnitId: IT_DEPT,
      status: "withdrawn",
      createdAt: day(10),
      updatedAt: day(15),
    });
    const second = await listItem();
    const third = await listItem();

    const result = await runAutoRelease(day(30), 1);

    expect(result).toEqual({ checked: 3, released: 2 });
    expect(await tierOf(paused.postId)).toBe("internal");
    expect(await tierOf(second.postId)).toBe("members");
    expect(await tierOf(third.postId)).toBe("members");
  });

  it("promotes an Internal item nobody requested for 30 days to Members, as the system", async () => {
    const { postId } = await listItem();

    await runAutoRelease(day(29.9));
    expect(await tierOf(postId)).toBe("internal");

    await runAutoRelease(day(30));
    expect(await tierOf(postId)).toBe("members");
    const [events] = await dbPool.execute<RowDataPacket[]>(
      "SELECT * FROM org_post_tier_events WHERE post_id = ?",
      [postId],
    );
    expect(events).toEqual([
      expect.objectContaining({
        post_id: postId,
        from_tier: "internal",
        to_tier: "members",
        actor_type: "system",
        actor_user_id: null,
      }),
    ]);
    expect(vectorScopes.get(`post:${postId}`)).toBe(`org:${orgId}:members`);
  });

  it("shows the system as the actor in the item's tier history", async () => {
    const { publicId } = await listItem();
    await runAutoRelease(day(31));

    signInAs(GA_CONTACT);
    const res = await api().get(
      `/api/orgs/${ORG}/items/${publicId}/tier-events`,
    );
    expect(res.body.events).toEqual([
      {
        fromTier: "internal",
        toTier: "members",
        actor: { type: "system", name: null },
        createdAt: expect.any(String),
      },
    ]);
  });

  it("never moves a Members item on to Public", async () => {
    const { postId } = await listItem();
    await runAutoRelease(day(30));
    await runAutoRelease(day(400));

    expect(await tierOf(postId)).toBe("members");
    const [events] = await dbPool.execute<RowDataPacket[]>(
      "SELECT id FROM org_post_tier_events WHERE post_id = ?",
      [postId],
    );
    expect(events).toHaveLength(1);
  });

  it("counts from when the item entered its current tier", async () => {
    const { postId } = await listItem();
    //* 第 20 天被 Org Admin 降回 Internal：重新計時
    await createTierEvent({
      postId,
      orgId,
      fromTier: "internal",
      toTier: "members",
      actorUserId: GA_CONTACT,
      createdAt: day(10),
    });
    await createTierEvent({
      postId,
      orgId,
      fromTier: "members",
      toTier: "internal",
      actorUserId: ORG_ADMIN,
      createdAt: day(20),
    });

    await runAutoRelease(day(49));
    expect(await tierOf(postId)).toBe("internal");
    await runAutoRelease(day(50));
    expect(await tierOf(postId)).toBe("members");
  });

  it("leaves inactive and deleted items alone", async () => {
    const inactive = await listItem("下架的椅子");
    const deleted = await listItem("刪掉的桌子");
    await dbPool.execute("UPDATE posts SET status = 'inactive' WHERE id = ?", [
      inactive.postId,
    ]);
    await dbPool.execute("UPDATE posts SET deleted_at = ? WHERE id = ?", [
      day(1),
      deleted.postId,
    ]);

    await runAutoRelease(day(60));

    expect(await tierOf(inactive.postId)).toBe("internal");
    expect(await tierOf(deleted.postId)).toBe("internal");
  });

  it("does not release a fully claimed item", async () => {
    const { postId } = await listItem("27 吋螢幕", 2);
    await giveAway(postId, 2);

    const result = await runAutoRelease(new Date(Date.now() + 31 * DAY_MS));

    expect(result).toEqual({ checked: 0, released: 0 });
    expect(await tierOf(postId)).toBe("internal");
    const [events] = await dbPool.execute<RowDataPacket[]>(
      "SELECT id FROM org_post_tier_events WHERE post_id = ?",
      [postId],
    );
    expect(events).toHaveLength(0);
  });

  it("releases a partly claimed item, which still has some left", async () => {
    const { postId } = await listItem("27 吋螢幕", 2);
    await giveAway(postId, 1);

    await runAutoRelease(new Date(Date.now() + 31 * DAY_MS));

    expect(await tierOf(postId)).toBe("members");
  });

  it("releases an item with no stock rows, which the org page still lists", async () => {
    const { postId } = await listItem();
    await dbPool.execute("DELETE FROM items WHERE post_id = ?", [postId]);

    await runAutoRelease(day(30));

    expect(await tierOf(postId)).toBe("members");
  });
});

describe("the timer pauses while someone has a request on the item", () => {
  it.each(["Unit Contact", "Org Admin"])(
    "%s demotion declines the personal Internal request and resumes Auto Release",
    async (role) => {
      const user = await createUser("requester");
      const memberId = await addMember(
        org,
        user,
        role === "Org Admin" ? { admin: true } : { contactOf: [IT_DEPT] },
      );
      const members = await listItem();
      await runAutoRelease(day(30));
      const internal = await listItem();
      const parties = { giverId: GA_CONTACT, receiverId: user.id };
      const visible = await createWeave({ ...parties, postId: members.postId });
      const hidden = await createWeave({ ...parties, postId: internal.postId });

      signInAs(ORG_ADMIN);
      const res = await api()
        .patch(`/api/org-admin/orgs/${ORG}/members/${memberId}`)
        .send({ role: "member", unitIds: [] });
      expect(res.status).toBe(200);

      const [requests] = await dbPool.execute<RowDataPacket[]>(
        "SELECT id, status FROM weaves WHERE id IN (?, ?) ORDER BY id",
        [visible, hidden],
      );
      expect(requests).toEqual([
        { id: visible, status: "requested" },
        { id: hidden, status: "declined" },
      ]);
      expect(createNotification).toHaveBeenCalledTimes(1);
      expect(createNotification).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          type: "WEAVE_DECLINED",
          recipient_id: user.id,
          link: `/user?highlightWeaveId=${hidden}`,
        }),
      );

      await runAutoRelease(new Date(Date.now() + 31 * DAY_MS));
      expect(await tierOf(internal.postId)).toBe("members");
    },
  );

  it.each(["demotion", "removal"])(
    "keeps a Platform Admin's personal request on %s",
    async (change) => {
      const user = await createUser("platform-admin", { role: "admin" });
      const memberId = await addMember(org, user, { contactOf: [IT_DEPT] });
      const { postId } = await listItem();
      const request = { postId, giverId: GA_CONTACT, receiverId: user.id };
      const personal = await createWeave(request);
      const unit = await createWeave({ ...request, receiverUnitId: IT_DEPT });

      signInAs(ORG_ADMIN);
      const path = `/api/org-admin/orgs/${ORG}/members/${memberId}`;
      if (change === "removal") {
        await api().delete(path).expect(204);
      } else {
        await api()
          .patch(path)
          .send({ role: "member", unitIds: [] })
          .expect(200);
      }

      const [requests] = await dbPool.execute<RowDataPacket[]>(
        "SELECT id, status FROM weaves WHERE id IN (?, ?) ORDER BY id",
        [personal, unit],
      );
      expect(requests).toEqual([
        { id: personal, status: "requested" },
        { id: unit, status: "declined" },
      ]);
      await runAutoRelease(new Date(Date.now() + 31 * DAY_MS));
      expect(await tierOf(postId)).toBe("internal");
    },
  );

  it("does not release an item with a request still waiting for review", async () => {
    const { postId } = await listItem();
    await createWeave({
      postId,
      giverId: GA_CONTACT,
      receiverId: IT_CONTACT,
      receiverUnitId: IT_DEPT,
      status: "requested",
      createdAt: day(10),
      updatedAt: day(10),
    });

    await runAutoRelease(day(100));

    expect(await tierOf(postId)).toBe("internal");
  });

  it.each(["declined", "withdrawn"] as const)(
    "keeps counting after a request is %s, without the days it was pending",
    async (status) => {
      const { postId } = await listItem();
      //* 第 10–15 天有人申請：這 5 天不算
      await createWeave({
        postId,
        giverId: GA_CONTACT,
        receiverId: IT_CONTACT,
        receiverUnitId: IT_DEPT,
        status,
        createdAt: day(10),
        updatedAt: day(15),
      });

      await runAutoRelease(day(34.9));
      expect(await tierOf(postId)).toBe("internal");
      await runAutoRelease(day(35));
      expect(await tierOf(postId)).toBe("members");
    },
  );

  it("counts overlapping requests' pending time once", async () => {
    const { postId } = await listItem();
    await createWeave({
      postId,
      giverId: GA_CONTACT,
      receiverId: IT_CONTACT,
      receiverUnitId: IT_DEPT,
      status: "declined",
      createdAt: day(10),
      updatedAt: day(20),
    });
    await createWeave({
      postId,
      giverId: GA_CONTACT,
      receiverId: IT_CONTACT,
      receiverUnitId: IT_DEPT,
      status: "withdrawn",
      createdAt: day(15),
      updatedAt: day(25),
    });

    await runAutoRelease(day(44.9));
    expect(await tierOf(postId)).toBe("internal");
    await runAutoRelease(day(45));
    expect(await tierOf(postId)).toBe("members");
  });

  it("ignores requests that ended before the item entered its current tier", async () => {
    const { postId } = await listItem();
    await createWeave({
      postId,
      giverId: GA_CONTACT,
      receiverId: IT_CONTACT,
      receiverUnitId: IT_DEPT,
      status: "declined",
      createdAt: day(1),
      updatedAt: day(5),
    });
    await createTierEvent({
      postId,
      orgId,
      fromTier: "members",
      toTier: "internal",
      actorUserId: ORG_ADMIN,
      createdAt: day(10),
    });

    await runAutoRelease(day(40));

    expect(await tierOf(postId)).toBe("members");
  });

  it("does not release an item with an approved Weave", async () => {
    const { postId } = await listItem();
    await createWeave({
      postId,
      giverId: GA_CONTACT,
      receiverId: IT_CONTACT,
      receiverUnitId: IT_DEPT,
      status: "approved",
      createdAt: day(1),
      updatedAt: day(1),
    });

    await runAutoRelease(day(365));

    expect(await tierOf(postId)).toBe("internal");
  });
});

describe("Org Admin settings", () => {
  it("lets the Org Admin read and change the org's auto release setting", async () => {
    signInAs(ORG_ADMIN);
    const before = await api().get(`/api/org-admin/orgs/${ORG}/settings`);
    expect(before.status).toBe(200);
    expect(before.body.settings).toMatchObject({
      autoReleaseEnabled: true,
      autoReleaseDays: 30,
    });

    const res = await setOrgSettings({
      autoReleaseEnabled: true,
      autoReleaseDays: 14,
    });
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({
      autoReleaseEnabled: true,
      autoReleaseDays: 14,
    });
  });

  it("lets the Org Admin choose how Public items show the publisher (#140)", async () => {
    signInAs(ORG_ADMIN);
    const before = await api().get(`/api/org-admin/orgs/${ORG}/settings`);
    expect(before.body.settings.publisherDisplay).toBe("org");

    const res = await setOrgSettings({ publisherDisplay: "anonymous" });

    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual({
      autoReleaseEnabled: true,
      autoReleaseDays: 30,
      publisherDisplay: "anonymous",
    });
  });

  it("rejects an unknown publisher display as INVALID_REQUEST", async () => {
    const res = await setOrgSettings({ publisherDisplay: "personal" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
  });

  it("releases after the org's day count", async () => {
    const { postId } = await listItem();
    await setOrgSettings({ autoReleaseEnabled: true, autoReleaseDays: 14 });

    await runAutoRelease(day(14));

    expect(await tierOf(postId)).toBe("members");
  });

  it("releases nothing when the org is set to manual", async () => {
    const { postId } = await listItem();
    await setOrgSettings({ autoReleaseEnabled: false });

    await runAutoRelease(day(365));

    expect(await tierOf(postId)).toBe("internal");
  });

  it.each([0, 366, 1.5])(
    "rejects %p days as VALIDATION_FAILED",
    async (days) => {
      const res = await setOrgSettings({ autoReleaseDays: days });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
    },
  );

  it.each([
    ["a Unit Contact", () => GA_CONTACT],
    ["an Org Member", () => ORG_MEMBER],
  ])("hides the settings from %s", async (_who, getUserId) => {
    const res = await setOrgSettings(
      { autoReleaseEnabled: false },
      getUserId(),
    );

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("ORG_NOT_FOUND");
  });

  it("shows the org's setting to the people who manage items", async () => {
    signInAs(GA_CONTACT);
    const res = await api().get(`/api/orgs/${ORG}`);

    expect(res.body.org.autoRelease).toEqual({ enabled: true, days: 30 });
  });
});

describe("overriding one item", () => {
  it("lets the item's Unit Contact switch it to manual, so it is never released", async () => {
    const { postId, publicId } = await listItem();

    const res = await setOverride(publicId, { mode: "manual" });
    expect(res.status).toBe(200);
    expect(res.body.item.autoRelease).toEqual({
      override: "manual",
      days: null,
    });

    await runAutoRelease(day(365));
    expect(await tierOf(postId)).toBe("internal");
  });

  it("lets an item release on its own day count, even when the org is manual", async () => {
    const { postId, publicId } = await listItem();
    await setOrgSettings({ autoReleaseEnabled: false });

    const res = await setOverride(
      publicId,
      { mode: "auto", days: 7 },
      ORG_ADMIN,
    );
    expect(res.status).toBe(200);
    expect(res.body.item.autoRelease).toEqual({ override: "auto", days: 7 });

    await runAutoRelease(day(6.9));
    expect(await tierOf(postId)).toBe("internal");
    await runAutoRelease(day(7));
    expect(await tierOf(postId)).toBe("members");
  });

  it("goes back to the org setting", async () => {
    const { postId, publicId } = await listItem();
    await setOverride(publicId, { mode: "manual" });

    const res = await setOverride(publicId, { mode: "org" });
    expect(res.body.item.autoRelease).toEqual({ override: null, days: null });

    await runAutoRelease(day(30));
    expect(await tierOf(postId)).toBe("members");
  });

  it("lists items with no override as following the org", async () => {
    await listItem();
    signInAs(GA_CONTACT);
    const res = await api().get(`/api/orgs/${ORG}/items`);

    expect(res.body.items[0].autoRelease).toEqual({
      override: null,
      days: null,
    });
  });

  it.each([
    ["a Unit Contact of another unit", () => IT_CONTACT],
    ["an Org Member", () => ORG_MEMBER],
  ])("refuses %s", async (_who, getUserId) => {
    const { publicId } = await listItem();
    const res = await setOverride(publicId, { mode: "manual" }, getUserId());

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("ORG_UNIT_NOT_MANAGED");
  });

  it.each([0, 366, 2.5])(
    "rejects %p days as VALIDATION_FAILED",
    async (days) => {
      const { publicId } = await listItem();
      const res = await setOverride(publicId, { mode: "auto", days });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
    },
  );

  it.each([
    ["an unknown mode", { mode: "sometimes" }],
    ["days without auto", { mode: "manual", days: 7 }],
  ])("rejects %s as INVALID_REQUEST", async (_what, body) => {
    const { publicId } = await listItem();
    const res = await setOverride(publicId, body);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
  });
});
