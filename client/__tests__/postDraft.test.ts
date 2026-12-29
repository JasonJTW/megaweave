import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkDraft,
  draftOf,
  toCreatePayload,
  toEditPayload,
  type PostDraft,
} from "../lib/postDraft";
import { isPostKey } from "../lib/postSwrKeys";
import type { Post } from "../app/types/schema";
import type { PickedLocation } from "../lib/publicListing";

const PLACE: PickedLocation = {
  place_id: "place-101",
  full_address: "110台北市信義區信義路五段7號",
  name: "台北101",
  url: null,
  province: "台北市",
  city: "信義區",
  route: "信義路五段",
  zip_code: "110",
  lat: 25.03,
  lng: 121.56,
};

const PHOTO = new File(["x"], "chair.jpg", { type: "image/jpeg" });

const NEW_DRAFT: PostDraft = {
  ...draftOf(),
  categoryId: 1,
  conditionLevel: 2,
  title: "Two chairs",
  content: "Solid wood",
  // 1 December in Taipei
  expiresOn: new Date("2026-12-01T10:00:00+08:00"),
  tags: ["wood", "chair"],
  locationText: PLACE.full_address,
  location: PLACE,
  items: [
    { title: " Chair ", quantity: 2 },
    { title: "", quantity: "" },
  ],
  newImages: [PHOTO],
};

const POST = {
  id: 1,
  public_id: "post-1",
  title: "Two chairs",
  content: "Solid wood",
  type: "share",
  status: "inactive",
  category_id: 1,
  condition_level: 2,
  expires_at: "2026-12-01T03:04:05.000Z",
  tags: "wood, chair",
  full_address: "110台北市信義區信義路五段7號",
  images: [{ id: 21, s3_key: "posts/a.webp" }],
  items: [
    { id: 11, title: "Chair", quantity: 0 },
    { id: 12, title: "Desk", quantity: 2 },
  ],
} as Post;

const edited = (change: Partial<PostDraft>, post = POST) =>
  [{ ...draftOf(post), ...change }, post] as const;

describe("a new post", () => {
  it("is sent with its place, the end of its last day and no blank items", () => {
    assert.equal(checkDraft(NEW_DRAFT).problem, null);
    assert.deepEqual(toCreatePayload("share", NEW_DRAFT, ["staging/1"]), {
      type: "share",
      title: "Two chairs",
      content: "Solid wood",
      status: "active",
      categoryId: 1,
      conditionLevel: 2,
      tags: "wood, chair",
      expiresAt: "2026-12-01T15:59:59.000Z",
      place_id: "place-101",
      location_name: "台北101",
      location_url: undefined,
      full_address: "110台北市信義區信義路五段7號",
      province: "台北市",
      city: "信義區",
      route: "信義路五段",
      zip: "110",
      lat: 25.03,
      lng: 121.56,
      items: [{ title: "Chair", quantity: 2 }],
      stagingKeys: ["staging/1"],
    });
  });

  it("needs every field and a photo", () => {
    const check = checkDraft(draftOf());

    assert.equal(check.problem, "missingFields");
    assert.ok(Object.values(check.fields).every(Boolean));
  });

  it("needs a picked place, not just typed text", () => {
    const typed = {
      ...NEW_DRAFT,
      locationText: "台北市信義區",
      location: null,
    };
    const check = checkDraft(typed);

    assert.equal(check.problem, "locationNotPicked");
    assert.equal(check.fields.location, true);
  });

  for (const [problem, change] of [
    ["titleLength", { title: "Two " }],
    ["titleLength", { title: "x".repeat(61) }],
    ["contentLength", { content: " a " }],
    [
      "duplicateItems",
      {
        items: [
          { title: "Chair", quantity: 1 },
          { title: "chair ", quantity: 1 },
        ],
      },
    ],
    ["missingFields", { items: [{ title: "Chair", quantity: "" }] }],
    ["missingFields", { items: [{ title: "Chair", quantity: 0 }] }],
    ["missingFields", { items: [{ title: "", quantity: 1 }] }],
    [
      "tooManyItems",
      {
        items: Array.from({ length: 21 }, (_, i) => ({
          title: `Item ${i}`,
          quantity: 1,
        })),
      },
    ],
  ] satisfies [string, Partial<PostDraft>][]) {
    it(`reports ${problem} for ${JSON.stringify(change).slice(0, 60)}`, () => {
      assert.equal(checkDraft({ ...NEW_DRAFT, ...change }).problem, problem);
    });
  }
});

describe("an edited post", () => {
  it("saves without a change, and leaves out what stays", () => {
    const [draft, post] = edited({});

    assert.equal(checkDraft(draft, post).problem, null);
    assert.deepEqual(toEditPayload(post, draft, []), {
      title: "Two chairs",
      content: "Solid wood",
      status: "inactive",
      categoryId: 1,
      conditionLevel: 2,
      tags: "wood, chair",
      // The exact moment, not the end of the day
      expiresAt: "2026-12-01T03:04:05.000Z",
      items: [
        { id: 11, title: "Chair", quantity: 0 },
        { id: 12, title: "Desk", quantity: 2 },
      ],
      deleteImageIds: undefined,
      stagingKeys: [],
    });
  });

  it("can lose its last tag", () => {
    const [draft, post] = edited({ tags: [] });

    assert.equal(toEditPayload(post, draft, []).tags, "");
  });

  it("needs a picked place once the location's text changed", () => {
    const typed = edited({ locationText: "台北車站" });
    const cleared = edited({ locationText: "" });
    const picked = edited({
      locationText: PLACE.full_address,
      location: PLACE,
    });

    assert.equal(checkDraft(...typed).problem, "locationNotPicked");
    assert.equal(checkDraft(...cleared).problem, "missingFields");
    assert.equal(checkDraft(...picked).problem, null);
  });

  it("may stay without a location and photo when it never had them", () => {
    const bare = { ...POST, full_address: undefined, images: [] } as Post;

    assert.equal(
      checkDraft(...edited({ title: "New title" }, bare)).problem,
      null,
    );
  });

  it("keeps at least one photo when it has some", () => {
    assert.equal(
      checkDraft(...edited({ deletedImageIds: [21] })).problem,
      "missingFields",
    );
    assert.equal(
      checkDraft(...edited({ deletedImageIds: [21], newImages: [PHOTO] }))
        .problem,
      null,
    );
  });

  it("takes quantity 0 only for an item that had run out", () => {
    const [chair, desk] = draftOf(POST).items;
    const check = checkDraft(
      ...edited({ items: [chair, { ...desk, quantity: 0 }] }),
    );

    assert.equal(check.problem, "missingFields");
    assert.deepEqual(
      check.items.map((item) => item.quantity),
      [false, true],
    );
  });

  it("keeps at least one item when it has some", () => {
    const blank = { items: [{ title: "", quantity: "" as const }] };

    assert.equal(checkDraft(...edited(blank)).problem, "lastItemRemoved");
    assert.equal(
      checkDraft(...edited({ items: [] })).problem,
      "lastItemRemoved",
    );
    assert.equal(
      checkDraft(...edited(blank, { ...POST, items: [] })).problem,
      null,
    );
  });
});

describe("the keys refreshed after a post changed", () => {
  for (const key of [
    "/api/me",
    "/api/posts/feed?page=1&limit=12",
    "$inf$/api/posts/feed?page=1&limit=12",
    "/api/posts/post-1",
    "/api/user/stats/public/user-1",
    "/api/weaves",
    "/api/weaves?status=requested",
    "/api/orgs/org-1/posts",
    "/api/orgs/org-1/items?tier=public",
  ]) {
    it(`include ${key}`, () => assert.ok(isPostKey(key)));
  }

  for (const key of [
    "/api/currentUser",
    "/api/messages/conversations",
    "/api/notifications",
    "/api/orgs",
    "/api/orgs/org-1/settings",
    null,
  ]) {
    it(`leave ${key} alone`, () => assert.ok(!isPostKey(key)));
  }
});
