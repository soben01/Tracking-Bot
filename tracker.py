"""
Tracking reader: opens each delivery agent's tracking page, reads it with Claude,
and writes results.json (import that file into the Tracking Bridge page).

Setup (once):
  pip install anthropic playwright
  playwright install chromium
  set ANTHROPIC_API_KEY=your_key        (Windows)   |   export ANTHROPIC_API_KEY=your_key  (Mac/Linux)

Use:
  1. In the Tracking Bridge page click "Export bookings (CSV)" -> bookings.csv
  2. python tracker.py bookings.csv
  3. In the page click "Import results (JSON)" and choose results.json
"""
import csv, json, sys, datetime
from urllib.parse import quote
from anthropic import Anthropic
from playwright.sync_api import sync_playwright

MODEL = "claude-sonnet-5-5"
URLS = {
 "dpduk":"https://www.dpd.co.uk/apps/tracking/?reference={t}",
 "fedex":"https://www.fedex.com/fedextrack/?trknbr={t}",
 "dhl":"https://www.dhl.com/global-en/home/tracking.html?tracking-id={t}",
 "dpde":"https://tracking.dpd.de/parcelstatus?query={t}&locale=en_DE",
 "ups":"https://www.ups.com/track?tracknum={t}",
 "cp":"https://www.couriersplease.com.au/tools-track?no={t}",
 "jp":"https://trackings.post.japanpost.jp/services/srv/search/direct?reqCodeNo1={t}&locale=en",
 "sagawa":"https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo={t}",
 "epost":"https://service.epost.go.kr/trace.RetrieveEmsRigiTraceList.comm?POST_CODE={t}",
 "aupost":"https://auspost.com.au/mypost/track/#/details/{t}",
 "aramex":"https://www.aramex.com/track/results?ShipmentNumber={t}",
 "thai":"https://track.thailandpost.co.th/?trackNumber={t}",
 "yamato":"https://member.kms.kuronekoyamato.co.jp/parcel/detail?pno={t}",
 "bluedart":"https://www.bluedart.com/trackdartresult?trackFor=0&trackNo={t}",
}
client = Anthropic()
norm = lambda s: " ".join(str(s).split()).lower()

def read_page(page, url):
    page.goto(url, wait_until="networkidle", timeout=60000)
    page.wait_for_timeout(4000)
    return page.inner_text("body")[:15000]

def extract(carrier, tracking, text):
    msg = client.messages.create(model=MODEL, max_tokens=2000, messages=[{"role":"user","content":
      f"Text copied from {carrier}'s tracking page for number {tracking}. Extract the tracking events. "
      "Copy status wording, place and date/time EXACTLY as written; never translate, reword or invent. "
      "Newest first. JSON only, no backticks: "
      '{"found":bool,"events":[{"status":"","location":"","time":""}]}\n\nTEXT:\n' + text}])
    raw = msg.content[0].text.replace("```json","").replace("```","").strip()
    return json.loads(raw)

def run(path):
    out = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        for r in csv.DictReader(open(path, encoding="utf-8-sig")):
            res = {"booking":r["booking"],"tracking":r["tracking"],"carrier":r["carrier"],
                   "checked_at":datetime.datetime.now().strftime("%Y-%m-%d %H:%M")}
            custom_link = r.get("link", "")
            url = (custom_link.replace("{t}", quote(r["tracking"], safe=""))
                   if custom_link else URLS.get(r["carrier"],"").format(t=r["tracking"]))
            if not url:
                res["error"] = "No tracking link for this agent"; out.append(res); continue
            res["url"] = url
            try:
                text = read_page(page, url)
                if r["tracking"][-6:].lower() not in text.lower():
                    res["error"] = "Page did not show this tracking number (blocked, not loaded, or wrong link)"
                else:
                    data = extract(r["carrier"], r["tracking"], text)
                    t = norm(text)
                    # keep only events whose wording really appears on the page
                    ev = [e for e in data.get("events", []) if e.get("status") and norm(e["status"]) in t]
                    if ev: res["events"] = ev
                    else: res["error"] = "No events found on the page"
            except Exception as e:
                res["error"] = f"{type(e).__name__}: {str(e)[:150]}"
            print(res["booking"], res["tracking"], res.get("error") or res["events"][0]["status"])
            out.append(res)
        browser.close()
    json.dump(out, open("results.json","w",encoding="utf-8"), ensure_ascii=False, indent=1)
    print("Wrote results.json")

if __name__ == "__main__":
    run(sys.argv[1] if len(sys.argv) > 1 else "bookings.csv")
