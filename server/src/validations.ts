import { z } from "zod";

//* The width of user_profiles.custom_name, which holds the username of a new account
export const USERNAME_MAX_LENGTH = 30;

export const UserSchema = z.object({
  id: z.number().int().positive(),
  //* Counts characters, as MySQL and OpenAPI do; Zod's min and max count an emoji as 2
  username: z
    .string()
    .refine((name) => [...name].length >= 2, {
      message: "Username must be at least 2 characters",
    })
    .refine((name) => [...name].length <= USERNAME_MAX_LENGTH, {
      message: `Username must be at most ${USERNAME_MAX_LENGTH} characters`,
    }),
  email: z.string().email("Invalid email format"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  createdAt: z.date(),
  updatedAt: z.date(),
  role: z.enum(["admin", "user", "contributor"]),
});

//* Account language for server-generated text (emails); mirrors the client's routing locales
export const LOCALES = ["zh-TW", "en"] as const;
export type Locale = (typeof LOCALES)[number];

//* Schema for user signup, omitting (delete/skip) fields that are not required during signup
export const SignupUserSchema = UserSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  role: true,
}).extend({
  //* The page's language, for the emails that follow
  locale: z.enum(LOCALES).optional(),
});

export const SetPasswordSchema = UserSchema.pick({ password: true });

export const RequestPasswordResetSchema = UserSchema.pick({ email: true });

//* What the link in an email to the account carries (emailOwnership.ts)
export const EmailTokenSchema = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/),
});

//* The account a form was shown for; see PUT /api/me/password
export const ShownAccountSchema = z.object({ public_id: z.string().min(1) });

export const UpdateUserSchema = UserSchema.partial({
  username: true,
  email: true,
  password: true,
  createdAt: true,
  updatedAt: true,
}).required({
  id: true,
});

export const SigninUserSchema = UserSchema.omit({
  id: true,
  username: true,
  createdAt: true,
  updatedAt: true,
  role: true,
});

export type UserSchemaType = z.infer<typeof UserSchema>;
export type SignupUserSchemaType = z.infer<typeof SignupUserSchema>;
export type UpdateUserSchemaType = z.infer<typeof UpdateUserSchema>;
export type SigninUserSchemaType = z.infer<typeof SigninUserSchema>;

export const UpdateLocaleSchema = z.object({
  locale: z.enum(LOCALES),
});
