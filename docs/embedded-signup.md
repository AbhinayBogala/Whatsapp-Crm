# WhatsApp Embedded Signup

Embedded Signup adds a **Connect WhatsApp** button to Settings → WhatsApp.
A customer signs in with Facebook in Meta's popup, picks (or creates) their
WhatsApp Business Account and phone number, and the app links it to their
account — no access tokens or ids to copy.

It follows Meta's Embedded Signup v4 guide:
<https://developers.facebook.com/docs/whatsapp/embedded-signup/implementation>

The manual credentials form stays available next to it.

## What happens when a customer clicks the button

1. The browser loads Meta's JavaScript SDK and calls `FB.login` with your
   configuration id, `response_type: 'code'` and
   `override_default_response_type: true`.
2. Meta's popup reports back twice: a `WA_EMBEDDED_SIGNUP` window message
   with the customer's `waba_id` and `phone_number_id`, and the `FB.login`
   callback with a `code` that is valid for about 30 seconds.
3. The browser posts both to `POST /api/whatsapp/embedded-signup`.
4. The server, in order:
   - exchanges the code for the customer's business token in one request,
     never retried. `redirect_uri` is left out when the popup handed its
     session info to the page; when it did not, the popup fell back to a
     redirect and the code is bound to the page that opened it, so that
     page URL is sent. What was sent is logged and shown with any error;
   - checks the token can read that phone number and that the number is
     under that WABA;
   - subscribes your app to the customer's WABA (`subscribed_apps`);
   - registers the phone number (skipped for WhatsApp Business app
     "coexistence" numbers, which are already registered);
   - saves the encrypted token, `waba_id` and `phone_number_id` on the
     signed-in customer's account.

### When the popup does not hand over the ids

Only the `code` is required. If the `WA_EMBEDDED_SIGNUP` message never
reaches the page (the browser waits about 2.5 seconds for it), or the
signup ends with a `FINISH…` variant that carries no phone number
(`FINISH_ONLY_WABA`, `FINISH_GRANT_ONLY_API_ACCESS`), the server finds the
missing ids from the token:

1. `GET /debug_token` for the business token — the `target_ids` under the
   `whatsapp_business_management` / `whatsapp_business_messaging` scopes
   are the WABAs the customer shared.
2. `GET /{waba_id}/phone_numbers` for each of them.
3. It connects the number the popup named, else the number the account
   already has connected, else the only number there is. With several
   numbers and nothing to choose by, it stops and lists them rather than
   guess.

Every `FINISH…` event counts as a finished signup, including variants
Meta adds later.

Reconnecting a number the account already registered leaves that
registration alone unless a PIN is entered.

Incoming webhook messages are routed to the right customer by the
`phone_number_id` in each payload — the same routing the manual form uses.

An account can only connect once the platform admin has granted it access
in Master control (`/admin`).

## Setup

### 1. Meta App Dashboard

- **Facebook Login for Business → Settings → Client OAuth settings**: set
  *Client OAuth login*, *Web OAuth login*, *Enforce HTTPS*, *Embedded
  Browser OAuth Login*, *Use Strict Mode for redirect URIs* and *Login with
  the JavaScript SDK* to **Yes**.
- Add your site's domain (for example `https://your-app.example.com`) to
  both **Allowed domains for the JavaScript SDK** and **Valid OAuth
  redirect URIs**. The site must be served over HTTPS.
- **Facebook Login for Business → Configurations**: create a configuration
  with the **WhatsApp Embedded Signup** login variation and copy its
  **Configuration ID**.
- **WhatsApp → Configuration → Webhook**: point the callback URL at
  `https://your-app.example.com/api/whatsapp/webhook` and subscribe to the
  `messages` field. This is set once for the app; every customer's WABA
  then delivers to it.
- To onboard customers outside your own business, the app needs advanced
  access to `whatsapp_business_management` and `whatsapp_business_messaging`
  (App Review).

### 2. Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `NEXT_PUBLIC_META_APP_ID` | build time, public | App ID used by the JavaScript SDK |
| `NEXT_PUBLIC_META_CONFIG_ID` | build time, public | Embedded Signup configuration ID |
| `META_APP_SECRET` | server only | App Secret for the code exchange (and webhook signatures) |
| `META_APP_ID` | server only, optional | Only used for the code exchange when `NEXT_PUBLIC_META_APP_ID` is not set. The exchange normally uses `NEXT_PUBLIC_META_APP_ID`, the same value the browser gives `FB.init` |
| `META_OAUTH_REDIRECT_URI` | server only, optional | Overrides the `redirect_uri` of the code exchange. Unset or `auto`: none when the popup returned its session info, otherwise the page that opened the popup. `omit`: never send one. `empty`: send an empty one. `page`: always the page URL. `dialog`: the `redirect_uri` the SDK opened the popup with. Any URL: that exact value |

The button is hidden until both `NEXT_PUBLIC_…` values are set. They are
read at build time, so redeploy after changing them.

## The two-step verification PIN

Registering a number sets its 6-digit two-step verification PIN.

- If the customer enters a PIN before clicking the button, that PIN is used
  — required when the number already has one.
- Otherwise the server generates one and shows it **once** after
  connecting. It is not stored; the customer should save it.

If registration fails (most often a PIN mismatch on a number that already
had one), the connection is still saved and Settings → WhatsApp shows the
reason, so the customer can retry with the right PIN from the manual form
instead of repeating the signup.

## Token lifetime

The business token's lifetime is set by the configuration you created in
the App Dashboard. With a 60-day configuration the customer has to
reconnect when it expires; the connect response reports the lifetime as
`token_expires_in` (seconds, or `null` when the token does not expire).
