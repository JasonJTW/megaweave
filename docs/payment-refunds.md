# Payment refunds

How automatic refunds behave, what to do when one stops, and how to test refunds against ECPay's sandbox.

## How a refund runs

A paid delivery that ends without being delivered (`FAILED`, `EXPIRED`, or `CANCELLED` with `refund_due_at`) gets a full refund from the `delivery-refund` queue. Every attempt is a row in `payment_refunds`, and those rows, not the queue, decide what happens next:

| ECPay's reply                                                     | Row       | Next                                                                                                |
| ----------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------- |
| Accepted                                                          | `SUCCESS` | The payment becomes `REFUNDED` and the user is told                                                 |
| Rejected (a 2xx reply with a `RtnCode` other than 1)              | `FAILED`  | Retried after 10 min, 30 min, 1, 2, 4, 8, 12 and 24 h, then stopped: 9 attempts over about 52 hours |
| Unknown (timeout, error page, or the result could not be written) | `PENDING` | Never retried: the money may already be back. A person has to check                                 |

The gaps are `REFUND_RETRY_GAPS_MINUTES` in `server/src/services/delivery/refundSweep.ts`. The `delivery-reconcile` cron looks for due refunds every 5 minutes and restarts their failed job.

- `[ALERT]` is logged on the first rejection, on the last one, and on every unknown outcome.
- The user gets one `REFUND_FAILED` notice, when the retries run out or the outcome is unknown.
- An error before ECPay is called (for example a lost database connection) leaves no row. The job retries by itself and the next sweep starts it again.

## When a refund stops

Look up the trade in the ECPay vendor console by its `merchant_trade_no`, or query it (see [Checking a trade](#checking-a-trade)). List the refunds that wait for someone:

```sql
SELECT r.id, r.payment_id, r.status, r.created_at, p.merchant_trade_no, p.amount
FROM payment_refunds r
JOIN payments p ON p.id = r.payment_id
WHERE p.status = 'PAID' AND r.status = 'PENDING';
```

**The money is back** (the trade is cancelled or refunded, or you have just refunded it in the console): mark that refund as done.

```sql
UPDATE payment_refunds SET status = 'SUCCESS' WHERE id = ?;
```

Use the `PENDING` row, or the latest `FAILED` row when the retries ran out. Change nothing else: the next sweep sets the payment to `REFUNDED` without calling ECPay and tells the user.

**A `PENDING` refund did not happen**: set that row to `FAILED`. The automatic retries continue from there.

Never delete rows from `payment_refunds`, and never set a row to `FAILED` before checking the trade: that allows a second refund.

## Testing against the sandbox

ECPay's sandbox (`https://payment-stage.ecpay.com.tw`, public test merchant `3002607`) does support refunds of card payments. Some guides, including `.agents/skills/ecpay-skill`, say it does not; `N`, `R`, `E` and `C` were all run against it successfully on 2026-12-30.

Pay with card `4311-9522-2222-2222`, any future expiry date, CVV `222` and one-time password `1234`.

| Trade state                   | How to get there                   | What a full refund does                                   |
| ----------------------------- | ---------------------------------- | --------------------------------------------------------- |
| Authorized (已授權)           | Pay                                | `N` voids it                                              |
| To be captured (要關帳)       | Pay, then send `DoAction` with `C` | `N` is rejected (`error_closed`), `R` succeeds            |
| Already refunded or cancelled | Refund it once                     | `N`, `R` and `E` are rejected (`error_nopay`) once voided |
| Captured (已關帳)             | Not seen in the sandbox            | Check it in production with a small real payment          |

The sandbox does not capture trades on its own: payments from September 2026 were still authorized in December. In production the daily capture does that, so the captured state needs one real card payment refunded the day after.

To see retries and unknown outcomes locally, point `ECPAY_HOST` at a small HTTP server that answers `RtnCode=10000002&RtnMsg=denied` or a 502.

### Checking a trade

`POST https://ecpayment-stage.ecpay.com.tw/1.0.0/CreditDetail/QueryTrade` ([ECPay docs](https://developers.ecpay.com.tw/9088/)) takes only the `MerchantTradeNo` and also finds AIO trades in the sandbox. It returns `Authorized`, `To be captured`, `Operation canceled` or `Cancelled`, plus the captured and refunded amounts. `QueryTradeInfo/V5` is no help here: its `TradeStatus` stays `1` after a refund.
