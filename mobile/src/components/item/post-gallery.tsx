import { useRef, useState, type ReactNode } from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useTranslations } from "use-intl";

import { ImageViewer } from "@/components/chat/image-viewer";
import { FallbackImage } from "@/components/fallback-image";
import { WebIcon } from "@/components/icons/web-icon";
import { Brand } from "@/constants/brand";
import { imageUrl } from "@/lib/images";

/** A post's photos: swipe or pick a thumbnail, tap for the full-screen viewer. */
export function PostGallery({
  imageKeys,
  children,
}: {
  imageKeys: string[];
  /** Laid over the bottom of the photo. */
  children?: ReactNode;
}) {
  const t = useTranslations("ImageGallery");
  const listRef = useRef<FlatList<string>>(null);
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  const [viewing, setViewing] = useState(false);

  function show(next: number) {
    setIndex(next);
    listRef.current?.scrollToOffset({ offset: next * width, animated: true });
  }

  return (
    <View>
      <View
        style={styles.frame}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      >
        {width > 0 && (
          <FlatList
            ref={listRef}
            testID="gallery"
            horizontal
            pagingEnabled
            data={imageKeys}
            extraData={width}
            keyExtractor={(key, i) => `${i}-${key}`}
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={(event) =>
              setIndex(Math.round(event.nativeEvent.contentOffset.x / width))
            }
            renderItem={({ item, index: i }) => (
              <Pressable
                accessibilityRole="imagebutton"
                accessibilityLabel={t("imageAlt", { index: i + 1 })}
                onPress={() => setViewing(true)}
                style={{ width, height: "100%" }}
              >
                <FallbackImage
                  sources={[
                    imageUrl(item, "medium"),
                    imageUrl(item, "original"),
                  ]}
                  style={StyleSheet.absoluteFill}
                  contentFit="contain"
                  transition={200}
                />
              </Pressable>
            )}
          />
        )}
        <View style={styles.overlay} pointerEvents="none">
          {children}
        </View>
        {index > 0 && (
          <Arrow
            side="left"
            label={t("imageAlt", { index })}
            onPress={() => show(index - 1)}
          />
        )}
        {index < imageKeys.length - 1 && (
          <Arrow
            side="right"
            label={t("imageAlt", { index: index + 2 })}
            onPress={() => show(index + 1)}
          />
        )}
      </View>
      {imageKeys.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.thumbnails}
          contentContainerStyle={styles.thumbnailRow}
        >
          {imageKeys.map((key, i) => (
            <Pressable
              key={`${i}-${key}`}
              accessibilityRole="button"
              accessibilityLabel={t("thumbnailAlt", { index: i + 1 })}
              accessibilityState={{ selected: i === index }}
              onPress={() => show(i)}
              style={[styles.thumbnail, i === index && styles.selected]}
            >
              <FallbackImage
                sources={[imageUrl(key, "thumb"), imageUrl(key, "original")]}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
              />
            </Pressable>
          ))}
        </ScrollView>
      )}
      {viewing && (
        <ImageViewer
          urls={imageKeys.map((key) => imageUrl(key)!)}
          initialIndex={index}
          onClose={() => setViewing(false)}
        />
      )}
    </View>
  );
}

function Arrow({
  side,
  label,
  onPress,
}: {
  side: "left" | "right";
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={onPress}
      style={[styles.arrow, side === "left" ? { left: 12 } : { right: 12 }]}
    >
      <WebIcon
        name={side === "left" ? "chevronLeft" : "chevronRight"}
        color={Brand.white}
        width={20}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  frame: {
    height: 420,
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: "#E5E7EB",
  },
  overlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    padding: 20,
  },
  arrow: {
    position: "absolute",
    top: 192,
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 18,
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  thumbnails: {
    marginTop: 16,
  },
  thumbnailRow: {
    gap: 8,
  },
  thumbnail: {
    width: 64,
    height: 64,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: "#E5E7EB",
    overflow: "hidden",
    opacity: 0.7,
  },
  selected: {
    borderColor: Brand.primary,
    opacity: 1,
  },
});
