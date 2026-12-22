import { render, screen } from "@testing-library/react-native";

import { UpdateVersion } from "@/components/update-version";

const mockUpdates: { createdAt: Date | null } = { createdAt: null };
jest.mock("expo-updates", () => ({
  get createdAt() {
    return mockUpdates.createdAt;
  },
}));

it("shows when the running update was published", async () => {
  mockUpdates.createdAt = new Date(2026, 11, 22, 9, 5);
  await render(<UpdateVersion />);
  expect(screen.getByText("更新於 12/22 09:05")).toBeOnTheScreen();
});

it("shows nothing when the JavaScript comes from Metro", async () => {
  mockUpdates.createdAt = null;
  await render(<UpdateVersion />);
  expect(screen.queryByText(/更新於/)).toBeNull();
});
