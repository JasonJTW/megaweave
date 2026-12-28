// server/src/socketHandlers.ts
import type { IncomingMessage } from "http";
import type { Server, Socket } from "socket.io";
import cookieParser from "cookie-parser";
import { z } from "zod";
import dbPool from "./utils/db";
import { getUserFromHandshake } from "./session";
import { UserSession } from "./schema";
import { userConnectionsRoom, userRoom } from "./utils/socket";
import { deliveryAccessFor } from "./services/delivery/access";

const orderIdSchema = z.string().trim().min(1).max(64);

type JoinDeliveryAck = (response: { ok: boolean; error?: string }) => void;

export function deliveryRoom(orderId: string): string {
  return `delivery_${orderId}`;
}

/** 這條連線的 session 使用者；沒有或已失效時為 null */
function socketUser(socket: Socket): Promise<UserSession | null> {
  const { cookies } = socket.request as IncomingMessage & {
    cookies?: Record<string, string>;
  };
  return getUserFromHandshake(cookies, socket.handshake.auth?.token);
}

/**
 * session store 暫時查不到時用：只關掉傳輸，client 會自己重連再試。
 * socket.disconnect() 和 handshake 錯誤都會讓 client 不再重連，只用在 session 真的失效時。
 */
function closeForRetry(socket: Socket): void {
  socket.conn.close();
}

/**
 * 加入個人 room 開始收私人事件。先加入 userConnectionsRoom，「登出所有裝置」
 * （revokeSessionsForUser）才找得到這條連線；若登出剛好發生在 handshake 驗證與加入之間，
 * 再查一次 session 就會發現並斷線。確認之前不進任何收得到事件的 room。
 * 回傳 false 代表這條連線已斷，不可再讓它加入其他 room。
 */
export async function joinUserRoom(socket: Socket): Promise<boolean> {
  const user = socket.data.user as UserSession;
  await socket.join(userConnectionsRoom(user.userId));
  if (!(await socketUser(socket))) {
    socket.disconnect(true);
    return false;
  }
  //* The logout may have disconnected it since
  if (!socket.connected) return false;
  await socket.join(userRoom(user.userId));
  return true;
}

/**
 * Handshake 驗證：從 session cookie（瀏覽器）或 `auth.token`（native app）取得身分，存進 socket.data.user。
 * 身分只認 server 端 Redis session，不信任 client 傳來的任何 userId。
 */
export async function authenticateSocket(
  socket: Socket,
  next: (err?: Error) => void,
): Promise<void> {
  try {
    const user = await socketUser(socket);

    if (!user || !user.userId) {
      next(new Error("Unauthorized"));
      return;
    }

    socket.data.user = user;
    next();
  } catch (error) {
    console.error("Socket auth error:", error);
    closeForRetry(socket);
    next(new Error("Authentication service error"));
  }
}

//* 與 GET /lalamove/orders/:orderId 相同的權限：下單的人、Weave 的兩造或 Platform Admin
export async function canAccessDeliveryOrder(
  orderId: string,
  user: UserSession,
): Promise<boolean> {
  if (user.role === "admin") return true;
  return (await deliveryAccessFor(dbPool, orderId, user)) === true;
}

export async function handleJoinDelivery(
  socket: Socket,
  rawOrderId: unknown,
  ack?: JoinDeliveryAck,
): Promise<void> {
  const reply = typeof ack === "function" ? ack : () => {};
  const user = socket.data.user as UserSession | undefined;
  if (!user) {
    reply({ ok: false, error: "Unauthorized" });
    return;
  }

  const parsed = orderIdSchema.safeParse(rawOrderId);
  if (!parsed.success) {
    reply({ ok: false, error: "Invalid orderId" });
    return;
  }
  const orderId = parsed.data;

  try {
    if (!(await canAccessDeliveryOrder(orderId, user))) {
      console.warn(
        `📦 Socket ${socket.id} (user ${user.userId}) denied delivery room for order ${orderId}`,
      );
      reply({ ok: false, error: "Forbidden" });
      return;
    }

    await socket.join(deliveryRoom(orderId));
    console.log(
      `📦 Socket ${socket.id} joined delivery room: ${deliveryRoom(orderId)}`,
    );
    reply({ ok: true });
  } catch (error) {
    console.error("join_delivery error:", error);
    reply({ ok: false, error: "Internal server error" });
  }
}

export function registerSocketHandlers(io: Server): void {
  //* 讓 handshake request 也能用 req.cookies 讀 session cookie
  io.engine.use(cookieParser());
  io.use((socket, next) => {
    void authenticateSocket(socket, next);
  });

  io.on("connection", (socket) => {
    //* 個人 room 只依 session 身分自動加入，client 無法指定別人的 userId
    let queue = joinUserRoom(socket).catch((error) => {
      console.error("Joining the user room failed:", error);
      closeForRetry(socket);
      return false;
    });
    //* 訂單 room 的加入與離開依 client 送出的順序一個一個做，否則較慢的加入會蓋過之後的離開；
    //* 登入確認沒通過就都不做
    const inOrder = (change: () => unknown) => {
      queue = queue.then(async (isSignedIn) => {
        try {
          if (isSignedIn) await change();
        } catch (error) {
          console.error("Changing a delivery room failed:", error);
        }
        return isSignedIn;
      });
    };

    //* 加入特定訂單的配送即時追蹤 Room（需為該訂單買方、賣方或管理員）
    socket.on("join_delivery", (orderId: unknown, ack?: JoinDeliveryAck) => {
      inOrder(() => handleJoinDelivery(socket, orderId, ack));
    });
    socket.on("leave_delivery", (orderId: unknown) => {
      const parsed = orderIdSchema.safeParse(orderId);
      if (!parsed.success) return;
      inOrder(async () => {
        await socket.leave(deliveryRoom(parsed.data));
        console.log(
          `📦 Socket ${socket.id} left delivery room: ${deliveryRoom(parsed.data)}`,
        );
      });
    });
    socket.on("disconnect", () => {
      console.log(`❌ Client disconnected: ${socket.id}`);
    });
  });
}
