-- migrate:up
-- The Source Post's author, shown with its link on a Mirrored Post (ADR 0015). NULL when the
-- author was not read, as for every Mirrored Post created before this column.
ALTER TABLE `post_sources`
  ADD COLUMN `source_author` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'Source Post 的作者名稱；NULL = 未擷取' AFTER `source_url`;

-- The first Mirrored Posts carried their link in the content, "\n\n原文：<source_url>", followed
-- only by the Source Closed note when there is one. The link is shown from post_sources now, so
-- that line is removed.
UPDATE `posts` p
JOIN `post_sources` ps ON ps.post_id = p.id
SET p.content = REPLACE(p.content, CONCAT(CHAR(10), CHAR(10), '原文：', ps.source_url), '')
WHERE INSTR(p.content, CONCAT(CHAR(10), CHAR(10), '原文：', ps.source_url)) > 0;

-- migrate:down
-- Never rolled back: fix forward with a new migration (ADR 0009).
