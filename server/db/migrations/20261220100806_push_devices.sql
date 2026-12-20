-- migrate:up
-- Push Devices (GLOSSARY): one row per browser or home-screen app that turned Push on.
-- The endpoint is unique, so a device belongs to one account at a time: subscribing it
-- again from another account re-binds the row to that account.
CREATE TABLE `push_devices` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `endpoint` varchar(1024) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Push service URL of the subscription',
  `p256dh` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Subscription public key (base64url)',
  `auth` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Subscription auth secret (base64url)',
  `user_agent` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_used_at` datetime DEFAULT NULL COMMENT 'Last push the push service accepted',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_push_devices_endpoint` (`endpoint`),
  KEY `idx_push_devices_user` (`user_id`),
  CONSTRAINT `fk_push_devices_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- migrate:down
-- Never rolled back: fix forward with a new migration (ADR 0009).
