import json
import os
import unittest
from unittest.mock import patch

import tracker


class StubResponse:
    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self):
        return json.dumps({"response": json.dumps({"found": True, "events": []})}).encode()


class TrackingEventTests(unittest.TestCase):
    def test_background_read_saves_carrier_events_to_the_worker(self):
        record = {
            "id": "delivery/1",
            "booking": "BOOKING1",
            "tracking": "TRACK123",
            "carrier": "dhl",
            "link": "",
        }
        event = {"status": "In transit", "location": "Hub", "time": "2026-12-11 12:00"}
        track_result = {
            "events": [event],
            "checked_at": "2026-12-12T10:00:00Z",
        }

        class FakeBrowser:
            def new_page(self):
                return object()

            def close(self):
                pass

        class FakeChromium:
            def launch(self, **_kwargs):
                return FakeBrowser()

        class FakePlaywright:
            chromium = FakeChromium()

        class FakePlaywrightContext:
            def __enter__(self):
                return FakePlaywright()

            def __exit__(self, *_args):
                return False

        with patch("tracker.background_api_request", side_effect=[[record], {}]) as api_request, \
                patch("tracker.sync_playwright", return_value=FakePlaywrightContext()), \
                patch("tracker.track_one", return_value=track_result):
            tracker.run_background_tracking("https://tracking.example", "x" * 32)

        self.assertEqual(api_request.call_args_list[1].args[2], (
            "/api/automation/bookings/delivery%2F1/carrier-update"
        ))
        self.assertEqual(api_request.call_args_list[1].args[3], {
            "events": [event],
            "checked_at": "2026-12-12T10:00:00Z",
        })

    def test_auto_tracking_requires_https_service_configuration_and_minimum_interval(self):
        configuration = {
            "TRACKER_API_URL": "https://tracking.example",
            "TRACKER_SERVICE_TOKEN": "x" * 32,
            "TRACKER_AUTO_READ_MINUTES": "15",
        }
        with patch.dict(os.environ, configuration, clear=False):
            self.assertEqual(
                tracker.auto_track_configuration(),
                ("https://tracking.example", "x" * 32, 15),
            )

        with patch.dict(os.environ, {**configuration, "TRACKER_API_URL": "http://tracking.example"}, clear=False):
            with self.assertRaisesRegex(ValueError, "HTTPS origin"):
                tracker.auto_track_configuration()

        with patch.dict(os.environ, {**configuration, "TRACKER_AUTO_READ_MINUTES": "5"}, clear=False):
            with self.assertRaisesRegex(ValueError, "from 15 to 1440"):
                tracker.auto_track_configuration()

    def test_extract_sends_timeline_text_beyond_previous_limit(self):
        marker = "OLDER_SCAN_EVENT"
        text = "Page header " + ("x" * 16000) + marker
        with patch("tracker.urlopen", return_value=StubResponse()) as urlopen:
            tracker.extract("DHL", "TRACK123456", text)

        payload = json.loads(urlopen.call_args.args[0].data.decode())
        self.assertIn(marker, payload["prompt"])
        self.assertIn("every distinct scan or tracking event", payload["prompt"])

    def test_keeps_all_matching_events_returned_by_the_extractor(self):
        events = [
            {"status": "Delivered", "location": "Destination", "time": "2026-12-12 15:00"},
            {"status": "In transit", "location": "Hub", "time": "2026-12-11 12:00"},
            {"status": "Picked up", "location": "Origin", "time": "2026-12-10 09:00"},
        ]
        text = "\n".join(
            f'{event["status"]} {event["location"]} {event["time"]}' for event in events
        )
        with patch("tracker.extract", return_value={"found": True, "events": events}):
            result = tracker.events_from_text("DHL", "TRACK123456", text)

        self.assertEqual(len(result), 3)
        self.assertEqual([event["status"] for event in result], [
            "Delivered",
            "In transit",
            "Picked up",
        ])

    def test_tracking_page_keeps_events_beyond_the_old_page_text_cutoff(self):
        tracking = "TRACK123456"
        marker = "OLDER_SCAN_EVENT"

        class FakePage:
            captured_text = ""

            def goto(self, *_args, **_kwargs):
                pass

            def wait_for_timeout(self, _milliseconds):
                pass

            def inner_text(self, _selector):
                return tracking + ("x" * 16000) + marker

        page = FakePage()
        with patch("tracker.events_from_text", side_effect=lambda _carrier, _tracking, text: (
            setattr(page, "captured_text", text) or [{"status": "Delivered"}]
        )):
            result = tracker.track_one(page, {
                "booking": "BOOKING1",
                "tracking": tracking,
                "carrier": "dhl",
            })

        self.assertIn(marker, page.captured_text)
        self.assertEqual(result["events"][0]["status"], "Delivered")


if __name__ == "__main__":
    unittest.main()
