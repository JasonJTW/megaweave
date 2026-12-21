import { readPushState } from "./push";

//* 開啟推播（Push）的一次性邀請：第一次送出交織請求、第一次傳私訊之後各出現一次
//* - 這台裝置能開啟推播 → 「開啟」按鈕；iOS 還沒加到主畫面 → 連到安裝頁
//* - 已開啟、不支援或被拒絕 → 不出現；按「稍後」之後兩個時機都不再出現
//* 記在這台裝置的 localStorage：推播本來就是一台一台開的

/** When the invitation may appear: right after the user sent one of these */
export type PushInvitationMoment = "weaveRequest" | "message";

/** What the invitation offers: turning Push on here, or the install page (iOS in a browser tab) */
export type PushInvitation = "enable" | "install";

export const PUSH_INVITATION_KEY = "megaweave_push_invitation";

interface InvitationRecord {
  dismissed: boolean;
  /** Moments that already happened on this device: each one invites only the first time */
  passed: PushInvitationMoment[];
}

/** Unreadable storage counts as dismissed: an invitation it can't remember would nag */
function readRecord(): InvitationRecord | null {
  try {
    const raw = localStorage.getItem(PUSH_INVITATION_KEY);
    if (!raw) return { dismissed: false, passed: [] };
    const parsed = JSON.parse(raw) as Partial<InvitationRecord>;
    return {
      dismissed: parsed.dismissed === true,
      passed: Array.isArray(parsed.passed) ? parsed.passed : [],
    };
  } catch {
    return null;
  }
}

function writeRecord(record: InvitationRecord): boolean {
  try {
    localStorage.setItem(PUSH_INVITATION_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

//* 使用者每回應一次卡片（稍後、開啟、去安裝）就加一：回應前開始的檢查，結果不再打開卡片
let closings = 0;

type Listener = (invitation: PushInvitation) => void;
const listeners = new Set<Listener>();

/** The card that shows the invitation (components/PushInvitationCard); returns the unsubscribe */
export function onPushInvitation(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Call after the user sent a weave request or a private message. The first time each
 * moment happens on this device, invites the user to turn Push on, unless Push is
 * already on, can't be turned on here, or the invitation was dismissed. Never throws.
 */
export async function invitePush(moment: PushInvitationMoment): Promise<void> {
  try {
    const record = readRecord();
    if (!record || record.dismissed || record.passed.includes(moment)) return;
    if (!writeRecord({ ...record, passed: [...record.passed, moment] })) return;

    const closingsBefore = closings;
    const state = await readPushState();
    // The user answered the card, or dismissed it, while the check was running
    if (closings !== closingsBefore) return;
    if (readRecord()?.dismissed !== false) return;
    const invitation: PushInvitation | null =
      state === "available"
        ? "enable"
        : state === "needs-install"
          ? "install"
          : null;
    if (invitation) listeners.forEach((listener) => listener(invitation));
  } catch (error) {
    console.warn("Failed to offer the Push invitation:", error);
  }
}

/** The user acted on the card ("Turn on" or the install link): checks still running don't reopen it */
export function closePushInvitation(): void {
  closings += 1;
}

/** "Later": the invitation never appears on this device again */
export function dismissPushInvitation(): void {
  closePushInvitation();
  const record = readRecord() ?? { dismissed: false, passed: [] };
  writeRecord({ ...record, dismissed: true });
}
