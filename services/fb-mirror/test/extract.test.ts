//* browser/extract.js against a page shaped like Facebook's feed and permalink markup, in the
//* locally installed Chrome. Skipped where no Chrome is installed.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { extractScript } from "../src/cdp.ts";
import { MESSAGE_SELECTOR } from "../src/facebook.ts";

let browser: Browser | null = null;
let page: Page;

before(async () => {
  try {
    browser = await chromium.launch({ channel: "chrome" });
    page = await browser.newPage();
  } catch {
    browser = null;
  }
});
after(async () => browser?.close());

//* Older markup: the post is an article with its comments nested inside
const card = (id: string, body: string, images: string[] = []) => `
<div><div role="article">
  <h3><a href="/u/1">作者</a></h3>
  <a href="https://www.facebook.com/groups/1596603907320118/posts/${id}/?__cft__=x">3小時</a>
  <div data-ad-preview="message">${body}</div>
  ${images.map((src) => `<img src="https://scontent.xx.fbcdn.net/${src}">`).join("")}
  <img src="https://scontent.xx.fbcdn.net/v/avatar_s40x40.jpg">
  <div role="article"><div dir="auto">留言：我要</div><img src="https://scontent.xx.fbcdn.net/comment.jpg"></div>
</div></div>`;

const FEED = `<div role="feed">
${card("4174731869507296", "<div>置頂公告 置頂公告</div>")}
${card("111", `<div>贈送 繪本一箱</div><div>八成新…<div role="button" onclick="this.parentElement.innerHTML='八成新，二十本<br>板橋自取'">查看更多</div></div>`, ["a.jpg", "b.jpg"])}
${card("222", "<div>徵求 嬰兒推車</div><div>台北</div>")}
${card("333", `<div>送紙箱 十個</div><div>還有很多…<div role="button">顯示更多</div></div>`)}
${card("444", "<div>已轉載一</div>")}
${card("555", "<div>已轉載二</div>")}
${card("666", "<div>更舊的貼文</div>")}
</div>`;

async function run(html: string, options: unknown) {
  await page.setContent(`<html><body>${html}</body></html>`);
  return page.evaluate(`(${extractScript})(${JSON.stringify(options)})`);
}

//* Current markup: the post is no article; its comments are labelled articles beside its text
const currentCard = (id: string, body: string | null, images: string[] = []) => `
<div>
  <h3><span data-ad-rendering-role="profile_name"><a href="/groups/1596603907320118/?__cft__[0]=x">大量交織 Megaweaving</a></span></h3>
  <a href="/groups/1596603907320118/user/100001/?__cft__[0]=x">作者</a>
  <a href="https://www.facebook.com/groups/1596603907320118/posts/${id}/">2天</a>
  ${body === null ? `<div dir="auto">路過看到 自行判斷</div>` : `<div data-ad-rendering-role="story_message">${body}</div>`}
  ${images.map((src) => `<img src="https://scontent.xx.fbcdn.net/${src}">`).join("")}
  <div role="article" aria-label="郭垣希的留言2天前"><div dir="auto">您好 想要工具包</div><img src="https://scontent.xx.fbcdn.net/comment.jpg"></div>
</div>`;

const post = (sourceId: string) => ({ mode: "post", messageSelector: MESSAGE_SELECTOR, sourceId });

const feedOptions = { messageSelector: MESSAGE_SELECTOR, mode: "feed", ignoredIds: ["4174731869507296"], stopAfterSeen: 2, scanLimit: 150, maxScrolls: 0 };

test("the feed is read down to a run of seen Source Posts, expanding truncated text", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  assert.deepEqual(await run(FEED, { ...feedOptions, seenIds: ["444", "555"] }), {
    stoppedBy: "seen",
    posts: [
      {
        sourceId: "111",
        author: "作者",
        text: "贈送 繪本一箱\n八成新，二十本\n板橋自取",
        seeMore: false,
        images: ["https://scontent.xx.fbcdn.net/a.jpg", "https://scontent.xx.fbcdn.net/b.jpg"],
      },
      { sourceId: "222", author: "作者", text: "徵求 嬰兒推車\n台北", seeMore: false, images: [] },
      { sourceId: "333", author: "作者", text: "送紙箱 十個\n還有很多…", seeMore: true, images: [] },
    ],
  });
});

test("the feed stops at scanLimit new Source Posts", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const result = (await run(FEED, { ...feedOptions, seenIds: [], scanLimit: 2 })) as { stoppedBy: string; posts: { sourceId: string }[] };
  assert.equal(result.stoppedBy, "scanLimit");
  assert.deepEqual(result.posts.map((p) => p.sourceId), ["111", "222"]);
});

test("the feed is scrolled card by card, reading cards whose links exist only while on screen", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  //* Like Facebook: a card's permalink is filled in only while the card is on screen
  const ids = ["701", "702", "703", "704", "705", "706"];
  const feed = `<div role="feed">${ids
    .map((id) => `<div style="height:900px" data-id="${id}"><a>2天</a><div data-ad-rendering-role="story_message"><div>贈送 物品 ${id}，板橋車站自取</div></div></div>`)
    .join("")}</div>
<script>
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const link = entry.target.querySelector("a");
      if (entry.isIntersecting) link.href = "/groups/1596603907320118/posts/" + entry.target.dataset.id + "/";
      else link.removeAttribute("href");
    }
  });
  for (const card of document.querySelectorAll("[data-id]")) observer.observe(card);
</script>`;
  const result = (await run(feed, { ...feedOptions, seenIds: [], scanLimit: ids.length, maxScrolls: 10 })) as { stoppedBy: string; posts: { sourceId: string }[] };
  assert.equal(result.stoppedBy, "scanLimit");
  assert.deepEqual(result.posts.map((p) => p.sourceId), ids);
});

test("the feed loads more past a last card taller than the screen", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  //* Like Facebook: the next card is added once the feed's bottom is on screen
  const tallCard = (id: string) =>
    `<div style="height:1500px"><a href="/groups/1596603907320118/posts/${id}/">2天</a><div data-ad-rendering-role="story_message"><div>贈送 物品 ${id}，板橋車站自取</div></div></div>`;
  const html = `<div role="feed">${tallCard("801")}</div><div id="end" style="height:1px"></div>
<script>
  const more = ["802", "803"];
  new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && more.length) document.querySelector('[role="feed"]').insertAdjacentHTML("beforeend", ${JSON.stringify(tallCard("ID"))}.replaceAll("ID", more.shift()));
  }).observe(document.getElementById("end"));
</script>`;
  const result = (await run(html, { ...feedOptions, seenIds: [], scanLimit: 3, maxScrolls: 10 })) as { stoppedBy: string; posts: { sourceId: string }[] };
  assert.equal(result.stoppedBy, "scanLimit");
  assert.deepEqual(result.posts.map((p) => p.sourceId), ["801", "802", "803"]);
});

test("a permalink page is read, or reported unavailable or signed out", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  assert.deepEqual(await run(`<div role="main">${card("777", "<div>【已結案】贈送 書櫃</div><div>謝謝大家</div>", ["c.jpg"])}</div>`, post("777")), {
    available: true,
    author: "作者",
    text: "【已結案】贈送 書櫃\n謝謝大家",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/c.jpg"],
    url: "about:blank",
  });
  assert.deepEqual(await run(`<div role="main"><span>這個內容目前無法顯示</span></div>`, post("777")), { available: false, gone: true, url: "about:blank" });
  //* The phrase in a comment, or in the post's own text, is not Facebook's notice
  const quoted = (await run(
    `<div role="main">${card("777", "<div>贈送 書櫃 這個內容目前無法顯示嗎</div>").replace("留言：我要", "目前無法查看此內容")}</div>`,
    post("777"),
  )) as { available: boolean; gone?: true };
  assert.deepEqual([quoted.available, quoted.gone], [true, undefined]);
  const inComment = (await run(
    `<div role="main">${currentCard("778", null).replace("您好 想要工具包", "目前無法查看此內容")}</div>`,
    post("778"),
  )) as { available: boolean; gone?: true };
  assert.equal(inComment.gone, undefined);
  //* A post whose text has no message marker, quoting the notice, on a page where it is not resolved
  const unmarked = (await run(`<div role="main">${currentCard("779", null).replace("路過看到 自行判斷", "目前無法查看此內容")}</div>`, post("780"))) as {
    gone?: true;
  };
  assert.equal(unmarked.gone, undefined);
  assert.deepEqual(await run(`<form><input name="email"><input name="pass"></form>`, post("777")), { loginRequired: true });
});

test("in current markup, a post's text and images leave out its comments and the show-less link", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const feed = `<div role="feed">
${currentCard("901", `<div>贈送 球池</div><div>大桶 四個\uFFFC</div><div role="button">顯示較少</div>`, ["p.jpg"])}
${currentCard("902", null)}
</div>`;
  const result = (await run(feed, { ...feedOptions, seenIds: [] })) as { posts: unknown[] };
  assert.deepEqual(result.posts, [
    { sourceId: "901", author: "作者", text: "贈送 球池\n大桶 四個", seeMore: false, images: ["https://scontent.xx.fbcdn.net/p.jpg"] },
    //* Without a message block every text block is read, still without the comment
    { sourceId: "902", author: "作者", text: "路過看到 自行判斷", seeMore: false, images: [] },
  ]);
});

test("a permalink is read from its own dialog, not the notifications panel, without comments", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const page = `<div role="main"><div>首頁動態</div></div>
<div role="dialog" aria-label="通知"><div dir="auto">你已核可一次登入。</div></div>
<div role="dialog">${currentCard("903", `<div>【贈物】設計系畢業</div><div>美沃奇工具包 <a href="https://www.facebook.com/groups/1596603907320118/posts/913/">上一篇</a></div>`, ["q.jpg", "r.jpg"])}</div>`;
  assert.deepEqual(await run(page, post("903")), {
    available: true,
    author: "作者",
    text: "【贈物】設計系畢業\n美沃奇工具包 上一篇",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/q.jpg", "https://scontent.xx.fbcdn.net/r.jpg"],
    url: "about:blank",
  });
});


test("a permalink to a post without text never reads the feed behind its dialog", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const page = `<div role="main">${currentCard("907", "<div>背景動態的貼文</div>", ["bg.jpg"])}</div>
<div role="dialog" aria-label="通知"><a href="https://www.facebook.com/groups/1596603907320118/posts/906/?comment_id=1"><img src="https://scontent.xx.fbcdn.net/notification.jpg">有人回應了貼文</a></div>
<div role="dialog">${currentCard("906", null, ["t.jpg"])}</div>`;
  assert.deepEqual(await run(page, post("906")), {
    available: true,
    author: "作者",
    text: "路過看到 自行判斷",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/t.jpg"],
    url: "about:blank",
  });
  //* Without its dialog, nothing on the page links to the post: it is not read at all
  const feedOnly = `<div role="main">${currentCard("907", "<div>背景動態的貼文</div>", ["bg.jpg"])}</div>`;
  assert.deepEqual(await run(feedOnly, post("906")), { available: false, url: "about:blank" });
});


test("a permalink shown as a full page of current markup is not read: its boundary is unknown", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const page = `<div role="main">
<div>${currentCard("914", null, ["w.jpg"])}</div>
<div>${currentCard("915", "<div>【已結案】別的貼文</div>", ["neighbour.jpg"])}</div>
</div>`;
  assert.deepEqual(await run(page, post("914")), { available: false, url: "about:blank" });
});

test("a permalink is never read from an earlier post whose text links to it", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  //* Older markup without a dialog: article 916 links to 917 in its text and comes first
  const linkInText = `<div role="main">
${card("916", `<div>【已結案】請看 <a href="https://www.facebook.com/groups/1596603907320118/posts/917/">這篇</a></div>`)}
${card("917", "<div>贈送 書櫃 還有</div>", ["x.jpg"])}
</div>`;
  const result = (await run(linkInText, post("917"))) as { text: string };
  assert.equal(result.text, "贈送 書櫃 還有");
  //* A comment linking to the post does not make another post's dialog its own
  const linkInComment = `<div role="dialog">${currentCard("918", "<div>【已結案】別的貼文</div>").replace(
    "您好 想要工具包",
    `<a href="https://www.facebook.com/groups/1596603907320118/posts/919/">看這篇</a>`,
  )}</div>`;
  assert.deepEqual(await run(linkInComment, post("919")), { available: false, url: "about:blank" });
});

/** Runs the extractor on `html` served at Source Post `sourceId`'s permalink */
async function runAtPermalink(sourceId: string, html: string, options: unknown) {
  const url = `https://www.facebook.com/groups/1596603907320118/posts/${sourceId}/`;
  await page.route(url, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<html><body>${html}</body></html>` }));
  try {
    await page.goto(url);
    return await page.evaluate(`(${extractScript})(${JSON.stringify(options)})`);
  } finally {
    await page.unroute(url);
    //* setContent keeps the page's URL: later runs expect about:blank
    await page.goto("about:blank");
  }
}

test("at its permalink, a post without images is read from its dialog though only comments link to it", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  //* Facebook's markup for a text-only post: its timestamp link carries no post id, the post's
  //* dialog is nested in another, and only a comment links to the post
  const textOnly = currentCard("930", "<div>請問有人型模特兒要贈送的嗎？</div><div>感謝幫忙</div>")
    .replace("https://www.facebook.com/groups/1596603907320118/posts/930/", "?__cft__[0]=x")
    .replace("您好 想要工具包", `<a href="https://www.facebook.com/groups/1596603907320118/posts/930/?comment_id=1">我有</a>`);
  const html = `<div role="main"><div>首頁動態</div></div>
<div role="dialog" aria-label="通知"><div dir="auto">你已核可一次登入。</div></div>
<div role="dialog"><div role="dialog">${textOnly}</div></div>`;
  assert.deepEqual(await runAtPermalink("930", html, post("930")), {
    available: true,
    author: "作者",
    text: "請問有人型模特兒要贈送的嗎？\n感謝幫忙",
    seeMore: false,
    images: [],
    url: "https://www.facebook.com/groups/1596603907320118/posts/930/",
  });
  //* Away from its permalink, the same page proves nothing about which post the dialog holds
  assert.deepEqual(await run(html, post("930")), { available: false, url: "about:blank" });
});

test("at its permalink, a dialog of another post, or two post dialogs, are not read as the post", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const other = `<div role="dialog">${currentCard("931", "<div>【已結案】別的貼文</div>")}</div>`;
  assert.deepEqual(await runAtPermalink("932", other, post("932")), {
    available: false,
    url: "https://www.facebook.com/groups/1596603907320118/posts/932/",
  });
  const withoutLink = (id: string, text: string) =>
    `<div role="dialog">${currentCard(id, `<div>${text}</div>`).replace(`https://www.facebook.com/groups/1596603907320118/posts/${id}/`, "?__cft__[0]=x")}</div>`;
  assert.deepEqual(await runAtPermalink("933", withoutLink("933", "贈送 書櫃") + withoutLink("934", "贈送 椅子"), post("933")), {
    available: false,
    url: "https://www.facebook.com/groups/1596603907320118/posts/933/",
  });
});

test("a member mentioned in a post's text is never taken for its author", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const mention = `<a href="/groups/1596603907320118/user/200002/">被標記的人</a>`;
  //* Older markup: the author is a heading link that is not a member link
  const older = `<div role="main">${card("920", `<div>謝謝 ${mention} 幫忙</div>`)}</div>`;
  assert.equal(((await run(older, post("920"))) as { author: string }).author, "作者");
  //* Current markup: the member link outside the text is the author
  const current = `<div role="dialog">${currentCard("921", `<div>謝謝 ${mention} 幫忙</div>`)}</div>`;
  assert.equal(((await run(current, post("921"))) as { author: string }).author, "作者");
});

test("without a dialog, an article that shares the post, or a second candidate, is not read as it", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  //* Article 922 shares 923 (an attachment linking to it) and says it is closed
  const shared = card("922", "<div>【已結案】分享</div>").replace(
    "</div></div>",
    `<a href="https://www.facebook.com/groups/1596603907320118/posts/923/">分享的貼文</a></div></div>`,
  );
  const page = `<div role="main">${shared}${card("923", "<div>贈送 書櫃 還有</div>")}</div>`;
  assert.equal(((await run(page, post("923"))) as { text: string }).text, "贈送 書櫃 還有");
  //* Only the sharing article on the page: nothing is the post alone
  assert.deepEqual(await run(`<div role="main">${shared}</div>`, post("923")), { available: false, url: "about:blank" });
});

test("a member mentioned in the text of a post without a message block is not its author", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const mention = `<a href="/groups/1596603907320118/user/200003/">被標記的人</a>`;
  //* Older markup without a message block: the author is the heading link, the text a dir=auto block
  const page = `<div role="main"><div role="article">
  <h3><a href="/u/1">作者</a></h3>
  <a href="https://www.facebook.com/groups/1596603907320118/posts/924/">3小時</a>
  <div dir="auto">路過看到 謝謝 ${mention}</div>
</div></div>`;
  assert.equal(((await run(page, post("924"))) as { author: string }).author, "作者");
});
