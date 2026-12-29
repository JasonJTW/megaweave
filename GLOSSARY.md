# Megaweaving (大量交織)

一個免費的物品交換 / 物資共享平台。使用者張貼自己有的或想要的物品，配對成功後由雙方完成一次實體交換。

## Language

### 貼文

**Post**:
使用者張貼的一則物品供需訊息。是平台上所有交換的起點。
_Avoid_: Listing, Ad, 商品

**Share (分享)**:
「我有，可以給出去」的 Post。
_Avoid_: Offer, Donation, 贈送

**Wish (許願)**:
「我想要」的 Post。
_Avoid_: Request, Want, 徵求

**Commons (地球公物)**:
永久開放給社群**借用**的物資。「溢出」端的提供者建立 Share 時勾選「地球公物」，該物資即成為公共資源，不再屬於任何個人。
採**分散式暫存**：物資沒有中央倉庫，由當下持有的使用者（Custodian）在使用期限內保管。
與 Share 的差別：Share 是一次性送出，Commons 會一直在使用者之間流轉。
_Avoid_: Loan, Lending, 共享物, Common Share, Share Commons

**Custodian (上家)**:
Commons 目前的保管者，負責在使用期限內保管該物資。透過 Weave 把物資交給下一位 Receiver（下家）後，下家成為新的 Custodian，原 Custodian 的責任結束。
_Avoid_: Owner, Holder, Lender

**In Use (使用中)**:
Commons 的預設狀態。Custodian 正在使用，Commons 仍會出現在搜尋結果中，但必須標注「使用中」狀態與 Current Holder（目前保管者），且不可被請求。

**Releasable (可釋出)**:
Custodian 勾選「可釋出」或「x月x日可釋出」後的狀態。此時系統才開放 Wish 使用者請求該物資；指定日期者，到期日起才可被請求。

**Current Holder (目前保管者)**:
搜尋結果與詳情頁上標示的 Commons 現任 Custodian，讓需求者知道物資在誰手上。

> Commons 的流轉：提供者勾選地球公物 → Custodian 保管（In Use，可被搜尋但不可請求）→ 標示 Releasable（開放請求）→ 新使用者經 Weave 取得 → 成為新 Custodian。物資不會回到最初的提供者手上。

**Item**:
一則 Post 裡列出的具體物品與數量。一個 Weave 可以只針對其中幾個 Item，不必涵蓋整則 Post。

### 轉載

**Source Post (來源貼文)**:
「大量交織」Facebook 社團裡的原始貼文。平台不擁有它，只能讀取。
_Avoid_: FB Post, 原文（口語可用，文件中用 Source Post）

**Mirrored Post (轉載貼文)**:
由 MegaBot 依 Source Post 建立在平台上的 Post。一則 Source Post 最多對應一則 Mirrored Post。
Mirrored Post 不接受 Weave：它的 Weave 按鈕把使用者帶到 Source Post，交換在 Facebook 上與原作者完成。
_Avoid_: Imported Post, Seeded Post, 同步貼文

**Source Closed (來源已結案)**:
Source Post 的作者在標題或內文標示整則貼文的物品都已送出（例如「已結案」「已送出」）。只送出部分 Item 不算；作者撤下整則貼文則算，例如相隔一天以上的兩次回查，Facebook 都顯示無法查看（刪除或改為不公開），由 agent 判定。Source Closed 後，對應的 Mirrored Post 下架並註明原文已結案。
_Avoid_: Closed, Completed, 已完結

### 交換

**Weave (交織)**:
一次物品交換的完整關係，從提出請求那一刻就存在，不是配對成功後才誕生。
_Avoid_: Transaction, Trade, Deal, Order, 訂單

**Giver (提供者)**:
物品從這一方**流出**。描述的是物品的方向，不是所有權移轉 —— Commons 的 Custodian 在該次 Weave 中是 Giver。
_Avoid_: Donor, Seller, Owner, 贈送者, 分享者

**Receiver (接收者)**:
物品**流入**這一方。同樣只描述方向 —— Commons 的下家在該次 Weave 中是 Receiver，Weave 完成後成為新的 Custodian。
_Avoid_: Recipient, Buyer, Claimer, 收受者

**Initiator**:
送出 Weave 請求的一方。與 Giver / Receiver 垂直：Initiator 是誰由「誰先開口」決定，不由物品流向決定。
_Avoid_: Requester, Sender

**Post Author**:
張貼該 Post 的一方。永遠是 Initiator 的對造。
_Avoid_: Poster, Owner, 發文者

**Reviewer (審核者)**:
有權 approve 或 decline 某個 Weave 請求的人。個人 Post 的 Reviewer 就是 Post Author；組織 Post 的 Reviewer 是負責該單位的 Unit Contact、Org Admin 與 Platform Admin，不一定是上架的那個人。
_Avoid_: Approver, 核可者

> Giver / Receiver 隨 Post 類型翻轉，Initiator / Post Author 不會：
> Share → Post Author 是 Giver；Wish → Post Author 是 Receiver。
> Post Author 是「誰發的文」，Reviewer 是「誰有權審」；只有組織 Post 會把兩者分開。

### Weave 狀態

**Requested**:
Weave 已提出，等待 Reviewer 回應。

**Approved**:
Reviewer 已同意，交換進行中，等待雙方各自 Confirm。
DB `weaves.status` 值為 `approved`。
_Avoid_: Pending, In progress

**Confirm**:
單方表示自己這一側的交換已完成。兩方都 Confirm 後 Weave 才 Complete；單方 Confirm 不改變 Weave 狀態。

**Completed**:
雙方都已 Confirm，交換結束。

**Declined (已婉拒)**:
Reviewer 在 Requested 階段拒絕了這次 Weave 請求。不涉及違背承諾。
請求者失去提出這次請求的資格時（例如組織 Post 降層後請求者看不到它，或請求者不再代表所選的單位），系統會代 Reviewer 婉拒；對使用者而言同樣是 Declined。
DB `weaves.status` 值為 `declined`。
_Avoid_: Rejected, Refused

**Withdrawn (已撤回)**:
Initiator 在 Requested 階段收回自己的請求。不涉及違背承諾。
_Avoid_: Cancelled（Requested 階段的退出不叫取消）

**Cancelled (已取消)**:
Weave 在 Approved 之後、Completed 之前被任一方中止。雙方已有約定，屬於違背承諾。
_Avoid_: Withdrawn, Aborted

> Requested 階段的退出由「誰」決定名稱（Initiator → Withdrawn，Reviewer 或系統 → Declined）；Approved 之後任一方退出都是 Cancelled。

### 探索

**Feed**:
呈現給使用者的 Post 排序結果，混合語意相似度與熱度。
_Avoid_: Timeline, Stream

**Hot Score**:
一則 Post 的熱度分數，用於 Feed 排序。不等於按讚數。

### 組織

**Organization (組織)**:
付費使用分層釋出的企業、學校或機構。核心流程不分組織類型，差異只在組織設定。
_Avoid_: Tenant, 租戶, 客戶帳號

**Org Unit (單位)**:
組織內擁有物品的部門或處室。組織 Post 屬於單位，不屬於上架的個人。單位只有一層，沒有上下層。
_Avoid_: Department, 處室（僅作顯示名稱）

**Unit Contact (單位窗口)**:
代表某個單位上架物品、核可申請、替單位申請其他單位物品的人。只能管理自己負責的單位，可同時負責多個單位，也可同時是 Org Admin。代表單位之外，仍可用「我個人」的身分交換。
_Avoid_: Staff, 職員, 承辦

**Org Admin (組織管理員)**:
管理整個組織的人：成員、單位、全組織物品的層級、報表。一個組織可有多位，至少要有一位。權限低於 Platform Admin。可同時是某些單位的 Unit Contact。
_Avoid_: Owner, 總務（僅為常見職稱）

**Org Member (組織成員)**:
由組織管理員加入、可在 Members 層級認領物品的個人，例如企業全體員工、學校學生。
_Avoid_: Student, Employee

**Platform Admin (平台管理員)**:
大量交織的營運方，負責開通組織與增減各組織的 Org Admin。在每個組織都等同 Org Admin（含看 Internal／Members 物品），不必是該組織的成員。

同一人在一個組織內的身分可以疊加：Org Admin 與 Unit Contact 彼此獨立，不是三選一。

**Audience Tier (釋出層級)**:
組織 Post 目前開放給誰。依序為 Internal（Unit Contact 與 Org Admin）、Members（加上 Org Member）、Public（所有人）。可升可降。
_Avoid_: Visibility, Privacy, 權限

**Auto Release (自動升級)**:
Post 在目前層級無人申請達設定天數（預設 30 天）後，自動升到下一層。只會從 Internal 升到 Members，Public 一律由 Org Admin 手動升級。
_Avoid_: Auto Publish

**Pending Public (待公開)**:
Org Admin 按下升級到 Public 後的 10 分鐘緩衝期，期間可一鍵取消，不進排行、不發通知。

### 帳號

**Unproven Account (未證明的帳號)**:
用 Email 註冊、沒點過驗證信連結、沒用信裡的連結重設過密碼，也從沒連結過 Google 或 Facebook 的帳號，所以不能確定註冊的人擁有這個 email。第一個連上的社群登入會接管它，舊密碼與所有登入同時失效（ADR 0016）。新註冊的在證明之前不能貼文、留言、按讚、傳訊息、交織；兩者都不能被加入組織（ADR 0017）。
_Avoid_: Unverified User, 未驗證使用者, 假帳號

### 通知

**Notification (通知)**:
站內通知中心裡的一筆紀錄，告訴使用者與他有關的事件（按讚、留言、Weave 狀態變更等）。一律記錄，不受推播偏好影響。
_Avoid_: Alert, Message, 訊息

**Push (推播)**:
送到使用者裝置系統通知列的提醒，App 沒開著也收得到。來源是一筆 Notification 或一則真人寫的私訊（對話裡的系統訊息不推播）；是額外的送達管道，不是另一種紀錄。例外是使用者在設定頁要求的測試推播：只送到這台 Push Device，不是 Notification，也不看 Push Category。
_Avoid_: Push Notification, 推送, 手機通知

**Push Device (推播裝置)**:
使用者開啟推播的一台裝置（瀏覽器或主畫面 App）。同一時間只屬於一個帳號，登出即解除。
_Avoid_: Subscription, Endpoint, Token

**Push Category (推播分類)**:
使用者可個別開關的推播類別：私訊、交織、留言、按讚、物流與訂單、組織，以及不可關閉的系統公告。只決定要不要推播，不影響 Notification。
_Avoid_: Notification Type, Channel, 通知類型

### 營運

**Incident (事故)**:
正式環境裡由同一個原因造成的一組錯誤或異常。同一個原因不論發生幾次都是同一件；修好後又因同一個原因出現，算原本那件復發，不是新的一件。
_Avoid_: Error, Alert, Issue, 故障, 告警

## zh-TW 用語

zh-TW 翻譯（`client/messages/zh-TW.json`、`server/src/messages/zh-TW.json`）稱呼使用者一律用「您／您的」，不用「你」。只有不是稱呼使用者的「你」（例如引述別人說的話）可以例外，並列入兩邊翻譯測試的 allowlist。
