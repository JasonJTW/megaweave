-- migrate:up
-- Its own file, apart from the column it follows (ADR 0009): DDL commits implicitly, so a
-- failure here must not leave a half-applied version behind.
-- The first Mirrored Posts carried their link in the content, "\n\n原文：<source_url>", followed
-- only by the Source Closed note when there is one. The link is shown from post_sources now, so
-- that line is removed.
UPDATE `posts` p
JOIN `post_sources` ps ON ps.post_id = p.id
SET p.content = REPLACE(p.content, CONCAT(CHAR(10), CHAR(10), '原文：', ps.source_url), '')
WHERE INSTR(p.content, CONCAT(CHAR(10), CHAR(10), '原文：', ps.source_url)) > 0;

-- migrate:down
-- Never rolled back: fix forward with a new migration (ADR 0009).
