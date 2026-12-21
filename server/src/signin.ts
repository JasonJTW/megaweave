import { asyncHandler } from "./utils/asyncHandler";
//* signin.ts

import { NextFunction, Request, Response, Router } from "express";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import dbPool from "./utils/db";
import { SigninUserSchema, SigninUserSchemaType } from "./validations";
import { verifyPassword } from "./passwordHasher";
import { createUserSession } from "./session";
import { UserSession } from "./schema";
import { OAuth2Client } from "google-auth-library";
import dotenv from "dotenv";
import { userRoles } from "./schema";
import { randomUUID } from "crypto";
import { authRateLimiter } from "./middleware/rateLimiter";
import { HttpError } from "./utils/httpError";
import {
  verifyFacebookLimitedToken,
  verifyFacebookToken,
} from "./services/facebookAuth";
import { z } from "zod";
dotenv.config();
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const router = Router();

// Apply tiered strict rate limiting to all auth signin routes
router.use(authRateLimiter);

/// env check
if (!GOOGLE_CLIENT_ID) {
  throw new Error("Missing required environment variable: GOOGLE_CLIENT_ID");
}

function parseProviders(providersData: unknown): string[] {
  // 如果是 null 或 undefined，返回空陣列
  if (!providersData) {
    return [];
  }

  // 如果已經是陣列，直接返回
  if (Array.isArray(providersData)) {
    return providersData;
  }

  // 如果是字串，嘗試解析
  if (typeof providersData === "string") {
    try {
      const parsed = JSON.parse(providersData);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      console.error("Error parsing providers JSON:", error);
      return [];
    }
  }

  // 其他情況返回空陣列
  console.warn("Unexpected providers data type:", typeof providersData);
  return [];
}

// 統一的用戶查找和更新函數
async function findOrCreateUser(
  email: string,
  provider: "native" | "google" | "facebook",
  providerData: {
    username?: string;
    googleId?: string;
    facebookId?: string;
    password?: string;
    salt?: string;
  },
): Promise<RowDataPacket> {
  // 1. 先查找是否已存在相同 email 的用戶
  const findQuery = `
    SELECT u.*, up.custom_name 
    FROM users u 
    LEFT JOIN user_profiles up ON u.id = up.user_id 
    WHERE u.email = ?
  `;
  const [existingUsers] = await dbPool.execute<RowDataPacket[]>(findQuery, [
    email,
  ]);

  if (existingUsers.length > 0) {
    const existingUser = existingUsers[0];
    const [existingProfiles] = await dbPool.execute<RowDataPacket[]>(
      "SELECT * FROM user_profiles WHERE user_id = ?",
      [existingUser.id],
    );

    // 如果沒有 profile，創建一個
    if (existingProfiles.length === 0) {
      const insertProfileQuery = `
      INSERT INTO user_profiles (user_id, contact_email, custom_name) 
      VALUES (?, ?, ?)
    `;
      await dbPool.execute(insertProfileQuery, [
        existingUser.id,
        email,
        existingUser.username || email.split("@")[0],
      ]);
    }
    // 2. 用戶已存在，更新 provider 信息
    const providers: string[] = parseProviders(existingUser.providers);

    // 添加新的 provider（如果還沒有）
    if (!providers.includes(provider)) {
      providers.push(provider);
    }

    // 3. 更新用戶資料
    let updateQuery = "UPDATE users SET providers = ?";
    const updateValues: (string | null)[] = [JSON.stringify(providers)];

    // 根據 provider 類型更新相應字段
    if (
      provider === "google" &&
      providerData.googleId &&
      !existingUser.google_id
    ) {
      updateQuery += ", google_id = ?";
      updateValues.push(providerData.googleId);
    } else if (
      provider === "facebook" &&
      providerData.facebookId &&
      !existingUser.facebook_id
    ) {
      updateQuery += ", facebook_id = ?";
      updateValues.push(providerData.facebookId);
    } else if (
      provider === "native" &&
      providerData.password &&
      !existingUser.password
    ) {
      updateQuery += ", password = ?, salt = ?";
      updateValues.push(providerData.password, providerData.salt ?? null);
    }

    updateQuery += " WHERE email = ?";
    updateValues.push(email);

    await dbPool.execute(updateQuery, updateValues);

    // 返回更新後的用戶資料
    const [updatedUsers] = await dbPool.execute<RowDataPacket[]>(findQuery, [
      email,
    ]);
    if (updatedUsers.length === 0) {
      throw new Error("User not found after update");
    }
    const retUser = updatedUsers[0];
    if (retUser.custom_name && retUser.custom_name.trim()) {
      retUser.username = retUser.custom_name.trim();
    }
    return retUser;
  } else {
    // 4. 用戶不存在，創建新用戶
    const insertUsersQuery = `
      INSERT INTO users (email, username, password, salt, google_id, facebook_id, providers, role, public_id) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const public_id = randomUUID();

    const insertUsersValues = [
      email,
      providerData.username || email.split("@")[0], // 默認用戶名
      providerData.password || null,
      providerData.salt || null,
      providerData.googleId || null,
      providerData.facebookId || null,
      JSON.stringify([provider]),
      userRoles[0], // default role is 'user'
      public_id,
    ];

    const insertProfileQuery = `INSERT INTO user_profiles (user_id, contact_email, custom_name) VALUES (?, ?, ?)`;
    const connection = await dbPool.getConnection();
    try {
      await connection.beginTransaction();
      const userResult = await connection.execute<ResultSetHeader>(
        insertUsersQuery,
        insertUsersValues,
      );
      const userId = (userResult[0] as ResultSetHeader).insertId;
      const insertProfileValues = [
        userId,
        email,
        providerData.username || email.split("@")[0],
      ];
      await connection.execute<ResultSetHeader>(
        insertProfileQuery,
        insertProfileValues,
      );
      // 返回新創建的用戶
      const [newUsers] = await connection.execute<RowDataPacket[]>(
        `SELECT u.*, up.custom_name 
         FROM users u 
         LEFT JOIN user_profiles up ON u.id = up.user_id 
         WHERE u.id = ?`,
        [userId],
      );
      await connection.commit();
      const retUser = newUsers[0];
      if (retUser.custom_name && retUser.custom_name.trim()) {
        retUser.username = retUser.custom_name.trim();
      }
      return retUser;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

// Native sign in
router.post(
  "/",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    console.log("API signin called");
    const user = {
      email: req.body.email,
      password: req.body.password,
    };

    // 1. 驗證輸入
    let validationResult: SigninUserSchemaType | undefined;
    try {
      validationResult = SigninUserSchema.parse(user);
    } catch (error) {
      console.error("signin validation error: ", error);
      return next(error);
    }

    if (!validationResult) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid input"));
    }

    // 2. 查找用戶
    const query = `
      SELECT u.*, up.custom_name 
      FROM users u 
      LEFT JOIN user_profiles up ON u.id = up.user_id 
      WHERE u.email = ?
    `;
    const [rows] = await dbPool.execute<RowDataPacket[]>(query, [user.email]);

    if (rows.length === 0) {
      return next(
        new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password"),
      );
    }

    const foundUser = rows[0];
    // 3. 檢查用戶是否支持 native 登入
    const userProviders: string[] = parseProviders(foundUser.providers);
    // 檢查是否支持 native 登入
    const hasPasswordCredentials = Boolean(
      foundUser.password && foundUser.salt,
    );
    if (!userProviders.includes("native") && !hasPasswordCredentials) {
      // 取得用戶支持的登入方式（品牌名不翻譯，直接帶進 client 的翻譯字串）
      const providerNames: Record<string, string> = {
        google: "Google",
        facebook: "Facebook",
      };
      const availableProviders = userProviders
        .filter((p) => p !== "native")
        .map((p) => providerNames[p] ?? p);
      const providers =
        availableProviders.length > 0
          ? availableProviders.join(" / ")
          : "Google / Facebook";

      return next(
        new HttpError(
          400,
          "USE_SOCIAL_SIGNIN",
          `This email is registered with ${providers}. Please use ${providers} to sign in.`,
          { providers },
        ),
      );
    }

    // providers 有 native 但缺密碼資料（資料不一致），視為登入失敗
    if (!hasPasswordCredentials) {
      return next(
        new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password"),
      );
    }

    // 4. 驗證密碼
    const isCorrectPassword = await verifyPassword(
      user.password,
      foundUser.salt,
      foundUser.password,
    );

    if (!isCorrectPassword) {
      return next(
        new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password"),
      );
    }

    // 5. 創建 session
    const validUser: UserSession = {
      username:
        (foundUser.custom_name && foundUser.custom_name.trim()) ||
        foundUser.username,
      email: foundUser.email,
      role: foundUser.role,
      userId: Number(foundUser.id),
      provider: "native",
      avatar_url: foundUser.avatar_url || null,
      avatar_key: foundUser.avatar_key || null,
      public_id: foundUser.public_id,
      joined_at: foundUser.created_at,
    };

    //* token is null for the web client (it got cookies) and omitted from the response
    const token = await createUserSession(validUser, req, res);
    res
      .status(200)
      .json({ message: "Signin successful", ...(token && { token }) });
  }),
);

//* Google sign in

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

async function verifyGoogleCredential(credential: string) {
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID,
    });
    return ticket.getPayload();
  } catch (error) {
    //* 無效 / 過期的 credential 是可預期錯誤，跟 Facebook 一樣回 401
    console.error("Google credential verification failed:", error);
    throw new HttpError(
      401,
      "INVALID_SOCIAL_TOKEN",
      "Invalid Google credential",
    );
  }
}

router.post(
  "/google",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    console.log("API signin with Google called");
    const { credential } = req.body;

    if (!credential) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Credential is required"),
      );
    }

    const googleUser = await verifyGoogleCredential(credential);

    if (!googleUser || !googleUser.email) {
      return next(new HttpError(400, "INVALID_REQUEST", "Invalid Google user"));
    }

    // 檢查必要的 Google 用戶資料
    if (!googleUser.sub) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Invalid Google user ID"),
      );
    }

    // 使用統一函數處理用戶
    const user = await findOrCreateUser(googleUser.email, "google", {
      username: googleUser.name,
      googleId: googleUser.sub,
    });

    const googleUserSession: UserSession = {
      username: user.username,
      email: user.email,
      role: user.role,
      userId: user.id,
      provider: "google",
      avatar_url: user.avatar_url ?? null,
      avatar_key: user.avatar_key ?? null,
      public_id: user.public_id,
      joined_at: user.created_at,
    };

    const token = await createUserSession(googleUserSession, req, res);
    return res
      .status(200)
      .json({ message: "Google sign in successful", ...(token && { token }) });
  }),
);

// Facebook sign in
//* The web SDK and a classic iOS login send a Graph `accessToken`; an iOS Limited Login
// sends its OIDC `authenticationToken`. Exactly one of them, as in the OpenAPI `oneOf`.
const facebookSigninSchema = z.union([
  z.object({
    accessToken: z.string().min(1),
    authenticationToken: z.never().optional(),
  }),
  z.object({
    authenticationToken: z.string().min(1),
    accessToken: z.never().optional(),
  }),
]);

router.post(
  "/facebook",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const payload = facebookSigninSchema.safeParse(req.body);

    if (!payload.success) {
      return next(
        new HttpError(400, "INVALID_REQUEST", "Access token is required"),
      );
    }

    const verification =
      payload.data.accessToken !== undefined
        ? await verifyFacebookToken(payload.data.accessToken)
        : await verifyFacebookLimitedToken(payload.data.authenticationToken);
    if (!verification.ok && verification.reason === "unavailable") {
      return next(
        new HttpError(
          503,
          "SERVICE_UNAVAILABLE",
          "Facebook sign in is unavailable",
        ),
      );
    }

    if (!verification.ok || !verification.user.email) {
      return next(
        new HttpError(
          401,
          "INVALID_SOCIAL_TOKEN",
          "Invalid Facebook token or email not provided",
        ),
      );
    }

    const facebookUser = verification.user;

    // 使用統一函數處理用戶
    const user = await findOrCreateUser(verification.user.email, "facebook", {
      username: facebookUser.name,
      facebookId: facebookUser.id,
    });

    const facebookUserSession: UserSession = {
      username: user.username,
      email: user.email,
      role: user.role,
      userId: Number(user.id),
      provider: "facebook",
      avatar_url: user.avatar_url || null,
      avatar_key: user.avatar_key || null,
      public_id: user.public_id,
      joined_at: user.created_at,
    };

    const token = await createUserSession(facebookUserSession, req, res);
    return res.status(200).json({
      message: "Facebook sign in successful",
      ...(token && { token }),
    });
  }),
);

export default router;
