import { Job } from "bullmq";
import type { ReactElement } from "react";
import { Resend } from "resend";
import { RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import dbPool from "../../utils/db";
import EmailTemplate, { WeaveItem } from "../../emails/EmailTemplate";
import DeliveryNoticeEmail from "../../emails/DeliveryNoticeEmail";
import AccountLinkEmail from "../../emails/AccountLinkEmail";
import { getAppOrigin } from "../../utils/env";
import { DEFAULT_LOCALE, getTranslator, resolveLocale } from "../../utils/i18n";
import {
  createEmailToken,
  type EmailTokenPurpose,
} from "../../services/emailOwnership";
import { ANONYMOUS_PUBLISHER_NAME } from "../../services/orgPublisher";
import {
  getDeliveryNoticeCopy,
  type DeliveryNoticeEvent,
} from "../../services/deliveryNoticeCopy";
import type {
  WeaveActionType,
  WeaveRole,
  WeaveStatus,
} from "../../services/weave";
import type { Locale } from "../../validations";

/**
 * Job data carries the event, not rendered text: the job looks up the recipient
 * and renders the email in their account language (users.locale).
 */
export interface WeaveEmailJobData {
  template: "weave-status";
  recipientId: number;
  action: WeaveActionType;
  actorName: string;
  postTitle: string;
  weaveId: number;
  items: WeaveItem[];
  recipientRole: WeaveRole;
  ctaUrl: string;
}

export interface DeliveryNoticeEmailJobData {
  template: "delivery-notice";
  recipientId: number;
  event: DeliveryNoticeEvent;
  /** 退款原因（例如 LALAMOVE_EXPIRED），用於 REFUNDED 文案 */
  reason?: string;
  merchantTradeNo: string;
  amount: number;
  ctaUrl: string;
}

/** The link is made when the job runs, so its token is never stored in the queue. */
export type AccountLinkEmailJobData = {
  [Purpose in EmailTokenPurpose]: { template: Purpose; recipientId: number };
}[EmailTokenPurpose];

export type SendEmailJobData =
  WeaveEmailJobData | DeliveryNoticeEmailJobData | AccountLinkEmailJobData;

interface Recipient {
  username: string;
  email: string;
  locale: Locale;
}

interface RenderedEmail {
  subject: string;
  react: ReactElement;
  /** The link, for templates whose job data has none; only printed by the log transport. */
  link?: string;
}

// Email 的狀態徽章：confirmed 是單方確認，Weave 仍在 approved
const WEAVE_EMAIL_STATUS: Record<WeaveActionType, WeaveStatus> = {
  requested: "requested",
  approved: "approved",
  declined: "declined",
  cancelled: "cancelled",
  withdrawn: "withdrawn",
  confirmed: "approved",
  completed: "completed",
};

const ACCOUNT_LINKS = {
  "verify-email": { copy: "VerifyEmail", path: "/verify-email?token=" },
  //* This link works without being signed in, so its token is in the fragment, which browsers
  //* send to no server: no access log or Referer has it
  "reset-password": { copy: "ResetPassword", path: "/reset-password#token=" },
} as const satisfies Record<EmailTokenPurpose, object>;

const emailTransportSchema = z.enum(["resend", "log"]);

export type EmailTransport = z.infer<typeof emailTransportSchema>;

/**
 * EMAIL_TRANSPORT selects how the email job delivers mail. Unset means Resend, so
 * production keeps sending without new config; `log` (local development) prints the
 * recipient and subject instead of calling Resend. `log` is refused in production so
 * a misconfigured deploy fails its jobs loudly instead of silently dropping mail.
 */
export function getEmailTransport(
  env: NodeJS.ProcessEnv = process.env,
): EmailTransport {
  const raw = env.EMAIL_TRANSPORT?.trim();
  if (!raw) return "resend";
  const parsed = emailTransportSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Configuration Error: EMAIL_TRANSPORT must be "resend" or "log", got "${raw}".`,
    );
  }
  if (parsed.data === "log" && env.NODE_ENV === "production") {
    throw new Error(
      "Configuration Error: EMAIL_TRANSPORT=log is not allowed in production.",
    );
  }
  return parsed.data;
}

let resendClient: Resend | null = null;

function getResendClient(): Resend {
  if (!resendClient) {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      throw new Error(
        "Configuration Error: Missing RESEND_API_KEY environment variable.",
      );
    }
    resendClient = new Resend(apiKey);
  }
  return resendClient;
}

async function findRecipient(userId: number): Promise<Recipient | null> {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    `SELECT
       COALESCE(NULLIF(TRIM(up.custom_name), ''), u.username) AS username,
       u.email,
       u.locale
     FROM users u
     LEFT JOIN user_profiles up ON up.user_id = u.id
     WHERE u.id = ?`,
    [userId],
  );
  const row = rows[0];
  if (!row?.email) return null;
  return {
    username: row.username,
    email: row.email,
    locale: resolveLocale(row.locale),
  };
}

async function renderEmail(
  data: SendEmailJobData,
  to: Recipient,
): Promise<RenderedEmail> {
  if (data.template === "verify-email" || data.template === "reset-password") {
    const { copy, path } = ACCOUNT_LINKS[data.template];
    const token = await createEmailToken(data.recipientId, data.template);
    const prefix = to.locale === DEFAULT_LOCALE ? "" : `/${to.locale}`;
    const link = `${getAppOrigin()}${prefix}${path}${token}`;
    return {
      subject: getTranslator(to.locale, copy)("title"),
      link,
      react: (
        <AccountLinkEmail
          copy={copy}
          locale={to.locale}
          username={to.username}
          toEmail={to.email}
          ctaUrl={link}
        />
      ),
    };
  }

  if (data.template === "delivery-notice") {
    const copy = getDeliveryNoticeCopy(data.event, to.locale, {
      tradeNo: data.merchantTradeNo,
      amount: data.amount,
      reason: data.reason,
    });
    return {
      subject: copy.title,
      react: (
        <DeliveryNoticeEmail
          locale={to.locale}
          username={to.username}
          toEmail={to.email}
          title={copy.title}
          description={copy.content}
          merchantTradeNo={data.merchantTradeNo}
          amount={data.amount}
          ctaUrl={data.ctaUrl}
        />
      ),
    };
  }

  const t = getTranslator(to.locale, "WeaveNotice");
  //* 組織設定匿名時，actorName 是代號，依收件人語言翻譯（#140）
  const actorName =
    data.actorName === ANONYMOUS_PUBLISHER_NAME
      ? t("anonymousActor")
      : data.actorName;
  const values = { actorName, postTitle: data.postTitle };
  const subject = t(`${data.action}.title`, values);
  return {
    subject,
    react: (
      <EmailTemplate
        locale={to.locale}
        username={to.username}
        toEmail={to.email}
        title={subject}
        description={t(`${data.action}.content`, values)}
        weaveId={data.weaveId}
        weaving_status={WEAVE_EMAIL_STATUS[data.action]}
        items={data.items}
        recipientRole={data.recipientRole}
        ctaUrl={data.ctaUrl}
      />
    ),
  };
}

export async function processSendEmail(
  job: Job<SendEmailJobData>,
): Promise<void> {
  const { template, recipientId } = job.data;

  // 部署前已入列的舊 job 帶的是已渲染的英文內容、沒有 recipientId，無法依語系重新產生
  if (!recipientId) {
    await job.log("Skipped legacy email job without recipientId");
    return;
  }

  const recipient = await findRecipient(recipientId);
  if (!recipient) {
    await job.log(
      `Skipped ${template} email: user ${recipientId} has no email address`,
    );
    return;
  }

  const { subject, react, link } = await renderEmail(job.data, recipient);
  await job.log(
    `Starting to send ${template} email (${recipient.locale}) to ${recipient.email}, subject: ${subject}`,
  );

  if (getEmailTransport() === "log") {
    const summary = `${template} email (${recipient.locale}) to ${recipient.email}, subject: ${subject}`;
    console.log(
      `[email] EMAIL_TRANSPORT=log, not sent: ${summary}${link ? `, link: ${link}` : ""}`,
    );
    await job.log(`EMAIL_TRANSPORT=log: logged instead of sending ${summary}`);
    return;
  }

  const resend = getResendClient();
  const { data, error } = await resend.emails.send(
    {
      from: "JasonJTW <no-reply@notification.megaweaving.net>",
      to: recipient.email,
      subject,
      react,
    },
    {
      //* A retry makes another link, so its email differs, and Resend refuses a known key with
      //* different content. At worst two emails arrive, and both links work
      idempotencyKey: link
        ? `email/${job.id}/${job.attemptsMade}`
        : `email/${job.id}`,
    },
  );

  if (error) {
    await job.log(
      `⚠️ Failed to send email to ${recipient.email}: ${error.message}`,
    );
    throw Error(`Failed to send email to ${recipient.email}: ${error.message}`);
  }

  await job.log(`✅ Email sent to ${recipient.email}(ID: ${data?.id})`);
}
