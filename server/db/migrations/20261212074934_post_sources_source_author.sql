-- migrate:up
-- The Source Post's author, shown with its link on a Mirrored Post (ADR 0015). NULL when the
-- author was not read, as for every Mirrored Post created before this column.
ALTER TABLE `post_sources`
  ADD COLUMN `source_author` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'Source Post 的作者名稱；NULL = 未擷取' AFTER `source_url`;

-- migrate:down
-- Never rolled back: fix forward with a new migration (ADR 0009).
