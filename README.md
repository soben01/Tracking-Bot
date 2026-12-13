# Tracking Bridge

The site saves bookings and tracking history in Cloudflare D1. Live carrier-page
reading and AI extraction run locally on your PC using Ollama. No paid AI API
key or per-request AI charge is required.

## Deploy the site and database

1. In Cloudflare Dashboard, open **Storage & databases → D1** and create a
   database named `tracking-bot`, or select the existing database with that name.
2. Copy its **Database ID** (a UUID) and replace
   `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.toml`. The database name alone is
   not a valid ID.
3. From this repository, apply all database migrations with
   `npx wrangler d1 migrations apply tracking-bot --remote`. If prompted, run
   `npx wrangler login` first. The migrations create booking, gate-pass, and
   login-session storage. If using the D1 dashboard query editor, apply
   `migrations/0001_create_bookings.sql` and then
   `migrations/0002_create_gatepasses.sql` and
   `migrations/0003_create_auth.sql`.
4. Configure the admin sign-in secret once with
   `npx wrangler secret put ADMIN_PASSCODE`. Use a unique passphrase of at least
   16 characters; the short code `4565` is not accepted. Wrangler prompts for
   the value, which is not stored in the repository.
5. Deploy the site and Worker: `npx wrangler deploy`.

The browser no longer needs the D1 access code. Successful sign-in creates a
secure, HttpOnly browser session that lasts up to 30 days or until logout. Login
allows five failed attempts per IP per 15-minute window.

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

Keep Ollama running. In PowerShell, set the exact HTTPS URL of the deployed
site, then start the reader:

```powershell
$env:TRACKER_ORIGIN = "https://tracking.sobinupreti.com.np"
python tracker.py --serve
```

Keep that terminal open while using **Read carrier page with AI** or **Update all**.
The first request may prompt the browser to allow the site to contact localhost.
The reader opens the carrier's public tracking page, extracts visible events,
and displays them in the booking timeline. If a carrier blocks automation or
requires a login, open its page yourself, paste the tracking text into the
booking, and choose **Read update**. The app does not invent a status when it
cannot verify events.

**Save & Track with AI** saves the delivery first, then immediately attempts a
carrier lookup. **Update all with AI** rechecks assigned deliveries on demand;
it is not background polling. Keep the local reader running for either action.

## Import a gate pass

Choose **Import Gate Pass** on the dashboard and upload a searchable PDF. The
local reader extracts only the clearly labelled **Office Copy**. When both
copies are side by side, it crops to the left half and ignores the Forwarder
Copy. It stores the parsed gate-pass details and manifest rows in D1, not the
original PDF. Scanned/image-only PDFs are not supported.

Manifest entries appear as pending deliveries. Add each carrier delivery
number and delivery agent in the shipment panel; saving an assignment starts
the AI lookup and records verified events in D1.
