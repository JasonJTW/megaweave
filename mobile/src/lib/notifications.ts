import { useCallback, useEffect } from "react";
import useSWR from "swr";
import { useTranslations } from "use-intl";

import { useToast } from "@/components/toast";
import { useDisplayName } from "@/i18n/display";
import { apiGet, apiPatch, apiPut } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useSocket } from "@/lib/socket";

// The params each type's sentence needs (client/utils/notificationText.ts). The types must
// match RENDERED_NOTIFICATION_TYPES on the server; notifications.test.tsx checks it.
export const REQUIRED_PARAMS = {
  LIKE: ["actorName", "postTitle"],
  COMMENT: ["actorName", "postTitle"],
  COMMENT_REPLY: ["actorName"],
  WEAVE_REQUESTED: ["actorName", "postTitle"],
  WEAVE_APPROVED: ["actorName", "postTitle"],
  WEAVE_DECLINED: ["actorName", "postTitle"],
  WEAVE_WITHDRAWN: ["actorName", "postTitle"],
  WEAVE_CANCELLED: ["actorName", "postTitle"],
  WEAVE_CONFIRMED: ["actorName", "postTitle"],
  WEAVE_COMPLETED: ["postTitle"],
  ORG_HANDOVER: ["unitName", "itemCount", "weaveCount"],
} as const satisfies Record<string, readonly string[]>;

type RenderedType = keyof typeof REQUIRED_PARAMS;

export type NotificationItem = {
  id: number;
  /** A RenderedType, ORDER_UPDATE, SYSTEM, or a type newer than this app. */
  type: string;
  /** Stored text; show `useNotificationText()` instead. */
  title: string;
  content: string;
  params?: Record<string, unknown> | null;
  link?: string | null;
  /** MySQL's 0/1 over HTTP, a boolean over the socket. */
  is_read: boolean | 0 | 1;
  created_at: string;
};

type Inbox = {
  /** The newest ones only, so unreadCount can be higher than what the list shows. */
  notifications: NotificationItem[];
  unreadCount: number;
};

function useInbox() {
  const auth = useAuth();
  const userId = auth.status === "signedIn" ? auth.user.userId : null;
  // The user id keeps one account's answer from ever reaching the next one.
  return useSWR<Inbox>(
    userId === null ? null : ["/api/notifications", userId],
    ([path]: [string]) => apiGet<Inbox>(path),
  );
}

function withRead(inbox: Inbox, id: number): Inbox {
  const unread = inbox.notifications.some((n) => n.id === id && !n.is_read);
  if (!unread) return inbox;
  return {
    notifications: inbox.notifications.map((n) =>
      n.id === id ? { ...n, is_read: true } : n,
    ),
    unreadCount: Math.max(0, inbox.unreadCount - 1),
  };
}

function withAllRead(inbox: Inbox): Inbox {
  return {
    notifications: inbox.notifications.map((n) => ({ ...n, is_read: true })),
    unreadCount: 0,
  };
}

function withArrival(inbox: Inbox, item: NotificationItem): Inbox {
  if (inbox.notifications.some((n) => n.id === item.id)) return inbox;
  return {
    notifications: [item, ...inbox.notifications],
    unreadCount: inbox.unreadCount + 1,
  };
}

/** The signed-in user's notifications, newest first. Signed out: empty, no requests. */
export function useNotifications() {
  const auth = useAuth();
  const { data, error, isLoading, mutate } = useInbox();
  const t = useTranslations("Notifications");
  const toast = useToast();

  /** Shows `change` at once, saves it, then takes the server's state. False if it failed. */
  const save = useCallback(
    async (change: (inbox: Inbox) => Inbox, write: () => Promise<unknown>) => {
      try {
        await mutate(() => write() as Promise<undefined>, {
          optimisticData: (committed?: Inbox, displayed?: Inbox) => {
            const current = displayed ?? committed;
            return (current && change(current)) as Inbox;
          },
          populateCache: false,
          rollbackOnError: true,
          revalidate: false,
        });
        return true;
      } catch (cause) {
        console.warn("Could not update the notifications", cause);
        return false;
      } finally {
        // Not SWR's `revalidate`: it skips it when another change came in meanwhile.
        void mutate();
      }
    },
    [mutate],
  );

  const markAsRead = useCallback(
    async (id: number) => {
      await save(
        (inbox) => withRead(inbox, id),
        () => apiPatch(`/api/notifications/${id}/read`),
      );
    },
    [save],
  );

  const markAllAsRead = useCallback(async () => {
    const saved = await save(withAllRead, () =>
      apiPut("/api/notifications/read-all"),
    );
    if (saved) toast(t("markedAllRead"));
    else toast(t("markAllReadFailed"), "error");
  }, [save, t, toast]);

  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);

  return {
    notifications: data?.notifications ?? [],
    loading: auth.status === "loading" || (isLoading && !error),
    /** The last fetch's error; `notifications` still holds what was fetched before it. */
    error: error as unknown,
    /** Never rejects: a failure shows up in `error`. */
    refresh,
    /** Neither of these rejects; a failed change is undone by refetching. */
    markAsRead,
    markAllAsRead,
  };
}

/** How many are unread, for the tab's badge; 0 while signed out or not loaded yet. */
export function useUnreadNotifications(): number {
  return useInbox().data?.unreadCount ?? 0;
}

/**
 * Words a notification in the reader's language from its type and params. Old ones without
 * params, and types this app does not know, show the text the server stored.
 */
export function useNotificationText() {
  const t = useTranslations("Notifications");
  const displayName = useDisplayName();
  return useCallback(
    ({ type, params, title, content }: NotificationItem) => {
      const stored = { title, content };
      if (!params || !Object.hasOwn(REQUIRED_PARAMS, type)) return stored;

      const event = type as RenderedType;
      const values: Record<string, string> = {};
      for (const key of REQUIRED_PARAMS[event]) {
        const value = params[key];
        if (typeof value !== "string" || value === "") return stored;
        values[key] = key === "actorName" ? displayName(value) : value;
      }
      return {
        title: t(`event.${event}.title`),
        content: t(`event.${event}.content`, values as never),
      };
    },
    [displayName, t],
  );
}

/**
 * Keeps the notifications live and announces new ones, whatever screen is open. Mount it
 * once, inside the socket, SWR and toast providers.
 */
export function NotificationsLive() {
  const socket = useSocket();
  const { mutate } = useInbox();
  const t = useTranslations("Notifications");
  const textOf = useNotificationText();
  const toast = useToast();

  useEffect(() => {
    if (!socket) return;

    const onConnect = () => void mutate();
    const onArrival = (item: NotificationItem) => {
      const arrived = {
        ...item,
        created_at: item.created_at ?? new Date().toISOString(),
        is_read: false,
      };
      // Always refetches too: this write makes SWR drop a fetch already under way, and
      // before the first one there is no list to add to (one made of just this item would
      // hide all the others).
      void mutate((inbox) => inbox && withArrival(inbox, arrived));
      toast(textOf(arrived).title || t("newNotification"));
    };

    socket.on("connect", onConnect);
    socket.on("new_notification", onArrival);
    return () => {
      socket.off("connect", onConnect);
      socket.off("new_notification", onArrival);
    };
  }, [mutate, socket, t, textOf, toast]);

  return null;
}
