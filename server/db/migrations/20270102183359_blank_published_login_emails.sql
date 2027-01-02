-- migrate:up
-- Until #389, every sign-up copied the login email into contact_email, which the public profile
-- shows to anyone. Blanks that copy on the accounts created before #389 was deployed (#390).
-- UNIX_TIMESTAMP(created_at) reads the TIMESTAMP itself, whatever the session time zone:
-- 1798093023 is 2026-12-24 06:17:03 UTC.
UPDATE `user_profiles` up
JOIN `users` u ON u.id = up.user_id
SET up.contact_email = NULL,
    up.bio_updated_at = up.bio_updated_at
WHERE up.contact_email = u.email COLLATE utf8mb4_unicode_ci
  AND UNIX_TIMESTAMP(u.created_at) < 1798093023;

-- migrate:down
-- Never rolled back: fix forward with a new migration (ADR 0009).
