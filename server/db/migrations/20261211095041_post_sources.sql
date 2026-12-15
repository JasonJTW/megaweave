-- migrate:up
-- Which Source Post (a post in the 大量交織 Facebook group) each Mirrored Post was created
-- from (ADR 0015). One Source Post maps to at most one Mirrored Post; the unique key makes
-- PUT /api/mirror/posts/:sourceId idempotent. last_checked_at / closed_at drive the
-- Source Closed re-check schedule.
CREATE TABLE `post_sources` (
  `post_id` bigint unsigned NOT NULL COMMENT '對應的 Mirrored Post',
  `source_platform` enum('facebook_group') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'facebook_group',
  `source_id` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'Source Post 在來源平台的 ID',
  `source_url` varchar(500) COLLATE utf8mb4_unicode_ci NOT NULL,
  `last_checked_at` datetime DEFAULT NULL COMMENT '最後一次回查 Source Post 的時間；NULL = 轉載後尚未回查',
  `closed_at` datetime DEFAULT NULL COMMENT 'Source Closed 的時間；NULL = 來源仍開放',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '轉載時間',
  PRIMARY KEY (`post_id`),
  UNIQUE KEY `uq_post_sources_source` (`source_platform`,`source_id`),
  KEY `idx_post_sources_recheck` (`closed_at`,`last_checked_at`),
  KEY `idx_post_sources_created_at` (`created_at`),
  CONSTRAINT `fk_post_sources_post` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- migrate:down
-- Never rolled back: fix forward with a new migration (ADR 0009).
