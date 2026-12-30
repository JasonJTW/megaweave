import { ErrorCode } from "./errorCodes";

//* 可預期的錯誤（4xx）：路由裡 `return next(new HttpError(...))`，由 errorMiddleware 統一回應
//* `message` 是英文，只供 log 與除錯；使用者看到的文字由 client 依 `code` 翻譯
//* `params` 會原樣回給 client，當作翻譯字串的 ICU 參數
//* `detail` 只寫進 log，不回給 client
//* `cause` 是 5xx 背後真正的錯誤，也只寫進 log；丟出的地方不用自己再記一次
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: ErrorCode,
    message: string,
    readonly params?: Record<string, string | number>,
    readonly detail?: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "HttpError";
  }
}
