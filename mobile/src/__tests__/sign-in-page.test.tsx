import { fireEvent, screen } from "@testing-library/react-native";
import { router } from "expo-router";
import { openBrowserAsync } from "expo-web-browser";

import SignInPage from "@/app/sign-in";
import { useAuth } from "@/lib/auth";
import { renderScreen, rerenderScreen } from "@/test/render";

jest.mock("expo-router", () => ({
  router: { back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn() },
}));
jest.mock("expo-secure-store", () => ({ getItem: jest.fn(() => "en") }));
jest.mock("expo-web-browser", () => ({
  openBrowserAsync: jest.fn(async () => ({ type: "cancel" })),
}));
jest.mock("@/lib/auth", () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: jest.fn(),
}));

const authenticate = (status: "signedIn" | "signedOut") =>
  jest
    .mocked(useAuth)
    .mockReturnValue({ status, user: { userId: 7 } } as unknown as ReturnType<
      typeof useAuth
    >);

it.each([
  [true, "back"],
  // Opened by a link: there is nothing to go back to.
  [false, "replace"],
] as const)(
  "closes itself once signed in (canGoBack %s: %s)",
  async (canGoBack, leaves) => {
    jest.mocked(router.canGoBack).mockReturnValue(canGoBack);
    authenticate("signedOut");
    await renderScreen(<SignInPage />);
    expect(screen.getByPlaceholderText("Enter your email")).toBeOnTheScreen();
    expect(router[leaves]).not.toHaveBeenCalled();

    authenticate("signedIn");
    await rerenderScreen(<SignInPage />);
    expect(router[leaves]).toHaveBeenCalledTimes(1);
  },
);

it("sends a forgotten password to the website, in the app's language", async () => {
  authenticate("signedOut");
  await renderScreen(<SignInPage />);

  await fireEvent.press(screen.getByRole("link", { name: "Forgot password?" }));

  expect(openBrowserAsync).toHaveBeenCalledWith(
    "https://megaweaving.net/en/forgot-password",
  );
});
