import { useLocalSearchParams } from "expo-router";
import { useTranslations } from "use-intl";

import { SignedInOnly } from "@/components/chat/signed-in-only";
import { DeliveryTracking } from "@/components/delivery/delivery-tracking";
import { PageHeader } from "@/components/page-header";

export default function DeliveryScreen() {
  const t = useTranslations("Delivery");
  const { orderId } = useLocalSearchParams<{ orderId: string }>();
  return (
    <SignedInOnly hint={t("signInBody")} header={<PageHeader />}>
      <DeliveryTracking key={orderId} orderId={orderId} />
    </SignedInOnly>
  );
}
