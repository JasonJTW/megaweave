"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import useSWR from "swr";
import { api } from "@/lib/api";
import { useSocket } from "@/hooks/useSocket";
import toast from "react-hot-toast";
import { useTranslations } from "next-intl";
import { useNavbar } from "./NavBarContext";
import {
  notificationText,
  type NotificationType,
} from "@/utils/notificationText";

import { useUser } from "./UserContext";

export interface NotificationItem {
  id: number;
  type: NotificationType;
  title: string;
  content: string;
  params?: Record<string, unknown> | null;
  link?: string;
  is_read: boolean;
  created_at: string;
  sender_name?: string;
  sender_avatar?: string;
}

interface NotificationContextType {
  notifications: NotificationItem[];
  unreadCount: number;
  loading: boolean;
  /** The Notifications loaded successfully at least once (unreadCount is real, not a default 0) */
  loaded: boolean;
  markAsRead: (id: number) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  /** Reloads the Notifications; resolves with the fresh unread count (undefined when not loaded) */
  refreshNotifications: () => Promise<number | undefined>;
}

const NotificationContext = createContext<NotificationContextType | undefined>(
  undefined,
);

export const useNotification = () => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error(
      "useNotification must be used within a NotificationProvider",
    );
  }
  return context;
};

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  // Consume Navbar context
  const { showNavbar } = useNavbar();
  // Consume User context
  const { user, loading: isUserLoading } = useUser();

  const userId = user?.userId || null;
  const isUserFetching = isUserLoading;

  // 2. Setup Socket
  const { socket } = useSocket();
  const t = useTranslations("Notifications");

  //* 真的從 server 載入過才算 loaded：第一次載入前 socket 的通知只會造出不完整的快取
  const [fetchedFor, setFetchedFor] = useState<typeof userId>(null);

  // 3. Use SWR for Notifications
  const {
    data,
    isLoading,
    mutate: mutateNotifications,
  } = useSWR<{
    notifications: NotificationItem[];
    unreadCount: number;
  }>(userId ? "/api/notifications" : null, {
    revalidateOnFocus: true,
    dedupingInterval: 5000,
    onSuccess: () => setFetchedFor(userId),
  });

  const notifications = data?.notifications || [];
  const unreadCount = data?.unreadCount !== undefined ? data.unreadCount : 0;

  // Loading is true only if we are initial fetching user OR if SWR is initial loading (and user exists)
  // SWR's isLoading is true when there is no data and request is validating.
  // If key is null (userId null), isLoading is false.
  const loading = isUserFetching || (userId !== null && isLoading);

  // Wrapper for refresh to match context interface
  const refreshNotifications = async () => {
    const fresh = await mutateNotifications();
    return fresh?.unreadCount;
  };

  // 4. Socket Listener
  useEffect(() => {
    if (!socket) return;

    const handleNewNotification = (
      data: Omit<NotificationItem, "is_read"> & { created_at?: string },
    ) => {
      const newNotif: NotificationItem = {
        ...data,
        created_at: data.created_at || new Date().toISOString(),
        is_read: false,
      };

      // Optimistic update via SWR
      mutateNotifications(
        (
          prevData:
            | { notifications: NotificationItem[]; unreadCount: number }
            | undefined,
        ) => {
          const currentList = prevData?.notifications || [];
          const currentCount = prevData?.unreadCount || 0;

          return {
            notifications: [newNotif, ...currentList],
            unreadCount: currentCount + 1,
          };
        },
        false,
      ); // false = do not revalidate immediately

      // Auto-show navbar and toast
      showNavbar();
      toast.success(
        notificationText(t, newNotif).title || t("newNotification"),
      );
    };

    socket.on("new_notification", handleNewNotification);

    return () => {
      socket.off("new_notification", handleNewNotification);
    };
  }, [socket, showNavbar, mutateNotifications, t]);

  // 5. Actions
  const markAsRead = async (id: number) => {
    // Optimistic update
    mutateNotifications(
      (
        prevData:
          | { notifications: NotificationItem[]; unreadCount: number }
          | undefined,
      ) => {
        if (!prevData) return undefined;
        return {
          ...prevData,
          notifications: prevData.notifications.map((n: NotificationItem) =>
            n.id === id ? { ...n, is_read: true } : n,
          ),
          unreadCount: Math.max(0, (prevData.unreadCount || 0) - 1),
        };
      },
      false,
    );

    try {
      await api(`/api/notifications/${id}/read`, {
        method: "PATCH",
      });
      // Optionally revalidate here to ensure sync
      mutateNotifications();
    } catch (error) {
      console.error("Failed to mark as read", error);
      // Revert on error? For now, keep simple.
      mutateNotifications();
    }
  };

  const markAllAsRead = async () => {
    // Optimistic
    mutateNotifications(
      (
        prevData:
          | { notifications: NotificationItem[]; unreadCount: number }
          | undefined,
      ) => {
        if (!prevData) return undefined;
        return {
          ...prevData,
          notifications: prevData.notifications.map((n: NotificationItem) => ({
            ...n,
            is_read: true,
          })),
          unreadCount: 0,
        };
      },
      false,
    );

    try {
      await api("/api/notifications/read-all", {
        method: "PUT",
      });
      toast.success(t("markedAllRead"));
      mutateNotifications();
    } catch (error) {
      console.error("Failed to mark all read", error);
      toast.error(t("markAllReadFailed"));
      mutateNotifications();
    }
  };

  return (
    <NotificationContext.Provider
      value={{
        notifications,
        unreadCount,
        loading,
        loaded: userId !== null && fetchedFor === userId && data !== undefined,
        markAsRead,
        markAllAsRead,
        refreshNotifications,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
};
