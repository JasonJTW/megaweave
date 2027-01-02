import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";
import {
  getPlace,
  newSearchSession,
  searchPlaces,
  type Place,
  type PlaceSuggestion,
} from "@/lib/places";

/** An address that is picked from a search, so it always has coordinates. */
export function AddressField({
  label,
  placeholder,
  place,
  onChange,
}: {
  label: string;
  placeholder: string;
  place: Place | null;
  onChange: (place: Place) => void;
}) {
  const [searching, setSearching] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${place?.fullAddress ?? placeholder}`}
        onPress={() => setSearching(true)}
        style={({ pressed }) => [styles.box, pressed && { opacity: 0.6 }]}
      >
        <Text style={[styles.address, !place && { color: "#6B7280" }]}>
          {place?.fullAddress ?? placeholder}
        </Text>
        <WebIcon name="search" color={Brand.primary75} width={18} />
      </Pressable>
      {searching && (
        <AddressSearch
          title={label}
          placeholder={placeholder}
          onClose={() => setSearching(false)}
          onPick={(picked) => {
            onChange(picked);
            setSearching(false);
          }}
        />
      )}
    </View>
  );
}

const TYPING_PAUSE_MS = 300;
const MIN_LENGTH = 2;

function AddressSearch({
  title,
  placeholder,
  onClose,
  onPick,
}: {
  title: string;
  placeholder: string;
  onClose: () => void;
  onPick: (place: Place) => void;
}) {
  const t = useTranslations("App");
  const insets = useSafeAreaInsets();
  const [session] = useState(newSearchSession);
  const [text, setText] = useState("");
  const [result, setResult] = useState<{
    for: string;
    places: PlaceSuggestion[];
    failed?: boolean;
  }>({ for: "", places: [] });
  const [picking, setPicking] = useState(false);
  const [pickFailed, setPickFailed] = useState(false);
  const query = text.trim();
  const isSearch = query.length >= MIN_LENGTH;
  const settled = result.for === query;

  useEffect(() => {
    if (!isSearch) return;
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const places = await searchPlaces(query, session);
        if (!stale) setResult({ for: query, places });
      } catch (error) {
        console.warn("Could not search for places", error);
        if (!stale) setResult({ for: query, places: [], failed: true });
      }
    }, TYPING_PAUSE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query, isSearch, session]);

  // A place that arrives after the search was closed is no longer wanted.
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  async function pick({ id }: PlaceSuggestion) {
    setPicking(true);
    setPickFailed(false);
    try {
      const place = await getPlace(id, session);
      if (isOpen.current) onPick(place);
    } catch (error) {
      console.warn("Could not read the place", error);
      setPicking(false);
      setPickFailed(true);
    }
  }

  const message = pickFailed
    ? t("networkError")
    : !isSearch || !settled
      ? null
      : result.failed
        ? t("networkError")
        : result.places.length === 0
          ? t("delivery.noPlaces")
          : null;

  return (
    <Modal animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={[styles.search, { paddingTop: insets.top + 8 }]}
      >
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("delivery.closeSearch")}
            hitSlop={12}
            onPress={onClose}
          >
            <WebIcon name="x" color={Brand.gray700} width={24} />
          </Pressable>
        </View>
        <TextInput
          accessibilityLabel={title}
          autoFocus
          autoCorrect={false}
          placeholder={placeholder}
          placeholderTextColor="#6B7280"
          value={text}
          onChangeText={setText}
          returnKeyType="search"
          style={styles.input}
        />
        <FlatList
          data={isSearch ? result.places : []}
          keyExtractor={(place) => place.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
          ListHeaderComponent={
            picking || (isSearch && !settled) ? (
              <ActivityIndicator color={Brand.primary} style={styles.status} />
            ) : message ? (
              <Text accessibilityRole="alert" style={styles.status}>
                {message}
              </Text>
            ) : undefined
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[item.title, item.detail]
                .filter(Boolean)
                .join(", ")}
              disabled={picking}
              onPress={() => void pick(item)}
              style={({ pressed }) => [
                styles.place,
                (pressed || picking) && { opacity: 0.5 },
              ]}
            >
              <WebIcon name="location" color={Brand.primary} width={18} />
              <View style={{ flex: 1 }}>
                <Text style={styles.placeTitle}>{item.title}</Text>
                {item.detail !== "" && (
                  <Text style={styles.placeDetail}>{item.detail}</Text>
                )}
              </View>
            </Pressable>
          )}
        />
        <Text style={styles.credit}>Google Maps</Text>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  field: {
    gap: 6,
  },
  label: {
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 14,
    color: Brand.gray700,
  },
  box: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Brand.gray300,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  address: {
    flex: 1,
    fontFamily: DDin.regular,
    fontSize: 15,
    lineHeight: 21,
    color: "#111827",
  },
  search: {
    flex: 1,
    paddingHorizontal: 20,
    backgroundColor: Brand.white,
  },
  header: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  title: {
    flex: 1,
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 18,
    color: "#111827",
  },
  input: {
    minHeight: 48,
    marginVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Brand.gray300,
    paddingHorizontal: 14,
    fontFamily: DDin.regular,
    fontSize: 17,
    color: "#111827",
  },
  status: {
    paddingVertical: 20,
    textAlign: "center",
    fontFamily: DDin.regular,
    fontSize: 15,
    color: "#6B7280",
  },
  place: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Brand.gray300,
  },
  placeTitle: {
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 16,
    lineHeight: 22,
    color: "#111827",
  },
  placeDetail: {
    fontFamily: DDin.regular,
    fontSize: 13,
    lineHeight: 18,
    color: "#6B7280",
  },
  credit: {
    paddingVertical: 8,
    textAlign: "right",
    fontSize: 12,
    color: "#5E5E5E",
  },
});
