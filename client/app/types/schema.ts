//* schema.ts

export interface LocationData {
  place_id?: string;
  location_name?: string;
  location_url?: string;
  province?: string;
  city?: string;
  route?: string;
  full_address?: string;
  zip_code?: string;
  lat?: number;
  lng?: number;
}

export interface Post extends LocationData {
  id: number;
  public_id: string;
  user_id: number;
  title: string;
  content: string;
  type: "wish" | "share" | "commons";
  status: "active" | "inactive";
  /** Mirrored Posts only: the Source Post on Facebook (ADR 0015) */
  source_url?: string | null;
  /** Mirrored Posts only: the Source Post's author, when it was read */
  source_author?: string | null;
  /** null for personal posts (ADR 0003) */
  org_id?: number | null;
  audience_tier?: "internal" | "members" | "public";
  tags?: string;
  category_id: number;
  condition_level: number;
  expires_at?: string;
  view_count: number;
  likes_count: number;
  hot_score?: number;
  is_liked?: boolean;
  created_at: string;
  updated_at: string;
  deleted_at?: string;
  username: string;
  category_name_en: string;
  condition_name?: string;
  s3_keys?: string[] | string;
  avatar_url?: string;
  items?: Item[];
  images?: { id: number; s3_key?: string; alt_text?: string }[];
  author_public_id: string;
  author_user_id: number;
}

export interface CreatePostFormData extends Partial<LocationData> {
  title: string;
  content: string;
  location: string;
  tags: string;
  categoryId: number | null;
  conditionLevel: number | null;
  type: Post["type"];
  status: Post["status"];
  items?: ItemInput[];
  zip?: string; // 相容別名
  expires_at?: Date;
}

export interface PostFormSubmitData extends Omit<CreatePostFormData, "type"> {
  categoryId: number;
  conditionLevel: number;
  newImages?: File[];
  deletedImageIds?: number[];
}

export interface Item {
  id: number;
  post_id: number;
  title: string;
  /** 手上庫存（交織完成才扣） */
  quantity: number;
  /** 已核准、尚未完成的交織預留的數量；可申請數量 = quantity - reserved_quantity */
  reserved_quantity?: number;
  created_at: string;
  updated_at: string;
}

export interface ItemInput {
  /** 既有物品的 id；編輯時帶回讓後端就地更新，新增的物品沒有 */
  id?: number;
  title: string;
  quantity: number | "";
}

// Reference data: the display name shown to the user comes from the translation
// catalogs keyed by id, with name_en as the fallback (see i18n/referenceNames.ts).
export interface Category {
  id: number;
  name_en: string;
  description: string;
  status: string;
  created_at: string;
  updated_at: string;
}

// Reference data keyed by level; `name` / `description` are the English source
// strings used as the fallback (see i18n/referenceNames.ts).
export interface Condition {
  id: number;
  level: number;
  name: string;
  description: string;
  status?: string;
  created_at?: string;
  updated_at?: string;
}

export interface Pagination {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  itemsPerPage: number;
}

export interface PostsResponse {
  posts: Post[];
  pagination: Pagination;
}

export interface Comment {
  id: number;
  item_id: number;
  username: string;
  content: string;
  created_at: string;
  user_id?: number;
  post_id: number;
}

export interface UserStats {
  postCount: number;
  weaveCount: number;
  points: number;
}

export interface Conversation {
  id: number;
  last_message_at: string;
  created_at: string;
  updated_at: string;
  other_public_id: string;
  other_username: string;
  other_avatar_url?: string;
  last_message_content?: string;
  last_message_attachment_count?: number;
  last_message_id?: number | null;
  unread_count: number;
}

export interface Attachment {
  id: number;
  message_id: number;
  file_url: string;
  file_type: "image" | "video" | "file";
  created_at: string;
}

export interface Message {
  id: number | string;
  conversation_id: number;
  sender_public_id: string;
  content: string;
  is_read: boolean;
  message_type?: string;
  metadata?: Record<string, unknown> | string;
  created_at: string;
  sender_name?: string;
  sender_avatar?: string;
  attachments?: Attachment[];
}

export interface User {
  userId: number;
  username: string;
  email: string;
  role: string;
  public_id: string;
  avatar_url?: string;
  avatar_key?: string;
}

/** 可用於 onLocationClick 的地理欄位鍵，直接從 Post 推導，不需手動維護 */
export type PostLocationField = Extract<
  keyof Post,
  "province" | "city" | "route" | "location_name"
>;
