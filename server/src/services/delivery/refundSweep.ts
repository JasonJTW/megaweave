//* 退款保底：對帳 worker 定期找出「該退、還沒退、而且現在可以再試」的外送單。
//* 重試的次數與時間以 payment_refunds 為準，不看佇列：Redis 的 job 會過期或遺失，帳不會
import type { RowDataPacket } from "mysql2/promise";
import type { Queryable } from "../orgService";
import { REFUNDABLE_STATUSES, SWEPT_REFUND_STATUSES } from "./status";

/**
 * 金流商第 n 次拒絕後，隔多久再試（分鐘）；全部用完就停止，改由人工處理。
 * 合計約 52 小時：跨過每日關帳（關帳前後可用的退款方式不同），也留時間補足綠界帳戶餘額
 */
export const REFUND_RETRY_GAPS_MINUTES = [
  10,
  30,
  60,
  2 * 60,
  4 * 60,
  8 * 60,
  12 * 60,
  24 * 60,
] as const;

/** 第 `rejections` 次被拒後是否已沒有下一次重試 */
export function isRefundRetryExhausted(rejections: number): boolean {
  return rejections > REFUND_RETRY_GAPS_MINUTES.length;
}

/**
 * 現在該執行退款的外送單 id：已付款、處於可退款狀態、超過 `graceMinutes` 沒有變動，而且是失敗類狀態
 * （FAILED、EXPIRED）或由 transitionDeliveryOrder 標記過 refund_due_at。
 * 沒有標記的 CANCELLED 是 CANCELLED 開始退款前的舊單，不回溯退款。
 *
 * 有 PENDING 退款（結果不明）的一律不列；被拒過的等到下一個重試時間才列，次數用完就不再列。
 * 退款已由人工改記為 SUCCESS 的直接列出，由 refund() 補上付款狀態（不呼叫金流商）
 */
export async function listOrdersOwedRefund(
  db: Pick<Queryable, "query">,
  graceMinutes: number,
): Promise<number[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT d.id,
            COALESCE(SUM(r.status = 'FAILED'), 0) AS rejections,
            TIMESTAMPDIFF(MINUTE, MAX(IF(r.status = 'FAILED', r.updated_at, NULL)), NOW()) AS minutes_since_rejection,
            COALESCE(SUM(IF(r.status = 'SUCCESS', r.refund_amount, 0)), 0) >= p.amount AS covered
     FROM delivery_orders d
     JOIN payments p ON p.id = d.payment_id
     LEFT JOIN payment_refunds r ON r.payment_id = p.id
     WHERE p.status = 'PAID'
       AND d.status IN (?)
       AND (d.status IN (?) OR d.refund_due_at IS NOT NULL)
       AND d.updated_at < NOW() - INTERVAL ? MINUTE
     GROUP BY d.id, p.amount
     HAVING COALESCE(SUM(r.status = 'PENDING'), 0) = 0`,
    [REFUNDABLE_STATUSES, SWEPT_REFUND_STATUSES, graceMinutes],
  );
  return rows
    .filter((row) => {
      const rejections = Number(row.rejections);
      if (rejections === 0 || Number(row.covered) === 1) return true;
      if (isRefundRetryExhausted(rejections)) return false;
      return (
        Number(row.minutes_since_rejection) >=
        REFUND_RETRY_GAPS_MINUTES[rejections - 1]
      );
    })
    .map((row) => Number(row.id));
}
