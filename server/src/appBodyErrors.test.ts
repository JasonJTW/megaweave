//* The order of the middleware in createApp: a page must be able to read why its request failed
import { once } from "events";
import type { AddressInfo } from "net";

it("lets an allowed origin read the answer to a body that is not JSON", async () => {
  process.env.GOOGLE_CLIENT_ID ??= "test-client-id"; // signin.ts checks it on import
  const { createApp } = await import("./app");
  const origin = "https://megaweaving.net";
  const server = createApp({
    corsOrigins: [origin],
    enableHttps: false,
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: "{broken",
    });

    expect(res.status).toBe(400);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(await res.json()).toMatchObject({
      code: "INVALID_REQUEST",
      requestId: expect.any(String),
    });
  } finally {
    server.close();
  }
});
