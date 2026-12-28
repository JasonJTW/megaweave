// server/src/e2e/mockResend.ts
// Resend stand-in for E2E: keeps the emails the worker sends (RESEND_BASE_URL) in memory, so a
// spec can read the link in one. `GET /emails?to=<address>` lists them, newest last.
import {
  listenLoopback,
  readBody,
  type MockServer,
} from "../benchmark/mocks/mockHttp";

export interface SentEmail {
  to: string;
  subject: string;
  html: string;
}

export function startMockResend(port: number): Promise<MockServer> {
  const sent: SentEmail[] = [];
  return listenLoopback(port, async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const reply = (status: number, body: unknown) =>
      res
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(body));

    if (url.pathname !== "/emails") {
      reply(404, { message: "Not found" });
    } else if (req.method === "POST") {
      const { to, subject, html } = JSON.parse(
        (await readBody(req)).toString(),
      ) as SentEmail;
      sent.push({ to, subject, html });
      reply(200, { id: `email-${sent.length}` });
    } else {
      const to = url.searchParams.get("to");
      reply(
        200,
        sent.filter((email) => email.to === to),
      );
    }
  });
}
