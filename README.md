# Tracking Bridge

The site saves bookings and tracking history in Google Sheets. Live carrier-page
reading and AI extraction run locally on your PC using Ollama. No paid AI API
key or per-request AI charge is required.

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
5. Install Node.js/npm if needed, then install the Worker dependencies with
   `npm install`.
6. Deploy the site and Worker: `npx wrangler deploy`.

Successful sign-in creates a secure, HttpOnly browser session that lasts up to
30 days or until logout. Login allows five failed attempts per IP per 15-minute
window. Google Sheets is intended for this app's low-volume use and does not
provide database transactions or database-grade concurrency.

The current Worker no longer reads or writes Cloudflare D1. Existing D1 data is
not copied automatically; export any records you need before switching, and
keep a backup of the old database until you verify the spreadsheet.

## Start the AI tracking reader on your PC

Install Python dependencies and the browser once:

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

Keep Ollama running. The reader allows the production site and the deployed
`workers.dev` site by default. For a different site URL, set its exact HTTPS
origin before starting the reader:

```powershell
$env:TRACKER_ORIGIN = "https://tracking.sobinupreti.com.np"
python tracker.py --serve
```

Keep that terminal open while using **Read carrier** or **Update all with AI**.
The first request may prompt the browser to allow the site to contact localhost.
The reader opens the carrier's public tracking page and extracts all visible
scan events into a chronological timeline. Repeated carrier events are
deduplicated and prior timeline entries are kept across refreshes. If a carrier
blocks automation or requires a login, open its page yourself and paste the
tracking text into that delivery's **Updates** row, then choose **Read pasted
update**. The app does not invent a status when it cannot verify events.

**Save & Track with AI** saves the delivery first, then immediately attempts a
carrier lookup. **Update all with AI** rechecks assigned deliveries on demand;
it is not background polling. Keep the local reader running for either action.

The local Python reader remains responsible for carrier-page reads and AI
extraction. The dashboard sends those results to the authenticated Worker.
Carrier refreshes occur only when you initiate tracking (for example **Read
carrier**, **Save & Track with AI**, or **Update all with AI**).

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

Manifest entries appear as pending deliveries. Add each carrier delivery
number and choose its delivery agent directly in the full-width Deliveries
table; saving an assignment starts the AI lookup and records verified events in
Google Sheets.

Delivery records can also include an SN, country, and delivery due date. The
Deliveries table keeps assignment fields editable in each row. Expand
**Updates** on a row to see its tracking timeline or paste carrier text.

## Admin email notifications

Email is sent only to admin-configured addresses. Sign in and use **Email
notifications** in the dashboard to save up to 10 admin recipients. These
addresses are stored in Google Sheets and are never sent to shipment recipients
or phone numbers. WhatsApp notifications are not enabled.

Set up a Resend account and verify the sending domain/address with Resend.
Configure the verified sender address as the Worker variable
`RESEND_FROM_EMAIL` in the Cloudflare dashboard (**Workers & Pages → your
Worker → Settings → Variables and Secrets**), and add the Resend API key as a
secret:

```powershell
npx wrangler secret put RESEND_API_KEY
```

Do not put the API key or recipient addresses in source code or commit them.
The dashboard reports whether the sender and API key are configured. If mail
is requested without complete setup, or Resend rejects delivery, the Worker
logs the failure and the dashboard displays a warning; the stored delivery
update is retained.

Each user-initiated carrier refresh that records **Delivered**, **Missed**,
**RTO**, or **Exception** sends a status alert to the configured admin
recipients, including when a refresh repeats the same status. Manual edits,
pasted text, imported result files, and gate-pass imports do not trigger alerts.
The Worker does not poll carriers in the background.

The Worker sends a PDF snapshot every day at **10:00 Asia/Kathmandu**. Its
Cloudflare cron is `15 4 * * *` (UTC); the attachment includes every delivery
row and its latest stored status, timestamp, and location from Google Sheets. It is not a
fresh carrier scan. Remaining setup: deploy, verify the Resend sender domain,
set both Resend variables/secrets, and choose admin
recipients in the dashboard.
