import {
  canBookDelivery,
  getWeaveViewModel,
  type Weave,
  type WeaveViewer,
} from "@/lib/weave";

const viewer = (over: Partial<WeaveViewer>): WeaveViewer => ({
  role: "giver",
  isInitiator: false,
  isReviewer: false,
  commands: [],
  ...over,
});
const view = (
  status: Weave["status"],
  who: WeaveViewer,
  giver_confirmed = false,
  receiver_confirmed = false,
) =>
  getWeaveViewModel({
    status,
    viewer: who,
    giver_confirmed,
    receiver_confirmed,
  });

it("takes the actions from the server", () => {
  const { actions } = view(
    "requested",
    viewer({ commands: ["approve", "decline"] }),
  );
  expect([...actions]).toEqual(["approve", "decline"]);
});

it("words a request for the one who decides and the one who waits", () => {
  expect(view("requested", viewer({ isReviewer: true }))).toMatchObject({
    statusKey: "newRequest",
    hintKey: "requested.decideOnRequest",
  });
  expect(view("requested", viewer({ isInitiator: true }))).toMatchObject({
    statusKey: "requestSent",
    hintKey: "requested.awaitingAuthor",
  });
});

it.each([
  ["giver", false, false, "approved.confirmHandover"],
  ["giver", true, false, "approved.waitingForReceiver"],
  ["giver", false, true, "approved.receiverConfirmedPleaseConfirmHandover"],
  ["receiver", false, false, "approved.confirmReceipt"],
  ["receiver", false, true, "approved.waitingForGiver"],
  ["receiver", true, false, "approved.giverConfirmedPleaseConfirmReceipt"],
] as const)(
  "tells the %s what is next (giver confirmed: %s, receiver confirmed: %s)",
  (role, giver, receiver, hintKey) => {
    expect(view("approved", viewer({ role }), giver, receiver).hintKey).toBe(
      hintKey,
    );
  },
);

it("offers delivery only for an approved Weave on a personal item", () => {
  const weave = { status: "approved", post: { public_id: "p" } } as Weave;
  expect(canBookDelivery(weave)).toBe(true);
  expect(canBookDelivery({ ...weave, status: "requested" })).toBe(false);
  expect(
    canBookDelivery({ ...weave, post: { public_id: "p", org_id: 3 } }),
  ).toBe(false);
});
