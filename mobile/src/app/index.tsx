import { useState } from "react";
import { ActivityIndicator, FlatList, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import useSWR from "swr";

import { ThemedText } from "@/components/themed-text";
import { ThemedView } from "@/components/themed-view";
import { BottomTabInset, Spacing } from "@/constants/theme";
import { API_BASE_URL, apiGet } from "@/lib/api";

// Shape from server/openapi.yaml (#/components/schemas/Category)
type Category = {
  id: number;
  name_en: string | null;
  description: string | null;
  status: "active" | "inactive";
};

export default function HomeScreen() {
  const { data, error, isLoading, mutate } = useSWR<{
    categories: Category[];
  }>("/api/categories", apiGet);
  // Only the pull gesture shows the native spinner, not SWR's background revalidation.
  const [pulling, setPulling] = useState(false);

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={["top"]}>
        <ThemedText type="subtitle">分類</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {API_BASE_URL}
        </ThemedText>

        {isLoading && <ActivityIndicator style={styles.status} />}
        {error && (
          <ThemedText style={styles.status}>
            連不到 server：{String(error.message ?? error)}
          </ThemedText>
        )}

        <FlatList
          testID="categories"
          data={data?.categories ?? []}
          keyExtractor={(category) => String(category.id)}
          contentContainerStyle={styles.list}
          refreshing={pulling}
          onRefresh={async () => {
            setPulling(true);
            // SWR 2.5's argument-less mutate() resolves even when the refetch fails (the
            // error lands in `error`, shown above); finally keeps the spinner from
            // sticking should a version ever reject instead.
            try {
              await mutate();
            } finally {
              setPulling(false);
            }
          }}
          renderItem={({ item }) => (
            <ThemedView type="backgroundElement" style={styles.row}>
              <ThemedText type="smallBold">{item.name_en}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {item.description}
              </ThemedText>
            </ThemedView>
          )}
        />
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
    paddingHorizontal: Spacing.three,
    gap: Spacing.one,
  },
  status: {
    marginTop: Spacing.four,
  },
  list: {
    gap: Spacing.two,
    paddingTop: Spacing.three,
    paddingBottom: BottomTabInset + Spacing.four,
  },
  row: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
