import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { uploadImagesToS3Staging } from "@/services/imageUploadService";

describe("uploadImagesToS3Staging", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  //* The signed URL accepts only the declared number of bytes
  for (const category of ["posts", "messages"] as const) {
    it(`declares each image's byte length when uploading ${category}`, async () => {
      const stagingKey = `staging/${category}/photo`;
      const calls: { url: string; init?: RequestInit }[] = [];
      globalThis.fetch = async (input, init) => {
        calls.push({ url: String(input), init });
        return calls.length === 1
          ? Response.json({
              urls: [{ stagingKey, presignedUrl: "https://s3.test/upload" }],
            })
          : new Response(null, { status: 200 });
      };
      const blob = new Blob(["12345"], { type: "image/jpeg" });

      assert.deepEqual(
        await uploadImagesToS3Staging(
          [{ blob, filename: "photo.jpg" }],
          category,
        ),
        [stagingKey],
      );

      assert.match(
        calls[0].url,
        new RegExp(`/api/${category}/presigned-urls$`),
      );
      assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
        files: [{ filename: "photo.jpg", contentType: "image/jpeg", size: 5 }],
      });
      assert.equal(calls[1].init?.body, blob);
    });
  }
});
