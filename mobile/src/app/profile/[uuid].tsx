import { useLocalSearchParams } from "expo-router";

import { PublicProfile } from "@/components/profile/public-profile";

export default function PublicProfileScreen() {
  const { uuid } = useLocalSearchParams<{ uuid: string }>();
  return <PublicProfile publicId={uuid} />;
}
