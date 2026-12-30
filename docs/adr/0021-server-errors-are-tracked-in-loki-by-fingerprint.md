# API 和 worker 的錯誤用 Loki 加指紋追蹤，不接 Sentry

網站前端用 Sentry，API 和 worker 沒有任何錯誤追蹤（#201）。正式環境的 log 已經進 Loki（ADR 0019），缺的只是「這是不是同一個錯誤」。所以每個錯誤寫成一行 JSON，附上指紋；Loki 依指紋計數，沒出現過的指紋會發告警。

指紋由事件、去掉編號與引用值的訊息，以及我們程式裡出錯的位置算出來。正式環境會在啟動時換掉 `console`，讓 `console.error` 和 `console.warn` 也寫成這種格式（`server/src/utils/errorLog.ts`）。`console.log` 也寫成一行 JSON，但沒有指紋：log 裡有使用者送來的值，純文字的換行可以偽造出一行假的錯誤，JSON 會把換行跳脫。

## Considered Options

- **API 和 worker 也接 Sentry**：分組和介面都是現成的，但同一份錯誤會多送到一個外部服務，之後的調查 agent 也要多讀一個來源。
- **逐一把 `console.error` 改成自己的函式**：不用動全域，但約 60 處都要改，而且漏改的、套件寫的、以後新增的都追蹤不到。
- **在 homelab 收 log 時才算指紋**：錯誤到那裡已經被拆成好幾行。

## Consequences

- 指紋包含檔案與函式名稱。搬移或改名後，舊的錯誤會被當成新的，多發一次告警。
- 錯誤物件除了訊息、代碼和 stack 以外的欄位都不記錄，因為裡面可能有憑證或個資。傳給 `console` 的其他物件只留欄位名稱。
- 開發環境不換掉 `console`，維持容易閱讀的格式。
- homelab 離線時不會有新錯誤的告警，log 補抓後才會看到。
