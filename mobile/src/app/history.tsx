import { useTranslations } from "use-intl";

import { SignedInOnly } from "@/components/chat/signed-in-only";
import { ViewingHistory } from "@/components/history/viewing-history";
import { PageHeader } from "@/components/page-header";
import { useAuth } from "@/lib/auth";

export default function HistoryScreen() {
  const t = useTranslations("History");
  const auth = useAuth();
  return (
    <SignedInOnly hint={t("signInToView")} header={<PageHeader />}>
      {auth.status === "signedIn" && (
        <ViewingHistory userId={auth.user.userId} />
      )}
    </SignedInOnly>
  );
}
