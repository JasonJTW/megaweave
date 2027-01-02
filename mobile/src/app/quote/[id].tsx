import { useLocalSearchParams } from "expo-router";
import { useTranslations } from "use-intl";

import { SignedInOnly } from "@/components/chat/signed-in-only";
import { DeliveryQuote } from "@/components/delivery/delivery-quote";
import { PageHeader } from "@/components/page-header";

/** The delivery quote the website unfolds on a post's page. */
export default function QuoteScreen() {
  const t = useTranslations("Lalamove.quotation");
  const { id, weaveId } = useLocalSearchParams<{
    id: string;
    weaveId?: string;
  }>();
  return (
    <SignedInOnly hint={t("signInForQuote")} header={<PageHeader />}>
      <DeliveryQuote postId={id} weaveId={Number(weaveId) || undefined} />
    </SignedInOnly>
  );
}
