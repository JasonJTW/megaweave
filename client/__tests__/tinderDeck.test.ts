import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deckState, hasMorePages } from "../utils/tinderDeck";
import type { Post, PostsResponse } from "../app/types/schema";

const deck = (over: Partial<Parameters<typeof deckState>[0]> = {}) =>
  deckState({
    cardsLeft: 0,
    hasMore: false,
    isLoading: false,
    loadFailed: false,
    ...over,
  });

const page = (
  posts: number,
  currentPage: number,
  totalPages: number,
): PostsResponse => ({
  posts: Array.from({ length: posts }, (_, id) => ({ id }) as Post),
  pagination: { currentPage, totalPages, totalItems: 100, itemsPerPage: 50 },
});

describe("deckState", () => {
  it("loads more when no cards are left and more pages exist", () => {
    assert.equal(deck({ hasMore: true }), "load-more");
  });

  it("is caught up when no cards are left and no pages remain", () => {
    assert.equal(deck(), "caught-up");
  });

  it("waits while a page is loading", () => {
    assert.equal(deck({ isLoading: true }), "wait");
    assert.equal(deck({ isLoading: true, hasMore: true }), "wait");
  });

  it("shows the cards that are left, even while loading", () => {
    assert.equal(deck({ cardsLeft: 1, hasMore: true }), "cards");
    assert.equal(deck({ cardsLeft: 1, isLoading: true }), "cards");
  });

  it("waits for the retry instead of requesting a failed page again", () => {
    assert.equal(deck({ hasMore: true, loadFailed: true }), "wait");
  });

  it("offers a reload when the feed failed with nothing more to load", () => {
    assert.equal(deck({ loadFailed: true }), "caught-up");
  });
});

describe("hasMorePages", () => {
  it("is true until the last page is loaded", () => {
    assert.equal(hasMorePages(page(50, 1, 2)), true);
    assert.equal(hasMorePages(page(50, 2, 2)), false);
  });

  it("is false before any page is loaded", () => {
    assert.equal(hasMorePages(undefined), false);
  });

  it("ends at an empty page, whatever the page count says", () => {
    assert.equal(hasMorePages(page(0, 2, 3)), false);
  });
});
