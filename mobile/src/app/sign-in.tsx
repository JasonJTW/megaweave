import { useEffect } from "react";

import { SignInScreen } from "@/components/auth/sign-in-screen";
import { goBack, PageHeader } from "@/components/page-header";
import { useAuth } from "@/lib/auth";

/** Signing in from a page over the tabs: closes itself, back to that page, once done. */
export default function SignInPage() {
  const { status } = useAuth();
  useEffect(() => {
    if (status === "signedIn") goBack();
  }, [status]);

  return <SignInScreen header={<PageHeader />} />;
}
