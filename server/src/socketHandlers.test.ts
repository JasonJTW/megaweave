import type { Server, Socket } from "socket.io";
import dbPool from "./utils/db";
import * as sessionModule from "./session";
import {
  authenticateSocket,
  handleJoinDelivery,
  joinUserRoom,
  registerSocketHandlers,
} from "./socketHandlers";

jest.mock("./utils/db", () => ({
  query: jest.fn(),
}));

jest.mock("./session", () => ({
  getUserFromHandshake: jest.fn(),
}));

const mockQuery = dbPool.query as jest.Mock;
const mockGetUserFromHandshake =
  sessionModule.getUserFromHandshake as jest.Mock;

const buyer = { userId: 1, email: "buyer@test.com", role: "user" };
const seller = { userId: 2, email: "seller@test.com", role: "user" };
const stranger = { userId: 3, email: "stranger@test.com", role: "user" };
const admin = { userId: 99, email: "admin@test.com", role: "admin" };

function fakeSocket(
  user?: object,
  cookies?: Record<string, string>,
  auth: Record<string, unknown> = {},
) {
  return {
    id: "socket-1",
    connected: true,
    conn: { close: jest.fn() },
    data: user ? { user } : {},
    request: { cookies },
    handshake: { auth },
    join: jest.fn(),
    leave: jest.fn(),
    disconnect: jest.fn(),
  } as unknown as Socket & Record<"join" | "leave" | "disconnect", jest.Mock>;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

describe("joinUserRoom", () => {
  it("joins the user's room and stays connected", async () => {
    mockGetUserFromHandshake.mockResolvedValue(buyer);
    const socket = fakeSocket(buyer);

    await joinUserRoom(socket);

    expect(socket.join.mock.calls).toEqual([
      ["user_connections_1"],
      ["user_1"],
    ]);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it("receives nothing until the session is checked again, and disconnects when it ended", async () => {
    let answer!: (user: null) => void;
    mockGetUserFromHandshake.mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    const socket = fakeSocket(buyer);

    const joining = joinUserRoom(socket);
    await new Promise(setImmediate);
    expect(socket.join.mock.calls).toEqual([["user_connections_1"]]);
    answer(null);
    await joining;

    expect(socket.join).not.toHaveBeenCalledWith("user_1");
    expect(socket.disconnect).toHaveBeenCalledWith(true);
  });

  it("stays out of the user's room when it was disconnected during the check", async () => {
    const socket = fakeSocket(buyer);
    mockGetUserFromHandshake.mockImplementation(async () => {
      Object.assign(socket, { connected: false });
      return buyer;
    });

    await joinUserRoom(socket);

    expect(socket.join).not.toHaveBeenCalledWith("user_1");
  });
});

describe("delivery rooms right after connecting", () => {
  //* The connection as registerSocketHandlers wires it, with its session check still pending
  function connect() {
    let answer!: (user: object | null) => void;
    let fail!: (error: Error) => void;
    mockGetUserFromHandshake.mockReturnValue(
      new Promise((resolve, reject) => {
        answer = resolve;
        fail = reject;
      }),
    );
    const on = jest.fn();
    const socket = Object.assign(fakeSocket(admin), { on });
    const io = { engine: { use: jest.fn() }, use: jest.fn(), on: jest.fn() };
    registerSocketHandlers(io as unknown as Server);
    io.on.mock.calls.find(([event]) => event === "connection")![1](socket);
    const handler = (name: string) =>
      on.mock.calls.find(([event]) => event === name)![1] as (
        orderId: string,
        ack?: jest.Mock,
      ) => void;
    return {
      socket,
      answer,
      fail,
      joinDelivery: handler("join_delivery"),
      leaveDelivery: handler("leave_delivery"),
    };
  }
  const settle = () => new Promise(setImmediate);

  it("waits for the session check, and joins nothing when the session ended", async () => {
    const { socket, answer, joinDelivery } = connect();

    joinDelivery("order-1", jest.fn());
    await settle();
    expect(socket.join.mock.calls).toEqual([["user_connections_99"]]);
    answer(null);
    await settle();

    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(socket.join).not.toHaveBeenCalledWith("delivery_order-1");
  });

  //* disconnect() would tell the client not to come back
  it("lets the client reconnect when the session store fails", async () => {
    const { socket, fail, joinDelivery } = connect();

    joinDelivery("order-1");
    fail(new Error("Redis connection lost"));
    await settle();

    expect(socket.conn.close).toHaveBeenCalled();
    expect(socket.disconnect).not.toHaveBeenCalled();
    expect(socket.join.mock.calls).toEqual([["user_connections_99"]]);
  });

  it("joins once the session is confirmed", async () => {
    const { socket, answer, joinDelivery } = connect();
    const ack = jest.fn();

    joinDelivery("order-1", ack);
    answer(admin);
    await settle();

    expect(socket.join).toHaveBeenCalledWith("delivery_order-1");
    expect(ack).toHaveBeenCalledWith({ ok: true });
  });

  it("changes rooms in the order the client asked, however slow each change is", async () => {
    const { socket, answer, joinDelivery, leaveDelivery } = connect();
    const rooms: string[] = [];
    socket.join.mockImplementation(async (room: string) => {
      await settle();
      rooms.push(`+${room}`);
    });
    socket.leave.mockImplementation(async (room: string) => {
      await settle();
      rooms.push(`-${room}`);
      throw new Error("The adapter failed");
    });

    joinDelivery("a");
    leaveDelivery("a");
    joinDelivery("a");
    answer(admin);
    for (let i = 0; i < 6; i += 1) await settle();

    expect(rooms.filter((room) => room.includes("delivery"))).toEqual([
      "+delivery_a",
      "-delivery_a",
      "+delivery_a",
    ]);
  });
});

describe("authenticateSocket", () => {
  it("rejects a handshake without a valid session", async () => {
    mockGetUserFromHandshake.mockResolvedValue(null);
    const socket = fakeSocket(undefined, {});
    const next = jest.fn();

    await authenticateSocket(socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(next.mock.calls[0][0].message).toBe("Unauthorized");
    expect(socket.data.user).toBeUndefined();
  });

  it("attaches the session user to socket.data", async () => {
    mockGetUserFromHandshake.mockResolvedValue(buyer);
    const socket = fakeSocket(undefined, { "session-id": "abc" });
    const next = jest.fn();

    await authenticateSocket(socket, next);

    expect(next).toHaveBeenCalledWith();
    expect(socket.data.user).toEqual(buyer);
  });

  it("passes both the cookies and the handshake auth token to the session lookup", async () => {
    mockGetUserFromHandshake.mockResolvedValue(buyer);
    const socket = fakeSocket(
      undefined,
      { "session-id": "abc" },
      { token: "def" },
    );

    await authenticateSocket(socket, jest.fn());

    expect(mockGetUserFromHandshake).toHaveBeenCalledWith(
      { "session-id": "abc" },
      "def",
    );
  });

  it("fails closed when the session lookup throws", async () => {
    mockGetUserFromHandshake.mockRejectedValue(new Error("redis down"));
    const socket = fakeSocket(undefined, { "session-id": "abc" });
    const next = jest.fn();

    await authenticateSocket(socket, next);

    expect(socket.conn.close).toHaveBeenCalled(); // the client tries again
    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(socket.data.user).toBeUndefined();
  });
});

describe("handleJoinDelivery", () => {
  //* 誰能看由 DeliveryOrder module 判斷（delivery.db.test.ts）；這裡只看 seam：允許就加入房間
  const orderRow = [
    [
      {
        orderer_id: buyer.userId,
        post_author_id: seller.userId,
        weave_giver_id: null,
        weave_receiver_id: null,
      },
    ],
  ];

  it.each([
    ["buyer", buyer],
    ["seller", seller],
  ])("lets the %s join the delivery room", async (_label, user) => {
    mockQuery.mockResolvedValue(orderRow);
    const socket = fakeSocket(user);
    const ack = jest.fn();

    await handleJoinDelivery(socket, "LL-123", ack);

    expect(socket.join).toHaveBeenCalledWith("delivery_LL-123");
    expect(ack).toHaveBeenCalledWith({ ok: true });
  });

  it("forbids a user who is neither buyer nor seller", async () => {
    mockQuery.mockResolvedValue(orderRow);
    const socket = fakeSocket(stranger);
    const ack = jest.fn();

    await handleJoinDelivery(socket, "LL-123", ack);

    expect(socket.join).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith({ ok: false, error: "Forbidden" });
  });

  it("forbids joining a nonexistent order", async () => {
    mockQuery.mockResolvedValue([[]]);
    const socket = fakeSocket(buyer);

    await handleJoinDelivery(socket, "LL-404");

    expect(socket.join).not.toHaveBeenCalled();
  });

  it("lets an admin join without an ownership lookup", async () => {
    const socket = fakeSocket(admin);

    await handleJoinDelivery(socket, "LL-123");

    expect(mockQuery).not.toHaveBeenCalled();
    expect(socket.join).toHaveBeenCalledWith("delivery_LL-123");
  });

  it.each([[123], [""], [{ id: 1 }], ["x".repeat(65)]])(
    "rejects invalid orderId %p",
    async (orderId) => {
      const socket = fakeSocket(buyer);
      const ack = jest.fn();

      await handleJoinDelivery(socket, orderId, ack);

      expect(mockQuery).not.toHaveBeenCalled();
      expect(socket.join).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith({ ok: false, error: "Invalid orderId" });
    },
  );

  it("does not join when the DB lookup fails", async () => {
    mockQuery.mockRejectedValue(new Error("db down"));
    const socket = fakeSocket(buyer);
    const ack = jest.fn();

    await handleJoinDelivery(socket, "LL-123", ack);

    expect(socket.join).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith({
      ok: false,
      error: "Internal server error",
    });
  });
});
