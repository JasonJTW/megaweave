"use client";

import React, { createContext, useContext, useEffect } from "react";
import useSWR, { useSWRConfig } from "swr";
import { api } from "@/lib/api";
import { syncAppBadge, unreadChanged } from "@/lib/push";
import { useSocket } from "@/hooks/useSocket";
import toast from "react-hot-toast";
import { useTranslations } from "next-intl";
import { useNavbar } from "./NavBarContext";
import { notificationText } from "@/utils/notificationText";
import {
  NOTIFICATIONS_KEY,
  updateCached,
  withAllNotificationsRead,
  withNotification,
  withNotificationRead,
  type NotificationItem,
  type NotificationList,
} from "@/lib/inbox";

import { useUser } from "./UserContext";

interface NotificationContextType {
  notifications: NotificationItem[];
  unreadCount: number;
  loading: boolean;
  markAsRead: (id: number) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  refreshNotifications: () => Promise<void>;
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

  // 3. Use SWR for Notifications
  const {
    data,
    isLoading,
    mutate: mutateNotifications,
  } = useSWR<NotificationList>(userId ? NOTIFICATIONS_KEY : null, {
    revalidateOnFocus: true,
    dedupingInterval: 5000,
  });
  const { cache, mutate } = useSWRConfig();

  const notifications = data?.notifications || [];
  const unreadCount = data?.unreadCount !== undefined ? data.unreadCount : 0;

  // Loading is true only if we are initial fetching user OR if SWR is initial loading (and user exists)
  // SWR's isLoading is true when there is no data and request is validating.
  // If key is null (userId null), isLoading is false.
  const loading = isUserFetching || (userId !== null && isLoading);

  // Wrapper for refresh to match context interface
  const refreshNotifications = async () => {
    await mutateNotifications();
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

      updateCached(
        { cache, mutate },
        NOTIFICATIONS_KEY,
        withNotification(newNotif),
      );
      void syncAppBadge(); // The app icon badge counts it too (#365)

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
  }, [socket, showNavbar, cache, mutate, t]);

  // 5. Actions
  const markAsRead = async (id: number) => {
    // Optimistic update
    updateCached(
      { cache, mutate },
      NOTIFICATIONS_KEY,
      withNotificationRead(id),
    );

    try {
      await api(`/api/notifications/${id}/read`, { method: "PATCH" });
      unreadChanged();
      // Optionally revalidate here to ensure sync
      mutateNotifications();
    } catch (error) {
      console.error("Failed to mark as read", error);
      // Revert on error? For now, keep simple.
      mutateNotifications();
    }
  };

  const markAllAsRead = async () => {
    // Optimistic update
    updateCached(
      { cache, mutate },
      NOTIFICATIONS_KEY,
      withAllNotificationsRead,
    );

    try {
      await api("/api/notifications/read-all", { method: "PUT" });
      unreadChanged();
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
        markAsRead,
        markAllAsRead,
        refreshNotifications,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
};
