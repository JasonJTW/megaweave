import express from "express";
import http from "http";
import type { AddressInfo } from "net";
import { Server as SocketIOServer } from "socket.io";
import * as sessionModule from "./session";
import { createDevHttpServer } from "./devHttpServer";
import { registerSocketHandlers } from "./socketHandlers";

jest.mock("./utils/db", () => ({ query: jest.fn() }));
jest.mock("./session", () => ({ getUserFromHandshake: jest.fn() }));

const webUser = { userId: 1, email: "web@test.com", role: "user" };
const phoneUser = { userId: 2, email: "phone@test.com", role: "user" };

// The web client authenticates with its session cookie, the app with a bearer token.
(sessionModule.getUserFromHandshake as jest.Mock).mockImplementation(
  async (cookies?: Record<string, string>, token?: unknown) => {
    if (cookies?.["session-id"] === "web-session") return webUser;
    if (token === "phone-token") return phoneUser;
    return null;
  },
);

let main: http.Server;
let lan: http.Server;
let io: SocketIOServer;

const port = (server: http.Server) => (server.address() as AddressInfo).port;
const listen = (server: http.Server) =>
  new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

// Same order as server.ts: the LAN listener exists before the handlers register
// their engine middleware (cookie parsing).
beforeAll(async () => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  const app = express();
  main = http.createServer(app);
  io = new SocketIOServer(main);
  lan = createDevHttpServer(app, io);
  registerSocketHandlers(io);
  await Promise.all([listen(main), listen(lan)]);
});

afterAll(async () => {
  await io.close();
  lan.close();
});

/** Socket.IO over raw HTTP long-polling: the namespace's CONNECT reply or error. */
async function connect(
  server: http.Server,
  { cookie, token }: { cookie?: string; token?: string },
): Promise<string> {
  const base = `http://127.0.0.1:${port(server)}/socket.io/?EIO=4&transport=polling`;
  const headers: Record<string, string> = cookie ? { Cookie: cookie } : {};
  const open = await (await fetch(base, { headers })).text();
  const { sid } = JSON.parse(open.slice(1)) as { sid: string };
  await fetch(`${base}&sid=${sid}`, {
    method: "POST",
    headers,
    body: token ? `40${JSON.stringify({ token })}` : "40",
  });
  return (await fetch(`${base}&sid=${sid}`, { headers })).text();
}

describe("createDevHttpServer", () => {
  it("keeps cookie authentication working on the main listener", async () => {
    await expect(
      connect(main, { cookie: "session-id=web-session" }),
    ).resolves.toMatch(/^40\{"sid"/);
  });

  it("authenticates the app's bearer token on the LAN listener", async () => {
    await expect(connect(lan, { token: "phone-token" })).resolves.toMatch(
      /^40\{"sid"/,
    );
  });

  it("runs the same engine middleware on both listeners", async () => {
    await expect(
      connect(lan, { cookie: "session-id=web-session" }),
    ).resolves.toMatch(/^40\{"sid"/);
    for (const server of [main, lan]) {
      await expect(connect(server, {})).resolves.toMatch(
        /^44\{"message":"Unauthorized"\}/,
      );
    }
  });
});
