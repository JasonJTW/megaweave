//* signup.ts
import express, { Request, Response, Router } from "express";
import { asyncHandler } from "./utils/asyncHandler";
import { SignupUserSchema } from "./validations";
import { authRateLimiter } from "./middleware/rateLimiter";
import { registerNative } from "./services/accountService";
import { createUserSession } from "./session";

const router: Router = express.Router();

// Apply tiered strict rate limiting to all auth signup routes
router.use(authRateLimiter);

router.post(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const input = SignupUserSchema.parse(req.body);
    const { user, token } = await registerNative(input, async (user) => ({
      user,
      token: await createUserSession(user, req, res),
    }));
    res.status(200).json({
      message: "Signup successful!",
      user: {
        id: 0, // the numeric id stays internal
        username: user.username,
        email: user.email,
        public_id: user.public_id,
        created_at: user.joined_at,
      },
      ...(token && { token }),
    });
  }),
);

export default router;
