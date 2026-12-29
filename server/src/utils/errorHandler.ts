import { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { ErrorCode } from "./errorCodes";
import { HttpError } from "./httpError";
import { logRequest, requestIdOf } from "./requestLog";

//* The error types of body-parser. A `status` alone proves nothing: errors of other services
//* (OpenAI, AWS) have one too, and those are our failure, not the caller's
const BODY_ERROR = /^(entity|encoding|charset|parameters|request)\./;

function refusalOf(error: unknown): { status: number; type: string } | null {
  if (!(error instanceof Error)) return null;
  const { status, type } = error as { status?: unknown; type?: unknown };
  if (typeof status !== "number" || status < 400 || status >= 500) return null;
  if (typeof type === "string" && BODY_ERROR.test(type))
    return { status, type };
  return error instanceof URIError ? { status, type: "URIError" } : null;
}

//* Express error-handling middleware（4 個參數才會被 Express 辨識為 error handler）
//* 路由 catch 裡 `return next(error)`，由這裡統一處理
export function errorMiddleware(
  error: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  //* response 已經開始送出，交還給 Express 預設 handler 關閉連線
  if (res.headersSent) return next(error);

  //* 使用者回報問題時附上的代碼，用它找到這裡寫的那行 log
  const requestId = requestIdOf(res);
  const trace = requestId ? { requestId } : {};

  //* 可預期錯誤：照 HttpError 的 status / code 回應
  if (error instanceof HttpError) {
    //* 沒登入的人每開一頁都會有 UNAUTHENTICATED，記了只會淹沒其他的
    if (error.code !== "UNAUTHENTICATED") {
      logRequest(
        error.statusCode >= 500 ? "error" : "warn",
        "request.rejected",
        req,
        res,
        {
          status: error.statusCode,
          errorCode: error.code,
          reason: error.detail ?? error.message,
        },
      );
    }
    return res.status(error.statusCode).json({
      code: error.code,
      errorMessage: error.message,
      ...(error.params && { params: error.params }),
      ...trace,
    });
  }

  //* Zod error
  if (error instanceof z.ZodError) {
    //* 只記欄位與規則，不記使用者輸入的值
    logRequest("warn", "request.rejected", req, res, {
      status: 400,
      errorCode: "VALIDATION_FAILED",
      reason: error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.code}`)
        .join(", "),
    });
    return res.status(400).json({
      code: "VALIDATION_FAILED" satisfies ErrorCode,
      errorMessage: error.issues[0]?.message || "Validation failed",
      errorDetails: error.issues,
      ...trace,
    });
  }

  //* Express 或 body parser 在進到路由前就拒絕的請求（JSON 格式錯誤、body 太大、網址解不開）。
  //* 它們的訊息和 stack 會引用請求內容，登入時那就是密碼，所以只記錯誤種類
  const refusal = refusalOf(error);
  if (refusal) {
    logRequest("warn", "request.rejected", req, res, {
      status: refusal.status,
      errorCode: "INVALID_REQUEST",
      reason: refusal.type,
    });
    return res.status(refusal.status).json({
      code: "INVALID_REQUEST" satisfies ErrorCode,
      errorMessage: "The request could not be read",
      ...trace,
    });
  }

  //* internal server error
  let errorMessage = "Internal server error";
  let errorDetails: string;
  let statusCode = 500;
  let code: ErrorCode = "INTERNAL_ERROR";

  if (error instanceof Error) {
    errorMessage = error.message;
    errorDetails = error.stack || error.message;
    //* JSON.parse 的訊息會引用使用者輸入的內容，只留下發生的位置
    if (error instanceof SyntaxError) {
      errorDetails = errorDetails.replace(error.message, "(message withheld)");
    }

    //* MySQL error
    if ("code" in error) {
      switch (error.code) {
        case "ER_DUP_ENTRY":
          statusCode = 400;
          code = "DUPLICATE_ENTRY";
          errorMessage = "Duplicate entry";
          //* 訊息會引用重複的值（使用者輸入的），只留下是哪個 key
          errorDetails = errorDetails.replace(
            error.message,
            `Duplicate entry for key ${/for key '([^']*)'$/.exec(error.message)?.[1]}`,
          );
          break;
        case "ER_ACCESS_DENIED_ERROR":
          statusCode = 500;
          errorMessage = "Database access denied";
          break;
        case "ER_NO_SUCH_TABLE":
          statusCode = 500;
          errorMessage = "Database table not found";
          break;
      }
    }
  } else if (typeof error === "string") {
    errorMessage = error;
    errorDetails = error;
  } else {
    errorDetails = JSON.stringify(error);
  }

  //* stack trace 只進 server log，不回給 client
  logRequest("error", "request.failed", req, res, {
    status: statusCode,
    errorCode: code,
    error: errorDetails,
  });

  //* 5xx 不回內部訊息（SQL / 連線等），只回固定文字
  if (statusCode >= 500) errorMessage = "Internal server error";
  return res.status(statusCode).json({ code, errorMessage, ...trace });
}
