# 停在決策點的 PR 會停放並由原貢獻者續做，別人有 open agent PR 的 issue 不接

ADR 0007 的決策點（Decision point）讓 agent 在 issue 留言提問、改標 `needs-info` 或 `ready-for-human`、釋放認領。issue 已經有 PR 時（例如 #13 的 #266），這樣做留下幾個缺口：PR 本身看不出為什麼停下、在等誰；維護者回答並拿掉標籤後，issue 回到可接的池子，原本的貢獻者不會優先接回，下一次 run 照常認領新的 issue；其他貢獻者的 agent 反而可能先認領它，在自己的 `agent/<login>/` 分支從頭重做一份，PR 重複。維護者決定（2026-12，PR #279）：

- **釋放認領時停放 PR。** 若該 issue 有這位貢獻者的 open PR，`agent.mjs release` 把它改回 draft（不會被 auto-merge 合進去）、加上和 issue 相同的標籤、request 維護者 review（維護者自己的 PR 不 request），並在 PR 留言指向 issue 上的問題。PR 列表因此顯示它在等誰。
- **回答後由原貢獻者續做同一個 PR。** 停放 PR 的 issue 拿掉標籤、又可接且沒人認領時，原貢獻者下一次 run 的 `agent.mjs next` 先把它認領回來（timeline 比對不變），移除 PR 上的標籤，回傳指向那個 PR 的 `resume`（`reasons` 開頭是 `decision answered`），不開新 PR。容量不夠時先等，下一次再接回。
- **別的貢獻者的 `agent/` 分支上有 open PR 的 issue 不接。** 這收窄了 ADR 0007 的挑選條件。維護者要換人做，就關掉那個 PR。
- 停放中的 PR 不計入容量，見 ADR 0013。

## Consequences

- 維護者回答決策點後要拿掉 issue 上的 `needs-info`／`ready-for-human`，否則 PR 一直停放。
- 被關掉的停放 PR 回到 ADR 0007 的規則：issue 可被任何 agent 認領。
- `next` 對每個自己沒持有 issue 的 open agent PR 多讀一次 issue（數量很少）。
