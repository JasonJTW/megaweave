import { z } from "zod";
export const userRoles = ["user", "admin", "contributor"] as const;
export type UserRole = (typeof userRoles)[number];

export const sessionSchema = z.object({
  userId: z.number(),
  role: z.enum(userRoles),
  //* The display name (custom_name first), which never went through signup's length rule:
  //* a stricter minimum here locks an existing user out of signing in
  username: z.string().min(1),
  email: z.email(),
  provider: z.string().optional(),
  avatar_url: z.url().optional().nullable(),
  avatar_key: z.string().optional().nullable(),
  public_id: z.string(),
  joined_at: z.coerce.date(),
});

export type UserSession = z.infer<typeof sessionSchema>;
