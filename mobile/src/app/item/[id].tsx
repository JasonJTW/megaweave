import { useLocalSearchParams } from "expo-router";

import { PostDetail } from "@/components/item/post-detail";

export default function PostScreen() {
  const { id, comment } = useLocalSearchParams<{
    id: string;
    comment?: string;
  }>();
  return <PostDetail publicId={id} commentId={comment} />;
}
