//* Mirrored Posts: Posts MegaBot creates from Source Posts in the 大量交織 Facebook group (ADR 0015).
//* The module owns post_sources, the ledger of which Source Post each Mirrored Post came from,
//* and the Source Closed re-check schedule. Post creation and editing go through postService.
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import dbPool from "../../utils/db";
import { postService } from "../postService";
import { getCacheRedisClient } from "../../utils/redis";

export const SOURCE_PLATFORM = "facebook_group";

/** Appended to a Mirrored Post's content when its Source Post is Source Closed */
export const SOURCE_CLOSED_NOTE = "【原文已結案】";

/** Mirrored Posts expire like user posts: 14 days after they are created */
const MIRRORED_POST_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Re-check schedule (ADR 0015): daily for 3 days after mirroring, then every 2-3 days */
const DAILY_RECHECK_DAYS = 3;
const DAILY_RECHECK_MIN_HOURS = 20;
const SPARSE_RECHECK_MIN_HOURS = 44;

export type SourceStatus = "open" | "closed";

export interface MirroredPostLocation {
  placeId: string;
  fullAddress: string;
  lat: number;
  lng: number;
  name?: string;
  url?: string;
  province?: string;
  city?: string;
  route?: string;
  zip?: string;
}

export interface MirrorPostInput {
  sourceUrl: string;
  /** The Source Post author's name, shown with its link */
  sourceAuthor?: string;
  title: string;
  content: string;
  type: "share" | "wish";
  categoryId: number;
  conditionLevel: number;
  stagingKeys?: string[];
  location?: MirroredPostLocation;
}

export interface MirroredSource {
  sourceId: string;
  sourceUrl: string;
  postId: string;
  sourceStatus: SourceStatus;
  lastCheckedAt: string | null;
  mirroredAt: string;
}

const SOURCE_SELECT = `
  SELECT ps.source_id, ps.source_url, ps.last_checked_at, ps.closed_at, ps.created_at, p.public_id
  FROM post_sources ps
  JOIN posts p ON p.id = ps.post_id`;

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return new Date(value).toISOString();
}

function toSource(row: RowDataPacket): MirroredSource {
  return {
    sourceId: row.source_id,
    sourceUrl: row.source_url,
    postId: row.public_id,
    sourceStatus: row.closed_at === null ? "open" : "closed",
    lastCheckedAt: toIso(row.last_checked_at),
    mirroredAt: toIso(row.created_at)!,
  };
}

async function findSource(sourceId: string): Promise<MirroredSource | null> {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    `${SOURCE_SELECT} WHERE ps.source_platform = ? AND ps.source_id = ?`,
    [SOURCE_PLATFORM, sourceId],
  );
  return rows.length === 0 ? null : toSource(rows[0]);
}

/**
 * Source Closed in one transaction: lock the ledger row, then take the Mirrored Post down
 * and append the note by touching only `status` and `content` in SQL, so a concurrent edit
 * to any other field (or to the content itself) is never overwritten with a stale copy.
 * Returns the post id when this call closed it, null when it was already closed.
 */
async function closeSource(sourceId: string): Promise<number | null> {
  const connection = await dbPool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute<RowDataPacket[]>(
      `SELECT post_id, closed_at FROM post_sources
       WHERE source_platform = ? AND source_id = ? FOR UPDATE`,
      [SOURCE_PLATFORM, sourceId],
    );
    if (rows.length === 0 || rows[0].closed_at !== null) {
      await connection.rollback();
      return null;
    }
    const postId = Number(rows[0].post_id);
    //* A deleted Mirrored Post (e.g. by an admin) matches nothing here; the ledger still closes
    await connection.execute(
      `UPDATE posts SET status = 'inactive', content = CONCAT(content, ?)
       WHERE id = ? AND deleted_at IS NULL`,
      [`\n\n${SOURCE_CLOSED_NOTE}`, postId],
    );
    await connection.execute(
      "UPDATE post_sources SET closed_at = NOW(), last_checked_at = NOW() WHERE post_id = ?",
      [postId],
    );
    await connection.commit();
    return postId;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export const mirrorService = {
  /**
   * Creates the Mirrored Post for a Source Post, once. When the Source Post is already
   * mirrored, returns the existing one untouched (`created: false`).
   */
  async mirror(
    botUserId: number,
    sourceId: string,
    input: MirrorPostInput,
  ): Promise<{ created: boolean; source: MirroredSource }> {
    const existing = await findSource(sourceId);
    if (existing) return { created: false, source: existing };

    const loc = input.location;
    try {
      //* The ledger row commits with the post: a duplicate or any failure rolls both back,
      //* so no untracked post is left and no image jobs run for the loser of a race
      await postService.createPost(
        botUserId,
        {
          title: input.title,
          content: input.content,
          type: input.type,
          categoryId: input.categoryId,
          conditionLevel: input.conditionLevel,
          status: "active",
          expiresAt: new Date(Date.now() + MIRRORED_POST_TTL_MS).toISOString(),
          stagingKeys: input.stagingKeys,
          ...(loc && {
            place_id: loc.placeId,
            full_address: loc.fullAddress,
            lat: loc.lat,
            lng: loc.lng,
            location_name: loc.name,
            location_url: loc.url,
            province: loc.province,
            city: loc.city,
            route: loc.route,
            zip: loc.zip,
          }),
        },
        {
          inTransaction: async (connection, postId) => {
            await connection.execute(
              "INSERT INTO post_sources (post_id, source_platform, source_id, source_url, source_author) VALUES (?, ?, ?, ?, ?)",
              [
                postId,
                SOURCE_PLATFORM,
                sourceId,
                input.sourceUrl,
                input.sourceAuthor ?? null,
              ],
            );
          },
        },
      );
    } catch (error) {
      //* A concurrent request mirrored the same Source Post first: return theirs
      if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
        const winner = await findSource(sourceId);
        if (winner) return { created: false, source: winner };
      }
      throw error;
    }

    return { created: true, source: (await findSource(sourceId))! };
  },

  /**
   * Records a re-check of the Source Post. `closed` takes the Mirrored Post down and notes
   * it in its content, in the same transaction as the ledger (see closeSource); a Source
   * Post is never reopened once closed.
   * Returns null when the Source Post was never mirrored.
   */
  async recordCheck(
    sourceId: string,
    status: SourceStatus,
  ): Promise<MirroredSource | null> {
    const source = await findSource(sourceId);
    if (!source) return null;

    if (status === "closed" && source.sourceStatus === "open") {
      const postId = await closeSource(sourceId);
      //* Taken down: leave the public ranking now rather than at the next hot score rebuild
      if (postId !== null) {
        try {
          await getCacheRedisClient().zRem("feed:trending", String(postId));
        } catch (error) {
          console.warn(
            "⚠️ Failed to remove closed Mirrored Post from feed:trending:",
            error,
          );
        }
      }
    } else {
      await dbPool.execute<ResultSetHeader>(
        "UPDATE post_sources SET last_checked_at = NOW() WHERE source_platform = ? AND source_id = ?",
        [SOURCE_PLATFORM, sourceId],
      );
    }

    return findSource(sourceId);
  },

  /** Source Posts mirrored at or after `since`, newest first: the scraper's known set */
  async listMirroredSince(
    since: Date,
    limit: number,
  ): Promise<MirroredSource[]> {
    const [rows] = await dbPool.query<RowDataPacket[]>(
      `${SOURCE_SELECT} WHERE ps.source_platform = ? AND ps.created_at >= ?
       ORDER BY ps.created_at DESC LIMIT ?`,
      [SOURCE_PLATFORM, since, limit],
    );
    return rows.map(toSource);
  },

  /**
   * Open Source Posts whose Mirrored Post is still live and that are due for a re-check,
   * never-checked first, then least recently checked.
   */
  async listDueForRecheck(limit: number): Promise<MirroredSource[]> {
    const [rows] = await dbPool.query<RowDataPacket[]>(
      `${SOURCE_SELECT}
       WHERE ps.source_platform = ?
         AND ps.closed_at IS NULL
         AND p.deleted_at IS NULL
         AND p.status = 'active'
         AND (p.expires_at IS NULL OR p.expires_at > NOW())
         AND (
           ps.last_checked_at IS NULL
           OR (ps.created_at > NOW() - INTERVAL ? DAY AND ps.last_checked_at <= NOW() - INTERVAL ? HOUR)
           OR ps.last_checked_at <= NOW() - INTERVAL ? HOUR
         )
       ORDER BY ps.last_checked_at IS NOT NULL, ps.last_checked_at, ps.created_at
       LIMIT ?`,
      [
        SOURCE_PLATFORM,
        DAILY_RECHECK_DAYS,
        DAILY_RECHECK_MIN_HOURS,
        SPARSE_RECHECK_MIN_HOURS,
        limit,
      ],
    );
    return rows.map(toSource);
  },
};
