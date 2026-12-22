import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";

import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";

type Props = Omit<TextInputProps, "ref" | "style" | "placeholderTextColor"> & {
  invalid?: boolean;
  /** Shows a clear button; pass it only while there is something to clear. */
  onClear?: () => void;
  clearLabel?: string;
  style?: StyleProp<ViewStyle>;
};

// The web's rounded Input. Its placeholder is also its accessible name.
export function TextField({
  invalid,
  onClear,
  clearLabel,
  style,
  multiline,
  ...input
}: Props) {
  return (
    <View style={style}>
      <TextInput
        accessibilityLabel={input.placeholder}
        {...input}
        multiline={multiline}
        placeholderTextColor={Brand.primary75}
        style={[
          styles.input,
          multiline && styles.multiline,
          onClear && styles.clearable,
          invalid && styles.invalid,
        ]}
      />
      {onClear && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={clearLabel}
          onPress={onClear}
          hitSlop={6}
          style={styles.clear}
        >
          <WebIcon name="delete" width={14} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: "#C4D0C2",
    borderRadius: 22,
    backgroundColor: Brand.white,
    paddingHorizontal: 14,
    paddingVertical: 8,
    fontFamily: DDin.medium,
    fontSize: 18,
    color: Brand.forestDark,
  },
  multiline: {
    minHeight: 120,
    borderRadius: 20,
    textAlignVertical: "top",
  },
  clearable: {
    paddingRight: 40,
  },
  invalid: {
    borderColor: "#EF4444",
  },
  clear: {
    position: "absolute",
    right: 4,
    top: 4,
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
});
