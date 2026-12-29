/**
 * 公開交易紀錄（GET /api/weaves/public/:uuid）是公開介面：
 * Internal／Members 組織貼文的交換不能出現（ADR 0003），
 * 兩造之間的備註（notes）與對話 id（conversation_id）也不能給任何人看。
 */
import express from "express";
import { request } from "./testUtils/testApi";
import { errorMiddleware } from "./utils/errorHandler";
import weavesRouter from "./weaves";
import {
  addMember,
  createOrg,
  createPost,
  createUnit,
  createUser,
  createWeave,
  type TestUser,
} from "./testUtils/db/fixtures";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import dbPool from "./utils/db";

jest.mock("./queue/queues", () => ({}));

afterAll(closeDatabase);

describe("GET /api/weaves/public/:uuid", () => {
  let receiver: TestUser;

  async function publicWeaves() {
    const app = express();
    app.use("/api/weaves", weavesRouter);
    app.use(errorMiddleware);
    const res = await request(app).get(
      `/api/weaves/public/${receiver.publicId}`,
    );
    expect(res.status).toBe(200);
    return res;
  }

  beforeEach(async () => {
    await resetDb();
    receiver = await createUser("receiver");
    const lister = await createUser("lister");
    const org = await createOrg("Office");
    const unitId = await createUnit(org, "Ops");
    await addMember(org, lister, { contactOf: [unitId] });
    const post = async (
      title: string,
      audienceTier?: "internal" | "members" | "public",
    ) => {
      const { id } = await createPost(lister, {
        ...(audienceTier && {
          org: { orgId: org.id, unitId },
          audienceTier,
        }),
      });
      await dbPool.execute("UPDATE posts SET title = ? WHERE id = ?", [
        title,
        id,
      ]);
      const weaveId = await createWeave({
        postId: id,
        giverId: lister.id,
        receiverId: receiver.id,
        status: "completed",
      });
      await dbPool.execute(
        "UPDATE weaves SET notes = 'my phone is 0912-345-678' WHERE id = ?",
        [weaveId],
      );
    };
    await post("personal");
    await post("org-internal", "internal");
    await post("org-members", "members");
    await post("org-public", "public");
  });

  it("lists weaves on personal and Public org posts only, never Internal or Members ones", async () => {
    const res = await publicWeaves();
    expect(
      res.body.weaves
        .map((w: { post: { title: string } }) => w.post.title)
        .sort(),
    ).toEqual(["org-public", "personal"]);
  });

  it("shows nothing of a deleted post", async () => {
    await dbPool.execute(
      "UPDATE posts SET deleted_at = NOW(), content = 'Blue chair' WHERE title = 'personal'",
    );
    const res = await publicWeaves();
    expect(
      res.body.weaves
        .map((w: { post: { title: string } }) => w.post.title)
        .sort(),
    ).toEqual(["", "org-public"]);
    expect(JSON.stringify(res.body)).not.toContain("Blue chair");
  });

  it("does not return the weave notes or the conversation id", async () => {
    const res = await publicWeaves();
    expect(res.body.weaves).toHaveLength(2);
    for (const weave of res.body.weaves) {
      expect(weave).not.toHaveProperty("notes");
      expect(weave).not.toHaveProperty("conversation_id");
      expect(weave).toMatchObject({
        status: "completed",
        receiver_id: receiver.id,
      });
    }
    expect(JSON.stringify(res.body)).not.toContain("0912-345-678");
  });
});
