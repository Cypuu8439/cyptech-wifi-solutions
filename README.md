# Cyptech WiFi Solutions

A static Wi-Fi package page with Vercel serverless endpoints for Courtney Tech M-Pesa STK Push payments.

## Payment flow

The browser validates the customer's Kenyan phone number, package, and device MAC addresses. It sends only the phone, package choice, duration, and an idempotency reference to `/api/stk`. The Vercel function recomputes the amount from the package (`KSh 15` for one hour; `KSh 42` per daily-package day) and calls Courtney Tech from the server. API credentials are never sent to browser code.

The page polls `/api/payment-status` every few seconds. It treats only `status: "completed"` as confirmation. Courtney Tech's published docs currently describe manual test webhook deliveries, not live merchant payment webhooks, so the confirmation display uses polling rather than a callback. Once payment is confirmed, the page reveals the WhatsApp approval action. That message uses the M-Pesa phone number stored with the successful payment request; customers enter their device MAC address(es) on the page. Wi-Fi access still requires the administrator's manual MAC-address approval.

A request can create a real M-Pesa prompt. The page does not automatically retry an unresolved request with a new idempotency key. If a request times out, retain and check the displayed reference before taking another payment.

## Deploy to Vercel

Import this repository into Vercel. The root `index.html` is served as a static page; files under `api/` are Node.js serverless functions. No payment API call is made during build or deployment.

Add these environment variables in the Vercel project settings:

- `B2CCOURTNEY_API_KEY` — complete key created in Courtney Tech.
- `B2CCOURTNEY_API_SECRET` — complete secret created in Courtney Tech.
- `PAYMENTS_ENABLED` — leave unset or `false` until the payment setup and abuse protections are reviewed; set to the exact value `true` only when ready to accept live STK requests.
- `PAYMENT_COLLECTION_MODE` — explicitly choose `merchant_account` or `b2c_balance`.
- `B2CCOURTNEY_PAYMENT_ACCOUNT_ID` — required only for `merchant_account`; the supplied account ID is `15`. Confirm it is an owned PayBill, bank PayBill, or Till ID in Courtney Tech before enabling payments.

Add the variables to the Vercel Production environment (and Preview only if preview builds should be able to initiate real M-Pesa prompts), then redeploy after changing them. Do not commit credentials to this repository or paste them into frontend code.

Before enabling live payments, configure a Vercel Firewall/WAF rate limit for `POST /api/stk` and consider an anti-bot challenge. This public endpoint can initiate real prompts, and an in-memory function limit would not reliably protect across serverless instances. Also verify with Courtney Tech that the API key has the required STK creation and transaction-status scopes, and explicitly choose the funds destination. `merchant_account` sends to the configured owned PayBill/Till account ID; `b2c_balance` omits that ID and follows Courtney Tech's documented accountless B2C collection behavior. The endpoint stays disabled until a valid mode is configured.

## Safe local checks

Run `npm test` to exercise the serverless handlers with mocked HTTP responses. The tests do not call Courtney Tech. Keep `PAYMENTS_ENABLED` unset while previewing the site until keys and protection are configured. Never test against a real customer phone without their permission.
