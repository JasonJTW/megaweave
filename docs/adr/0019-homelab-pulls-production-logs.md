# 正式環境的 log 由 homelab 主動拉取，正式主機不能連進內網

容器一重建 log 就消失，錯誤也沒有人會收到通知。log 要送到正式主機以外的地方保存、查詢和告警。維護者選擇自架在 homelab，而 homelab 和維護者的個人裝置在同一個 Tailscale 網路。正式主機對外服務，是最可能被入侵的一台，所以它在這個網路裡**只能被連，不能主動連任何裝置**。

因此 log 走拉取：容器 log 寫進正式主機的 journald，homelab 透過 Tailscale 讀出來存進 Loki，用 Grafana 查看。主機、API、worker、MySQL 和 Redis 的指標也一樣，由 homelab 上的 Prometheus 來抓。

## Considered Options

- **正式主機推送到 homelab**（一般 log agent 的做法）：要替正式主機開一條連進內網的路，否決。
- **Grafana Cloud 或 CloudWatch**：不需要內網連線，但維護者要自己保管 log。
- **Loki 和 Grafana 跑在正式主機**：記憶體不夠，而且主機掛掉時監控一起消失。

## Consequences

- 正式主機被入侵時，最多只能提供假的 log，不能藉這條路進入內網。讀 log 的一方要把內容當成不可信的資料。
- homelab 離線時 log 留在 journald，恢復後補抓；離線久到超過 journald 的容量上限，最舊的會遺失。指標不能補抓，那段時間會是空白。
- 指標走獨立的 port，不經過對外的 API 網址，否則任何人都讀得到。
- homelab 離線時告警也會停，所以兩邊互相監控：homelab 監控正式環境，正式主機上的 Uptime Kuma 等 homelab 經公開網址定時報到。
