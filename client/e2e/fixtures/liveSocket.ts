import type { Page, WebSocketRoute } from "@playwright/test";

/** Controls the page's Socket.IO connection. */
export interface LiveSocket {
  /** Cuts the connection and keeps every reconnect from getting through. */
  goOffline(): Promise<void>;
  /** Lets the client's own reconnect through again. */
  goOnline(): void;
  /** Everything the page sent, over HTTP polling or the WebSocket, in order. */
  sent: string[];
  /** WebSocket frames that reached the page, in order; nothing from HTTP polling, so wait for isUp. */
  received: string[];
  /** Whether the connection has moved from HTTP polling to a WebSocket. */
  isUp(): boolean;
}

// Engine.IO's packet that ends HTTP polling, once the WebSocket has answered a probe
const UPGRADE = "5";

/** Call it before the page loads. */
export async function controlLiveSocket(page: Page): Promise<LiveSocket> {
  let offline = false;
  const upgraded = new Set<WebSocketRoute>();
  const sent: string[] = [];
  const received: string[] = [];
  const isSocket = (url: URL) => url.pathname.startsWith("/socket.io/");

  // Socket.IO starts with HTTP polling and then upgrades
  await page.route(isSocket, async (route) => {
    if (offline) return route.abort("internetdisconnected");
    sent.push(route.request().postData() ?? "");
    await route.fallback();
  });
  await page.routeWebSocket(isSocket, async (ws) => {
    if (offline) {
      await ws.close();
      return;
    }
    const server = ws.connectToServer();
    ws.onMessage((frame) => {
      if (frame === UPGRADE) upgraded.add(ws);
      sent.push(String(frame));
      server.send(frame);
    });
    server.onMessage((frame) => {
      ws.send(frame);
      received.push(String(frame));
    });
    ws.onClose(() => upgraded.delete(ws));
    server.onClose(() => upgraded.delete(ws));
  });

  return {
    sent,
    received,
    isUp: () => upgraded.size > 0,
    goOnline: () => {
      offline = false;
    },
    async goOffline() {
      offline = true;
      const sockets = [...upgraded];
      upgraded.clear();
      await Promise.all(sockets.map((ws) => ws.close()));
    },
  };
}
