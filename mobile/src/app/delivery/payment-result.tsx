import { useLocalSearchParams } from "expo-router";
import { useTranslations } from "use-intl";

import { SignedInOnly } from "@/components/chat/signed-in-only";
import { PaymentResult } from "@/components/delivery/payment-result";
import { PageHeader } from "@/components/page-header";

export default function PaymentResultScreen() {
  const t = useTranslations("Delivery");
  const { MerchantTradeNo: tradeNo, pay } = useLocalSearchParams<{
    MerchantTradeNo?: string;
    /** Set right after ordering: the page to pay on, which opens at once. */
    pay?: string;
  }>();
  return (
    <SignedInOnly hint={t("signInBody")} header={<PageHeader />}>
      <PaymentResult key={tradeNo} tradeNo={tradeNo} paymentPath={pay} />
    </SignedInOnly>
  );
}
