import { asyncHandler } from "./utils/asyncHandler";
import {
  Router,
  Request,
  Response,
  RequestHandler,
  NextFunction,
} from "express";
import { z } from "zod";
import { PaymentService } from "./services/payment/paymentService";
import { createPaymentService } from "./services/payment/defaultPaymentService";
import { isRefundableStatus } from "./services/delivery/status";
import {
  APP_RETURN_PAGE,
  appReturnUrl,
  PAGE_HEADERS,
  readPaymentPage,
  savePaymentPage,
} from "./services/payment/paymentPage";
import { requireAuth, AuthenticatedRequest } from "./middleware/auth";
import dbPool from "./utils/db";
import { RowDataPacket } from "mysql2/promise";

import { locationService } from "./services/locationService";
import { HttpError } from "./utils/httpError";

const LocationSchema = z.object({
  fullAddress: z.string().min(1),
  lat: z.number(),
  lng: z.number(),
  name: z.string().optional(),
  province: z.string().optional(),
  city: z.string().optional(),
  route: z.string().optional(),
  zipCode: z.string().optional(),
  zip: z.string().optional(),
  url: z.string().optional(),
});

// 地點只收地址物件，不收 locations 表的 id：下單會把地址複製進外送單，
// 收 id 等於讓人從 1 開始逐一讀出別人的地址（#255）。
// 地址物件由 client 從地點搜尋結果組成，格式錯是 client bug → INVALID_REQUEST
const CheckoutStopsSchema = z.object({
  pickup: LocationSchema,
  dropoff: LocationSchema,
});

const CheckoutSchema = z.object({
  postId: z.number().int().positive(),
  serviceType: z.string().min(1, "serviceType is required"),
  quotationId: z.string().min(1, "quotationId is required"),
  feeTotal: z.number().int().positive("feeTotal must be a positive integer"),
  expiresAt: z.string().or(z.date()),
  pickupRemarks: z.string().max(255).optional(),
  dropoffRemarks: z.string().max(255).optional(),
  senderName: z.string().min(1).max(100),
  senderPhone: z.string().min(1).max(50),
  recipientName: z.string().min(1).max(100),
  recipientPhone: z.string().min(1).max(50),
  simulatePaid: z.boolean().optional(),
  // app：付款頁由 App 內的瀏覽器開啟，回應多帶 paymentPagePath
  channel: z.enum(["web", "app"]).default("web"),
});

export interface PaymentRouterOptions {
  paymentService?: PaymentService;
  authMiddleware?: RequestHandler;
}

/**
 * 取得或建立地點 ID（透過 locationService 統一處理查重、補齊與插入）。
 * 不帶 place_id：同一個 place_id 的既有列可能是別人存的其他地址與座標
 */
async function resolveLocationId(
  location: z.infer<typeof LocationSchema>,
): Promise<number> {
  return locationService.findOrCreateLocation(dbPool, {
    name: location.name,
    full_address: location.fullAddress,
    province: location.province,
    city: location.city,
    route: location.route,
    zip_code: location.zipCode || location.zip,
    lat: location.lat,
    lng: location.lng,
    url: location.url,
  });
}

export function createPaymentRouter(options?: PaymentRouterOptions): Router {
  const router = Router();

  // 預設金流服務實例化 (若未傳入 mock)
  const paymentService = options?.paymentService || createPaymentService();

  const auth =
    options?.authMiddleware || (requireAuth as unknown as RequestHandler);

  /**
   * POST /api/payments/checkout
   * 建立結帳訂單並回傳綠界自動跳轉 Form
   */
  router.post(
    "/checkout",
    auth,
    asyncHandler(
      async (
        req: Request,
        res: Response,
        next: NextFunction,
      ): Promise<void> => {
        const stops = CheckoutStopsSchema.safeParse(req.body);
        if (!stops.success) {
          return next(
            new HttpError(400, "INVALID_REQUEST", "Invalid pickup or dropoff"),
          );
        }
        const parsed = CheckoutSchema.safeParse(req.body);
        if (!parsed.success) {
          return next(parsed.error);
        }

        const authReq = req as unknown as AuthenticatedRequest;
        const userId = authReq.user?.userId;
        if (!userId) {
          return next(new HttpError(401, "UNAUTHENTICATED", "Unauthorized"));
        }

        const isApp = parsed.data.channel === "app";
        // 解析取件/送達地點 → 取得 locations 的 id（必要時自動建立）
        const [pickupLocationId, dropoffLocationId] = await Promise.all([
          resolveLocationId(stops.data.pickup),
          resolveLocationId(stops.data.dropoff),
        ]);

        const session = await paymentService.createCheckoutOrder({
          userId,
          postId: parsed.data.postId,
          serviceType: parsed.data.serviceType,
          quotationId: parsed.data.quotationId,
          feeTotal: parsed.data.feeTotal,
          expiresAt: new Date(parsed.data.expiresAt),
          pickupLocationId,
          pickupAddress: stops.data.pickup.fullAddress,
          pickupRemarks: parsed.data.pickupRemarks,
          dropoffLocationId,
          dropoffAddress: stops.data.dropoff.fullAddress,
          dropoffRemarks: parsed.data.dropoffRemarks,
          senderName: parsed.data.senderName,
          senderPhone: parsed.data.senderPhone,
          recipientName: parsed.data.recipientName,
          recipientPhone: parsed.data.recipientPhone,
          simulatePaid: parsed.data.simulatePaid,
          browserReturnUrl: isApp ? appReturnUrl() : undefined,
        });

        res.json({
          success: true,
          session,
          ...(isApp && {
            paymentPagePath: `/api/payments/pay/${await savePaymentPage(session)}`,
          }),
        });
      },
    ),
  );

  /**
   * GET /api/payments/pay/:token
   * App 內瀏覽器開啟的付款中繼頁：自動把表單 POST 到綠界。
   * 不驗登入（瀏覽器沒有 App 的 session）；token 是 256-bit 隨機值、10 分鐘失效，頁面只含付款表單
   */
  router.get(
    "/pay/:token",
    asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
      const html = await readPaymentPage(req.params.token);
      if (html === null) {
        return next(
          new HttpError(404, "PAYMENT_NOT_FOUND", "Payment page expired"),
        );
      }
      res.set(PAGE_HEADERS).type("html").send(html);
    }),
  );

  /**
   * GET /api/payments/status/:merchantTradeNo
   * 查詢資料庫真實付款與外送派單狀態（防止前端竄改，並取得 lalamoveOrderId）
   */
  router.get(
    "/status/:merchantTradeNo",
    auth,
    asyncHandler(
      async (
        req: Request,
        res: Response,
        next: NextFunction,
      ): Promise<void> => {
        const authReq = req as unknown as AuthenticatedRequest;
        const userId = authReq.user?.userId;
        if (!userId) {
          return next(new HttpError(401, "UNAUTHENTICATED", "Unauthorized"));
        }

        const merchantTradeNo = req.params.merchantTradeNo;
        if (!merchantTradeNo) {
          return next(
            new HttpError(
              400,
              "INVALID_REQUEST",
              "merchantTradeNo is required",
            ),
          );
        }

        const [rows] = await dbPool.query<RowDataPacket[]>(
          `SELECT 
           p.id as payment_id,
           p.status as payment_status,
           p.amount,
           p.rtn_code,
           p.rtn_msg,
           p.payment_date,
           d.id as delivery_order_id,
           d.status as delivery_status,
           d.lalamove_order_id
         FROM payments p
         LEFT JOIN delivery_orders d ON d.payment_id = p.id
         WHERE p.merchant_trade_no = ? AND p.user_id = ?`,
          [merchantTradeNo, userId],
        );

        if (!rows || rows.length === 0) {
          return next(
            new HttpError(404, "PAYMENT_NOT_FOUND", "Payment record not found"),
          );
        }

        const record = rows[0];
        res.json({
          success: true,
          isPaid: record.payment_status === "PAID",
          paymentStatus: record.payment_status,
          deliveryStatus: record.delivery_status,
          outcome: derivePaymentOutcome(
            record.payment_status,
            record.delivery_status,
            record.lalamove_order_id,
          ),
          amount: Number(record.amount),
          lalamoveOrderId: record.lalamove_order_id || null,
          rtnMsg: record.rtn_msg,
        });
      },
    ),
  );

  /**
   * POST /api/payments/ecpay/order-result
   * 綠界前端 Form POST 瀏覽器跳轉端點 (OrderResultURL)
   * 消費者在綠界刷卡完成後，綠界會自動以 Form POST 將消費者瀏覽器導向此處
   */
  router.post("/ecpay/order-result", (req: Request, res: Response): void => {
    const payload = req.body as Record<string, string>;
    const rtnCode = payload.RtnCode || "0";
    const rtnMsg = encodeURIComponent(payload.RtnMsg || "");
    const merchantTradeNo = encodeURIComponent(payload.MerchantTradeNo || "");
    const clientHost =
      process.env.NEXT_PUBLIC_CLIENT_URL ||
      process.env.CORS_ORIGINS?.split(",")[0] ||
      "https://localhost:3000";

    res.redirect(
      303,
      `${clientHost}/delivery/payment-result?RtnCode=${rtnCode}&MerchantTradeNo=${merchantTradeNo}&RtnMsg=${rtnMsg}`,
    );
  });

  /**
   * /api/payments/ecpay/app-return
   * App 付款後瀏覽器停留的頁面：付款完成是 Form POST（OrderResultURL），按「返回商店」是 GET（ClientBackURL）。
   * 不顯示任何帶來的參數；結果由 App 向 /status 查詢
   */
  const sendAppReturnPage = (_req: Request, res: Response): void => {
    res.set(PAGE_HEADERS).type("html").send(APP_RETURN_PAGE);
  };
  router.get("/ecpay/app-return", sendAppReturnPage);
  router.post("/ecpay/app-return", sendAppReturnPage);

  /**
   * POST /api/payments/ecpay/callback
   * 綠界 Server-to-Server 背景 Webhook (ReturnURL)
   * 只有處理成功（PROCESSED）、已處理過或正式環境的模擬付款（IGNORED）才回 "1|OK"；
   * 處理中丟錯（例如 DB 斷線導致交易 rollback）回 500，讓綠界稍後重送（當天最多 4 次）。
   * 閘門是冪等的，重送多少次都安全。
   */
  router.post(
    "/ecpay/callback",
    asyncHandler(async (req: Request, res: Response): Promise<void> => {
      const payload = req.body as Record<string, string>;
      try {
        const result = await paymentService.handlePaymentCallback(payload);
        console.log(
          `[ECPay Callback] ${payload.MerchantTradeNo}: ${result.status} - ${result.message}`,
        );
        if (result.status === "FAILED") {
          res.status(400).send(`0|${result.message}`);
          return;
        }
        res.status(200).send("1|OK");
      } catch (err) {
        console.error(
          `Error processing ECPay callback ${payload?.MerchantTradeNo}:`,
          err,
        );
        res.status(500).send("0|Internal Error");
      }
    }),
  );

  return router;
}

export default createPaymentRouter();

/** 結果頁要呈現給使用者的狀態（由付款 + 外送單狀態推導，前端不自行判斷） */
export type PaymentOutcome =
  | "AWAITING_PAYMENT" // 尚未收到綠界付款結果
  | "PAYMENT_FAILED" // 付款失敗 / 已取消
  | "PLACING" // 已付款，正在向 Lalamove 叫車（含結果不明的等待期）
  | "DISPATCHED" // 已建立 Lalamove 訂單
  | "REFUNDING" // 叫車失敗 / 訂單逾期或取消，退款處理中
  | "REFUNDED"; // 已退款

export function derivePaymentOutcome(
  paymentStatus: string,
  deliveryStatus: string | null,
  lalamoveOrderId: string | null,
): PaymentOutcome {
  if (paymentStatus === "REFUNDED" || paymentStatus === "PARTIAL_REFUNDED")
    return "REFUNDED";
  if (paymentStatus === "PAID") {
    // 外送單已終止（含已取消的孤兒 Lalamove 單）優先於 lalamove_order_id 判斷
    if (isRefundableStatus(deliveryStatus)) return "REFUNDING";
    if (lalamoveOrderId) return "DISPATCHED";
    return "PLACING";
  }
  if (paymentStatus === "PENDING") return "AWAITING_PAYMENT";
  return "PAYMENT_FAILED";
}
