import * as WebBrowser from "expo-web-browser";
import { Text, type TextProps } from "react-native";

const URLS = /(https?:\/\/[^\s<>"，。、！？；：（）「」]+)/;

// Text whose http(s) links open in the in-app browser.
export function LinkedText({ text, ...props }: { text: string } & TextProps) {
  return (
    <Text {...props}>
      {text.split(URLS).map((part, index) =>
        // split() with one capture group puts the links at the odd positions.
        index % 2 === 1 ? (
          <Text
            key={index}
            accessibilityRole="link"
            onPress={() => void WebBrowser.openBrowserAsync(part)}
            style={{ color: "#2563EB" }}
          >
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}
