import type { Readable } from "node:stream";
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import dotenv from "dotenv";
import { MAX_IMAGE_UPLOAD_BYTES } from "../queue/concurrency";

dotenv.config();

export type ImageSize = "thumb" | "medium" | "original";

export interface ImageStorage {
  upload(
    buffer: Buffer,
    folder: string,
    fileName: string,
    contentType?: string,
  ): Promise<{ key: string; url: string }>;
  delete(fileKeys: string[]): Promise<void>;
  getUrl(s3Key?: string | null, size?: ImageSize): string;
  /**
   * The URL accepts exactly `contentLength` bytes, and more than 10 MB is never signed. Omit the
   * length only for a trusted caller: S3 then takes any size.
   */
  getPresignedUploadUrl(
    key: string,
    contentType: string,
    expiresInSeconds?: number,
    contentLength?: number,
  ): Promise<string>;
  /** The stored object's byte length, without downloading it */
  getObjectSize(key: string): Promise<number>;
  getObjectBuffer(key: string, maxBytes?: number): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
}

export class S3ImageStorage implements ImageStorage {
  private s3Client: S3Client;
  private bucketName: string;
  private stagingBucketName: string;
  private destinationBucket: string;
  private cloudfrontUrl: string;

  constructor() {
    // Bucket 名稱一律由環境變數提供；不放預設值，避免漏設時安靜寫入非預期的 bucket。
    this.bucketName = process.env.BUCKET_NAME || "";
    this.stagingBucketName = process.env.STAGING_BUCKET_NAME || "";
    this.destinationBucket = process.env.DESTINATION_BUCKET || "";
    this.cloudfrontUrl = process.env.CLOUDFRONT_URL || "";

    this.s3Client = new S3Client({
      region: process.env.BUCKET_REGION,
      credentials: {
        accessKeyId: process.env.ACCESS_KEY || "",
        secretAccessKey: process.env.SECRET_ACCESS_KEY || "",
      },
    });
  }

  async upload(
    buffer: Buffer,
    folder: string,
    fileName: string,
    contentType: string = "image/webp",
  ): Promise<{ key: string; url: string }> {
    const key = `${folder}/${fileName}`;
    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: key,
      Body: buffer,
      ContentType: contentType,
    });

    await this.s3Client.send(command);
    return {
      key,
      url: this.getUrl(key, "original"),
    };
  }

  async getPresignedUploadUrl(
    key: string,
    contentType: string,
    expiresInSeconds: number = 300,
    contentLength?: number,
  ): Promise<string> {
    if (contentLength !== undefined && contentLength > MAX_IMAGE_UPLOAD_BYTES) {
      throw new Error(`Upload exceeds ${MAX_IMAGE_UPLOAD_BYTES} bytes`);
    }
    const targetBucket = key.startsWith("staging/")
      ? this.stagingBucketName
      : this.bucketName;
    const command = new PutObjectCommand({
      Bucket: targetBucket,
      Key: key,
      ContentType: contentType,
      ContentLength: contentLength,
    });
    return getSignedUrl(this.s3Client, command, {
      expiresIn: expiresInSeconds,
      ...(contentLength !== undefined && {
        signableHeaders: new Set(["content-length", "content-type"]),
      }),
    });
  }

  async getObjectSize(key: string): Promise<number> {
    const targetBucket = key.startsWith("staging/")
      ? this.stagingBucketName
      : this.bucketName;
    const { ContentLength } = await this.s3Client.send(
      new HeadObjectCommand({ Bucket: targetBucket, Key: key }),
    );
    if (ContentLength === undefined) {
      throw new Error(`S3 object ${key} has no content length`);
    }
    return ContentLength;
  }

  async getObjectBuffer(key: string, maxBytes?: number): Promise<Buffer> {
    const targetBucket = key.startsWith("staging/")
      ? this.stagingBucketName
      : this.bucketName;
    const command = new GetObjectCommand({
      Bucket: targetBucket,
      Key: key,
    });
    const response = await this.s3Client.send(command);
    if (!response.Body) {
      throw new Error(`S3 object ${key} has no body`);
    }
    if (maxBytes === undefined) {
      const byteArray = await response.Body.transformToByteArray();
      return Buffer.from(byteArray);
    }
    const body = response.Body as Readable;
    if (
      response.ContentLength !== undefined &&
      response.ContentLength > maxBytes
    ) {
      body.destroy();
      throw new Error(`S3 object exceeds ${maxBytes} bytes`);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    // Checking ContentLength alone is insufficient: cap the bytes actually received.
    for await (const chunk of body) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk as Uint8Array);
      total += buffer.length;
      if (total > maxBytes)
        throw new Error(`S3 object exceeds ${maxBytes} bytes`);
      chunks.push(buffer);
    }
    return Buffer.concat(chunks, total);
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.s3Client.send(
        new HeadObjectCommand({
          Bucket: this.bucketName,
          Key: key,
        }),
      );
      return true;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        (error.name === "NotFound" || error.$metadata.httpStatusCode === 404)
      ) {
        return false;
      }
      throw error;
    }
  }

  async delete(fileKeys: string[]): Promise<void> {
    if (!this.bucketName) {
      console.error("S3ImageStorage.delete: BUCKET_NAME not set");
      return;
    }
    if (!fileKeys || fileKeys.length === 0) return;

    const deletePromises = fileKeys.map(async (key) => {
      try {
        const targetBucket = key.startsWith("staging/")
          ? this.stagingBucketName
          : key.startsWith("thumbnails/")
            ? this.destinationBucket
            : this.bucketName;
        const deleteCommand = new DeleteObjectCommand({
          Bucket: targetBucket,
          Key: key,
        });
        await this.s3Client.send(deleteCommand);
        console.log(`Successfully deleted from ${targetBucket}: ${key}`);
      } catch (error) {
        console.error(`Failed to delete ${key}:`, error);
      }
    });

    await Promise.all(deletePromises);
  }

  getUrl(s3Key?: string | null, size: ImageSize = "original"): string {
    if (!s3Key) return "";
    if (size === "original") {
      return this.cloudfrontUrl ? `${this.cloudfrontUrl}/${s3Key}` : s3Key;
    }

    const segments = s3Key.split("/");
    const category = segments[0];
    const rest = segments.slice(1);
    const filename = (rest[rest.length - 1] ?? s3Key).replace(
      /\.[^.]+$/,
      ".webp",
    );
    const subDirs = rest.slice(0, -1);

    const thumbKey = ["thumbnails", category, size, ...subDirs, filename].join(
      "/",
    );
    return this.cloudfrontUrl ? `${this.cloudfrontUrl}/${thumbKey}` : thumbKey;
  }
}

export class InMemoryImageStorage implements ImageStorage {
  private storage = new Map<string, Buffer>();
  public baseUrl: string;

  constructor(baseUrl: string = "https://cdn.example.com") {
    this.baseUrl = baseUrl;
  }

  async upload(
    buffer: Buffer,
    folder: string,
    fileName: string,
  ): Promise<{ key: string; url: string }> {
    const key = `${folder}/${fileName}`;
    this.storage.set(key, buffer);
    return {
      key,
      url: this.getUrl(key, "original"),
    };
  }

  async getPresignedUploadUrl(
    key: string,
    _contentType: string,
    _expiresInSeconds: number = 300,
  ): Promise<string> {
    return `${this.baseUrl}/mock-upload/${key}`;
  }

  async getObjectSize(key: string): Promise<number> {
    return (await this.getObjectBuffer(key)).length;
  }

  async getObjectBuffer(key: string, maxBytes?: number): Promise<Buffer> {
    const buffer = this.storage.get(key);
    if (!buffer) {
      throw new Error(`Object not found in memory storage: ${key}`);
    }
    if (maxBytes !== undefined && buffer.length > maxBytes) {
      throw new Error(`Image exceeds ${maxBytes} bytes`);
    }
    return buffer;
  }

  async exists(key: string): Promise<boolean> {
    return this.storage.has(key);
  }

  setFile(key: string, buffer: Buffer): void {
    this.storage.set(key, buffer);
  }

  async delete(fileKeys: string[]): Promise<void> {
    for (const key of fileKeys) {
      this.storage.delete(key);
    }
  }

  getUrl(s3Key?: string | null, size: ImageSize = "original"): string {
    if (!s3Key) return "";
    if (size === "original") {
      return `${this.baseUrl}/${s3Key}`;
    }

    const segments = s3Key.split("/");
    const category = segments[0];
    const rest = segments.slice(1);
    const filename = (rest[rest.length - 1] ?? s3Key).replace(
      /\.[^.]+$/,
      ".webp",
    );
    const subDirs = rest.slice(0, -1);

    const thumbKey = ["thumbnails", category, size, ...subDirs, filename].join(
      "/",
    );
    return `${this.baseUrl}/${thumbKey}`;
  }

  hasFile(key: string): boolean {
    return this.storage.has(key);
  }
}

export const defaultImageStorage = new S3ImageStorage();
