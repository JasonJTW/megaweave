//* 外送單的狀態轉移：守衛（狀態機、比較並設定、事件時間）、稽核紀錄、退款、付款連動、推播，
//* 所有來源（Lalamove webhook、對帳 worker、使用者取消、sandbox）都走這裡，副作用才不會因來源而不同
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { Server } from "socket.io";
import { enqueueDeliveryRefund } from "../../queue/queues";
import {
  type DeliveryStatus,
  isRefundableStatus,
  predecessorsOf,
} from "./status";

/** 外送單的兩種識別：本機 id，或 Lalamove 的訂單編號 */
export type DeliveryOrderRef = { id: number } | { lalamoveOrderId: string };

export type DeliveryTransitionSource =
  "lalamove_webhook" | "background_reconciliation_worker" | "user" | "sandbox";

export interface DeliveryTransitionOptions {
  source: DeliveryTransitionSource;
  /** 只從這個狀態轉移（比較並設定）：對帳 worker 讀到的狀態若期間被 webhook 改過，就放棄、下輪再對帳 */
  expectedFrom?: DeliveryStatus;
  /** Lalamove 事件時間：比已套用的事件舊就丟棄（Lalamove 不保證送達順序）。只有 webhook 帶 */
  eventTime?: Date;
  eventId?: string | null;
  /**
   * 原樣寫進 delivery_order_events.raw_payload（webhook 是 Lalamove 的 payload，其他來源自帶 `source`）；
   * 有 eventTime 時也寫進 raw_webhook_payload
   */
  payload: unknown;
  failureReason?: string | null;
  /** 退款原因（通知與退款紀錄）；省略時用 failureReason，再省略用狀態 */
  refundReason?: string;
  driver?: {
    name?: string | null;
    phone?: string | null;
    plateNumber?: string | null;
  };
  /** 給了就推播 delivery_update；webhook 自己組含司機與座標的推播，所以不給 */
  io?: Server | null;
}

export interface DeliveryTransitionResult {
  /** false：不是合法轉移、事件過期，或期間已被改過；什麼都沒寫、沒推播 */
  applied: boolean;
  deliveryOrderId: number | null;
  lalamoveOrderId: string | null;
}

function keyOf(ref: DeliveryOrderRef): { sql: string; value: string | number } {
  return "id" in ref
    ? { sql: "id = ?", value: ref.id }
    : { sql: "lalamove_order_id = ?", value: ref.lalamoveOrderId };
}

/**
 * 狀態、稽核紀錄、付款連動與退款標記（refund_due_at）在同一個交易寫入；commit 後才排退款，
 * 而且只在交易內讀到付款是 PAID 時才排：退款 job 以外送單 id 去重並保留 30 天，
 * 沒付款就排的 job 會略過、卻佔住 id，擋掉之後晚到付款（PAID_AFTER_ORDER_CLOSED）的真退款。
 * 排退款失敗（例如 Redis 暫時連不上）不丟錯：轉移已生效，對帳 worker 會依 refund_due_at 補排
 */
export async function transitionDeliveryOrder(
  db: Pool,
  ref: DeliveryOrderRef,
  to: DeliveryStatus,
  options: DeliveryTransitionOptions,
): Promise<DeliveryTransitionResult> {
  const key = keyOf(ref);
  const payload = JSON.stringify(options.payload ?? null);
  const sets = ["status = ?", "failure_reason = COALESCE(?, failure_reason)"];
  const setParams: unknown[] = [to, options.failureReason ?? null];
  if (options.driver) {
    sets.push(
      "driver_name = COALESCE(?, driver_name)",
      "driver_phone = COALESCE(?, driver_phone)",
      "driver_plate_number = COALESCE(?, driver_plate_number)",
    );
    setParams.push(
      options.driver.name ?? null,
      options.driver.phone ?? null,
      options.driver.plateNumber ?? null,
    );
  }
  const guards = [key.sql, "status IN (?)"];
  const guardParams: unknown[] = [key.value, predecessorsOf(to)];
  if (options.expectedFrom) {
    guards.push("status = ?");
    guardParams.push(options.expectedFrom);
  }
  if (options.eventTime) {
    //* status_updated_at 只存 Lalamove 事件時間，不混用本機時鐘
    sets.push("raw_webhook_payload = ?", "status_updated_at = ?");
    setParams.push(payload, options.eventTime);
    guards.push("(status_updated_at IS NULL OR status_updated_at <= ?)");
    guardParams.push(options.eventTime);
  }

  const refundable = isRefundableStatus(to);
  if (refundable) sets.push("refund_due_at = COALESCE(refund_due_at, NOW(3))");

  const conn = await db.getConnection();
  let result: DeliveryTransitionResult;
  let refundOwed = false;
  try {
    await conn.beginTransaction();
    //* status IN (?) 需要 query() 展開陣列
    const [update] = await conn.query<ResultSetHeader>(
      `UPDATE delivery_orders SET ${sets.join(", ")} WHERE ${guards.join(" AND ")}`,
      [...setParams, ...guardParams],
    );
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT id, lalamove_order_id, payment_id FROM delivery_orders WHERE ${key.sql}`,
      [key.value],
    );
    const order = rows[0];
    result = {
      applied: update.affectedRows > 0 && order != null,
      deliveryOrderId: order ? Number(order.id) : null,
      lalamoveOrderId: (order?.lalamove_order_id as string | null) ?? null,
    };
    if (result.applied) {
      await conn.query(
        `INSERT INTO delivery_order_events (delivery_order_id, event_id, event_status, raw_payload)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE received_at = CURRENT_TIMESTAMP`,
        [order.id, options.eventId ?? null, to, payload],
      );
      //* 付款窗口關了（過期或還沒付就取消）：還在 PENDING 的付款一併取消
      if (
        (to === "EXPIRED" || to === "CANCELLED") &&
        order.payment_id != null
      ) {
        await conn.query(
          "UPDATE payments SET status = 'CANCELLED' WHERE id = ? AND status = 'PENDING'",
          [order.payment_id],
        );
      }
      if (refundable && order.payment_id != null) {
        //* 鎖定讀：與付款回呼的 PENDING → PAID 序列化，讀到的是 commit 前的最新狀態
        const [payments] = await conn.query<RowDataPacket[]>(
          "SELECT status FROM payments WHERE id = ? FOR UPDATE",
          [order.payment_id],
        );
        refundOwed = payments[0]?.status === "PAID";
      }
    }
    await conn.commit();
  } catch (error) {
    await conn.rollback().catch((e) => console.error("Rollback failed:", e));
    throw error;
  } finally {
    conn.release();
  }
  if (!result.applied) return result;

  if (refundOwed) {
    //* 之後才付款的，由付款回呼排退款（PAID_AFTER_ORDER_CLOSED）
    try {
      await enqueueDeliveryRefund({
        deliveryOrderId: result.deliveryOrderId!,
        reason: options.refundReason ?? options.failureReason ?? to,
      });
    } catch (enqueueErr) {
      console.error(
        `[ALERT] Failed to enqueue refund for delivery_order #${result.deliveryOrderId}; the reconcile sweep will retry`,
        enqueueErr,
      );
    }
  }

  if (options.io) {
    //* client 以 Lalamove 訂單編號或本機 id 加入房間（socketHandlers），兩個都推
    const updatedAt = new Date().toISOString();
    const rooms = new Set(
      [result.lalamoveOrderId, String(result.deliveryOrderId)].filter(Boolean),
    );
    for (const room of rooms) {
      options.io
        .to(`delivery_${room}`)
        .emit("delivery_update", { orderId: room, status: to, updatedAt });
    }
  }
  return result;
}
