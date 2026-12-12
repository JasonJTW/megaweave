//* browser/extract.js against a page shaped like Facebook's feed and permalink markup, in the
//* locally installed Chrome. Skipped where no Chrome is installed.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { extractScript } from "../src/cdp.ts";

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

const feedOptions = { mode: "feed", ignoredIds: ["4174731869507296"], stopAfterSeen: 2, scanLimit: 150, maxScrolls: 0 };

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
  assert.deepEqual(await run(`<div role="main">${card("777", "<div>【已結案】贈送 書櫃</div><div>謝謝大家</div>", ["c.jpg"])}</div>`, { mode: "post" }), {
    available: true,
    text: "【已結案】贈送 書櫃\n謝謝大家",
    seeMore: false,
    images: ["https://scontent.xx.fbcdn.net/c.jpg"],
    url: "about:blank",
  });
  assert.deepEqual(await run(`<div role="main"><span>這個內容目前無法顯示</span></div>`, { mode: "post" }), { available: false, url: "about:blank" });
  assert.deepEqual(await run(`<form><input name="email"><input name="pass"></form>`, { mode: "post" }), { loginRequired: true });
});
