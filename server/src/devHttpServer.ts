// server/src/devHttpServer.ts
import http from "http";
import type { RequestListener } from "http";
import type { Server as SocketIOServer } from "socket.io";

/**
 * Development only: a plain-HTTP listener for the mobile dev build on a phone on the
 * LAN, which does not trust the Mac's mkcert certificate (DEV_HTTP_PORT, server.ts).
 *
 * It joins the main server's Socket.IO engine instead of calling io.attach(): that
 * would create a second engine and repoint io.engine at it, so middleware registered
 * through io.engine (cookie parsing in registerSocketHandlers) would run on only one
 * listener and the web client's cookie handshakes would fail.
 */
export function createDevHttpServer(
  app: RequestListener,
  io: SocketIOServer,
): http.Server {
  const server = http.createServer(app);
  io.engine.attach(server, { path: io.path() });
  return server;
}
