//* Client for the platform's /api/mirror (ADR 0015) and the public category list.

export interface MirroredSource {
  sourceId: string;
  sourceUrl: string;
  postId: string;
  sourceStatus: "open" | "closed";
  lastCheckedAt: string | null;
  mirroredAt: string;
}

export interface MirroredPostLocation {
  placeId: string;
  fullAddress: string;
  lat: number;
  lng: number;
  name?: string;
  url?: string;
  province?: string;
  city?: string;
  route?: string;
  zip?: string;
}

export interface MirrorPostBody {
  sourceUrl: string;
  /** The Source Post author's name, at most 100 characters */
  sourceAuthor?: string;
  title: string;
  content: string;
  type: "share" | "wish";
  categoryId: number;
  conditionLevel: number;
  stagingKeys?: string[];
  location?: MirroredPostLocation;
}

export interface Category {
  id: number;
  name_en: string;
  description: string | null;
}

export type ImageContentType = "image/jpeg" | "image/png" | "image/webp";

export class ApiError extends Error {
  status: number;
  code: string | undefined;

  constructor(status: number, code: string | undefined, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface MirrorApiOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
}

export class MirrorApi {
  #baseUrl: string;
  #token: string;
  #fetch: typeof fetch;

  constructor({ baseUrl, token, fetch: fetchImpl = fetch }: MirrorApiOptions) {
    this.#baseUrl = baseUrl;
    this.#token = token;
    this.#fetch = fetchImpl;
  }

  async #request<T>(method: string, pathname: string, body?: unknown, auth = true): Promise<{ status: number; data: T }> {
    const response = await this.#fetch(`${this.#baseUrl}${pathname}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(body !== undefined && { "Content-Type": "application/json" }),
        ...(auth && { Authorization: `Bearer ${this.#token}` }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      //* The platform's errors are { code, errorMessage } (server/src/utils/errorHandler.ts)
      const { code, errorMessage } = (data as { code?: string; errorMessage?: string } | null) ?? {};
      const message = errorMessage ?? text.slice(0, 200);
      throw new ApiError(response.status, code, `${method} ${pathname} → ${response.status} ${code ?? ""} ${message}`.trim());
    }
    return { status: response.status, data: data as T };
  }

  async listMirroredSince(since: Date): Promise<MirroredSource[]> {
    const query = new URLSearchParams({ mirroredSince: since.toISOString(), limit: "500" });
    return (await this.#request<{ sources: MirroredSource[] }>("GET", `/api/mirror/posts?${query}`)).data.sources;
  }

  async listDueForRecheck(limit: number): Promise<MirroredSource[]> {
    const query = new URLSearchParams({ due: "true", limit: String(limit) });
    return (await this.#request<{ sources: MirroredSource[] }>("GET", `/api/mirror/posts?${query}`)).data.sources;
  }

  /** Creates the Mirrored Post once; `created` is false when the Source Post was already mirrored */
  async mirror(sourceId: string, body: MirrorPostBody): Promise<{ created: boolean; source: MirroredSource }> {
    const { status, data } = await this.#request<{ source: MirroredSource }>("PUT", `/api/mirror/posts/${sourceId}`, body);
    return { created: status === 201, source: data.source };
  }

  async recordCheck(sourceId: string, sourceStatus: "open" | "closed"): Promise<MirroredSource> {
    return (await this.#request<{ source: MirroredSource }>("PATCH", `/api/mirror/posts/${sourceId}`, { sourceStatus })).data.source;
  }

  async createImageUploads(
    files: { filename: string; contentType: ImageContentType }[],
  ): Promise<{ stagingKey: string; presignedUrl: string }[]> {
    return (await this.#request<{ uploads: { stagingKey: string; presignedUrl: string }[] }>("POST", "/api/mirror/image-uploads", { files }))
      .data.uploads;
  }

  async upload(presignedUrl: string, bytes: Uint8Array<ArrayBuffer>, contentType: ImageContentType): Promise<void> {
    const response = await this.#fetch(presignedUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: bytes,
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new ApiError(response.status, undefined, `Image upload → ${response.status}`);
  }

  async listCategories(): Promise<Category[]> {
    const { data } = await this.#request<{ categories: Category[] }>("GET", "/api/categories", undefined, false);
    return data.categories.map(({ id, name_en, description }) => ({ id, name_en, description }));
  }
}
