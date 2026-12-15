import { Request, Response } from "express";
import { z } from "zod";
import { Server } from "socket.io";
import { RowDataPacket } from "mysql2/promise";
import dbPool from "./utils/db";
import {
  cancelLalamoveOrder,
  getLalamoveOrderDetail,
  verifyLalamoveWebhookSignature,
} from "./services/lalamove";
import {
  DeliveryStatus,
  lalamoveFailureReason,
  transitionDeliveryOrder,
} from "./services/delivery";
import { adoptLalamoveOrder } from "./services/deliveryRecovery";
import { reportFailure } from "./utils/failureReporter";

/**
 * 將 Lalamove 官方狀態字串對應至資料庫 delivery_orders.status ENUM
 */
export function mapLalamoveStatusToDbStatus(
  status?: string | null,
): DeliveryStatus | null {
  if (!status) return null;
  const upper = String(status).replace(/[\s-]/g, "_").toUpperCase();
  switch (upper) {
    case "ASSIGNING_DRIVER":
    case "MATCHING":
    case "SEARCHING":
      return "ASSIGNING_DRIVER";
    case "ON_GOING":
    case "ONGOING":
    case "DRIVER_ASSIGNED":
    case "ACCEPTED":
    case "ASSIGNED":
    case "MATCHED":
      return "ON_GOING";
    case "PICKED_UP":
    case "PICKEDUP":
    case "IN_DELIVERY":
      return "PICKED_UP";
    case "COMPLETED":
    case "FINISHED":
    case "FULFILLED":
    case "DELIVERED":
      return "COMPLETED";
    case "CANCELED":
    case "CANCELLED":
      return "CANCELLED";
    case "EXPIRED":
    case "TIMEOUT":
      return "EXPIRED";
    case "REJECTED":
    case "FAILED":
      return "FAILED";
    default:
      console.warn(
        `[Lalamove] Unknown status string '${status}' (normalized: '${upper}')`,
      );
      return null;
  }
}

/**
 * Webhook 事件發生時間：優先 data.updatedAt，其次頂層 timestamp（秒或毫秒），都沒有才用收到的時間
 */
export function getWebhookEventTime(
  payload: { timestamp?: unknown; data?: { updatedAt?: unknown } },
  now: Date = new Date(),
): Date {
  const toDate = (value: unknown): Date | null => {
    if (value === undefined || value === null || value === "") return null;
    const numeric = Number(value);
    const date = Number.isFinite(numeric)
      ? new Date(numeric < 1e12 ? numeric * 1000 : numeric)
      : new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date;
  };
  return toDate(payload.data?.updatedAt) ?? toDate(payload.timestamp) ?? now;
}

//* 這些事件少了 data.order.orderId 就無從處理；其他 eventType 沒有 data.order 是合法的「不處理的事件」
const EVENTS_REQUIRING_ORDER_ID = new Set([
  "ORDER_STATUS_CHANGED",
  "ORDER_CREATED",
  "DRIVER_ASSIGNED",
  "DRIVER_LOCATION_UPDATED",
]);

const CoordinateSchema = z.union([z.string(), z.number()]);
//* 座標只用於推播；形狀不對就當沒帶，不讓它擋下同一包事件的狀態轉移
const LocationSchema = z
  .looseObject({ lat: CoordinateSchema, lng: CoordinateSchema })
  .nullish()
  .catch(undefined);

//* 只列用到的欄位；未知欄位保留，但寫進 DB 的仍是原始 payload（不經 schema 改寫）
//* 選填欄位用 nullish：Lalamove 不保證省略空欄位，送 null 不能讓整包事件被丟掉
const LalamoveWebhookSchema = z
  .looseObject({
    eventType: z.string().min(1),
    eventId: z.string().nullish(),
    timestamp: z.union([z.string(), z.number()]).nullish(),
    data: z.looseObject({
      updatedAt: z.unknown().optional(),
      order: z
        .looseObject({
          orderId: z.string().min(1),
          status: z.string().nullish(),
          quotationId: z.string().nullish(),
          shareLink: z.string().nullish(),
        })
        .nullish(),
      driver: z
        .looseObject({
          name: z.string().nullish(),
          phone: z.string().nullish(),
          plateNumber: z.string().nullish(),
          coordinates: z.unknown().optional(),
        })
        .nullish(),
      location: LocationSchema,
    }),
  })
  .superRefine((payload, ctx) => {
    if (
      EVENTS_REQUIRING_ORDER_ID.has(payload.eventType) &&
      !payload.data.order
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["data", "order", "orderId"],
        message: `${payload.eventType} requires data.order.orderId`,
      });
    }
  });

/** 驗簽前只能讀 payload 的頂層字串欄位；不對 unknown 直接取值 */
function topLevelField(payload: unknown, key: string): unknown {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload))
    return undefined;
  return (payload as Record<string, unknown>)[key];
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * POST /api/lalamove/webhook
 * Lalamove Webhook 接收端點 (訂單狀態變化、司機接單、司機位置改變)
 *
 * 驗簽通過但形狀不符 LalamoveWebhookSchema：回 200（不讓 Lalamove 重送同一包壞資料）、告警，完全不處理
 */
export async function handleLalamoveWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    // server.ts 對此路由使用 express.raw()，req.body 為原始 Buffer，供驗簽使用
    if (!Buffer.isBuffer(req.body)) {
      res.status(400).json({ error: "Invalid webhook body" });
      return;
    }
    const rawBody = req.body.toString("utf8");

    let payload: unknown;
    try {
      payload = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      res.status(400).json({ error: "Invalid JSON payload" });
      return;
    }

    const authHeader = stringOrUndefined(req.headers["authorization"]);
    let rawSignature =
      stringOrUndefined(topLevelField(payload, "signature")) ||
      stringOrUndefined(req.headers["x-llm-signature"]) ||
      stringOrUndefined(req.headers["x-signature"]) ||
      stringOrUndefined(req.headers["x-lalamove-signature"]);
    const payloadTimestamp = topLevelField(payload, "timestamp");
    let rawTimestamp =
      (payloadTimestamp ? String(payloadTimestamp) : undefined) ||
      stringOrUndefined(req.headers["x-llm-timestamp"]);

    // Lalamove V3 官方標準 Webhook 使用 Authorization: hmac <key>:<timestamp>:<signature>
    if (authHeader && authHeader.toLowerCase().startsWith("hmac ")) {
      const tokenStr = authHeader.slice(5).trim();
      const parts = tokenStr.split(":");
      if (parts.length === 3) {
        rawTimestamp = parts[1];
        rawSignature = parts[2];
      } else if (parts.length === 2) {
        rawTimestamp = parts[0];
        rawSignature = parts[1];
      }
    }

    // Verify signature（先驗簽，再信任 payload 內容）
    const isValid = verifyLalamoveWebhookSignature(
      rawBody,
      rawSignature,
      rawTimestamp,
    );

    if (!isValid) {
      console.warn("[Lalamove Webhook] Signature verification failed");
      res.status(401).json({ error: "Invalid webhook signature" });
      return;
    }

    console.log(
      "[Lalamove Webhook] Received webhook event:",
      JSON.stringify(payload, null, 2),
    );

    const parsed = LalamoveWebhookSchema.safeParse(payload);
    if (!parsed.success) {
      //* context 只放事件識別與 issue 路徑／訊息，不放整包 payload（含司機電話）
      const rawEventType = topLevelField(payload, "eventType");
      const eventType =
        typeof rawEventType === "string" ? rawEventType : undefined;
      const eventId = stringOrUndefined(topLevelField(payload, "eventId"));
      const issues = parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      }));
      console.warn("[Lalamove Webhook] Unexpected payload", {
        eventType,
        eventId,
        issues,
      });
      reportFailure(
        "LALAMOVE_WEBHOOK_INVALID_PAYLOAD",
        new Error("Lalamove webhook payload does not match the expected shape"),
        { eventType, eventId, issues },
      );
      res.status(200).json({ received: true });
      return;
    }

    const event = parsed.data;
    const eventType = event.eventType;
    const order = event.data.order;
    const orderId = order?.orderId;

    if (orderId) {
      // 專門處理高頻司機 GPS 位置推播：不寫 DB，直接透過 Socket.IO pass-through 給前端
      if (eventType === "DRIVER_LOCATION_UPDATED") {
        const location = event.data.location || event.data.driver?.coordinates;
        const io =
          (res.locals.io as Server | undefined) ||
          (req.app.get("io") as Server | undefined);
        if (io && location) {
          io.to(`delivery_${orderId}`).emit("delivery_update", {
            orderId,
            eventType,
            coordinates: location,
            updatedAt: new Date().toISOString(),
          });
          console.log(
            `[Lalamove Webhook] Pass-through location update ${JSON.stringify(location)} to delivery_${orderId}`,
          );
        }
        res.status(200).json({ received: true });
        return;
      }

      const rawStatus = order?.status;
      const dbStatus = mapLalamoveStatusToDbStatus(rawStatus);
      const driver = event.data.driver;
      const location = event.data.location;

      console.log(
        `[Lalamove Webhook] eventType=${eventType} orderId=${orderId} rawStatus=${rawStatus} dbStatus=${dbStatus}`,
      );
      if (driver) {
        console.log(`[Lalamove Webhook] driver:`, JSON.stringify(driver));
      }
      if (location) {
        console.log(`[Lalamove Webhook] location:`, JSON.stringify(location));
      }

      let statusApplied = false;
      try {
        const findByOrderId = () =>
          dbPool.query<RowDataPacket[]>(
            "SELECT id FROM delivery_orders WHERE lalamove_order_id = ?",
            [orderId],
          );
        let [orderRows] = await findByOrderId();

        // 不認得的 orderId：派單 saga 中斷（T2 回應遺失 / T3 寫入失敗 / 當機）時 orderId 沒寫入
        // → 以 quotationId 認領（ORDER_CREATED 直接帶；其他事件向 Lalamove 查詢）
        if (!orderRows || orderRows.length === 0) {
          const quotationId: string | undefined =
            order?.quotationId ||
            (await getLalamoveOrderDetail(orderId))?.quotationId;
          if (quotationId) {
            const adoption = await adoptLalamoveOrder(
              dbPool,
              cancelLalamoveOrder,
              {
                lalamoveOrderId: orderId,
                quotationId,
                shareLink: order?.shareLink,
              },
            );
            console.log(
              `[Lalamove Webhook] Unknown order ${orderId} (quotation ${quotationId}): ${adoption.result}`,
            );
            [orderRows] = await findByOrderId();
          }
        }

        const deliveryOrderId =
          orderRows && orderRows.length > 0
            ? (orderRows[0].id as number)
            : null;

        // 1. 如果有司機資訊（例如 DRIVER_ASSIGNED 事件），更新司機欄位並記錄事件
        if (driver) {
          const driverName = driver.name || null;
          const driverPhone = driver.phone || null;
          const driverPlate = driver.plateNumber || null;

          await dbPool.query(
            `UPDATE delivery_orders
             SET driver_name = COALESCE(?, driver_name),
                 driver_phone = COALESCE(?, driver_phone),
                 driver_plate_number = COALESCE(?, driver_plate_number),
                 raw_webhook_payload = ?
             WHERE lalamove_order_id = ?`,
            [
              driverName,
              driverPhone,
              driverPlate,
              JSON.stringify(payload),
              orderId,
            ],
          );

          // 若為單純 DRIVER_ASSIGNED（無 status 變更），也記錄至 audit events
          if (deliveryOrderId && !dbStatus) {
            const eventId = event.eventId || null;
            await dbPool.query(
              `INSERT INTO delivery_order_events (delivery_order_id, event_id, event_status, raw_payload)
               VALUES (?, ?, 'DRIVER_ASSIGNED', ?)
               ON DUPLICATE KEY UPDATE received_at = CURRENT_TIMESTAMP`,
              [deliveryOrderId, eventId, JSON.stringify(payload)],
            );
          }
        }

        // 2. 如果有訂單狀態變更（例如 ORDER_STATUS_CHANGED 事件），更新狀態
        //    守衛一：狀態機，只有合法前置狀態可轉移
        //    守衛二：事件時間，Lalamove 不保證送達順序（官方要求依 timestamp 排序），
        //           比已套用事件更舊的事件丟棄 —— 否則允許「退回 ASSIGNING_DRIVER」後，
        //           晚到的舊 ASSIGNING_DRIVER 會把 ON_GOING 蓋回去
        if (dbStatus) {
          //* 守衛（狀態機、事件時間）、稽核、退款由 DeliveryOrder module 負責；推播在下面合併司機與座標
          const transition = await transitionDeliveryOrder(
            dbPool,
            { lalamoveOrderId: orderId },
            dbStatus,
            {
              source: "lalamove_webhook",
              eventTime: getWebhookEventTime(event),
              eventId: event.eventId || null,
              payload,
              failureReason: lalamoveFailureReason(dbStatus, rawStatus),
            },
          );
          statusApplied = transition.applied;
          if (!statusApplied) {
            console.warn(
              `[Lalamove Webhook] Ignored ${dbStatus} for order ${orderId}: invalid transition or stale event`,
            );
          }
        }
      } catch (dbErr) {
        console.error("[Lalamove Webhook] DB update error:", dbErr);
      }

      // 3. 透過 Socket.IO 即時廣播給前端（狀態更新、司機指派、座標變更）
      const io =
        (res.locals.io as Server | undefined) ||
        (req.app.get("io") as Server | undefined);
      if (io) {
        const socketPayload: Record<string, unknown> = {
          orderId,
          eventType,
          updatedAt: new Date().toISOString(),
        };

        if (dbStatus && statusApplied) {
          socketPayload.status = dbStatus;
        }
        if (driver) {
          socketPayload.driver = {
            name: driver.name,
            phone: driver.phone,
            plateNumber: driver.plateNumber,
            coordinates: location,
          };
        }
        if (location) {
          socketPayload.coordinates = location;
        }

        io.to(`delivery_${orderId}`).emit("delivery_update", socketPayload);
        console.log(
          `[Lalamove Webhook] Broadcasted event ${eventType} to delivery_${orderId}`,
        );
      }
    }

    res.status(200).json({ received: true });
  } catch (error: unknown) {
    console.error("[Lalamove Webhook] Error processing webhook:", error);
    res.status(500).json({ error: "Webhook processing error" });
  }
}
