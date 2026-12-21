-- migrate:up
ALTER TABLE `delivery_orders`
  ADD COLUMN `last_reconciled_at` datetime(3) DEFAULT NULL COMMENT '最後嘗試 Lalamove 對帳的時間；包含狀態未變與查詢失敗，用於輪流檢查進行中訂單' AFTER `dispatch_attempted_at`;

-- migrate:down
