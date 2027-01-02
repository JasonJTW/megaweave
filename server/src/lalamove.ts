import { asyncHandler } from "./utils/asyncHandler";
import express, { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { Server } from "socket.io";
import dbPool from "./utils/db";
import { RowDataPacket } from "mysql2/promise";
import { requireAuth, AuthenticatedRequest } from "./middleware/auth";
import { byAccount, createRateLimiter } from "./middleware/rateLimiter";
import {
  requestLalamoveQuotation,
  cancelLalamoveOrder,
  getLalamoveDriverDetail,
  getLalamoveOrderDetail,
  sandboxUpdateDriverLocation,
  sandboxPickup,
  sandboxDeliver,
  GetQuotationParams,
  getLalamoveMarketInfo,
} from "./services/lalamove";
import { issueQuotes, StopSchema } from "./services/issuedQuotes";
import {
  canTransition,
  lalamoveFailureReason,
  transitionDeliveryOrder,
  DELIVERY_ACCESS_COLUMNS,
  DELIVERY_ACCESS_JOIN,
  canViewDeliveryOrder,
  type DeliveryAccessRow,
} from "./services/delivery";
import { isCancellationForbidden } from "./services/lalamoveErrors";
import { HttpError } from "./utils/httpError";
import {
  handleLalamoveWebhook,
  mapLalamoveStatusToDbStatus,
} from "./lalamoveWebhook";

export {
  mapLalamoveStatusToDbStatus,
  getWebhookEventTime,
} from "./lalamoveWebhook";

const router = express.Router();

//* Lalamove API 呼叫失敗：回 502 給 client 顯示通用的物流錯誤，原因由 errorMiddleware 記進 log
//* 只包 Lalamove API 呼叫本身；DB 等其他錯誤直接 next(error) 當 500
function deliveryProviderError(context: string, error: unknown) {
  if (error instanceof HttpError) return error;
  return new HttpError(
    502,
    "DELIVERY_PROVIDER_ERROR",
    `Failed to ${context}`,
    undefined,
    undefined,
    error,
  );
}

export const ALL_SUPPORTED_SERVICE_TYPES = [
  "MOTORCYCLE",
  "MOTORCYCLE_INTERCITY",
  "MOTORCYCLE_LARGELALABAG",
  "VAN",
  "SUV",
  "TRUCK175",
  "TRUCK330",
  "TRUCK349",
] as const;

const ServiceTypeSchema = z.enum(ALL_SUPPORTED_SERVICE_TYPES);

//* 每個 service type 都是一次付費的 Lalamove 呼叫：只收支援的車型，不重複，最多每種一次
const QuotationRequestSchema = z.object({
  serviceType: ServiceTypeSchema.optional(),
  serviceTypes: z
    .array(ServiceTypeSchema)
    .min(1)
    .max(ALL_SUPPORTED_SERVICE_TYPES.length)
    .refine((types) => new Set(types).size === types.length, {
      message: "serviceTypes must be unique",
    })
    .optional(),
  //* 取件在前、送達在後；結帳會照這裡的起訖點建單，所以座標一定要有
  stops: z.array(StopSchema).length(2),
  language: z.string().optional(),
  //* 不支援預約：忽略它會讓要預約的人買到立即派車
  scheduleAt: z.undefined().optional(),
});

//* 一個請求最多報 8 種車型；不限的話一個帳號就能用完平台的 Lalamove 額度，擋住別人結帳
const quotationLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  limit: 10,
  prefix: "rl:lalamove-quotation:",
  errorMessage: "Too many quotation requests, please try again in a minute.",
  keyGenerator: byAccount,
});

/**
 * GET /api/lalamove/service-types
 * Returns official available vehicle types and special requests in Taiwan (Source of Truth)
 */
router.get(
  "/service-types",
  asyncHandler(
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        //* 不開放 ?refresh：匿名呼叫者不能繞過 30 分鐘快取打到 Lalamove
        const market = await getLalamoveMarketInfo();
        const requestedCity = req.query.city as string | undefined;

        let cities = market?.cities || [];
        if (requestedCity) {
          cities = cities.filter(
            (c: { id: string; name: string }) =>
              c.id.toLowerCase().includes(requestedCity.toLowerCase()) ||
              c.name.includes(requestedCity),
          );
        }

        res.json({
          success: true,
          market: "TW",
          cities,
          allSupportedTypes: ALL_SUPPORTED_SERVICE_TYPES,
        });
      } catch (err: unknown) {
        return next(deliveryProviderError("retrieve market info", err));
      }
    },
  ),
);

/**
 * POST /api/lalamove/quotation
 * Request delivery quotation for one or multiple service types
 * 每次都打付費的 Lalamove API，只給登入的人用（client 未登入時也不展開報價）
 */
router.post(
  "/quotation",
  requireAuth,
  quotationLimiter,
  asyncHandler(
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const parsed = QuotationRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          new HttpError(400, "INVALID_REQUEST", "Invalid quotation request"),
        );
      }
      const { serviceType, serviceTypes, stops, language } = parsed.data;

      // Determine target service types
      const typesToFetch: string[] = serviceTypes ?? [
        serviceType ?? "MOTORCYCLE",
      ];

      //* 一種車型報不了價，不影響其他車型
      const answers = await Promise.allSettled(
        typesToFetch.map(async (st: string) => {
          const params: GetQuotationParams = {
            serviceType: st,
            stops,
            language: language || "zh_TW",
          };
          const result = await requestLalamoveQuotation(params);
          return {
            ...result,
            serviceName: st,
          };
        }),
      );
      const quoted = answers.flatMap((answer, i) => {
        if (answer.status === "fulfilled") return [answer.value];
        console.warn(
          `[Lalamove Quote] No ${typesToFetch[i]} quotation:`,
          answer.reason,
        );
        return [];
      });
      //* 結帳只認這裡記下的報價，記不下來的（例如金額不是整數）也不給使用者看
      const quotations = await issueQuotes(
        (req as AuthenticatedRequest).user!.userId,
        quoted,
      );
      if (quotations.length === 0) {
        throw deliveryProviderError(
          "get quotation",
          answers.find((answer) => answer.status === "rejected")?.reason ??
            new Error("No quotation can be booked"),
        );
      }

      res.json({
        success: true,
        quotations,
        primary: quotations[0],
      });
    },
  ),
);

/**
 * GET /api/lalamove/orders/:orderId
 * 取得訂單最新狀態、詳細資訊與司機即時座標 (限定買方、賣方或管理員可查)
 */
router.get(
  "/orders/:orderId",
  requireAuth,
  asyncHandler(
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const userId = authReq.user?.userId;
      const userRole = authReq.user?.role;

      if (!userId) {
        return next(new HttpError(401, "UNAUTHENTICATED", "Unauthorized"));
      }

      const { orderId } = req.params;
      if (!orderId) {
        return next(
          new HttpError(400, "INVALID_REQUEST", "orderId is required"),
        );
      }

      // ─── 檢查本地 DB 關聯與權限（限買方 d.user_id、賣方 p.user_id 或管理員）───
      const [dbRows] = await dbPool.query<RowDataPacket[]>(
        `SELECT d.id, d.status, d.driver_name, d.driver_phone, d.driver_plate_number,
                d.lalamove_order_id, d.share_link, d.service_type, d.fee_total,
                d.updated_at,
                d.pickup_address_snapshot, d.dropoff_address_snapshot,
                d.sender_name, d.sender_phone, d.recipient_name, d.recipient_phone,
                ${DELIVERY_ACCESS_COLUMNS},
                pu.lat AS pickup_lat, pu.lng AS pickup_lng,
                dr.lat AS dropoff_lat, dr.lng AS dropoff_lng
         FROM delivery_orders d
         LEFT JOIN locations pu ON d.pickup_location_id = pu.id
         LEFT JOIN locations dr ON d.dropoff_location_id = dr.id
         LEFT JOIN posts p ON d.post_id = p.id
         ${DELIVERY_ACCESS_JOIN}
         WHERE d.lalamove_order_id = ? OR d.id = ?
         LIMIT 1`,
        [orderId, orderId],
      );

      if (!dbRows || dbRows.length === 0) {
        return next(
          new HttpError(
            404,
            "DELIVERY_ORDER_NOT_FOUND",
            "Delivery order not found",
          ),
        );
      }

      const row = dbRows[0];
      //* 下單的人、Weave 的兩造（ADR 0001）或 Platform Admin（DeliveryOrder module）
      if (
        !canViewDeliveryOrder(row as DeliveryAccessRow, {
          userId,
          role: userRole,
        })
      ) {
        return next(
          new HttpError(
            403,
            "FORBIDDEN",
            "Forbidden: You do not have permission to view this order",
          ),
        );
      }

      // 從 DB 組裝回前端需要的 OrderDetail 格式
      const orderFromDb = {
        orderId,
        status: row.status,
        serviceType: row.service_type,
        shareLink: row.share_link,
        priceBreakdown: {
          total: String(row.fee_total ?? 0),
          currency: "TWD",
        },
        driver: row.driver_name
          ? {
              id: "",
              name: row.driver_name,
              phone: row.driver_phone ?? "",
              plateNumber: row.driver_plate_number ?? "",
            }
          : null,
        stops: [
          {
            //* 下單當下的地址：locations 列是共用的，文字可能是別人的
            address: row.pickup_address_snapshot,
            coordinates: {
              lat: String(row.pickup_lat ?? ""),
              lng: String(row.pickup_lng ?? ""),
            },
            name: row.sender_name,
            phone: row.sender_phone,
          },
          {
            address: row.dropoff_address_snapshot,
            coordinates: {
              lat: String(row.dropoff_lat ?? ""),
              lng: String(row.dropoff_lng ?? ""),
            },
            name: row.recipient_name,
            phone: row.recipient_phone,
          },
        ],
        updatedAt: row.updated_at,
        _source: "db",
      };

      res.json({ success: true, order: orderFromDb });
    },
  ),
);

/**
 * 共用取消訂單業務邏輯 (僅訂單建立者 d.user_id 或管理員可執行)
 */
const handleCancelOrder = asyncHandler(
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const userId = authReq.user?.userId;
    const userRole = authReq.user?.role;
    if (!userId) {
      return next(new HttpError(401, "UNAUTHENTICATED", "Unauthorized"));
    }

    const { orderId } = req.params;
    if (!orderId) {
      return next(new HttpError(400, "INVALID_REQUEST", "orderId is required"));
    }

    // 檢查訂單歸屬與目前狀態
    const [orderRows] = await dbPool.query<RowDataPacket[]>(
      "SELECT id, status, user_id, lalamove_order_id FROM delivery_orders WHERE lalamove_order_id = ? OR id = ? LIMIT 1",
      [orderId, orderId],
    );

    if (!orderRows || orderRows.length === 0) {
      return next(
        new HttpError(
          404,
          "DELIVERY_ORDER_NOT_FOUND",
          "Delivery order not found",
        ),
      );
    }

    const orderRecord = orderRows[0];
    if (orderRecord.user_id !== userId && userRole !== "admin") {
      return next(
        new HttpError(
          403,
          "FORBIDDEN",
          "Forbidden: You cannot cancel this order",
        ),
      );
    }

    // 已送達、司機已取件或已終止狀態不可取消（依狀態機判斷）
    if (!canTransition(orderRecord.status, "CANCELLED")) {
      return next(
        new HttpError(
          400,
          "ORDER_NOT_CANCELLABLE",
          `Cannot cancel order with current status: ${orderRecord.status}`,
        ),
      );
    }

    const io: Server | null = res.locals.io || req.app.get("io") || null;
    const lalamoveOrderId = orderRecord.lalamove_order_id as string | null;

    //* 還沒向 Lalamove 下單（例如還在等付款）：本機取消即可，沒有款要退
    if (!lalamoveOrderId) {
      const transition = await transitionDeliveryOrder(
        dbPool,
        { id: Number(orderRecord.id) },
        "CANCELLED",
        {
          source: "user",
          payload: { source: "user", userId },
          io,
        },
      );
      if (!transition.applied) {
        return next(
          new HttpError(
            400,
            "ORDER_NOT_CANCELLABLE",
            "Order can no longer be cancelled",
          ),
        );
      }
      res.json({ success: true, result: { success: true, orderId } });
      return;
    }

    //* 能不能取消由 Lalamove 決定（配司機中，或司機接單不到 5 分鐘）。被拒就向 Lalamove 重拿狀態，
    //* 讓畫面顯示實際進度；不會因本機狀態落後而取消已上路的單
    let cancelResult: Awaited<ReturnType<typeof cancelLalamoveOrder>>;
    try {
      cancelResult = await cancelLalamoveOrder(lalamoveOrderId);
    } catch (error) {
      if (!isCancellationForbidden(error)) {
        throw deliveryProviderError(`cancel order ${lalamoveOrderId}`, error);
      }
      await syncFromLalamove(lalamoveOrderId, io).catch((e) =>
        console.warn(
          `[Lalamove] Status sync after refused cancel failed for ${lalamoveOrderId}:`,
          e,
        ),
      );
      return next(
        new HttpError(
          400,
          "ORDER_NOT_CANCELLABLE",
          "Lalamove no longer allows cancelling this order",
        ),
      );
    }

    //* Lalamove 已接受取消：轉成 CANCELLED，已付款就全額退款（DeliveryOrder module）
    await transitionDeliveryOrder(dbPool, { lalamoveOrderId }, "CANCELLED", {
      source: "user",
      payload: { source: "user", userId, lalamove: cancelResult },
      refundReason: "USER_CANCELLED",
      io,
    });

    res.json({
      success: true,
      result: cancelResult,
    });
  },
);

/** 向 Lalamove 重拿一張單的狀態並套用（取消被拒時，本機狀態可能落後） */
async function syncFromLalamove(
  lalamoveOrderId: string,
  io: Server | null,
): Promise<void> {
  const detail = await getLalamoveOrderDetail(lalamoveOrderId);
  const remote = mapLalamoveStatusToDbStatus(detail?.status);
  if (!remote) return;
  await transitionDeliveryOrder(dbPool, { lalamoveOrderId }, remote, {
    source: "user",
    payload: { source: "cancel_refused_sync", remoteOrder: detail },
    failureReason: lalamoveFailureReason(remote, detail?.status),
    io,
  });
}

/**
 * DELETE /api/lalamove/orders/:orderId
 * 取消 Lalamove 訂單 (需授權)
 */
router.delete("/orders/:orderId", requireAuth, handleCancelOrder);

/**
 * POST /api/lalamove/orders/:orderId/cancel
 * 取消訂單 (POST 備援端點，需授權)
 */
router.post("/orders/:orderId/cancel", requireAuth, handleCancelOrder);

/**
 * GET /api/lalamove/orders/:orderId/driver
 * 取得指定訂單司機位置資訊 (限定買方、賣方或管理員可查)
 */
router.get(
  "/orders/:orderId/driver",
  requireAuth,
  asyncHandler(
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const userId = authReq.user?.userId;
      const userRole = authReq.user?.role;
      if (!userId) {
        return next(new HttpError(401, "UNAUTHENTICATED", "Unauthorized"));
      }

      const { orderId } = req.params;
      const driverId = req.query.driverId as string;

      if (!orderId || !driverId) {
        return next(
          new HttpError(
            400,
            "INVALID_REQUEST",
            "orderId and driverId query param are required",
          ),
        );
      }

      // 與 GET /orders/:orderId 相同的權限（DeliveryOrder module）
      const [orderRows] = await dbPool.query<RowDataPacket[]>(
        `SELECT d.id, d.lalamove_order_id, ${DELIVERY_ACCESS_COLUMNS}
         FROM delivery_orders d
         LEFT JOIN posts p ON d.post_id = p.id
         ${DELIVERY_ACCESS_JOIN}
         WHERE d.lalamove_order_id = ? OR d.id = ?
         LIMIT 1`,
        [orderId, orderId],
      );

      if (!orderRows || orderRows.length === 0) {
        return next(
          new HttpError(
            404,
            "DELIVERY_ORDER_NOT_FOUND",
            "Delivery order not found",
          ),
        );
      }

      const orderRecord = orderRows[0];
      if (
        !canViewDeliveryOrder(orderRecord as DeliveryAccessRow, {
          userId,
          role: userRole,
        })
      ) {
        return next(
          new HttpError(
            403,
            "FORBIDDEN",
            "Forbidden: You do not have permission to view this order",
          ),
        );
      }

      const realLalamoveOrderId = orderRecord.lalamove_order_id || orderId;
      const driver = await getLalamoveDriverDetail(
        realLalamoveOrderId,
        driverId,
      ).catch((e) => {
        throw deliveryProviderError("get driver details", e);
      });
      res.json({
        success: true,
        driver,
      });
    },
  ),
);

/**
 * POST /api/lalamove/webhook
 * Lalamove Webhook 接收端點（驗簽、payload 形狀驗證與處理在 lalamoveWebhook.ts）
 */
//* handler 自己接住所有錯誤並回 Lalamove 協定回應，不經 errorMiddleware
router.post("/webhook", asyncHandler(handleLalamoveWebhook));

/**
 * Sandbox 测試面板（僅從 NODE_ENV=development 時開放）
 */
const isSandboxMode =
  (process.env.LALAMOVE_ENV || "sandbox").toLowerCase() === "sandbox" &&
  process.env.NODE_ENV !== "production";

/**
 * PUT /api/lalamove/sandbox/driver-location
 * [Sandbox only] 更新司機 GPS 座標
 */
router.put(
  "/sandbox/driver-location",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    if (!isSandboxMode) {
      res.status(403).json({
        error: "Sandbox endpoints are only available in development mode",
      });
      return;
    }
    try {
      const { orderId, lat, lng } = req.body as {
        orderId: string;
        lat: string;
        lng: string;
      };
      if (!orderId || !lat || !lng) {
        res.status(400).json({ error: "orderId, lat and lng are required" });
        return;
      }
      const result = await sandboxUpdateDriverLocation(orderId, lat, lng);

      const io: Server | undefined = res.locals.io || req.app.get("io");
      if (io) {
        io.to(`delivery_${orderId}`).emit("delivery_update", {
          orderId,
          driver: { coordinates: { lat, lng } },
          updatedAt: new Date().toISOString(),
        });
      }

      res.json({ success: true, result });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Sandbox error";
      console.error("[Sandbox] driver-location error:", error);
      res
        .status(500)
        .json({ error: "Sandbox driver location update failed", message });
    }
  }),
);

/**
 * PUT /api/lalamove/sandbox/match-driver
 * [Sandbox only] 模擬司機已接單（ON_GOING 前往取件中）
 */
router.put(
  "/sandbox/match-driver",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    if (!isSandboxMode) {
      res.status(403).json({
        error: "Sandbox endpoints are only available in development mode",
      });
      return;
    }
    try {
      const { orderId } = req.body as { orderId: string };
      if (!orderId) {
        res.status(400).json({ error: "orderId is required" });
        return;
      }

      //* 與真實事件同一條轉移（守衛、稽核、推播）
      await transitionDeliveryOrder(
        dbPool,
        { lalamoveOrderId: orderId },
        "ON_GOING",
        {
          source: "sandbox",
          payload: { source: "sandbox", status: "ON_GOING" },
          io: res.locals.io || req.app.get("io") || null,
        },
      );

      res.json({ success: true, message: "Driver matched (ON_GOING)" });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Sandbox error";
      console.error("[Sandbox] match-driver error:", error);
      res.status(500).json({ error: "Sandbox match driver failed", message });
    }
  }),
);

/**
 * PUT /api/lalamove/sandbox/pickup
 * [Sandbox only] 模擬司機已取件
 */
router.put(
  "/sandbox/pickup",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    if (!isSandboxMode) {
      res.status(403).json({
        error: "Sandbox endpoints are only available in development mode",
      });
      return;
    }
    try {
      const { orderId } = req.body as { orderId: string };
      if (!orderId) {
        res.status(400).json({ error: "orderId is required" });
        return;
      }
      const result = await sandboxPickup(orderId);

      //* 與真實事件同一條轉移（守衛、稽核、推播）
      await transitionDeliveryOrder(
        dbPool,
        { lalamoveOrderId: orderId },
        "PICKED_UP",
        {
          source: "sandbox",
          payload: { source: "sandbox", status: "PICKED_UP" },
          io: res.locals.io || req.app.get("io") || null,
        },
      );

      res.json({ success: true, result });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Sandbox error";
      console.error("[Sandbox] pickup error:", error);
      res.status(500).json({ error: "Sandbox pickup failed", message });
    }
  }),
);

/**
 * PUT /api/lalamove/sandbox/deliver
 * [Sandbox only] 模擬送達完成
 */
router.put(
  "/sandbox/deliver",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    if (!isSandboxMode) {
      res.status(403).json({
        error: "Sandbox endpoints are only available in development mode",
      });
      return;
    }
    try {
      const { orderId } = req.body as { orderId: string };
      if (!orderId) {
        res.status(400).json({ error: "orderId is required" });
        return;
      }
      const result = await sandboxDeliver(orderId);

      //* 與真實事件同一條轉移（守衛、稽核、推播）
      await transitionDeliveryOrder(
        dbPool,
        { lalamoveOrderId: orderId },
        "COMPLETED",
        {
          source: "sandbox",
          payload: { source: "sandbox", status: "COMPLETED" },
          io: res.locals.io || req.app.get("io") || null,
        },
      );

      res.json({ success: true, result });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Sandbox error";
      console.error("[Sandbox] deliver error:", error);
      res.status(500).json({ error: "Sandbox deliver failed", message });
    }
  }),
);

export default router;
