import { fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { SWRConfig, useSWRConfig } from "swr";

import { apiGet } from "@/lib/api";
import { invalidateWeave, useWeave, type Weave } from "@/lib/weave";

jest.mock("@/lib/api", () => ({ apiGet: jest.fn() }));

const get = jest.mocked(apiGet);
const weave = (status: Weave["status"]) => ({ id: 7, status }) as Weave;

function Status({ listed }: { listed?: Weave }) {
  const { weave: shown } = useWeave(7, listed);
  return <Text testID="status">{shown?.status}</Text>;
}
function App({ children }: { children: React.ReactNode }) {
  const { mutate } = useSWRConfig();
  return (
    <>
      <Text onPress={() => void invalidateWeave(mutate, 7)}>socket event</Text>
      {children}
    </>
  );
}
const cache = new Map();
const app = (child: React.ReactNode) => (
  <SWRConfig
    value={{ provider: () => cache, fetcher: apiGet, dedupingInterval: 0 }}
  >
    <App>{child}</App>
  </SWRConfig>
);

afterEach(() => {
  cache.clear();
  get.mockReset();
});

it("shows a Weave's new state after it changed while no card was on screen", async () => {
  // The chat's card fetches it, then the chat closes.
  get.mockResolvedValue({ weave: weave("requested") });
  const { rerender } = await render(app(<Status />));
  expect(await screen.findByText("requested")).toBeTruthy();
  await rerender(app(null));

  // The other side approves; the socket event finds no card to refetch.
  get.mockResolvedValue({ weave: weave("approved") });
  await fireEvent.press(screen.getByText("socket event"));

  // The profile's list brings the Weave as it is now.
  await rerender(app(<Status listed={weave("approved")} />));
  expect(await screen.findByText("approved")).toBeTruthy();
});

it("makes no request for a Weave a list brought", async () => {
  await render(app(<Status listed={weave("requested")} />));
  expect(screen.getByText("requested")).toBeTruthy();
  expect(get).not.toHaveBeenCalled();
});
