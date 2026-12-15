import { NextFunction, Request, RequestHandler, Response } from "express";
import { errorMiddleware } from "../utils/errorHandler";

/** Wait for a void-returning handler's response or next(), including asyncHandler. */
export function invokeHandler(
  handler: RequestHandler,
  req: Request,
  res: Response,
  observeNext?: NextFunction,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const restore: (() => void)[] = [];
    const finish = () => {
      restore.forEach((reset) => reset());
      resolve();
    };
    for (const method of ["json", "send", "sendStatus", "end"] as const) {
      const original = res[method];
      if (typeof original !== "function") continue;
      Object.defineProperty(res, method, {
        configurable: true,
        writable: true,
        value: (...args: unknown[]) => {
          const result = (original as (...args: unknown[]) => unknown).apply(
            res,
            args,
          );
          finish();
          return result;
        },
      });
      restore.push(() => {
        Object.defineProperty(res, method, {
          configurable: true,
          writable: true,
          value: original,
        });
      });
    }
    const next: NextFunction = (error?: unknown) => {
      if (error !== undefined) errorMiddleware(error, req, res, () => {});
      if (error === undefined) observeNext?.();
      else observeNext?.(error);
      finish();
    };
    try {
      handler(req, res, next);
    } catch (error) {
      restore.forEach((reset) => reset());
      reject(error);
    }
  });
}
