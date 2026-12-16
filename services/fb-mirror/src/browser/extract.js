// Runs inside the Facebook tab via Runtime.evaluate: `(${thisFile})(options)`.
// It must stay one self-contained async function; it cannot import anything.
//
// options.mode "feed": scroll the group's chronological feed (newest first) and return new
//   Source Posts in feed order, stopping after `stopAfterSeen` already-seen ones in a row
//   or `scanLimit` new ones.
// options.mode "post": read Source Post `options.sourceId` open at its permalink, from the
//   dialog holding it (or its own article). Any other page is reported unavailable, as is a
//   page whose boundary around the post is unknown. The result carries the page's URL,
//   so the caller can check it is the post it asked for.
//
// options.messageSelector matches the block holding a post's own text (facebook.ts).
//
// A post's `seeMore` is true when an expand link ("查看更多", "顯示更多", "See more") was
// still in its text after expanding: the text is incomplete.
//
// Facebook renders comments as role="article" elements. The post itself is either not an
// article at all (comments then sit beside its text) or an article with the comments nested
// inside it; both shapes are handled.
async (options) => {
  const SEE_MORE_BUTTON = /^[…\.\s]*(?:查看更多|顯示更多|See\s*more|展開)[…\.\s]*$/i;
  const SEE_MORE_TAIL = /[…\.\s]*(?:查看更多|顯示更多|See\s*more)[…\.\s]*$/i;
  // The "顯示較少" (show less) link an expanded post gets, which is not part of its text
  const SEE_LESS = /^[…\.\s]*(?:顯示較少|查看較少|收起|See\s*less)[…\.\s]*$/i;
  const SEE_LESS_TAIL = /\s+(?:顯示較少|查看較少|See\s*less)$/i;
  const COMMENT_LABEL = /留言|回覆|comment|reply/i;
  const POST_PARTS = '[data-ad-rendering-role="profile_name"], [data-ad-rendering-role="like_button"], [data-ad-rendering-role="comment_button"]';
  const MESSAGE = options.messageSelector;
  const UNAVAILABLE = /(?:目前無法查看此內容|這個內容目前無法顯示|此內容目前無法使用|內容無法顯示|This content isn't available|content isn't available right now)/i;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function loginRequired() {
    return location.pathname.startsWith("/login") || Boolean(document.querySelector('form input[name="pass"]'));
  }

  function postIdFrom(href) {
    if (!href) return null;
    const path = href.split("?")[0];
    let match = path.match(/\/(?:posts|permalink)\/(\d+)/);
    if (match) return match[1];
    match = href.match(/(?:set=pcb\.|set=gm\.|multi_permalinks=)(\d+)/);
    return match ? match[1] : null;
  }

  // A comment or reply: labelled as one, or an article nested in the post's article
  function isComment(el) {
    return COMMENT_LABEL.test(el.getAttribute("aria-label") || "") || Boolean(el.parentElement && el.parentElement.closest('[role="article"]'));
  }

  function insideComment(el) {
    const article = el.closest('[role="article"]');
    return Boolean(article) && isComment(article);
  }

  // Outside a post's text and comments, where links are the post's own (its author, its
  // permalink) rather than mentions of other people or posts
  function outsideTextAndComments(el) {
    return !el.closest(MESSAGE) && !insideComment(el);
  }

  function withoutComments(card) {
    const clone = card.cloneNode(true);
    // Decided before removing any: removal changes what is nested in what
    const comments = Array.from(clone.querySelectorAll('[role="article"]')).filter(isComment);
    comments.forEach((el) => el.remove());
    return clone;
  }

  // innerText with <br> and block elements as line breaks
  function textOf(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
    clone.querySelectorAll("div, p").forEach((block) => block.prepend("\n"));
    return (clone.innerText || clone.textContent || "").replace(/\r\n/g, "\n");
  }

  // The post's own text, without comments, reactions or the author line. The message block
  // holds exactly that; without one, every dir=auto block outside the comments is read.
  function readText(card) {
    const message = card.querySelector(MESSAGE);
    let sources;
    if (message) {
      sources = [message];
    } else {
      const clone = withoutComments(card);
      clone.querySelectorAll('ul, form, [role="dialog"]').forEach((el) => el.remove());
      sources = Array.from(clone.querySelectorAll('div[dir="auto"]'));
    }
    const lines = [];
    let seeMore = false;
    for (const source of sources) {
      for (let line of textOf(source).split("\n")) {
        // U+FFFC stands in for an inline image or emoji Facebook could not render as text
        line = line.replace(/\uFFFC/g, "").trim();
        if (!line || SEE_LESS.test(line)) continue;
        line = line.replace(SEE_LESS_TAIL, "");
        if (SEE_MORE_BUTTON.test(line)) {
          seeMore = true;
          continue;
        }
        if (SEE_MORE_TAIL.test(line)) {
          seeMore = true;
          line = line.replace(SEE_MORE_TAIL, "").trim();
          if (!line) continue;
        }
        // The fallback reads every dir=auto block, which nests: keep each line once
        if (!message && lines.includes(line)) continue;
        lines.push(line);
      }
    }
    return { text: lines.join("\n"), seeMore };
  }

  // The author's name: in a group post, the first link to a group member's page outside the
  // text and comments (the post's heading names the group itself); in older markup, a heading's link
  // that is not the group's.
  function readAuthor(card) {
    const nameOf = (a) => (a.innerText || a.textContent || "").replace(/\s+/g, " ").trim();
    // A post without a message block has its text in div[dir=auto] blocks (readText): mentions
    // there are not the author either
    const links = Array.from(card.querySelectorAll("a[href]")).filter(
      (a) => outsideTextAndComments(a) && !a.closest('div[dir="auto"]') && nameOf(a),
    );
    const member = links.find((a) => /\/groups\/[^/?#]+\/user\/\d+/.test(a.getAttribute("href")));
    const heading = links.find((a) => a.closest("h2, h3, h4") && !/\/groups\/[^/?#]+\/?(?:[?#]|$)/.test(a.getAttribute("href")));
    const author = member || heading;
    return author ? nameOf(author).slice(0, 200) : null;
  }

  function readImages(card) {
    const urls = Array.from(card.querySelectorAll("img"))
      .filter((img) => {
        const article = img.closest('[role="article"]');
        return !article || !card.contains(article) || !isComment(article);
      })
      .map((img) => img.currentSrc || img.src || img.getAttribute("data-src") || "")
      .filter((src) => src.startsWith("https://") && src.includes("scontent"))
      // Emoji, icons and profile pictures, which Facebook serves at small fixed sizes
      .filter((src) => !/emoji\.php|rsrc\.php|[sp](?:32|36|40|48|50|60|80)x(?:32|36|40|48|50|60|80)/.test(src));
    return [...new Set(urls)].slice(0, 5);
  }

  async function expand(root) {
    const buttons = Array.from(root.querySelectorAll('div[role="button"], span[role="button"]')).filter((el) =>
      SEE_MORE_BUTTON.test(el.textContent.trim()),
    );
    for (const button of buttons) {
      try {
        button.click();
      } catch {
        // A detached button: the next scan expands what is left
      }
    }
    if (buttons.length > 0) await sleep(700);
  }

  // Facebook's router swaps the feed for a permalink on some scroll and click events
  function pinFeed() {
    if (window.__fbMirrorPinned) return;
    window.__fbMirrorPinned = true;
    window.open = () => null;
    history.pushState = () => undefined;
    history.replaceState = () => undefined;
    document.addEventListener(
      "click",
      (event) => {
        if (event.target.closest && event.target.closest("a[href]")) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      true,
    );
  }

  if (loginRequired()) return { loginRequired: true };

  if (options.mode === "post") {
    // Facebook says the post is gone (deleted, or hidden from this account): `gone`, unlike a
    // page that only failed to show the post. Only Facebook's own notice counts: the phrase
    // quoted in a post's text, a comment or an article (a shared post) proves nothing, and a
    // page that still shows any post text is not the notice page
    if (!document.querySelector(MESSAGE)) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node.parentElement;
        if (el && UNAVAILABLE.test(node.textContent || "") && !el.closest('[role="article"]')) {
          return { available: false, gone: true, url: location.href };
        }
      }
    }
    // The posts an element's own links point to (its permalink, a shared post), outside its text
    // and comments, where links can point anywhere and prove nothing
    const linkedPosts = (el) =>
      new Set(
        Array.from(el.querySelectorAll("a[href]"))
          .filter(outsideTextAndComments)
          .map((a) => postIdFrom(a.getAttribute("href")))
          .filter((id) => id !== null),
      );
    const linksToPost = (el) => linkedPosts(el).has(options.sourceId);
    // A post's own parts, which Facebook marks even on a post without text; the notifications
    // panel and other dialogs have none
    const hasPostParts = (el) => Array.from(el.querySelectorAll(POST_PARTS)).some((part) => !insideComment(part));
    // Older markup, without the parts: the post is an article of its own
    const hasPostArticle = (el) => Array.from(el.querySelectorAll('[role="article"]')).some((article) => !isComment(article));

    // A permalink opens as a dialog over the home feed, beside others such as the notifications
    // panel, which can link to the post too. The post's dialog holds that one post and its
    // comments, and is told apart by the post's own parts.
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(linksToPost);
    let card = dialogs.find(hasPostParts) || dialogs.find(hasPostArticle) || null;
    const onPermalink = (location.pathname.match(/\/(?:posts|permalink)\/(\d+)/) || [])[1] === options.sourceId;
    if (!card && onPermalink) {
      // A post without images can have no link to itself outside its comments: its timestamp
      // link gets its permalink only on hover. Here the URL is the evidence instead: the tab
      // loaded this post's permalink (a photo viewer's set=pcb URL does not count), so the one
      // dialog with a post's own parts that links to no other post is it. Dialogs can nest,
      // and the post's is the innermost; two candidates leave it unknown.
      const own = Array.from(document.querySelectorAll('[role="dialog"]')).filter(
        (dialog) => hasPostParts(dialog) && Array.from(linkedPosts(dialog)).every((id) => id === options.sourceId),
      );
      const innermost = own.filter((dialog) => !own.some((other) => other !== dialog && dialog.contains(other)));
      if (innermost.length === 1) card = innermost[0];
    }
    if (!card) {
      // Without a dialog, only a post that is an article of its own has a known boundary. Any
      // other page could mix in other posts' text and images, so it is not read: reporting the
      // post unavailable only delays it, while misreading it could close the wrong one.
      // The article must link to this post alone: one that shares this post links to its own
      // permalink too, and two candidates mean the boundary is unknown after all.
      const main = document.querySelector('[role="main"]') || document.body;
      const articles = Array.from(main.querySelectorAll('[role="article"]')).filter((article) => {
        const ids = linkedPosts(article);
        return !isComment(article) && ids.size === 1 && ids.has(options.sourceId);
      });
      card = articles.length === 1 ? articles[0] : null;
    }
    if (!card) return { available: false, url: location.href };
    await expand(card);
    const { text, seeMore } = readText(card);
    return { available: true, author: readAuthor(card), text, seeMore, images: readImages(card), url: location.href };
  }

  // ── mode "feed" ──
  const seen = new Set(options.seenIds.map(String));
  const ignored = new Set(options.ignoredIds.map(String));
  const order = []; // Source Post ids in feed order, each with whether it was already seen
  const posts = new Map();
  let stoppedBy = "maxScrolls";

  function scan(feed) {
    for (const card of Array.from(feed.children)) {
      if (!card.innerText || card.innerText.length < 15) continue;
      let sourceId = null;
      for (const a of card.querySelectorAll("a[href]")) {
        sourceId = postIdFrom(a.getAttribute("href"));
        if (sourceId) break;
      }
      if (!sourceId || ignored.has(sourceId)) continue;

      if (!order.some((entry) => entry.id === sourceId)) order.push({ id: sourceId, seen: seen.has(sourceId) });
      if (seen.has(sourceId)) continue;

      const { text, seeMore } = readText(card);
      const images = readImages(card);
      const previous = posts.get(sourceId);
      // A card scanned again after expanding keeps its longest text and most images
      if (!previous || text.length > previous.text.length || (previous.seeMore && !seeMore)) {
        posts.set(sourceId, {
          sourceId,
          author: readAuthor(card),
          text,
          seeMore,
          images: previous && previous.images.length > images.length ? previous.images : images,
        });
      } else if (images.length > previous.images.length) {
        previous.images = images;
      }
    }
  }

  // Where the first run of `stopAfterSeen` seen Source Posts ends; posts below it are older
  // than ones already handled, so they are not read
  function seenRunEnd() {
    let run = 0;
    for (const [index, entry] of order.entries()) {
      run = entry.seen ? run + 1 : 0;
      if (run >= options.stopAfterSeen) return index;
    }
    return -1;
  }

  pinFeed();
  document.body.style.overflow = "auto";
  document.documentElement.style.overflow = "auto";

  for (let scroll = 0; scroll <= options.maxScrolls; scroll++) {
    const feed = document.querySelector('[role="feed"]');
    if (!feed) return { stoppedBy: "noFeed", posts: [] };
    await expand(feed);
    scan(feed);
    if (seenRunEnd() !== -1) {
      stoppedBy = "seen";
      break;
    }
    if (order.filter((entry) => !entry.seen).length >= options.scanLimit) {
      stoppedBy = "scanLimit";
      break;
    }
    // One card at a time: Facebook fills a card's links (the only place its id is) only once it
    // is on screen, so jumping to the feed's end skipped about half the cards in between. The
    // first card still below the screen is brought up; past the loaded ones, the last card's
    // bottom, whose arrival on screen makes Facebook load more (its top would leave the bottom
    // of a card taller than the screen out of view). (window.scrollBy does not move this page.)
    const next = Array.from(feed.children).find((card) => card.getBoundingClientRect().top > window.innerHeight * 0.5);
    if (next) next.scrollIntoView({ block: "start" });
    else if (feed.lastElementChild) feed.lastElementChild.scrollIntoView({ block: "end" });
    window.dispatchEvent(new Event("scroll"));
    await sleep(1200);
  }

  const end = seenRunEnd();
  const newIds = (end === -1 ? order : order.slice(0, end))
    .filter((entry) => !entry.seen)
    .map((entry) => entry.id)
    .slice(0, options.scanLimit);
  return { stoppedBy, posts: newIds.map((id) => posts.get(id)).filter(Boolean) };
}
