-- migrate:up
-- Push Categories (GLOSSARY) each account receives. No row means the defaults:
-- every category on except likes. System announcements are always pushed, so they
-- have no column. Only decides whether to Push; Notifications are always recorded.
CREATE TABLE `push_preferences` (
  `user_id` bigint unsigned NOT NULL,
  `messages` tinyint(1) NOT NULL DEFAULT '1',
  `weaves` tinyint(1) NOT NULL DEFAULT '1',
  `comments` tinyint(1) NOT NULL DEFAULT '1',
  `likes` tinyint(1) NOT NULL DEFAULT '0',
  `orders` tinyint(1) NOT NULL DEFAULT '1' COMMENT 'Delivery & orders',
  `organisation` tinyint(1) NOT NULL DEFAULT '1',
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_push_preferences_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- migrate:down
-- Never rolled back: fix forward with a new migration (ADR 0009).
