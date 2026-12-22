import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import {
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslations } from "use-intl";

import { ChatImage } from "@/components/chat/chat-image";
import { WebIcon } from "@/components/icons/web-icon";
import { DDin } from "@/constants/brand";

/** All the chat's images full screen, oldest first: swipe between them, pinch to zoom. */
export function ImageViewer({
  urls,
  initialUrl,
  onClose,
}: {
  urls: string[];
  initialUrl: string;
  onClose: () => void;
}) {
  const t = useTranslations("Chat");
  const tApp = useTranslations("App.chat");
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [index, setIndex] = useState(() =>
    Math.max(0, urls.indexOf(initialUrl)),
  );

  return (
    <Modal
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.backdrop} accessibilityViewIsModal>
        <FlatList
          testID="image-viewer"
          horizontal
          pagingEnabled
          data={urls}
          keyExtractor={(url, i) => `${i}-${url}`}
          initialScrollIndex={index}
          getItemLayout={(_, i) => ({
            length: width,
            offset: width * i,
            index: i,
          })}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(event) =>
            setIndex(Math.round(event.nativeEvent.contentOffset.x / width))
          }
          renderItem={({ item }) => (
            <ScrollView
              // Zooming is iOS only (React Native's ScrollView).
              maximumZoomScale={5}
              centerContent
              showsHorizontalScrollIndicator={false}
              showsVerticalScrollIndicator={false}
              style={{ width, height }}
            >
              <Pressable onPress={onClose} accessible={false}>
                <ChatImage
                  url={item}
                  accessibilityLabel={t("fullSizeImageAlt")}
                  contentFit="contain"
                  style={{ width, height }}
                />
              </Pressable>
            </ScrollView>
          )}
        />
        <View style={[styles.bar, { top: insets.top }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tApp("closeImage")}
            hitSlop={8}
            onPress={onClose}
            style={styles.barButton}
          >
            <WebIcon name="x" color="#FFFFFF" width={24} />
          </Pressable>
          <Text style={styles.position}>
            {index + 1} / {urls.length}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tApp("openImageInBrowser")}
            hitSlop={8}
            onPress={() => void WebBrowser.openBrowserAsync(urls[index])}
            style={styles.barButton}
          >
            <WebIcon name="share" color="#FFFFFF" width={22} />
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.9)",
  },
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
  },
  barButton: {
    padding: 8,
  },
  position: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: "rgba(255,255,255,0.6)",
  },
});
