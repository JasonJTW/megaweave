import { Stack } from "expo-router";

export const unstable_settings = {
  // A deep link to a chat (a push, a notification) opens with the list below it.
  anchor: "index",
};

export default function MessagesLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
