import Constants from "expo-constants";
import { Platform } from "react-native";

export type SocialProvider = "google" | "facebook";

/** The sign-in request the server takes for a provider's credential. */
export type SocialCredential = {
  path: "/api/signin/google" | "/api/signin/facebook";
  body: Record<string, string>;
};

// Public client ids from app.config.ts (`extra`), per app variant. A provider whose ids
// are missing has no native config in the build either.
type SocialConfig = {
  googleWebClientId?: string;
  googleIosClientId?: string;
  facebookReady?: boolean;
};
const config: SocialConfig = Constants.expoConfig?.extra ?? {};

export class ProviderNotSetUpError extends Error {
  constructor(provider: SocialProvider) {
    super(`${provider} sign-in is not set up in this build`);
  }
}

let googleConfigured = false;

// Opens the provider's native sign-in sheet. Resolves null when the user cancels; other
// failures (no network, a misconfigured client id) reject. The SDKs load on first use, so
// a build without a provider's native config never touches its module.
export async function socialSignIn(
  provider: SocialProvider,
): Promise<SocialCredential | null> {
  return provider === "google" ? googleSignIn() : facebookSignIn();
}

async function googleSignIn(): Promise<SocialCredential | null> {
  if (!config.googleIosClientId) throw new ProviderNotSetUpError("google");
  const { GoogleSignin, statusCodes } =
    await import("@react-native-google-signin/google-signin");
  if (!googleConfigured) {
    // The id token's audience is the web client id: the server verifies Google tokens
    // against GOOGLE_CLIENT_ID, the same id the web client uses.
    GoogleSignin.configure({
      webClientId: config.googleWebClientId,
      iosClientId: config.googleIosClientId,
    });
    googleConfigured = true;
  }
  try {
    const response = await GoogleSignin.signIn();
    if (response.type === "cancelled") return null;
    const idToken = response.data.idToken;
    if (!idToken) throw new Error("Google did not return an id token");
    return { path: "/api/signin/google", body: { credential: idToken } };
  } catch (error) {
    if (isCode(error, statusCodes.SIGN_IN_CANCELLED)) return null;
    throw error;
  } finally {
    // Our session is the server's; forgetting the Google account here makes the next
    // sign-in show the account picker, so another account can be chosen.
    void GoogleSignin.signOut().catch(() => {});
  }
}

async function facebookSignIn(): Promise<SocialCredential | null> {
  if (!config.facebookReady) throw new ProviderNotSetUpError("facebook");
  const { AccessToken, AuthenticationToken, LoginManager } =
    await import("react-native-fbsdk-next");
  LoginManager.logOut();
  // iOS: Limited Login never shows the App Tracking prompt and returns an OIDC token,
  // which the server verifies against Facebook's keys. Android has no Limited Login.
  const result = await LoginManager.logInWithPermissions(
    ["public_profile", "email"],
    "limited",
  );
  if (result.isCancelled) return null;

  if (Platform.OS === "ios") {
    const token = await AuthenticationToken.getAuthenticationTokenIOS();
    if (!token) throw new Error("Facebook did not return a token");
    return {
      path: "/api/signin/facebook",
      body: { authenticationToken: token.authenticationToken },
    };
  }
  const token = await AccessToken.getCurrentAccessToken();
  if (!token) throw new Error("Facebook did not return a token");
  return {
    path: "/api/signin/facebook",
    body: { accessToken: token.accessToken },
  };
}

function isCode(error: unknown, code: string) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}
