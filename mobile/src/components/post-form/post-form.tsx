import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFormatter, useLocale, useTranslations } from "use-intl";

import { FallbackImage } from "@/components/fallback-image";
import { SelectField } from "@/components/fields/select-field";
import { TextField } from "@/components/fields/text-field";
import { WebIcon } from "@/components/icons/web-icon";
import { DateField } from "@/components/post-form/date-field";
import {
  checkDraft,
  draftOf,
  EMPTY_DRAFT,
  LIMITS,
  toEditPayload,
  toPayload,
  type PostDraft,
} from "@/components/post-form/draft";
import { ItemsField } from "@/components/post-form/items-field";
import { TagsField, withPendingTag } from "@/components/post-form/tags-field";
import { ToastProvider, useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage, useCategoryName } from "@/i18n/display";
import { apiPost, apiPut } from "@/lib/api";
import { imageUrl } from "@/lib/images";
import { openWeb } from "@/lib/open-web";
import { postKey, type Post } from "@/lib/post";
import { useCategories, useConditions } from "@/lib/reference-data";

/**
 * Creates a post in a full-screen form. Mount it to open it with an empty form; it posts,
 * reports the result and calls `onClose`. A failed post keeps what was typed.
 */
export function PostForm({
  type,
  onClose,
  onCreated,
}: {
  type: "share" | "wish";
  onClose: () => void;
  /** The post is up; the form has already said so and asked to be closed. */
  onCreated: () => void;
}) {
  const t = useTranslations("HomeFeed");
  const tForm = useTranslations("PostForm");
  const tApp = useTranslations("App.postForm");
  return (
    <FormModal
      initial={EMPTY_DRAFT}
      heading={tForm(type === "share" ? "titleShare" : "titleWish")}
      submitLabel={tForm("submit")}
      note={<Text style={styles.note}>{tApp("websiteNote")}</Text>}
      save={(draft) => apiPost("/api/posts", toPayload(type, draft))}
      savedMessage={t("postCreated")}
      failedMessage={t("postFailed")}
      onClose={onClose}
      onSaved={onCreated}
    />
  );
}

/** The same form for one of the user's posts. Photos can only be taken off here. */
export function EditPostForm({
  post,
  onClose,
  onSaved,
}: {
  post: Post;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations("PostDetail");
  const tForm = useTranslations("PostForm");
  const tApp = useTranslations("App.postForm");
  const locale = useLocale();
  const [initial] = useState(() => draftOf(post));
  const [status, setStatus] = useState(post.status);
  const [removed, setRemoved] = useState<number[]>([]);
  const images = (post.images ?? []).filter((image) => image.s3_key);

  return (
    <FormModal
      initial={initial}
      heading={tForm("titleEdit")}
      submitLabel={tForm("submitEdit")}
      note={
        <>
          <PhotosField
            images={images}
            removed={removed}
            onChange={setRemoved}
          />
          <Pressable
            accessibilityRole="link"
            onPress={() => void openWeb(`/item/${post.public_id}`, locale)}
            style={({ pressed }) => pressed && { opacity: 0.6 }}
          >
            <Text style={[styles.note, styles.noteLink]}>
              {tApp("editNote")}
            </Text>
          </Pressable>
          <View style={styles.status}>
            <Text style={styles.statusLabel}>
              {tForm(status === "active" ? "statusPublic" : "statusHidden")}
            </Text>
            <Switch
              accessibilityLabel={tForm("statusPublic")}
              value={status === "active"}
              onValueChange={(on) => setStatus(on ? "active" : "inactive")}
              trackColor={{ true: Brand.primary }}
            />
          </View>
        </>
      }
      // The web keeps at least one photo on a post.
      isIncomplete={images.length > 0 && removed.length === images.length}
      save={(draft) =>
        apiPut(
          postKey(post.public_id),
          toEditPayload(post, draft, { status, deleteImageIds: removed }),
        )
      }
      savedMessage={t("updated")}
      failedMessage={t("updateFailed")}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

type FormProps = {
  initial: PostDraft;
  heading: string;
  submitLabel: string;
  /** Above the fields. */
  note: ReactNode;
  /** Something in `note` still has to be filled in. */
  isIncomplete?: boolean;
  onClose: () => void;
};

/** Checks the draft, saves it, reports the result and closes. */
function FormModal({
  save,
  savedMessage,
  failedMessage,
  onSaved,
  ...form
}: FormProps & {
  save: (draft: PostDraft) => Promise<unknown>;
  savedMessage: string;
  failedMessage: string;
  onSaved: () => void;
}) {
  const { onClose } = form;
  const apiErrorMessage = useApiErrorMessage();
  const showOnApp = useToast();
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  async function submit(draft: PostDraft, showOnForm: typeof showOnApp) {
    try {
      await save(draft);
    } catch (error) {
      const show = closed.current ? showOnApp : showOnForm;
      show(apiErrorMessage(error, failedMessage), "error");
      return;
    }
    // Closed while it was saving: another form may be open by now.
    if (!closed.current) onClose();
    showOnApp(savedMessage);
    onSaved();
  }

  return (
    <Modal animationType="slide" onRequestClose={onClose}>
      {/* A Modal covers the app's own toasts. */}
      <ToastProvider>
        <Form {...form} onSubmit={submit} />
      </ToastProvider>
    </Modal>
  );
}

function Form({
  initial,
  heading,
  submitLabel,
  note,
  isIncomplete = false,
  onClose,
  onSubmit,
}: FormProps & {
  onSubmit: (
    draft: PostDraft,
    toast: ReturnType<typeof useToast>,
  ) => Promise<void>;
}) {
  const t = useTranslations("PostForm");
  const tCondition = useTranslations("Conditions");
  const formatter = useFormatter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const categories = useCategories();
  const conditions = useConditions();
  const categoryName = useCategoryName();

  const [draft, setDraft] = useState(initial);
  const [tagText, setTagText] = useState("");
  // Fields are marked once the user has tried to post, and unmarked as they are fixed.
  const [tried, setTried] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Blocks a second tap before the disabled button renders.
  const inFlight = useRef(false);

  const edit = (change: Partial<PostDraft>) =>
    setDraft((previous) => ({ ...previous, ...change }));
  // For a new post `initial` is empty and allows nothing extra.
  const check = checkDraft(draft, initial);
  const invalid = tried ? check.fields : {};

  async function submit() {
    if (inFlight.current) return;
    setTried(true);
    if (isIncomplete) return toast(t("missingFields"), "error");
    switch (check.problem) {
      case "titleLength":
        return toast(t("titleLength", LIMITS.title), "error");
      case "contentLength":
        return toast(t("contentLength", LIMITS.content), "error");
      case "duplicateItems":
      case "lastItemRemoved":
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
          {heading}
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
        {note}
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
            {submitting ? t("submitting") : submitLabel}
          </Text>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The post's photos, each with a button that takes it off, or puts it back. */
function PhotosField({
  images,
  removed,
  onChange,
}: {
  images: NonNullable<Post["images"]>;
  removed: number[];
  onChange: (removed: number[]) => void;
}) {
  const t = useTranslations("PostForm");
  if (images.length === 0) return null;
  return (
    <View style={styles.photos}>
      {images.map(({ id, s3_key: key }) => {
        const isRemoved = removed.includes(id);
        return (
          <View key={id} style={styles.photo}>
            <FallbackImage
              sources={[imageUrl(key, "medium"), imageUrl(key, "original")]}
              style={[StyleSheet.absoluteFill, isRemoved && { opacity: 0.25 }]}
              contentFit="cover"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(isRemoved ? "restoreImage" : "removeImage")}
              hitSlop={8}
              onPress={() =>
                onChange(
                  isRemoved
                    ? removed.filter((other) => other !== id)
                    : [...removed, id],
                )
              }
              style={styles.photoButton}
            >
              <WebIcon
                name={isRemoved ? "plus" : "x"}
                color={Brand.white}
                width={14}
              />
            </Pressable>
          </View>
        );
      })}
    </View>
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
  noteLink: {
    textDecorationLine: "underline",
  },
  status: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 10,
  },
  statusLabel: {
    fontFamily: DDin.medium,
    fontSize: 16,
    color: Brand.forestDark,
  },
  photos: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  photo: {
    width: 88,
    height: 88,
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: Brand.primary15,
  },
  photoButton: {
    position: "absolute",
    top: 4,
    right: 4,
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 13,
    backgroundColor: "rgba(0,0,0,0.55)",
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
