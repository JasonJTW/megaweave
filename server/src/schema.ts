import { z } from "zod";
export const userRoles = ["user", "admin", "contributor"] as const;
export type UserRole = (typeof userRoles)[number];

//* Whether the account's login email is proven to be its own: "restricted" can't act towards
//* others until it is, "unverified" (an account from before that rule) is only reminded
export const emailStatuses = ["verified", "unverified", "restricted"] as const;
export type EmailStatus = (typeof emailStatuses)[number];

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
  //* For the client's reminder only; what is allowed is decided from the database
  //* (emailOwnership.ts). As of the sign-in: only "verified" is final, and
  //* /api/currentUser asks the database for the rest
  email_status: z.enum(emailStatuses).optional(),
});

export type UserSession = z.infer<typeof sessionSchema>;
