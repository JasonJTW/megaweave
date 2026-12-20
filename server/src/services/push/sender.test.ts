/**
 * The real `web-push` sender against a local HTTPS endpoint standing in for a push
 * service: the endpoint decrypts what it receives with the subscription's keys, so
 * this checks the payload encryption (RFC 8291) and the VAPID signature (RFC 8292)
 * end to end, without reaching a real push service.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import webpush from "web-push";
import { createWebPushSender, PushSendError } from "./sender";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ece = require("http_ece") as {
  decrypt(
    buffer: Buffer,
    params: { version: string; privateKey: crypto.ECDH; authSecret: Buffer },
  ): Buffer;
};

interface Received {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

let server: https.Server;
let origin: string;
let certDir: string;
let answer = 201;
const received: Received[] = [];

beforeAll(async () => {
  certDir = fs.mkdtempSync(path.join(os.tmpdir(), "push-endpoint-"));
  const key = path.join(certDir, "key.pem");
  const cert = path.join(certDir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  server = https.createServer(
    { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({
          path: req.url ?? "",
          headers: req.headers,
          body: Buffer.concat(chunks),
        });
        res.statusCode = answer;
        res.end();
      });
    },
  );
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(certDir, { recursive: true, force: true });
});

beforeEach(() => {
  answer = 201;
  received.length = 0;
});

const vapid = {
  ...webpush.generateVAPIDKeys(),
  subject: "mailto:push@megaweave.test",
};

function subscriber() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const authSecret = crypto.randomBytes(16);
  return {
    ecdh,
    authSecret,
    subscription: {
      endpoint: `${origin}/push/device-1`,
      keys: {
        p256dh: ecdh.getPublicKey().toString("base64url"),
        auth: authSecret.toString("base64url"),
      },
    },
  };
}

// The test's own HTTPS endpoint uses a self-signed certificate
const agent = new https.Agent({ rejectUnauthorized: false });

function verifyVapidJwt(authorization: string) {
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(authorization);
  expect(match).not.toBeNull();
  const [, jwt, k] = match!;
  const [header, claims, signature] = jwt.split(".");
  const publicKey = Buffer.from(k, "base64url");
  const key = crypto.createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: publicKey.subarray(1, 33).toString("base64url"),
      y: publicKey.subarray(33, 65).toString("base64url"),
    },
    format: "jwk",
  });
  const valid = crypto.verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  return {
    k,
    valid,
    header: JSON.parse(Buffer.from(header, "base64url").toString()),
    claims: JSON.parse(Buffer.from(claims, "base64url").toString()),
  };
}

describe("createWebPushSender", () => {
  it("delivers an encrypted payload the subscription keys decrypt, signed with the VAPID key", async () => {
    const { ecdh, authSecret, subscription } = subscriber();
    const payload = JSON.stringify({
      title: "新的交織請求",
      body: "Alice 對「舊椅子」送出交織請求",
      url: "/item/abc",
    });

    await createWebPushSender(vapid, { agent }).send(subscription, payload);

    expect(received).toHaveLength(1);
    const [request] = received;
    expect(request.path).toBe("/push/device-1");
    expect(request.headers["content-encoding"]).toBe("aes128gcm");
    expect(request.headers.ttl).toBe(String(24 * 60 * 60));
    expect(request.body.toString("utf8")).not.toContain("Alice");

    const decrypted = ece.decrypt(request.body, {
      version: "aes128gcm",
      privateKey: ecdh,
      authSecret,
    });
    expect(JSON.parse(decrypted.toString("utf8"))).toEqual(JSON.parse(payload));

    const jwt = verifyVapidJwt(String(request.headers.authorization));
    expect(jwt.valid).toBe(true);
    expect(jwt.k).toBe(vapid.publicKey);
    expect(jwt.header).toMatchObject({ alg: "ES256", typ: "JWT" });
    expect(jwt.claims).toMatchObject({ aud: origin, sub: vapid.subject });
    expect(jwt.claims.exp).toBeGreaterThan(Date.now() / 1000);
  });

  it.each([404, 410, 500])(
    "rejects with the push service's status %i",
    async (status) => {
      answer = status;
      const { subscription } = subscriber();

      const sent = createWebPushSender(vapid, { agent }).send(
        subscription,
        "{}",
      );

      await expect(sent).rejects.toBeInstanceOf(PushSendError);
      await expect(sent).rejects.toMatchObject({ statusCode: status });
    },
  );

  it("rejects without a status when the push service is unreachable", async () => {
    const { subscription } = subscriber();

    const sent = createWebPushSender(vapid, { agent }).send(
      { ...subscription, endpoint: "https://127.0.0.1:9/push/device-1" },
      "{}",
    );

    await expect(sent).rejects.toMatchObject({ statusCode: null });
  });
});
