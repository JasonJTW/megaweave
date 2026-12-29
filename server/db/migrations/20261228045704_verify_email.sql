-- migrate:up
-- 既有帳號的 must_verify_email 為 0，部署後不受限制，只在登入時提醒（ADR 0017）
ALTER TABLE `users`
  ADD COLUMN `email_verified_at` datetime(3) DEFAULT NULL COMMENT '點了驗證信連結的時間；NULL 不代表未證明，連結過 Google／Facebook 也算（emailOwnership.ts）' AFTER `locale`,
  ADD COLUMN `must_verify_email` tinyint(1) NOT NULL DEFAULT '0' COMMENT '1 = 證明信箱前不能貼文、留言、按讚、傳訊息、交織；加入此規則前就有的帳號為 0（ADR 0017）' AFTER `email_verified_at`;

CREATE TABLE `email_tokens` (
  `token_hash` char(64) NOT NULL COMMENT '信中連結 token 的 SHA-256；明文只在信裡',
  `user_id` bigint unsigned NOT NULL,
  `purpose` varchar(32) NOT NULL COMMENT '例如 verify-email；一個 token 只能用在一種用途',
  `expires_at` datetime(3) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`token_hash`),
  KEY `idx_email_tokens_user_purpose` (`user_id`,`purpose`),
  KEY `idx_email_tokens_expires_at` (`expires_at`),
  CONSTRAINT `fk_email_tokens_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- migrate:down
