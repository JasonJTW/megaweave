// server/src/queue/jobs/deliveryRefund.ts
// Job 型別定義 + Processor：外送單被 Lalamove 終止（REJECTED / EXPIRED）後，對已付款訂單自動全額退款並通知使用者

import { Job, UnrecoverableError } from "bullmq";
import { RowDataPacket } from "mysql2";
import dbPool from "../../utils/db";
import { notifyDeliveryUser } from "../../services/deliveryNotifier";
import { isRefundRetryExhausted } from "../../services/delivery/refundSweep";
import { isRefundableStatus } from "../../services/delivery/status";
import {
  RefundUnresolvedError,
  type PaymentService,
  type RefundOutcome,
} from "../../services/payment/paymentService";
import { createPaymentService } from "../../services/payment/defaultPaymentService";

export interface DeliveryRefundJobData {
  deliveryOrderId: number;
  /** 例如 LALAMOVE_REJECTED / LALAMOVE_EXPIRED / LALAMOVE_DISPATCH_FAILED / ORDER_PLACING_TIMEOUT / PAID_AFTER_ORDER_CLOSED */
  reason: string;
}

/** 這次 job 到此為止，而且已依情況記錄或告警過；worker 不必再報一次失敗 */
export class RefundRunEndedError extends UnrecoverableError {}

interface RefundTargetRow extends RowDataPacket {
  user_id: number;
  status: string;
  payment_id: number;
  payment_status: string;
}

let paymentService: PaymentService | null = null;
function getPaymentService(): PaymentService {
  paymentService ??= createPaymentService();
  return paymentService;
}

export async function processDeliveryRefund(
  job: Job<DeliveryRefundJobData>,
  service: PaymentService = getPaymentService(),
): Promise<{ refunded: boolean }> {
  const { deliveryOrderId, reason } = job.data;

  const [rows] = await dbPool.query<RefundTargetRow[]>(
    `SELECT d.user_id, d.status, d.payment_id, p.status AS payment_status
     FROM delivery_orders d
     JOIN payments p ON p.id = d.payment_id
     WHERE d.id = ?`,
    [deliveryOrderId],
  );
  const target = rows[0];

  // 冪等：只有「Lalamove 終止 + 仍為全額已付款」才退款；重試或重複排入時會因狀態已變更而跳過
  if (
    !target ||
    !isRefundableStatus(target.status) ||
    target.payment_status !== "PAID"
  ) {
    await job.log(
      `Skip delivery_order #${deliveryOrderId}: status=${target?.status} payment=${target?.payment_status}`,
    );
    return { refunded: false };
  }

  let outcome: RefundOutcome;
  try {
    outcome = await service.refund(target.payment_id, `AUTO_REFUND: ${reason}`);
  } catch (refundErr) {
    //* 其他錯誤（例如 DB 斷線）發生在呼叫金流商之前，照 BullMQ 的間隔重試
    if (!(refundErr instanceof RefundUnresolvedError)) throw refundErr;
    //* 結果不明（refund() 已告警）：對帳會略過 PENDING，所以這裡是唯一一次通知
    await notifyDeliveryUser(deliveryOrderId, "REFUND_FAILED");
    throw new RefundRunEndedError(refundErr.message);
  }

  if (!outcome.isSuccess) {
    //* 馬上重試多半還是被拒：結束這次 job，由對帳依 REFUND_RETRY_GAPS_MINUTES 重跑
    const { rejections, detail } = outcome;
    const exhausted = isRefundRetryExhausted(rejections);
    const message = `Refund for delivery_order #${deliveryOrderId} (payment #${target.payment_id}) rejected by provider, attempt ${rejections}: ${detail}`;
    if (exhausted) {
      console.error(
        `[ALERT] ${message}; no retries left, manual refund required`,
      );
      await notifyDeliveryUser(deliveryOrderId, "REFUND_FAILED");
    } else if (rejections === 1) {
      console.error(`[ALERT] ${message}; retrying automatically`);
    } else {
      console.warn(`[Delivery Refund] ${message}; retrying automatically`);
    }
    throw new RefundRunEndedError(message);
  }

  await notifyDeliveryUser(deliveryOrderId, "REFUNDED", reason);
  return { refunded: true };
}
