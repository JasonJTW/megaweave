import { fireEvent, render, screen } from "@testing-library/react-native";
import { SWRConfig } from "swr";

import HomeScreen from "@/app/index";
import { apiGet } from "@/lib/api";

jest.mock("@/lib/api", () => ({
  API_BASE_URL: "http://api.test",
  apiGet: jest.fn(),
}));

const category = (id: number, name: string) => ({
  id,
  name_en: name,
  description: `${name} things`,
  status: "active",
});

// A fresh SWR cache per test, so one test's data never leaks into the next.
function renderHome() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <HomeScreen />
    </SWRConfig>,
  );
}

beforeEach(() => jest.mocked(apiGet).mockReset());

it("lists the categories from the API", async () => {
  jest.mocked(apiGet).mockResolvedValue({
    categories: [category(1, "Books"), category(2, "Toys")],
  });

  await renderHome();

  expect(await screen.findByText("Books")).toBeOnTheScreen();
  expect(screen.getByText("Toys things")).toBeOnTheScreen();
  expect(apiGet).toHaveBeenCalledWith("/api/categories");
});

it("says the server is unreachable when the request fails", async () => {
  jest.mocked(apiGet).mockRejectedValue(new Error("Network request failed"));

  await renderHome();

  expect(
    await screen.findByText(/連不到 server：Network request failed/),
  ).toBeOnTheScreen();
});

it("pull-to-refresh fetches the categories again", async () => {
  jest
    .mocked(apiGet)
    .mockResolvedValueOnce({ categories: [category(1, "Books")] })
    .mockResolvedValueOnce({
      categories: [category(1, "Books"), category(3, "Tools")],
    });
  await renderHome();
  await screen.findByText("Books");

  await fireEvent(screen.getByTestId("categories"), "refresh");

  expect(await screen.findByText("Tools")).toBeOnTheScreen();
  expect(apiGet).toHaveBeenCalledTimes(2);
});

it("a failed refresh stops the spinner and shows the error", async () => {
  jest
    .mocked(apiGet)
    .mockResolvedValueOnce({ categories: [category(1, "Books")] })
    .mockRejectedValueOnce(new Error("Network request failed"));
  await renderHome();
  await screen.findByText("Books");

  await fireEvent(screen.getByTestId("categories"), "refresh");

  expect(
    await screen.findByText(/連不到 server：Network request failed/),
  ).toBeOnTheScreen();
  expect(
    screen.getByTestId("categories").props.refreshControl.props.refreshing,
  ).toBe(false);
});
