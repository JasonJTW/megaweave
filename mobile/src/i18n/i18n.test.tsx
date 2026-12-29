import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { Text } from "react-native";
import { useTranslations } from "use-intl";

import { LanguageSwitcher } from "@/components/language-switcher";
import { useApiErrorMessage, useDisplayName } from "@/i18n/display";
import { ApiError } from "@/lib/api";
import { renderScreen } from "@/test/render";

import appEn from "./messages/en.json";
import appZhTW from "./messages/zh-TW.json";

jest.mock("expo-secure-store", () => ({
  getItem: jest.fn(() => null),
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

function Sample({ error }: { error?: unknown }) {
  const t = useTranslations("Notifications");
  const errorMessage = useApiErrorMessage();
  const displayName = useDisplayName();
  return (
    <>
      <LanguageSwitcher />
      <Text>{t("title")}</Text>
      <Text>{displayName("org-anonymous")}</Text>
      {error !== undefined && (
        <Text testID="error">{errorMessage(error, "fallback")}</Text>
      )}
    </>
  );
}

test("starts in Traditional Chinese, switches to English and remembers it", async () => {
  await renderScreen(<Sample />);
  expect(screen.getByText("通知")).toBeOnTheScreen();
  expect(screen.getByText("匿名")).toBeOnTheScreen();

  await fireEvent.press(screen.getByText("English"));

  expect(screen.getByText("Notifications")).toBeOnTheScreen();
  await waitFor(() =>
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith("locale", "en"),
  );
});

test("opens in the language picked last time", async () => {
  jest.mocked(SecureStore.getItem).mockReturnValueOnce("en");
  await renderScreen(<Sample />);
  expect(screen.getByText("Notifications")).toBeOnTheScreen();
});

test.each([
  [new ApiError(401, "INVALID_CREDENTIALS"), "Email 或密碼錯誤。"],
  [new ApiError(500, undefined), "fallback"],
  [new TypeError("Network request failed"), "連不到伺服器，請稍後再試"],
])("words the error %s", async (error, expected) => {
  await renderScreen(<Sample error={error} />);
  expect(screen.getByTestId("error")).toHaveTextContent(expected);
});

test("the app's own texts exist in both languages", () => {
  const keys = (node: object, path = ""): string[] =>
    Object.entries(node).flatMap(([key, value]) =>
      typeof value === "object"
        ? keys(value, `${path}${key}.`)
        : [`${path}${key}`],
    );
  expect(keys(appEn).sort()).toEqual(keys(appZhTW).sort());
});
