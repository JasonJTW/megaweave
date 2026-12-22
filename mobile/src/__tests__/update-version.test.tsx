import { render, screen } from "@testing-library/react-native";

import { UpdateVersion } from "@/components/update-version";
import { I18nProvider } from "@/i18n";

const mockUpdates: { createdAt: Date | null } = { createdAt: null };
jest.mock("expo-updates", () => ({
  get createdAt() {
    return mockUpdates.createdAt;
  },
}));

let mockSavedLocale: string | null = null;
jest.mock("expo-secure-store", () => ({
  getItem: () => mockSavedLocale,
}));

const renderVersion = () =>
  render(
    <I18nProvider>
      <UpdateVersion />
    </I18nProvider>,
  );

it.each([
  [null, "更新於 12/22 09:05"],
  ["en", "Updated 12/22 09:05"],
])(
  "shows when the running update was published (language: %s)",
  async (locale, text) => {
    mockSavedLocale = locale;
    mockUpdates.createdAt = new Date(2026, 11, 22, 9, 5);
    await renderVersion();
    expect(screen.getByText(text)).toBeOnTheScreen();
  },
);

it("shows nothing when the JavaScript comes from Metro", async () => {
  mockSavedLocale = null;
  mockUpdates.createdAt = null;
  await renderVersion();
  expect(screen.queryByText(/更新於/)).toBeNull();
});
