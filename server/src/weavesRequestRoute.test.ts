import express from "express";
import { request } from "./testUtils/testApi";
import weavesRouter from "./weaves";
import { errorMiddleware } from "./utils/errorHandler";
import { requestWeave } from "./services/weave";

jest.mock("./queue/queues", () => ({
  enqueueUserVectorUpdate: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("./services/weave", () => ({
  ...jest.requireActual("./services/weave"),
  requestWeave: jest
    .fn()
    .mockResolvedValue({ weaveId: 7, notificationSent: true }),
}));
jest.mock("./middleware/auth", () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { userId: 20, public_id: "u-20", role: "user", username: "Mei" };
    next();
  },
  requireVerifiedEmail: (_req: unknown, _res: unknown, next: () => void) =>
    next(),
}));

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/weaves", weavesRouter);
  app.use(errorMiddleware);
  return app;
}

beforeEach(() => jest.clearAllMocks());

describe("POST /api/weaves", () => {
  it.each([-5, "abc", 0, 0.5, null, "2"])(
    "rejects item quantity %p with 400 INVALID_REQUEST",
    async (quantity) => {
      const res = await request(makeApp())
        .post("/api/weaves")
        .send({ postId: 10, items: [{ itemId: 30, quantity }] });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_REQUEST");
      expect(requestWeave).not.toHaveBeenCalled();
    },
  );

  it.each([
    { items: [{ itemId: -1, quantity: 1 }] },
    { items: [{ itemId: 0.5, quantity: 1 }] },
    { items: [{ item_id: "abc", quantity: 1 }] },
    { items: [{ item_id: 0, quantity: 1 }] },
    { items: [null] },
    { items: "abc" },
    { items: Array.from({ length: 21 }, () => ({ itemId: 30, quantity: 1 })) },
    { itemId: -1, quantity: 1 },
    { itemId: 30, quantity: -5 },
    { itemId: 30, quantity: "abc" },
    { postId: 0 },
    { postId: "abc" },
    { notes: 5 },
    { actingUnitId: 0 },
  ])("rejects malformed item payload %p", async (body) => {
    const res = await request(makeApp())
      .post("/api/weaves")
      .send({ postId: 10, ...body });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
    expect(requestWeave).not.toHaveBeenCalled();
  });

  it.each([
    {
      body: { items: [{ itemId: 30, quantity: 2 }] },
      items: [{ itemId: 30, quantity: 2 }],
    },
    {
      body: { items: [{ item_id: 30 }] },
      items: [{ itemId: 30, quantity: 1 }],
    },
    { body: { itemId: 30, quantity: 2 }, items: [{ itemId: 30, quantity: 2 }] },
    {
      body: { items: [{ itemId: null, quantity: 1 }] },
      items: [{ itemId: null, quantity: 1 }],
    },
    { body: { items: [] }, items: [] },
    { body: {}, items: [] },
    {
      body: { items: [{ itemId: 30 }], itemId: 31 },
      items: [{ itemId: 30, quantity: 1 }],
    },
    {
      body: { items: Array.from({ length: 20 }, () => ({ itemId: 30 })) },
      items: Array.from({ length: 20 }, () => ({ itemId: 30, quantity: 1 })),
    },
  ])(
    "accepts and normalises supported item payload $body",
    async ({ body, items }) => {
      const res = await request(makeApp())
        .post("/api/weaves")
        .send({ postId: 10, ...body });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ weaveId: 7, notificationSent: true });
      expect(requestWeave).toHaveBeenCalledWith(
        expect.objectContaining({ postId: 10, items }),
        null,
      );
    },
  );
});
