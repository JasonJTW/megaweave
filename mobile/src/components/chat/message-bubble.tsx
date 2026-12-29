import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { ChatImage } from "@/components/chat/chat-image";
import {
  ProfileAvatar,
  type ChatPartner,
} from "@/components/chat/profile-avatar";
import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";
import type { Attachment, Message } from "@/lib/chat";
import { parseDate } from "@/lib/chat-message";

/** One person's message: images, text, time and, on mine, whether it was read. */
export function MessageBubble({
  message,
  isMine,
  isLastRead,
  partner,
  onOpenImage,
}: {
  message: Message;
  isMine: boolean;
  /** My newest message the other side has read; only that one says "read". */
  isLastRead: boolean;
  partner: ChatPartner | undefined;
  onOpenImage: (url: string) => void;
}) {
  const formatter = useFormatter();
  return (
    <View style={[styles.row, isMine && { justifyContent: "flex-end" }]}>
      {!isMine && partner && (
        <View style={styles.avatar}>
          <ProfileAvatar partner={partner} size={32} initials={1} />
        </View>
      )}
      <View style={{ alignItems: isMine ? "flex-end" : "flex-start" }}>
        {message.attachments && message.attachments.length > 0 && (
          <Attachments
            attachments={message.attachments}
            onOpenImage={onOpenImage}
          />
        )}
        {message.content !== "" && (
          <View style={[styles.bubble, isMine ? styles.mine : styles.theirs]}>
            <Text
              selectable
              style={[styles.text, { color: isMine ? "#4A4A4A" : Brand.white }]}
            >
              {message.content}
            </Text>
          </View>
        )}
        <View style={styles.meta}>
          <Text style={[styles.metaText, isMine && { color: MINE_META }]}>
            {formatter.dateTime(parseDate(message.created_at), {
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
            })}
          </Text>
          {isMine && (
            <Receipt
              isRead={Boolean(message.is_read)}
              isLastRead={isLastRead}
            />
          )}
        </View>
      </View>
    </View>
  );
}

function Receipt({
  isRead,
  isLastRead,
}: {
  isRead: boolean;
  isLastRead: boolean;
}) {
  const t = useTranslations("Chat");
  const tApp = useTranslations("App.chat");
  return (
    <View
      accessible
      accessibilityLabel={isRead ? t("read") : tApp("sent")}
      style={styles.receipt}
    >
      {isLastRead && (
        <Text style={[styles.metaText, { color: MINE_META }]}>{t("read")}</Text>
      )}
      <WebIcon
        name={isRead ? "checkCheck" : "check"}
        color={MINE_META}
        width={12}
      />
    </View>
  );
}

function Attachments({
  attachments,
  onOpenImage,
}: {
  attachments: Attachment[];
  onOpenImage: (url: string) => void;
}) {
  const t = useTranslations("Chat");
  const count = attachments.length;
  return (
    <View style={styles.images}>
      {attachments.map(({ id, file_url: url }, index) => (
        <Pressable
          key={id}
          accessibilityRole="imagebutton"
          accessibilityLabel={t("attachmentAlt")}
          onPress={() => onOpenImage(url)}
          style={({ pressed }) => [
            styles.image,
            count === 1
              ? styles.single
              : count === 3 && index === 0
                ? styles.wide
                : styles.square,
            pressed && { opacity: 0.8 },
          ]}
        >
          <ChatImage
            url={url}
            contentFit="cover"
            style={StyleSheet.absoluteFill}
          />
        </Pressable>
      ))}
    </View>
  );
}

const MINE_META = "#60A5FA";
const IMAGES_WIDTH = 280;
const IMAGE_GAP = 6;

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    marginBottom: 16,
  },
  avatar: {
    marginRight: 8,
    marginTop: 4,
  },
  bubble: {
    maxWidth: 280,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 16,
  },
  mine: {
    borderBottomRightRadius: 4,
    backgroundColor: "#F2F2F2",
  },
  theirs: {
    borderBottomLeftRadius: 4,
    backgroundColor: "#7C8F76",
  },
  text: {
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 23,
  },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 4,
  },
  metaText: {
    fontFamily: DDin.regular,
    fontSize: 10,
    color: "#9CA3AF",
  },
  receipt: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  images: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: IMAGE_GAP,
    width: IMAGES_WIDTH,
    marginBottom: 4,
  },
  image: {
    overflow: "hidden",
    borderRadius: 12,
    backgroundColor: Brand.gray100,
  },
  single: {
    width: IMAGES_WIDTH,
    height: 210,
  },
  wide: {
    width: IMAGES_WIDTH,
    height: IMAGES_WIDTH / 2,
  },
  square: {
    width: (IMAGES_WIDTH - IMAGE_GAP) / 2,
    height: (IMAGES_WIDTH - IMAGE_GAP) / 2,
  },
});
