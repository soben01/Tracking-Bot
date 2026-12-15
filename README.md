# Tracking Bridge

The site saves bookings and tracking history in Google Sheets. Scheduled and
on-demand carrier reads run online through Cloudflare Browser Run and Workers
AI; your PC and Ollama do not need to be running. Cloudflare usage may incur
charges.

## Set up Google Sheets and deploy

1. In Google Cloud Console, create or select a project, enable the **Google
   Sheets API**, and create a service account with a JSON key.
2. Create a Google spreadsheet and share it only with the admins and the service
   account's email address, giving the service account **Editor** access. Copy
   the spreadsheet ID from its URL
   (the value between `/d/` and `/edit`).
3. Configure the Worker secrets. Wrangler will prompt for each value:

   ```powershell
   npx wrangler secret put GOOGLE_SHEET_ID
   npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_EMAIL
   npx wrangler secret put GOOGLE_PRIVATE_KEY
   ```

   Use the spreadsheet ID, service account email, and the complete `private_key`
   value from the downloaded JSON key. Never commit the private key. On the first
   API request the Worker creates the required tabs and column headers in the
   spreadsheet.
4. Configure the admin sign-in secret once with
   `npx wrangler secret put ADMIN_PASSCODE`. Use a unique passphrase of at least
   16 characters; the short code `4565` is not accepted. Wrangler prompts for
   the value, which is not stored in the repository.
5. Only if you need the optional legacy/local background reader, create a
   separate random service token and configure it with
   `npx wrangler secret put TRACKER_SERVICE_TOKEN`. Generate a token with
   `python -c "import secrets; print(secrets.token_urlsafe(32))"`, then keep
   that same value private for its configuration below. This token lets that
   reader fetch active delivery numbers and submit verified tracking events;
   never commit it. The Cloudflare reader does not use this token.
6. Install Node.js/npm if needed, then install the Worker dependencies with
   `npm install`.
7. Deploy the site and Worker: `npx wrangler deploy`.

Successful sign-in creates a secure, HttpOnly browser session that lasts up to
30 days or until logout. Login allows five failed attempts per IP per 15-minute
window. Google Sheets is intended for this app's low-volume use and does not
provide database transactions or database-grade concurrency.

The current Worker no longer reads or writes Cloudflare D1. Existing D1 data is
not copied automatically; export any records you need before switching, and
keep a backup of the old database until you verify the spreadsheet.

## Run automatic tracking in Cloudflare

The Worker can check active deliveries every 15 minutes without your PC. It
uses Cloudflare Browser Run to load 17TRACK by default and Workers AI to extract
events; verified results are saved to Google Sheets and eligible status-change
alerts are sent to the configured admin contacts. A delivery's custom tracking
link overrides 17TRACK. The scheduled job does not save events that cannot be
verified against the page text.
**Update all with AI** reuses a browser session for batches of up to 10
deliveries. Cloudflare may still return HTTP 429 when Browser Run is rate-limited;
wait for its quota to reset before retrying.

The Wrangler configuration declares the `BROWSER` and `AI` bindings. Enable
Browser Run and Workers AI for the Cloudflare account, then deploy with
`npx wrangler deploy`. Cloudflare's Free plan currently includes 10 Browser Run
minutes per day; further browser use and AI inference may incur usage charges.
Check Cloudflare's current [Browser Run pricing](https://developers.cloudflare.com/browser-run/pricing/)
and [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/).
Using Workers AI with `wrangler dev` also calls the Cloudflare service and may
incur usage charges.

Dashboard actions including **Read carrier**, **Save & Track with AI**,
**Update all with AI**, and **Read pasted update** use Cloudflare by default.
If Browser Run returns HTTP 429, carrier reads fall back to the local reader
when it is running. The automatic schedule remains in Cloudflare.

## Optional: run the local tracking reader

The local Python reader can provide on-demand tracking when Cloudflare Browser
Run is rate-limited, or be used for local testing or CSV tracking. It does not
replace the automatic Cloudflare schedule. Install its dependencies and browser:

```powershell
Set-Location "Z:\PROJECTS\Tracking-Bot"
python -m pip install -r requirements.txt
python -m playwright install chromium
```

Install [Ollama for Windows](https://ollama.com/download/windows), open Ollama,
then download the free local model once:

```powershell
ollama pull qwen2.5:3b
```

Keep Ollama running. The optional reader allows the production site and the deployed
`workers.dev` site by default. For a different site URL, set its exact HTTPS
origin before starting the reader:

```powershell
$env:TRACKER_ORIGIN = "https://tracking.sobinupreti.com.np"
$env:TRACKER_API_URL = "https://tracking.sobinupreti.com.np"
$env:TRACKER_SERVICE_TOKEN = "<the private TRACKER_SERVICE_TOKEN secret>"
$env:TRACKER_AUTO_READ_MINUTES = "15"
python tracker.py --serve
```

Set the API URL, service token, and interval in the Windows user environment
used to start the reader so they remain available after sign-in. Its optional
background loop checks active (not delivered) shipments immediately at startup
and then every 15 minutes. The dashboard can use this local service for on-demand
reads when Cloudflare Browser Run is rate-limited.

The reader opens 17TRACK by default for each delivery number and extracts
visible scan events into a chronological timeline. Japan Post updates are
available through this default lookup. A delivery's custom tracking link
overrides 17TRACK. Repeated events are deduplicated and prior timeline entries
are kept across refreshes. If no events can be read, paste the tracking text
into that delivery's **Updates** row and choose **Read pasted update**. The app
does not invent a status when it cannot verify events.

**Save & Track with AI** saves the delivery first, then immediately attempts a
carrier lookup. **Update all with AI** remains a manual batch refresh.

## Import a gate pass from any device

Choose **Import Gate Pass** on any signed-in device, including a phone, and
upload a searchable PDF no larger than 8 MB. Cloudflare parses the PDF directly;
the browser does not send it to `localhost` and the local Python reader does
not need to be running. Only a clearly labelled **Office Copy** is accepted.
When both copies are side by side, only the left-hand Office Copy contributes
text and the Forwarder Copy is ignored. Scanned/image-only PDFs, ambiguous copy
layouts, PDFs over 10 pages, and manifests over 100 rows are rejected. Gate-pass
number, manifest parcel count, and summary totals are validated before import.
Only extracted structured gate-pass and manifest fields are saved to Google
Sheets; the original PDF is not stored.
The Gatepass Summary shows both the date printed on the gate pass and the date
it was first uploaded; uploading the same gate pass again preserves its original
upload date.

To import delivery numbers from Excel, open **Import / Export → Import delivery
numbers (Excel)** and choose an `.xlsx` workbook to start importing immediately.
Its first worksheet must contain
an **AWB** (or **Booking**) column and a **Delivery Tracking no** column. Only
rows with a matching booking and a non-empty tracking number are saved. Rows
without a booking, unmatched bookings, and tracking numbers already on the
matching delivery are skipped. The workbook is parsed in the browser and is not
uploaded or stored. The table refreshes once after background processing instead
of re-rendering after each booking.

Manifest entries appear as pending deliveries. Add each carrier delivery
number and choose its delivery agent directly in the full-width Deliveries
table; saving an assignment starts the AI lookup and records verified events in
Google Sheets.

Delivery records can also include an SN, country, and delivery due date. The
Deliveries table keeps assignment fields editable in each row. Expand
**Updates** on a row to see its tracking timeline or paste carrier text. A
countdown below each due date shows days remaining, overdue days, or Delivered;
it updates while the dashboard remains open.

## Admin email and WhatsApp notifications

Alerts go only to admin-configured contacts, never to shipment recipients.
Sign in and use **Email and WhatsApp notifications** in Settings to save up to
10 email addresses and 10 WhatsApp numbers. Enter WhatsApp numbers in E.164
format (for example `+14155552671`).

Set up a Resend account and verify the sending domain/address with Resend.
Configure the verified sender as the Worker variable
`RESEND_FROM_EMAIL` in the Cloudflare dashboard (**Workers & Pages → your
Worker → Settings → Variables and Secrets**). To show a friendly sender name,
use a value such as `Track Your Parcel <alerts@your-verified-domain>`. Add the
Resend API key as a secret:

```powershell
npx wrangler secret put RESEND_API_KEY
```

Do not put the API key or recipient addresses in source code or commit them.
The dashboard reports whether the sender and API key are configured and
provides **Send test email** to verify actual delivery. If mail is requested
without complete setup, or Resend rejects delivery, the Worker logs the failure
and the dashboard or local reader reports a warning; the stored delivery update
is retained.

For WhatsApp, configure the Meta WhatsApp Cloud API access token as a Worker
secret:

```powershell
npx wrangler secret put WHATSAPP_ACCESS_TOKEN
```

Set `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_TEMPLATE_NAME` as Worker variables.
The template must be approved by Meta and have five body text parameters in
this order: booking number, delivery number, status, location, and time. Set
`WHATSAPP_TEMPLATE_LANGUAGE` to its language code (defaults to `en_US`); the
optional `WHATSAPP_GRAPH_API_VERSION` defaults to `v23.0`. In the dashboard,
use **Send test WhatsApp** to check the configuration. Admin recipients must
have opted in to receive WhatsApp messages from the business. Keep the access
token secret and never commit it.

Each user-initiated carrier refresh that records **Delivered**, **Missed**,
**RTO**, or **Exception** attempts alerts to configured admin contacts,
including when a user-initiated refresh repeats the same status. Manual edits, pasted text,
imported result files, and gate-pass imports do not trigger alerts. Automatic
reads from the local background reader send alerts when an eligible status
changes, avoiding repeated notifications for an unchanged status. Email and
WhatsApp send attempts are independent; a failure in one does not prevent the
other from being attempted.

The Worker sends a PDF snapshot every day at **10:00 Asia/Kathmandu**. Its
Cloudflare cron is `15 4 * * *` (UTC); the attachment includes every delivery
row and its latest stored status, timestamp, and location from Google Sheets. It is not a
fresh carrier scan. Remaining setup: deploy, verify the Resend sender domain,
set up provider secrets and variables, approve the WhatsApp template, and save
admin recipients in the dashboard.
