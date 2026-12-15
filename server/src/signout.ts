import { asyncHandler } from "./utils/asyncHandler";
import { Request, Response, Router } from "express";
import { removeUserSession } from "./session";
import dotenv from "dotenv";
dotenv.config();
const router = Router();

router.post(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    await removeUserSession(req, res);
    return res.status(200).json({ message: "Sign out successful" });
  }),
);

export default router;
