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
  <span data-ad-rendering-role="profile_name"><a href="/u/2">作者</a></span>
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
        text: "贈送 繪本一箱\n八成新，二十本\n板橋自取",
        seeMore: false,
        images: ["https://scontent.xx.fbcdn.net/a.jpg", "https://scontent.xx.fbcdn.net/b.jpg"],
      },
      { sourceId: "222", text: "徵求 嬰兒推車\n台北", seeMore: false, images: [] },
      { sourceId: "333", text: "送紙箱 十個\n還有很多…", seeMore: true, images: [] },
    ],
  });
});

test("the feed stops at scanLimit new Source Posts", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const result = (await run(FEED, { ...feedOptions, seenIds: [], scanLimit: 2 })) as { stoppedBy: string; posts: { sourceId: string }[] };
  assert.equal(result.stoppedBy, "scanLimit");
  assert.deepEqual(result.posts.map((p) => p.sourceId), ["111", "222"]);
});

test("a permalink page is read, or reported unavailable or signed out", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  assert.deepEqual(await run(`<div role="main">${card("777", "<div>【已結案】贈送 書櫃</div><div>謝謝大家</div>", ["c.jpg"])}</div>`, post("777")), {
    available: true,
    text: "【已結案】贈送 書櫃\n謝謝大家",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/c.jpg"],
    url: "about:blank",
  });
  assert.deepEqual(await run(`<div role="main"><span>這個內容目前無法顯示</span></div>`, post("777")), { available: false, url: "about:blank" });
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
    { sourceId: "901", text: "贈送 球池\n大桶 四個", seeMore: false, images: ["https://scontent.xx.fbcdn.net/p.jpg"] },
    //* Without a message block every text block is read, still without the comment
    { sourceId: "902", text: "路過看到 自行判斷", seeMore: false, images: [] },
  ]);
});

test("a permalink is read from its own dialog, not the notifications panel, without comments", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const page = `<div role="main"><div>首頁動態</div></div>
<div role="dialog" aria-label="通知"><div dir="auto">你已核可一次登入。</div></div>
<div role="dialog">${currentCard("903", "<div>【贈物】設計系畢業</div><div>美沃奇工具包</div>", ["q.jpg", "r.jpg"])}</div>`;
  assert.deepEqual(await run(page, post("903")), {
    available: true,
    text: "【贈物】設計系畢業\n美沃奇工具包",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/q.jpg", "https://scontent.xx.fbcdn.net/r.jpg"],
    url: "about:blank",
  });
});

test("a full-page permalink takes no images from other posts on the page", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const page = `<div role="main">
<div>${currentCard("904", `<div data-ad-preview="message"><div>贈送 書桌</div><div>永和自取</div></div>`, ["s.jpg"])}</div>
<div><h2>更多社團貼文</h2>${currentCard("905", "<div>別的貼文</div>", ["other.jpg"])}</div>
</div>`;
  assert.deepEqual(await run(page, post("904")), {
    available: true,
    text: "贈送 書桌\n永和自取",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/s.jpg"],
    url: "about:blank",
  });
});

test("a permalink to a post without text never reads the feed behind its dialog", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  const page = `<div role="main">${currentCard("907", "<div>背景動態的貼文</div>", ["bg.jpg"])}</div>
<div role="dialog" aria-label="通知"><a href="https://www.facebook.com/groups/1596603907320118/posts/906/?comment_id=1">有人回應了貼文</a><a href="https://www.facebook.com/groups/1596603907320118/posts/912/">別的通知</a></div>
<div role="dialog">${currentCard("906", null, ["t.jpg"])}</div>`;
  assert.deepEqual(await run(page, post("906")), {
    available: true,
    text: "路過看到 自行判斷",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/t.jpg"],
    url: "about:blank",
  });
  //* Without its dialog, nothing on the page links to the post: it is not read at all
  const feedOnly = `<div role="main">${currentCard("907", "<div>背景動態的貼文</div>", ["bg.jpg"])}</div>`;
  assert.deepEqual(await run(feedOnly, post("906")), { available: false, url: "about:blank" });
});

test("on a full-page permalink, neighbouring posts lend nothing, with or without text", async (t) => {
  if (!browser) return t.skip("no local Chrome");
  //* A textless post beside the requested one: its images stay out
  const besideTextless = `<div role="main">
<div>${currentCard("908", "<div>贈送 書櫃</div>", ["u.jpg"])}</div>
<div>${currentCard("909", null, ["neighbour.jpg"])}</div>
</div>`;
  assert.deepEqual(await run(besideTextless, post("908")), {
    available: true,
    text: "贈送 書櫃",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/u.jpg"],
    url: "about:blank",
  });
  //* The requested post is textless: the neighbour's text is never taken as its own
  const textlessTarget = `<div role="main">
<div>${currentCard("910", null, ["v.jpg"])}</div>
<div>${currentCard("911", "<div>【已結案】別的貼文</div>", ["neighbour.jpg"])}</div>
</div>`;
  assert.deepEqual(await run(textlessTarget, post("910")), {
    available: true,
    text: "路過看到 自行判斷",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/v.jpg"],
    url: "about:blank",
  });
});
