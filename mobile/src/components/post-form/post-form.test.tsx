import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { SWRConfig } from "swr";

import { ApiError, apiGet, apiPost, apiPut } from "@/lib/api";
import type { Post } from "@/lib/post";
import { renderScreen } from "@/test/render";

import { monthOf, weeksOf } from "./expiry-day";
import { EditPostForm, PostForm } from "./post-form";

jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  apiPut: jest.fn(),
}));
jest.mock("@/lib/auth", () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({ status: "signedOut" }),
}));
jest.mock("expo-secure-store", () => ({ getItem: jest.fn(() => "en") }));

const DESCRIPTION =
  "description... If you have multiple items, feel free to list them below.";
const onClose = jest.fn();
const onCreated = jest.fn();

const press = (label: string) => fireEvent.press(screen.getByLabelText(label));
const type = (label: string, text: string, index = 0) =>
  fireEvent.changeText(screen.getAllByLabelText(label)[index], text);
const submit = () => fireEvent.press(screen.getByText("Post"));

async function openForm() {
  await renderScreen(
    <SWRConfig value={{ provider: () => new Map() }}>
      <PostForm type="share" onClose={onClose} onCreated={onCreated} />
    </SWRConfig>,
  );
}

async function fillRequired() {
  await press("Category");
  await fireEvent.press(await screen.findByText("Home & Living"));
  await press("Condition");
  await fireEvent.press(
    await screen.findByText("Good - Normal wear, fully functional"),
  );
  await type("Title", "Two chairs");
  await type(DESCRIPTION, "Solid wood");
  await press("Expiry date");
  await press("December 30, 2026");
}

beforeEach(() => {
  // 23 December, 01:00 in Taipei, still the 22nd in UTC. SWR and the test library keep
  // their real timers.
  jest.useFakeTimers({
    now: new Date("2026-12-22T17:00:00Z"),
    doNotFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "setImmediate",
      "clearImmediate",
      "queueMicrotask",
      "nextTick",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
  jest.mocked(SecureStore.getItem).mockReturnValue("en");
  jest.mocked(apiGet).mockImplementation(async (path: string) =>
    path === "/api/categories"
      ? { categories: [{ id: 7, name_en: "Home" }] }
      : {
          conditions: [{ id: 1, level: 3, name: "Good", description: "ok" }],
        },
  );
  jest.mocked(apiPost).mockReset().mockResolvedValue({});
  jest.mocked(apiPut).mockReset().mockResolvedValue({});
  onClose.mockReset();
  onCreated.mockReset();
});
afterEach(() => jest.useRealTimers());

it("posts what the web form would, without photos", async () => {
  await openForm();
  await fillRequired();
  await type("e.g. #poster #TABF", "#wood ");
  await type("e.g. #poster #TABF", "chair");
  await type("Item (Optional)", " Chair ");
  await type("Quantity", "2");
  await press("Add item");
  await submit();

  await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(apiPost).toHaveBeenCalledTimes(1);
  expect(apiPost).toHaveBeenCalledWith("/api/posts", {
    type: "share",
    title: "Two chairs",
    content: "Solid wood",
    categoryId: 7,
    conditionLevel: 3,
    tags: "wood, chair",
    // The end of 30 December in Taipei.
    expiresAt: "2026-12-30T15:59:59.000Z",
    items: [{ title: "Chair", quantity: 2 }],
    stagingKeys: [],
  });
});

it("refuses missing fields, a short title and repeated items", async () => {
  await openForm();
  await submit();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Required fields cannot be empty.",
  );

  await fillRequired();
  await type("Title", "Two");
  await submit();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The title must be 5 to 60 characters",
  );

  await type("Title", "Two chairs");
  await type("Item (Optional)", "Chair");
  await submit();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Required fields cannot be empty.",
  );

  await type("Quantity", "1");
  await press("Add item");
  await type("Item (Optional)", "chair", 1);
  await type("Quantity", "1", 1);
  await submit();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Item titles cannot be duplicated.",
  );
  expect(apiPost).not.toHaveBeenCalled();
});

it("keeps what was typed when posting fails", async () => {
  jest.mocked(apiPost).mockRejectedValue(new ApiError(400, "INVALID_CATEGORY"));
  await openForm();
  await fillRequired();
  await submit();

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Please choose a valid category.",
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(onCreated).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Title").props.value).toBe("Two chairs");
  expect(screen.getByText("Post")).toBeEnabled();
});

describe("editing a post", () => {
  const post = {
    id: 1,
    public_id: "post-1",
    title: "Two chairs",
    content: "Solid wood",
    type: "share",
    status: "active",
    category_id: 7,
    condition_level: 3,
    expires_at: "2026-12-30T15:59:59.000Z",
    items: [
      { id: 11, title: "Chair", quantity: 0 },
      { id: 12, title: "Desk", quantity: 2 },
    ],
  } as Post;

  const openEdit = (items = post.items) =>
    renderScreen(
      <SWRConfig value={{ provider: () => new Map() }}>
        <EditPostForm
          post={{ ...post, items }}
          onClose={onClose}
          onSaved={onCreated}
        />
      </SWRConfig>,
    );
  const save = () => fireEvent.press(screen.getByText("Save changes"));

  it("keeps an item that has run out at 0", async () => {
    await openEdit();
    await type("Title", "One desk left");
    await save();

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(apiPut).toHaveBeenCalledWith(
      "/api/posts/post-1",
      expect.objectContaining({
        title: "One desk left",
        items: [
          { id: 11, title: "Chair", quantity: 0 },
          { id: 12, title: "Desk", quantity: 2 },
        ],
      }),
    );
  });

  it("refuses 0 for an item that still has stock", async () => {
    await openEdit();
    await type("Quantity", "0", 1);
    await save();

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Required fields cannot be empty.",
    );
    expect(apiPut).not.toHaveBeenCalled();
  });

  it("refuses to remove the last item", async () => {
    await openEdit([{ id: 12, title: "Desk", quantity: 2 }]);
    await type("Item (Optional)", "");
    await type("Quantity", "");
    await save();

    expect(screen.getByRole("alert")).toHaveTextContent(
      "A post that has items must keep at least one. To take the whole post down, hide or delete it.",
    );
    expect(apiPut).not.toHaveBeenCalled();
  });

  it("saves a post that never had items", async () => {
    await openEdit([]);
    await save();

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
  });
});

it("can't expire before today in Taipei", async () => {
  await openForm();
  await press("Expiry date");

  expect(screen.getByLabelText("December 22, 2026")).toBeDisabled();
  expect(screen.getByLabelText("December 23, 2026")).toBeEnabled();
  expect(screen.getByLabelText("Previous month")).toBeDisabled();
});

it("says in Chinese that photos and the location are added on the website", async () => {
  jest.mocked(SecureStore.getItem).mockReturnValue(null);
  await openForm();

  expect(screen.getByRole("header")).toHaveTextContent("分享");
  expect(
    screen.getByText(/App 目前還不能上傳照片或選取地點/),
  ).toBeOnTheScreen();
});

it("lays a month out in weeks from Sunday or Monday", () => {
  // 1 February 2026 is a Sunday.
  expect(weeksOf("2026-02-10", 0)).toHaveLength(4);
  expect(weeksOf("2026-02-10", 1)[0]).toEqual([
    ...Array(6).fill(null),
    "2026-02-01",
  ]);
  expect(monthOf("2026-12-22", 1)).toBe("2027-01-01");
});
