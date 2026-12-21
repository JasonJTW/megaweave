"use client";

import { Link, usePathname } from "@/i18n/navigation";
import { localizePath } from "@/i18n/routing";
import { useLocale, useTranslations } from "next-intl";
import React, { useEffect, useRef, useState } from "react";
import { useNavbar } from "../contexts/NavBarContext";
import { useConversations, useChatSocket } from "@/hooks/useChat";
import UserIcon from "./icons/UserIcon";
import TeamIcon from "./icons/TeamIcon";
import MenuIcon from "./icons/MenuIcon";
import DirectMessageIcon from "./icons/DirectMessageIcon";
import { VisuallyHidden } from "@radix-ui/react-visually-hidden";
import { useUser } from "../contexts/UserContext";
import NotificationIcon from "./icons/NotificationIcon";
import {
  // Info,
  // Mail,
  // GalleryHorizontalEnd,
  History,
  LogOut,
  SquarePlus,
  NewspaperIcon,
  Flame,
  Building2,
  ShieldCheck,
  HandHeart,
  Settings,
  // FileText,
} from "lucide-react";
import { useOrgNav } from "@/lib/orgApi";
import { orgNavHref } from "@/lib/orgAdminRules";
import { googleLogout } from "@react-oauth/google";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetTrigger,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  NavigationMenu,
  // NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  // NavigationMenuTrigger,
  navigationMenuTriggerStyle,
} from "@/components/ui/navigation-menu";
import { cn } from "@/lib/utils";
import { RefractiveNav } from "./Refractive.client";
import LanguageSwitcher from "./LanguageSwitcher";
// 型別定義
type MainNavigationItem = {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
};

type NavigationItem = {
  href: string;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  action?: "logout";
};

import { useNotification } from "../contexts/NotificationContext";
import WeavingIcon from "./icons/WeavingIcon";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import { api } from "@/lib/api";
import {
  appBadgeFrom,
  followSession,
  onAppBadgeSet,
  reconcileAppBadge,
  releasePushDevice,
  resumeAppBadge,
  showAppBadge,
  type LoadUnread,
  unreadSettled,
} from "@/lib/push";
import { ApiError } from "@/lib/apiError";
import type { Conversation } from "@/app/types/schema";

// cleaned up
const Navbar = () => {
  const { isNavbarVisible, isAtTop } = useNavbar();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);
  const pathname = usePathname();
  const locale = useLocale();
  const t = useTranslations("Navbar");
  const apiErrorMessage = useApiErrorMessage();
  const {
    unreadCount,
    loaded: notificationsLoaded,
    refreshNotifications,
  } = useNotification(); // Notifications

  // Listen for new messages globally
  useChatSocket(null);

  const {
    conversations,
    loaded: conversationsLoaded,
    mutate: mutateConversations,
  } = useConversations(); // Chat messages
  const { user, loading, error: userError, mutate } = useUser(); // Check if user is logged in

  //* App 圖示徽章跟著已讀更新（#327）：讀了 Notification（含全部已讀）或對話就重算
  //* 登出後（或 session 過期）清掉徽章；登入就恢復跟著未讀數
  //* currentUser 失敗（不是 401）時不知道是否登入：先別動徽章
  const session =
    loading || (!user && userError)
      ? "unknown"
      : user?.userId != null
        ? "signed-in"
        : "signed-out";
  useEffect(() => followSession(session), [session]);
  //* 兩邊都成功載入過才設定：載入失敗時的 0／空清單不代表沒有未讀
  const badgeCount = user
    ? appBadgeFrom(
        notificationsLoaded ? unreadCount : undefined,
        conversationsLoaded ? conversations : undefined,
      )
    : null;
  const badgeReady = badgeCount !== null;
  useEffect(() => {
    if (badgeCount !== null) void showAppBadge(badgeCount);
  }, [badgeCount]);
  //* Push 的數字是寄出時算的：晚到的 Push 可能蓋掉這裡已讀後的數字；
  //* 這裡的快取也可能比 Push 舊（新對話還不在清單裡），所以重新載入再設定
  //* 這個分頁以為已登出，但可能在別的視窗登入了：問 server，登入了就更新這裡的 session
  const stillSignedOut = useRef(async () => false);
  useEffect(() => {
    stillSignedOut.current = async () => {
      try {
        const { user: current } = await api<{ user: unknown }>(
          "/api/currentUser",
        );
        if (!current) return true;
        void mutate();
        return false;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return true;
        throw error;
      }
    };
  }, [mutate]);
  const revalidateUnread = useRef(async () => {});
  useEffect(() => {
    revalidateUnread.current = async () => {
      await unreadSettled();
      await Promise.all([refreshNotifications(), mutateConversations()]);
    };
  }, [refreshNotifications, mutateConversations]);
  const loadUnread = useRef<LoadUnread | null>(null);
  useEffect(() => {
    loadUnread.current = badgeReady
      ? async () => {
          //* 直接打 API：SWR 的重新驗證失敗時會回傳快取，那會蓋掉 Push 正確的數字。
          //* 失敗就丟出，reconcileAppBadge 保留 Push 的徽章。不動畫面的快取：
          //* 載入期間讀過的對話會被舊的回應蓋回未讀（快取由 socket 與 SWR 自己更新）
          const [notifications, fresh] = await Promise.all([
            api<{ notifications: unknown[]; unreadCount: number }>(
              "/api/notifications",
            ),
            api<{ conversations: Conversation[] }>(
              "/api/messages/conversations",
            ),
          ]);
          return {
            unreadNotifications: notifications.unreadCount,
            conversations: fresh.conversations,
          };
        }
      : null;
  }, [badgeReady]);
  useEffect(
    () =>
      onAppBadgeSet(() => {
        void reconcileAppBadge(loadUnread.current, stillSignedOut.current).then(
          () => {
            //* 讓畫面的快取也拿到 Push 帶來的新對話（socket 不會加入清單裡沒有的對話）；
            //* 等進行中的已讀送到 server 再重新驗證，回應才不會把它們變回未讀
            void revalidateUnread.current();
          },
        );
      }),
    [],
  );
  const { isMember, isOrgAdmin } = useOrgNav(Boolean(user));
  const isPlatformAdmin = user?.role === "admin";
  //* 組織入口（ADR 0003）：能管組織 → 組織後台；只是成員 → 組織頁；
  //* 還沒有任何組織的 Platform Admin → 開通組織
  const orgHref = orgNavHref({ isOrgAdmin, isMember, isPlatformAdmin });

  const handleSignOut = async () => {
    try {
      try {
        googleLogout();
      } catch (googleError) {
        console.warn("Error during Google logout:", googleError);
      }

      //* This device stops receiving the account's Pushes; needs the session, so before signout
      await releasePushDevice();

      try {
        await api("/api/signout", { method: "POST" });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          toast.error(t("notSignedIn"));
          return;
        }
        throw error;
      }

      await mutate({ user: null }, false);
      setIsMobileMenuOpen(false);
      window.location.href = localizePath(locale, "/");
    } catch (error) {
      console.error("Error signing out:", error);
      toast.error(apiErrorMessage(error, t("unexpectedError")));
      resumeAppBadge(); // Still signed in: the badge follows the unread counts again
    }
  };
  const messageUnreadCount = conversations.reduce(
    (acc, c) => acc + c.unread_count,
    0,
  );

  // 主要導航項目
  const mainNavItems: MainNavigationItem[] = [
    { href: "/tinder", label: t("tinder"), icon: Flame },
    ...(orgHref ? [{ href: orgHref, label: t("org"), icon: Building2 }] : []),
    ...(user
      ? [
          { href: "/messages", label: t("messages"), icon: DirectMessageIcon },
          {
            href: "/notifications",
            label: t("notifications"),
            icon: NotificationIcon,
          },
        ]
      : []),
    ...(!user ? [{ href: "/user", label: t("profile"), icon: UserIcon }] : []),
  ];

  // 下拉菜單項目
  // const teamMenuItems: NavigationItem[] = [
  //   {
  //     href: "/about",
  //     title: "Team Overview",
  //     description: "Meet our amazing team members",
  //     icon: TeamIcon,
  //   },
  //   {
  //     href: "/about",
  //     title: "Timeline",
  //     description: "Our timeline and milestones",
  //     icon: GalleryHorizontalEnd,
  //   },
  // ];

  //* mobile hamburger menu
  const mobileNavItems: NavigationItem[] = [
    {
      href: "/tinder",
      title: t("tinderFeed"),
      description: t("tinderDescription"),
      icon: Flame,
    },
    {
      href: "/user",
      title: t("profile"),
      description: t("profileDescription"),
      icon: UserIcon,
    },
    ...(isMember
      ? [
          {
            href: "/org",
            title: t("orgPage"),
            description: t("orgPageDescription"),
            icon: Building2,
          },
        ]
      : []),
    ...(isOrgAdmin
      ? [
          {
            href: "/org-admin",
            title: t("orgAdmin"),
            description: t("orgAdminDescription"),
            icon: Building2,
          },
        ]
      : []),
    ...(isPlatformAdmin
      ? [
          {
            href: "/admin/orgs",
            title: t("adminOrgs"),
            description: t("adminOrgsDescription"),
            icon: ShieldCheck,
          },
        ]
      : []),
    ...(user
      ? [
          {
            href: "/history",
            title: t("history"),
            description: t("historyDescription"),
            icon: History,
          },
          {
            href: "/settings",
            title: t("settings"),
            description: t("settingsDescription"),
            icon: Settings,
          },
        ]
      : []),
    {
      href: "/about",
      title: t("about"),
      description: t("aboutDescription"),
      icon: TeamIcon,
    },
    {
      href: "/support",
      title: t("support"),
      description: t("supportDescription"),
      icon: HandHeart,
    },
    {
      href: "/earthday",
      title: t("earthday"),
      description: t("earthdayDescription"),
      icon: NewspaperIcon,
    },
    {
      href: "/install",
      title: t("install"),
      description: t("installDescription"),
      icon: SquarePlus,
    },
    ...(user
      ? [
          {
            href: "#",
            title: t("signOut"),
            description: t("signOutDescription"),
            icon: LogOut,
            action: "logout" as const,
          },
        ]
      : []),
    // ...teamMenuItems,
    // {
    //   href: "/contact",
    //   title: "Contact",
    //   description: "Get in touch with us",
    //   icon: Mail,
    // },
  ];

  const isActivePath = (path: string) => {
    if (path === "/") {
      return pathname === path;
    }
    return pathname.startsWith(path);
  };

  if (pathname === "/earthday") return null;

  return (
    <>
      {/* 導航欄 */}
      <RefractiveNav
        refraction={{
          radius: 40,
          blur: 4,
          bezelWidth: 20,
        }}
        className={cn(
          "sticky left-0 right-0 top-0 transition-transform duration-300 ease-in-out",
          isMobileMenuOpen ? "z-[60]" : "z-50",
          isNavbarVisible ? "translate-y-0" : "-translate-y-full",
          isAtTop ? "bg-transparent" : "bg-primary-30/20 backdrop-blur-lg",
        )}
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-[50px]">
          <div className="flex h-20 items-center justify-between">
            {/* Logo */}
            <Link href="/" className="flex-shrink-0">
              <div className="flex items-center space-x-3 sm:space-x-5">
                <WeavingIcon
                  className={cn(
                    "hidden h-8 w-8 align-middle transition-colors duration-200 xl:block",
                    isMobileMenuOpen ? "text-white" : "text-primary",
                  )}
                />
                <div
                  className={cn(
                    "justify-self-center text-center font-ddin text-2xl font-bold transition-colors duration-200 sm:text-4xl",
                    isMobileMenuOpen ? "text-white" : "text-primary",
                  )}
                >
                  megaweaving
                </div>
              </div>
            </Link>

            {/* //* Right Side Actions (Mobile icons, Desktop Nav, Hamburger) */}
            <div
              className={cn(
                "flex items-center space-x-2 font-ddin transition-all duration-300 sm:space-x-4",
                isMobileMenuOpen
                  ? "pointer-events-none opacity-20 brightness-50"
                  : "opacity-100",
              )}
            >
              {/* //* mobile nav bar top item (Visible only on mobile) */}
              <div className="flex items-center space-x-3 sm:hidden">
                <Link href="/tinder" className="group relative">
                  <Flame className="h-[18px] w-[18px] text-orange-500 transition-colors hover:text-orange-600" />
                  <span className="sr-only">{t("tinder")}</span>
                </Link>

                {!user && (
                  <Link href="/user" className="">
                    <UserIcon className="h-[16px] w-[18px] text-megaweave-forest-dark" />
                    <span className="sr-only">{t("profile")}</span>
                  </Link>
                )}

                {user && (
                  <>
                    <Link href="/messages" className="group relative mr-2">
                      <DirectMessageIcon className="h-[16px] w-[18px] text-megaweave-forest-dark" />
                      <span className="sr-only">{t("messages")}</span>
                      {messageUnreadCount > 0 && (
                        <span className="absolute -right-1.5 -top-1.5 flex h-4 w-4 animate-in items-center justify-center rounded-full bg-blue-500 text-[10px] font-bold text-white shadow-sm duration-200 zoom-in">
                          {messageUnreadCount > 99 ? "99+" : messageUnreadCount}
                        </span>
                      )}
                    </Link>
                    <Link href="/notifications" className="group relative">
                      <NotificationIcon className="h-[16px] w-[18px] text-megaweave-forest-dark" />
                      <span className="sr-only">{t("notifications")}</span>
                      {unreadCount > 0 && (
                        <span className="absolute -right-1.5 -top-1.5 flex h-4 w-4 animate-in items-center justify-center rounded-full bg-red-500 text-[10px] font-bold text-white shadow-sm duration-200 zoom-in">
                          {unreadCount > 99 ? "99+" : unreadCount}
                        </span>
                      )}
                    </Link>
                  </>
                )}
              </div>

              <NavigationMenu className="mt-0">
                <NavigationMenuList>
                  {/* Team 下拉菜單 */}
                  {/* <NavigationMenuItem className="hidden md:block hover:cursor-pointer">
                    <NavigationMenuTrigger className="bg-transparent hover:bg-primary-30">
                      <TeamIcon className="w-[18px] h-[16px] mr-[8px] " />
                      About
                    </NavigationMenuTrigger>
                    <NavigationMenuContent>
                      <ul className="grid gap-3 p-6 md:w-[400px] lg:w-[500px]">
                        {teamMenuItems.map((item, index) => (
                          <ListItem
                            key={index}
                            title={item.title}
                            href={item.href}
                            icon={item.icon}
                            className="hover:bg-primary-30"
                          >
                            {item.description}
                          </ListItem>
                        ))}
                      </ul>
                    </NavigationMenuContent>
                  </NavigationMenuItem> */}

                  {/* main nav item */}
                  {mainNavItems.map((item, index) => {
                    const isMessage = item.href === "/messages";
                    const isNotification = item.href === "/notifications";
                    const showBadge =
                      (isMessage && messageUnreadCount > 0) ||
                      (isNotification && unreadCount > 0);
                    const count = isMessage ? messageUnreadCount : unreadCount;
                    const badgeColor = isMessage ? "bg-blue-500" : "bg-red-500";

                    return (
                      <NavigationMenuItem
                        key={index}
                        className="hidden sm:block"
                      >
                        <NavigationMenuLink
                          asChild
                          className={cn(
                            navigationMenuTriggerStyle(),
                            "bg-transparent px-3 transition-all duration-200 hover:bg-primary-30",
                          )}
                        >
                          <Link
                            href={item.href}
                            aria-label={item.label}
                            title={item.label}
                            className="group flex items-center text-[18px] font-semibold"
                          >
                            <div className="relative flex items-center">
                              <item.icon className="h-[16px] w-[18px] text-megaweave-forest-dark" />
                              {showBadge && (
                                <span
                                  className={`absolute -right-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full ${badgeColor} pointer-events-none animate-in text-[9px] font-bold text-white shadow-sm duration-200 zoom-in`}
                                >
                                  {count > 99 ? "99+" : count}
                                </span>
                              )}
                            </div>
                            {/* <span className="hidden md:inline text-megaweave-forest-dark">
                              {item.label}
                            </span> */}
                          </Link>
                        </NavigationMenuLink>
                      </NavigationMenuItem>
                    );
                  })}
                  {!loading && !user && (
                    <NavigationMenuItem className="hidden sm:block">
                      <LanguageSwitcher
                        className={cn(
                          navigationMenuTriggerStyle(),
                          "bg-transparent px-3 text-[16px] font-semibold text-megaweave-forest-dark transition-all duration-200 hover:bg-primary-30",
                        )}
                        iconClassName="h-[16px] w-[18px]"
                      />
                    </NavigationMenuItem>
                  )}
                </NavigationMenuList>
              </NavigationMenu>
              {user && (
                <Popover
                  open={isAccountMenuOpen}
                  onOpenChange={setIsAccountMenuOpen}
                >
                  <PopoverTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("accountMenu")}
                      className="h-9 w-9 rounded-full"
                    >
                      <Avatar size="sm" aria-hidden>
                        <AvatarImage src={user.avatar_url} alt="" />
                        <AvatarFallback className="bg-primary-30 text-megaweave-forest-dark">
                          {user.username.charAt(0).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    aria-label={t("accountMenu")}
                    className="min-w-48 p-2"
                  >
                    <Link
                      href="/user"
                      onClick={() => setIsAccountMenuOpen(false)}
                      className="flex items-center gap-3 rounded-xl px-4 py-3 text-megaweave-forest-dark transition hover:bg-primary-30"
                    >
                      <UserIcon className="h-5 w-5" />
                      {t("profile")}
                    </Link>
                    <Link
                      href="/settings"
                      onClick={() => setIsAccountMenuOpen(false)}
                      className="flex items-center gap-3 rounded-xl px-4 py-3 text-megaweave-forest-dark transition hover:bg-primary-30"
                    >
                      <Settings aria-hidden className="h-5 w-5" />
                      {t("settings")}
                    </Link>
                  </PopoverContent>
                </Popover>
              )}
              {/* //* nav bar hamburger menu */}
              <Sheet open={isMobileMenuOpen} onOpenChange={setIsMobileMenuOpen}>
                <SheetTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className={cn(
                      "w-6 p-2 transition-all duration-200",
                      isAtTop ? "text-megaweave-forest-dark" : "text-gray-900",
                    )}
                  >
                    <MenuIcon className="h-6 w-6" />
                    <span className="sr-only">{t("openMenu")}</span>
                  </Button>
                </SheetTrigger>
                <SheetContent side="right">
                  <VisuallyHidden>
                    <SheetTitle>{t("menuTitle")}</SheetTitle>
                    <SheetDescription>{t("menuDescription")}</SheetDescription>
                  </VisuallyHidden>
                  <div className="flex h-full flex-col justify-center space-y-2 sm:items-center">
                    <div className="items-start">
                      {mobileNavItems.map((item, index) => {
                        const Icon = item.icon;
                        const itemClassName = cn(
                          "flex w-full items-center space-x-3 px-4 py-3 rounded-xl text-sm font-medium text-[16px] transition-all duration-200 group",
                          item.action === "logout"
                            ? "text-white"
                            : isActivePath(item.href)
                              ? "text-gray-900 bg-primary-30 "
                              : "text-white ",
                        );

                        if (item.action === "logout") {
                          return (
                            <button
                              key={index}
                              type="button"
                              onClick={handleSignOut}
                              className={itemClassName}
                            >
                              <div className="flex-shrink-0">
                                <Icon className="h-5 w-5" />
                              </div>
                              <div className="min-w-0 flex-1 text-left">
                                <div className="font-medium">{item.title}</div>
                                <div className="mt-0.5 text-xs text-gray-500">
                                  {item.description}
                                </div>
                              </div>
                            </button>
                          );
                        }

                        return (
                          <Link
                            key={index}
                            href={item.href}
                            onClick={() => setIsMobileMenuOpen(false)}
                            className={cn(
                              itemClassName,
                              item.href === "/install" && "md:hidden",
                            )}
                          >
                            <div className="flex-shrink-0">
                              <Icon className="h-5 w-5" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="font-medium">{item.title}</div>
                              <div className="mt-0.5 text-xs text-gray-500">
                                {item.description}
                              </div>
                            </div>
                          </Link>
                        );
                      })}
                      {!loading && !user && (
                        <LanguageSwitcher
                          onSwitch={() => setIsMobileMenuOpen(false)}
                          className="w-full space-x-1 rounded-xl px-4 py-3 text-[16px] font-medium text-white transition-all duration-200"
                          iconClassName="h-5 w-5"
                        />
                      )}
                    </div>
                  </div>
                </SheetContent>
              </Sheet>
            </div>
          </div>
        </div>
      </RefractiveNav>

      {/* 佔位符 */}
      {/* <div className="h-16" /> */}
    </>
  );
};

// 下拉菜單項目組件
const ListItem = React.forwardRef<
  React.ComponentRef<typeof Link>,
  React.ComponentPropsWithoutRef<typeof Link> & {
    title: string;
    icon?: React.ComponentType<{ className?: string }>;
  }
>(({ className, title, children, icon: Icon, href = "#", ...props }, ref) => {
  return (
    <li>
      <NavigationMenuLink asChild>
        <Link
          ref={ref}
          href={href}
          className={cn(
            "group block select-none space-y-1 rounded-lg p-4 leading-none no-underline outline-none transition-all duration-200 hover:bg-gray-50 hover:text-gray-900 focus:bg-gray-50 focus:text-gray-900",
            className,
          )}
          {...props}
        >
          <div className="flex items-center space-x-3">
            {Icon && (
              <Icon className="h-5 w-5 text-gray-400 transition-colors group-hover:text-gray-600" />
            )}
            <div className="text-sm font-medium leading-none group-hover:text-gray-900">
              {title}
            </div>
          </div>
          <p className="ml-8 line-clamp-2 text-sm leading-snug text-gray-600 group-hover:text-gray-700">
            {children}
          </p>
        </Link>
      </NavigationMenuLink>
    </li>
  );
});
ListItem.displayName = "ListItem";

export default Navbar;
