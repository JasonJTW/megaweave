import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { TextField } from "@/components/fields/text-field";
import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";

/** `tags` with what is typed in the box added, unless it is empty or already there. */
export function withPendingTag(tags: string[], text: string): string[] {
  const tag = text.trim().replace(/^#/, "");
  return tag && !tags.includes(tag) ? [...tags, tag] : tags;
}

// Hashtags as chips; a space, the return key or leaving the box adds the typed one.
export function TagsField({
  tags,
  onChange,
  text,
  onChangeText,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  /** The tag being typed. Submitting the form adds it too (withPendingTag). */
  text: string;
  onChangeText: (text: string) => void;
}) {
  const t = useTranslations("PostForm");

  function commit(typed: string) {
    onChange(withPendingTag(tags, typed));
    onChangeText("");
  }

  return (
    <View style={styles.field}>
      <TextField
        placeholder={t("tagPlaceholder")}
        value={text}
        // Only a typed space ends a tag: the pinyin keyboard puts other space characters
        // (U+2006) in text that is still being composed.
        onChangeText={(typed) =>
          /[ \u3000]$/.test(typed) ? commit(typed) : onChangeText(typed)
        }
        onSubmitEditing={() => commit(text)}
        submitBehavior="submit"
        onBlur={() => commit(text)}
        onKeyPress={({ nativeEvent }) => {
          if (nativeEvent.key === "Backspace" && text === "") {
            onChange(tags.slice(0, -1));
          }
        }}
      />
      {tags.length > 0 && (
        <View style={styles.chips}>
          {tags.map((tag) => (
            <Pressable
              key={tag}
              accessibilityRole="button"
              accessibilityLabel={t("removeTag", { tag })}
              hitSlop={6}
              onPress={() => onChange(tags.filter((other) => other !== tag))}
              style={styles.chip}
            >
              <Text style={styles.label}>#{tag}</Text>
              <WebIcon name="x" color={Brand.primary75} width={12} />
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    flex: 1,
    gap: 6,
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    backgroundColor: Brand.primary15,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  label: {
    fontFamily: DDin.medium,
    fontSize: 14,
    color: Brand.primary,
  },
});
