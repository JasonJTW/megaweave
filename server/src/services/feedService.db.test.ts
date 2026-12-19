import dbPool from "../utils/db";
import { getCacheRedisClient, getVectorRedisClient } from "../utils/redis";
import { closeDatabase, resetDb } from "../testUtils/db/reset";
import { createPost, createUser } from "../testUtils/db/fixtures";
import { FeedService, clearVectorMemoryCachesForTest } from "./feedService";

jest.mock("../utils/redis", () => ({
  getCacheRedisClient: jest.fn(),
  getVectorRedisClient: jest.fn(),
}));
jest.mock("../queue/queues", () => ({
  requestHotScoreRebuild: jest.fn().mockResolvedValue(true),
}));

beforeEach(async () => {
  await resetDb();
  jest.clearAllMocks();
  clearVectorMemoryCachesForTest();
});
afterAll(closeDatabase);

it("excludes a post deactivated during candidate vector loading before final hydration", async () => {
  const author = await createUser("author");
  const kept = await createPost(author);
  const removed = await createPost(author);
  const sendCommand = jest.fn().mockResolvedValue(null);
  sendCommand.mockImplementationOnce(async () => {
    await dbPool.execute("UPDATE posts SET status = 'inactive' WHERE id = ?", [
      removed.id,
    ]);
    return null;
  });
  jest
    .mocked(getVectorRedisClient)
    .mockReturnValue({ sendCommand } as unknown as ReturnType<
      typeof getVectorRedisClient
    >);

  const result = await new FeedService().getFilteredFeed(
    {},
    Buffer.alloc(1536 * 4),
  );

  expect(sendCommand).toHaveBeenCalled();
  expect(result.posts.map((post) => post.id)).toEqual([kept.id]);
});

it("omits inactive posts still present in the cached trending ranking", async () => {
  const author = await createUser("author");
  const kept = await createPost(author);
  const removed = await createPost(author);
  await dbPool.execute("UPDATE posts SET status = 'inactive' WHERE id = ?", [
    removed.id,
  ]);
  jest.mocked(getCacheRedisClient).mockReturnValue({
    zCard: jest.fn().mockResolvedValue(2),
    zRange: jest.fn().mockResolvedValue([String(removed.id), String(kept.id)]),
  } as unknown as ReturnType<typeof getCacheRedisClient>);

  const result = await new FeedService().getTrendingFeed({});

  expect(result.posts.map((post) => post.id)).toEqual([kept.id]);
});
