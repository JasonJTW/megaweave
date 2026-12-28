import express from "express";
import { request } from "./testUtils/testApi";
import commentsRouter from "./comments";
import dbPool from "./utils/db";
import { errorMiddleware } from "./utils/errorHandler";

jest.mock("./utils/db", () => ({
  __esModule: true,
  default: { getConnection: jest.fn(), execute: jest.fn() },
}));

jest.mock("./middleware/auth", () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { userId: 10, role: "user", username: "commenter" };
    next();
  },
  requireVerifiedEmail: (_req: unknown, _res: unknown, next: () => void) =>
    next(),
}));

jest.mock("./queue/queues", () => ({
  enqueueUserVectorUpdate: jest.fn().mockResolvedValue(true),
}));

jest.mock("./utils/notificationService", () => ({
  createNotification: jest.fn().mockResolvedValue(true),
}));

function makeApp() {
  const app = express();
  app.use(express.json());
  app.set("io", {});
  app.use("/comments", commentsRouter);
  return app;
}

describe("POST /comments post_id validation", () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ["abc"],
    [1.5],
    [-1],
    [0],
    ["5abc"],
    [null],
    [undefined],
    [true],
    [["5"]],
  ])(
    "rejects a malformed post_id (%p) with INVALID_REQUEST before touching the DB",
    async (postId) => {
      const app = makeApp();
      app.use(errorMiddleware);

      const res = await request(app)
        .post("/comments")
        .send({ post_id: postId, content: "hello" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_REQUEST");
      expect(dbPool.getConnection).not.toHaveBeenCalled();
    },
  );
});
