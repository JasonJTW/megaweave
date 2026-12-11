# Facebook 轉載：對應記錄放在 MySQL，判斷交給排程 agent，Mirrored Post 不接受 Weave

每天把「大量交織」Facebook 社團的新文轉成 Mirrored Post，並回頭檢查 Source Post 是否 Source Closed。原本的做法是本機爬蟲寫 `posts.json`，再由 `seedFacebookPosts.ts` 直接連資料庫建立 Post：重跑會重複建立、平台上查不到 Mirrored Post 來自哪篇 Source Post，無法回頭檢查結案。維護者決定（2026-12-11）：

- **Source Post 與 Mirrored Post 的對應記錄放在平台的 MySQL**（`post_sources`，Source Post ID 唯一）。寫入發生在平台，「已轉載」的事實就由平台持有；本機不保留資料庫，只留每次執行的 `runs/<date>/` 資料夾，30 天後清除。
- **爬蟲經 API 寫入，不直接連資料庫。** 新增只限轉載用途的長效 bearer token，伺服器只存它的 SHA-256 雜湊（`MIRROR_API_TOKEN_SHA256`），未設定時 `/api/mirror` 一律回 401。Mirrored Post 是以 Source Post ID 為鍵的單一資源 `/api/mirror/posts/:sourceId`：`PUT` 冪等建立，`PATCH {"sourceStatus":"open"|"closed"}` 記錄一次回查（`closed` 即 Source Closed），`GET /api/mirror/posts` 列出已轉載與待回查的 Source Post。
- **標題取 Source Post 第一行、內文取原文，超過長度上限直接截斷**，不由 agent 改寫。
- **擷取完整性由腳本與 agent 兩層把關。** 腳本先擋內文殘留「顯示更多／查看更多／See more」的確定性情況；agent 再看語意上的不完整（內文斷在句中、提到的照片或物品數量與擷取到的不符）。被標記的 Source Post 由腳本開啟 permalink 重抓一次，仍不完整就不轉載，列入每日摘要。
- **分類（Share / Wish、類別、物況）、地點擷取與結案判斷由 T3 Code 排程的 agent session 完成**，不寫關鍵字規則、也不另接 Claude API。腳本負責所有確定性工作（捲動、擷取、下載、呼叫 API），把精簡的 JSONL 交給 agent，再以 schema 驗證 agent 的輸出。
- **Mirrored Post 不接受 Weave**：Weave 按鈕導向 Source Post，交換在 Facebook 上完成。MegaBot 不是真正的 Giver，沒有人能審核對它的 Weave。
- 爬蟲程式移入本 repo 的 `services/fb-mirror/`。

## Considered Options

- **本機 Docker 資料庫（Postgres / MySQL）或 SQLite 存轉載狀態**：排程多一個「Docker 必須在跑」的前提；狀態也會和平台分家，兩邊可能不一致。
- **由腳本直接呼叫 Claude API 做結構化輸出**：輸出比較穩定，但需要另一把 API key 與計費。維護者選擇由排程 session 判斷，以 schema 驗證補足穩定性。
- **Mirrored Post 開放 Weave、由 MegaBot 轉知原作者**：Facebook 沒有開放 API 代發訊息，做不到。

## Consequences

- 先前以 `seedFacebookPosts.ts` 建立的 Post 沒有對應記錄（類別與物況也都套用預設值），全部下架後由新流程重新轉載。
- 前端需要辨識 Mirrored Post，把 Weave 按鈕改成連到 Source Post。
- Source Post 依同步時間分級回查：3 天內每天查，之後每 2 到 3 天查一次。每篇間隔隨機 8 到 20 秒，一天最多 60 篇，以降低 Facebook 風控風險。

## Implementation notes

- 標題下限是 5 個字（Post 的標題規則）。第一行不足 5 字時，接上後面幾行直到滿 5 字，仍然不改寫內容；維護者在設計討論時同意這個做法（2026-12-11）。
