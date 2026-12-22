import { commentTime } from "@/lib/comments";
import {
  isPublicPost,
  locationText,
  mirroredSourceUrl,
  postSource,
  type Post,
} from "@/lib/post";

const FACEBOOK = "https://www.facebook.com/groups/1/posts/2";

it("reads a Mirrored Post's source from its own fields", () => {
  expect(
    postSource({ content: "Lamp", source_url: FACEBOOK, source_author: "Bo" }),
  ).toEqual({
    body: "Lamp",
    author: "Bo",
    originalUrl: FACEBOOK,
    hasDisclaimer: true,
  });
  expect(mirroredSourceUrl({ source_url: "https://evil.example" })).toBeNull();
});

it("reads an early seeded post's source from its footer", () => {
  const content = `Lamp\n\n---\nAuthor: Bo\nOriginal Post: ${FACEBOOK}\nreposted from Facebook`;
  expect(postSource({ content })).toEqual({
    body: "Lamp",
    author: "Bo",
    originalUrl: FACEBOOK,
    hasDisclaimer: true,
  });
  expect(postSource({ content: "Just a lamp" })).toEqual({
    body: "Just a lamp",
    hasDisclaimer: false,
  });
});

it("names a place by its parts, else by its address", () => {
  expect(
    locationText({ province: "臺北市", city: "大安區", route: "和平東路" }),
  ).toBe("臺北市大安區和平東路");
  expect(locationText({ full_address: "Somewhere 1" })).toBe("Somewhere 1");
  expect(locationText({})).toBe("");
});

it("has a public page for personal posts and an organisation's Public ones", () => {
  const post = (fields: Partial<Post>) => fields as Post;
  expect(isPublicPost(post({ org_id: null }))).toBe(true);
  expect(isPublicPost(post({ org_id: 1, audience_tier: "public" }))).toBe(true);
  expect(isPublicPost(post({ org_id: 1, audience_tier: "members" }))).toBe(
    false,
  );
});

it("tells how long ago a comment was for a week, never in the future", () => {
  const now = new Date("2026-12-22T00:00:00Z");
  expect(commentTime("2026-12-21T00:00:00Z", now)?.isRecent).toBe(true);
  expect(commentTime("2026-12-01T00:00:00Z", now)?.isRecent).toBe(false);
  expect(commentTime("2026-12-22T00:05:00Z", now)?.value).toEqual(now);
  expect(commentTime("nonsense", now)).toBeNull();
});
