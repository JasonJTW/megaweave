import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/httpError";
import { invokeHandler } from "./invokeHandler";

function response() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
    sendStatus: jest.fn().mockReturnThis(),
    end: jest.fn().mockReturnThis(),
  } as unknown as Response;
}

describe("invokeHandler", () => {
  it.each(["json", "send", "sendStatus", "end"] as const)(
    "waits until an async handler writes %s",
    async (method) => {
      const res = response();
      const original = res[method];
      const handler = asyncHandler(async (_req, output) => {
        await new Promise(setImmediate);
        if (method === "sendStatus") output.sendStatus(204);
        else output[method]("finished");
      });

      await invokeHandler(handler, {} as Request, res);

      expect(original).toHaveBeenCalledTimes(1);
      expect(res[method]).toBe(original);
    },
  );

  it("waits until next() releases the request", async () => {
    const next = jest.fn();
    await invokeHandler(
      asyncHandler(async (_req, _res, done) => {
        await new Promise(setImmediate);
        done();
      }),
      {} as Request,
      response(),
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it("passes next(error) through the error middleware before resolving", async () => {
    const res = response();
    await invokeHandler(
      asyncHandler(async () => {
        await Promise.resolve();
        throw new HttpError(409, "ITEM_UNAVAILABLE", "Unavailable");
      }),
      {} as Request,
      res,
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      code: "ITEM_UNAVAILABLE",
      errorMessage: "Unavailable",
    });
  });
});
