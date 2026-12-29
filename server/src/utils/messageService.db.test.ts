import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import dbPool from "./db";
import { messageService } from "./messageService";
import { createOrg, createUser } from "../testUtils/db/fixtures";
import { closeDatabase, resetDb } from "../testUtils/db/reset";

beforeEach(resetDb);
afterAll(closeDatabase);

it.each([
  ["personal", false],
  ["organization", false],
  ["personal", true],
  ["organization", true],
] as const)(
  "reuses one %s conversation during concurrent creation (caller transaction: %s)",
  async (scope, callerTransaction) => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    const org = scope === "organization" ? await createOrg("org") : undefined;
    const context = org ? { orgId: org.id, orgUserId: alice.id } : undefined;
    const creator = await dbPool.getConnection();
    const callers: PoolConnection[] = [];
    await creator.beginTransaction();
    let pending: Promise<PromiseSettledResult<number>[]> | undefined;
    let conversationId: number;
    let firstMessageId: number;
    try {
      // Keep the winning creation uncommitted. Both other calls must miss it
      // on their SELECT and then contend on its unique key inside real MySQL.
      conversationId = await messageService.getConversationId(
        alice.id,
        bob.id,
        context,
        creator,
      );
      const firstMessage = await messageService.createMessage(
        conversationId,
        alice.id,
        "First message",
        undefined,
        "text",
        null,
        creator,
      );
      firstMessageId = firstMessage.id;
      const [connections] = await creator.query<RowDataPacket[]>(
        "SELECT CONNECTION_ID() AS id",
      );
      if (callerTransaction) {
        callers.push(
          await dbPool.getConnection(),
          await dbPool.getConnection(),
        );
        await Promise.all(
          callers.map((connection) => connection.beginTransaction()),
        );
      }
      pending = Promise.allSettled(
        [
          [alice.id, bob.id],
          [bob.id, alice.id],
        ].map(async ([sender, recipient], index) => {
          const tx = callers[index];
          try {
            const id = await messageService.getConversationId(
              sender,
              recipient,
              org ? { orgId: org.id, orgUserId: bob.id } : undefined,
              tx,
            );
            if (tx) await tx.commit();
            return id;
          } finally {
            if (tx) await tx.rollback();
          }
        }),
      );
      let waiting = 0;
      const deadline = Date.now() + 3000;
      while (waiting < 2 && Date.now() < deadline) {
        const [waits] = await creator.execute<RowDataPacket[]>(
          `SELECT COUNT(DISTINCT w.REQUESTING_ENGINE_TRANSACTION_ID) AS count
           FROM performance_schema.data_lock_waits w
           JOIN information_schema.innodb_trx t ON t.trx_id = w.BLOCKING_ENGINE_TRANSACTION_ID
           WHERE t.trx_mysql_thread_id = ?`,
          [connections[0].id],
        );
        waiting = Number(waits[0].count);
        // INNODB_TRX is a cache InnoDB refreshes only after 100 ms without a read
        if (waiting < 2)
          await new Promise((resolve) => setTimeout(resolve, 150));
      }
      expect(waiting).toBe(2);
      await creator.commit();
      expect(await pending).toEqual([
        { status: "fulfilled", value: conversationId },
        { status: "fulfilled", value: conversationId },
      ]);
    } finally {
      await creator.rollback();
      creator.release();
      await pending;
      callers.forEach((connection) => connection.release());
    }

    const [conversations] = await dbPool.execute<RowDataPacket[]>(
      "SELECT id, org_id, org_user_id FROM conversations",
    );
    expect(conversations).toEqual([
      {
        id: conversationId,
        org_id: org?.id ?? null,
        org_user_id: org ? alice.id : null,
      },
    ]);
    const [members] = await dbPool.execute<RowDataPacket[]>(
      "SELECT conversation_id, user_id, last_read_message_id FROM conversation_users ORDER BY user_id",
    );
    expect(members).toEqual([
      {
        conversation_id: conversationId,
        user_id: alice.id,
        last_read_message_id: firstMessageId,
      },
      {
        conversation_id: conversationId,
        user_id: bob.id,
        last_read_message_id: null,
      },
    ]);
  },
);
