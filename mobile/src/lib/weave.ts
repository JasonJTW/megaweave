import { useState } from "react";
import useSWR, { useSWRConfig, type SWRConfiguration } from "swr";

import { apiPatch, apiPost } from "@/lib/api";

// Weaves (GLOSSARY.md), ported from the web's lib/weave.ts, hooks/useWeave.ts,
// utils/weaveViewModel.ts and utils/weaveGuard.ts. The server decides who may do what and
// sends it as `weave.viewer`; the app never derives it from giver_id / receiver_id, which
// follow the item's direction (ADR 0001) and are masked for organisations (ADR 0004).

type ScopedMutator = ReturnType<typeof useSWRConfig>["mutate"];

export type WeaveStatus =
  | "requested"
  | "approved"
  | "completed"
  | "declined"
  | "cancelled"
  | "withdrawn";

export type WeaveCommand =
  "approve" | "decline" | "withdraw" | "cancel" | "confirm";

/** Which way the item goes (ADR 0001). */
export type WeaveRole = "giver" | "receiver";

export type WeaveViewer = {
  role: WeaveRole | null;
  isInitiator: boolean;
  isReviewer: boolean;
  commands: WeaveCommand[];
};

export type WeaveItem = {
  id?: number;
  item_id: number | null;
  title?: string | null;
  quantity: number;
};

/** The fields the app reads from GET /api/weaves/:id. */
export type Weave = {
  id: number;
  post_title?: string;
  items: WeaveItem[];
  status: WeaveStatus;
  created_at: string;
  giver_confirmed: boolean;
  receiver_confirmed: boolean;
  giver_name: string;
  receiver_id: number;
  giver_avatar: string | null;
  receiver_name: string;
  receiver_avatar: string | null;
  /** The unit the item goes to (ADR 0004); null on a personal Weave. */
  receiver_org_unit?: { id: number; name: string } | null;
  post?: {
    public_id?: string;
    /** Empty once the viewer can no longer see the post. */
    title?: string;
    org_id?: number | null;
  } | null;
  viewer?: WeaveViewer;
};

export function weaveKey(weaveId: number | string): string {
  return `/api/weaves/${weaveId}`;
}

/** Refetches every screen that shows this Weave: the Weave, the lists and /api/me. */
export function invalidateWeave(
  mutate: ScopedMutator,
  weaveId: number | string,
): Promise<unknown> {
  const single = weaveKey(weaveId);
  return mutate(
    (key) =>
      typeof key === "string" &&
      (key === single ||
        key === "/api/me" ||
        key === "/api/weaves" ||
        key.startsWith("/api/weaves?")),
  );
}

/** The same for every Weave, after the socket was away and may have missed changes. */
export function invalidateAllWeaves(mutate: ScopedMutator): Promise<unknown> {
  return mutate(
    (key) =>
      typeof key === "string" &&
      (key === "/api/me" || /^\/api\/weaves([/?]|$)/.test(key)),
  );
}

// PATCH takes the status to reach, not the command.
const TARGET_STATUS: Record<WeaveCommand, WeaveStatus> = {
  approve: "approved",
  decline: "declined",
  withdraw: "withdrawn",
  cancel: "cancelled",
  confirm: "completed",
};

export type WeaveCommandResult = {
  /** Still "approved" when only one side has confirmed. */
  newStatus: WeaveStatus;
  fullyCompleted: boolean;
};

export type WeaveRequest = {
  postId: number;
  /** A null id asks for the whole post. */
  items: { itemId: number | null; quantity: number }[];
  /** Only when useActingUnits offers a choice: the unit's id, or null for "myself". */
  actingUnitId?: number | null;
};

/** Asks for (or, on a Wish, offers) items of a post. Rejects with ApiError. */
export function requestWeave(
  request: WeaveRequest,
): Promise<{ weaveId: number }> {
  return apiPost("/api/weaves", request);
}

export type ActingUnit = { id: number; name: string };

/**
 * The units the user may represent when asking for an organisation's item (ADR 0004).
 * Empty when they have one identity only, and then there is nothing to choose.
 */
export function useActingUnits(post: { id: number; org_id?: number | null }) {
  const key =
    post.org_id != null ? `/api/weaves/acting-units?postId=${post.id}` : null;
  const { data, error, mutate } = useSWR<{ units: ActingUnit[] }>(key);
  return {
    units: data?.units ?? [],
    /** Until it is known, the request must not be sent. */
    isKnown: key === null || data !== undefined,
    error: data ? undefined : (error as unknown),
    retry: () => mutate(),
  };
}

/**
 * One Weave and what the viewer can do with it. `initial` is the Weave a list already
 * brought, so mounting its card makes no request, unless an older copy is cached. `perform` resolves null when the command
 * is not allowed or another is running, and rejects with ApiError.
 */
export function useWeave(
  weaveId: number | string | undefined,
  initial?: Weave,
) {
  const { cache, mutate } = useSWRConfig();
  // A cached Weave wins over `initial`, but it may be outdated: `invalidateWeave` refetches
  // only what is on screen.
  const isCached =
    weaveId !== undefined && cache.get(weaveKey(weaveId))?.data !== undefined;
  const options: SWRConfiguration<{ weave: Weave }> = {
    fallbackData: initial ? { weave: initial } : undefined,
    revalidateOnMount: !initial || isCached,
  };
  const { data } = useSWR<{ weave: Weave }>(
    weaveId ? weaveKey(weaveId) : null,
    options,
  );
  const weave = data?.weave;
  const [isProcessing, setIsProcessing] = useState(false);
  const view = getWeaveViewModel(weave);

  async function perform(
    command: WeaveCommand,
  ): Promise<WeaveCommandResult | null> {
    if (!weave || isProcessing || !view.actions.has(command)) return null;
    setIsProcessing(true);
    try {
      const result = await apiPatch<WeaveCommandResult>(
        `${weaveKey(weave.id)}/status`,
        { status: TARGET_STATUS[command] },
      );
      await invalidateWeave(mutate, weave.id);
      return result;
    } finally {
      setIsProcessing(false);
    }
  }

  return { weave, view, isProcessing, perform };
}

export type WeaveStatusKey =
  | "newRequest"
  | "requestSent"
  | "weaving"
  | "weaved"
  | "declined"
  | "withdrawn"
  | "cancelled";

export type WeaveHintKey =
  | "requested.decideOnRequest"
  | "requested.awaitingAuthor"
  | "approved.confirmHandover"
  | "approved.confirmReceipt"
  | "approved.waitingForReceiver"
  | "approved.waitingForGiver"
  | "approved.receiverConfirmedPleaseConfirmHandover"
  | "approved.giverConfirmedPleaseConfirmReceipt";

export type WeaveViewModel = {
  /** `WeaveCard.status.*` key of the badge. */
  statusKey: WeaveStatusKey | null;
  /** `WeaveCard.hint.*` key. */
  hintKey: WeaveHintKey | null;
  actions: ReadonlySet<WeaveCommand>;
  /** The viewer's own side has confirmed the handover. */
  hasIConfirmed: boolean;
};

/** Only "requested" reads differently for the two parties. */
export function weaveStatusKey(
  status: WeaveStatus | undefined,
  isReviewer: boolean,
): WeaveStatusKey | null {
  switch (status) {
    case "requested":
      return isReviewer ? "newRequest" : "requestSent";
    case "approved":
      return "weaving";
    case "completed":
      return "weaved";
    case undefined:
      return null;
    default:
      return status;
  }
}

export function getWeaveViewModel(
  weave:
    | Pick<
        Weave,
        "status" | "viewer" | "giver_confirmed" | "receiver_confirmed"
      >
    | undefined,
): WeaveViewModel {
  const viewer = weave?.viewer;
  const isGiver = viewer?.role === "giver";
  const mine = isGiver ? weave?.giver_confirmed : weave?.receiver_confirmed;
  const theirs = isGiver ? weave?.receiver_confirmed : weave?.giver_confirmed;
  return {
    statusKey: weaveStatusKey(weave?.status, viewer?.isReviewer ?? false),
    hintKey: hintKey(weave?.status, viewer, Boolean(mine), Boolean(theirs)),
    actions: new Set(viewer?.commands),
    hasIConfirmed: Boolean(viewer?.role && mine),
  };
}

function hintKey(
  status: WeaveStatus | undefined,
  viewer: WeaveViewer | undefined,
  mine: boolean,
  theirs: boolean,
): WeaveHintKey | null {
  if (status === "requested" && viewer) {
    if (viewer.isReviewer) return "requested.decideOnRequest";
    return viewer.isInitiator ? "requested.awaitingAuthor" : null;
  }
  if (status !== "approved" || !viewer?.role) return null;
  const isGiver = viewer.role === "giver";
  if (mine && theirs) return null;
  if (mine) {
    return isGiver ? "approved.waitingForReceiver" : "approved.waitingForGiver";
  }
  if (theirs) {
    return isGiver
      ? "approved.receiverConfirmedPleaseConfirmHandover"
      : "approved.giverConfirmedPleaseConfirmReceipt";
  }
  return isGiver ? "approved.confirmHandover" : "approved.confirmReceipt";
}

/**
 * The item's direction while the Weave itself is not loaded: the author of a Share or
 * Commons gives, the author of a Wish receives (ADR 0001). Afterwards use viewer.role.
 */
export function draftRole(postType: string, isPostAuthor: boolean): WeaveRole {
  const authorGives = postType === "share" || postType === "commons";
  return authorGives === isPostAuthor ? "giver" : "receiver";
}

/** Organisation items are pickup only, so they never get a delivery. */
export function canBookDelivery(weave: Weave | undefined): boolean {
  return Boolean(
    weave?.status === "approved" &&
    weave.post?.public_id &&
    weave.post.org_id == null,
  );
}
