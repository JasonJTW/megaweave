import { imageUrl, postImageKeys } from "@/lib/images";

const base = "https://assets.example.com";

describe("imageUrl", () => {
  it("serves the original under the CDN base", () => {
    expect(imageUrl("posts/123-abc.jpg", "original", base)).toBe(
      "https://assets.example.com/posts/123-abc.jpg",
    );
  });

  it("maps a size to the resizer's webp thumbnail, keeping sub-directories", () => {
    expect(imageUrl("posts/123-abc.jpg", "medium", base)).toBe(
      "https://assets.example.com/thumbnails/posts/medium/123-abc.webp",
    );
    expect(imageUrl("posts/2026/12/x.png", "thumb", base)).toBe(
      "https://assets.example.com/thumbnails/posts/thumb/2026/12/x.webp",
    );
  });

  it("keeps a full URL as it is", () => {
    expect(imageUrl("https://scontent.example/x.jpg", "medium", base)).toBe(
      "https://scontent.example/x.jpg",
    );
  });

  it("has no URL for a post without images", () => {
    expect(imageUrl(undefined, "medium", base)).toBeNull();
    expect(imageUrl("", "medium", base)).toBeNull();
  });
});

describe("postImageKeys", () => {
  it("accepts an array, a comma-separated string, or nothing", () => {
    expect(postImageKeys({ s3_keys: ["a.jpg", "b.jpg"] })).toEqual([
      "a.jpg",
      "b.jpg",
    ]);
    expect(postImageKeys({ s3_keys: "a.jpg,b.jpg," })).toEqual([
      "a.jpg",
      "b.jpg",
    ]);
    expect(postImageKeys({ s3_keys: null })).toEqual([]);
  });
});
