import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFormatter, useTranslations } from "use-intl";

import { SelectField } from "@/components/fields/select-field";
import { TextField } from "@/components/fields/text-field";
import { WebIcon } from "@/components/icons/web-icon";
import { DateField } from "@/components/post-form/date-field";
import {
  checkDraft,
  EMPTY_DRAFT,
  LIMITS,
  toPayload,
  type PostDraft,
} from "@/components/post-form/draft";
import { ItemsField } from "@/components/post-form/items-field";
import { TagsField, withPendingTag } from "@/components/post-form/tags-field";
import { ToastProvider, useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage, useCategoryName } from "@/i18n/display";
import { apiPost } from "@/lib/api";
import { useCategories, useConditions } from "@/lib/reference-data";

type Props = {
  type: "share" | "wish";
  onClose: () => void;
  /** The post is up; the form has already said so and asked to be closed. */
  onCreated: () => void;
};

/**
 * Creates a post in a full-screen form. Mount it to open it with an empty form; it posts,
 * reports the result and calls `onClose`. A failed post keeps what was typed.
 */
export function PostForm({ type, onClose, onCreated }: Props) {
  const t = useTranslations("HomeFeed");
  const apiErrorMessage = useApiErrorMessage();
  const showOnApp = useToast();
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  async function post(draft: PostDraft, showOnForm: typeof showOnApp) {
    try {
      await apiPost("/api/posts", toPayload(type, draft));
    } catch (error) {
      const show = closed.current ? showOnApp : showOnForm;
      show(apiErrorMessage(error, t("postFailed")), "error");
      return;
    }
    // Closed while it was posting: another form may be open by now.
    if (!closed.current) onClose();
    showOnApp(t("postCreated"));
    onCreated();
  }

  return (
    <Modal animationType="slide" onRequestClose={onClose}>
      {/* A Modal covers the app's own toasts. */}
      <ToastProvider>
        <Form type={type} onClose={onClose} onSubmit={post} />
      </ToastProvider>
    </Modal>
  );
}

function Form({
  type,
  onClose,
  onSubmit,
}: {
  type: Props["type"];
  onClose: () => void;
  onSubmit: (
    draft: PostDraft,
    toast: ReturnType<typeof useToast>,
  ) => Promise<void>;
}) {
  const t = useTranslations("PostForm");
  const tForm = useTranslations("App.postForm");
  const tCondition = useTranslations("Conditions");
  const formatter = useFormatter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const categories = useCategories();
  const conditions = useConditions();
  const categoryName = useCategoryName();

  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [tagText, setTagText] = useState("");
  // Fields are marked once the user has tried to post, and unmarked as they are fixed.
  const [tried, setTried] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Blocks a second tap before the disabled button renders.
  const inFlight = useRef(false);

  const edit = (change: Partial<PostDraft>) =>
    setDraft((previous) => ({ ...previous, ...change }));
  const check = checkDraft(draft);
  const invalid = tried ? check.fields : {};

  async function submit() {
    if (inFlight.current) return;
    setTried(true);
    switch (check.problem) {
      case "titleLength":
        return toast(tForm("titleLength", LIMITS.title), "error");
      case "contentLength":
        return toast(tForm("contentLength", LIMITS.content), "error");
      case "duplicateItems":
      case "missingFields":
        return toast(t(check.problem), "error");
    }
    inFlight.current = true;
    setSubmitting(true);
    await onSubmit(
      { ...draft, tags: withPendingTag(draft.tags, tagText) },
      toast,
    );
    inFlight.current = false;
    setSubmitting(false);
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View style={[styles.header, { marginTop: insets.top + 8 }]}>
        <Text style={styles.heading} accessibilityRole="header">
          {t(type === "share" ? "titleShare" : "titleWish")}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("close")}
          onPress={onClose}
          style={styles.close}
        >
          <WebIcon name="delete" width={16} />
        </Pressable>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + 24 },
        ]}
      >
        <Text style={styles.note}>{tForm("websiteNote")}</Text>
        <SelectField
          placeholder={t("categoryPlaceholder")}
          value={draft.categoryId}
          options={categories.map((category) => ({
            value: category.id,
            label: categoryName(category),
          }))}
          onChange={(categoryId) => edit({ categoryId })}
          invalid={invalid.categoryId}
        />
        <SelectField
          placeholder={t("conditionPlaceholder")}
          value={draft.conditionLevel}
          options={conditions.map(({ level, name, description }) => {
            // The catalogs word every seeded level; a new one falls back to its English.
            const key = String(level) as "1";
            const label = tCondition.has(`${key}.name`)
              ? tCondition(`${key}.name`)
              : name;
            return {
              value: level,
              label,
              detail: t("conditionOption", {
                name: label,
                description: tCondition.has(`${key}.description`)
                  ? tCondition(`${key}.description`)
                  : (description ?? ""),
              }),
            };
          })}
          onChange={(conditionLevel) => edit({ conditionLevel })}
          invalid={invalid.conditionLevel}
        />
        <TextField
          placeholder={t("titlePlaceholder")}
          value={draft.title}
          onChangeText={(title) => edit({ title })}
          maxLength={LIMITS.title.max}
          invalid={invalid.title}
        />
        <IconRow icon="tag">
          <TagsField
            tags={draft.tags}
            onChange={(tags) => edit({ tags })}
            text={tagText}
            onChangeText={setTagText}
          />
        </IconRow>
        <IconRow icon="clock">
          <DateField
            value={draft.expiryDay}
            onChange={(expiryDay) => edit({ expiryDay })}
            invalid={invalid.expiryDay}
          />
        </IconRow>
        <View>
          <TextField
            multiline
            placeholder={t("descriptionPlaceholder")}
            value={draft.content}
            onChangeText={(content) => edit({ content })}
            maxLength={LIMITS.content.max}
            invalid={invalid.content}
          />
          <Text
            style={[
              styles.count,
              draft.content.length >= LIMITS.content.max && styles.countFull,
            ]}
          >
            {t("characterCount", {
              count: formatter.number(draft.content.length),
              max: formatter.number(LIMITS.content.max),
            })}
          </Text>
        </View>
        <ItemsField
          items={draft.items}
          onChange={(items) => edit({ items })}
          invalid={tried ? check.items : undefined}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: submitting, busy: submitting }}
          disabled={submitting}
          onPress={() => void submit()}
          style={({ pressed }) => [
            styles.submit,
            (pressed || submitting) && { opacity: 0.6 },
          ]}
        >
          <Text style={styles.submitLabel}>
            {submitting ? t("submitting") : t("submit")}
          </Text>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function IconRow({
  icon,
  children,
}: {
  icon: "tag" | "clock";
  children: ReactNode;
}) {
  return (
    <View style={styles.iconRow}>
      <View style={styles.icon}>
        <WebIcon name={icon} color={Brand.primary} width={24} height={24} />
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Brand.primary5,
  },
  header: {
    minHeight: 44,
    marginHorizontal: 28,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: Brand.gray300,
  },
  heading: {
    fontFamily: DDin.bold,
    fontSize: 24,
    color: Brand.gray800,
  },
  close: {
    position: "absolute",
    right: -14,
    top: 0,
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  content: {
    paddingHorizontal: 28,
    paddingTop: 16,
    gap: 10,
  },
  note: {
    borderRadius: 20,
    backgroundColor: Brand.primary15,
    padding: 14,
    fontFamily: DDin.medium,
    fontSize: 15,
    lineHeight: 21,
    color: Brand.forestDark,
  },
  iconRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
  },
  icon: {
    height: 44,
    justifyContent: "center",
  },
  count: {
    marginTop: 2,
    paddingRight: 8,
    textAlign: "right",
    fontFamily: DDin.regular,
    fontSize: 12,
    color: Brand.placeholder,
  },
  countFull: {
    fontFamily: DDin.bold,
    color: "#EF4444",
  },
  submit: {
    minHeight: 48,
    marginTop: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
    backgroundColor: Brand.primary,
  },
  submitLabel: {
    fontFamily: DDin.semibold,
    fontSize: 18,
    letterSpacing: 0.9,
    color: Brand.white,
  },
});
