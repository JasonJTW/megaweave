"use client";

import { useEffect } from "react";
import { useUser } from "@/app/contexts/UserContext";
import { bindPushDeviceToUser, registerPushServiceWorker } from "@/lib/push";

//* 註冊推播用的 service worker（public/sw.js），並把仍有訂閱的這台裝置綁到目前登入的帳號
export default function PushServiceWorker() {
  const { user } = useUser();
  const userId = user?.userId;

  useEffect(() => {
    void registerPushServiceWorker();
  }, []);

  useEffect(() => {
    if (userId !== undefined) void bindPushDeviceToUser();
  }, [userId]);

  return null;
}
