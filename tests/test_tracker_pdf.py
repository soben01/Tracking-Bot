import unittest

from tracker import parse_gatepass_pdf, parse_gatepass_text


OFFICE_COPY = """OFFICE COPY
GATE PASS #: TESTGP1
Issued Date: 2026-12-11 10:42:21
Status: CREATED
Origin Hub: Main Hub Vehicle No: Van
Destination: Vendor Driver Phone: 9812345678
Driver Name: Test Driver
License No: N/A Issued By: Test Officer
Total Bags: 0
Total Parcels: 1
Total Weight: 2.00 KG
MANIFESTED CONTENTS
# Type Ref / Run / AWB # Receiver Info Parcels Weight (KG)
1 Courier REF123 Alice Example 1 2.00
42 Example Road | Tel:
1234567890
"""


class GatepassPdfTests(unittest.TestCase):
    def test_extracts_office_copy_manifest(self):
        gatepass = parse_gatepass_text(OFFICE_COPY)

        self.assertEqual(gatepass["copy"], "office")
        self.assertEqual(gatepass["gatepass_number"], "TESTGP1")
        self.assertEqual(gatepass["destination"], "Vendor")
        self.assertEqual(gatepass["total_parcels"], 1)
        self.assertEqual(gatepass["manifest"][0]["reference"], "REF123")
        self.assertEqual(gatepass["manifest"][0]["receiver"], "Alice Example")
        self.assertEqual(gatepass["manifest"][0]["address"], "42 Example Road")
        self.assertEqual(gatepass["manifest"][0]["recipient_phone"], "1234567890")

    def test_rejects_forwarder_copy_content(self):
        with self.assertRaisesRegex(ValueError, "Office Copy"):
            parse_gatepass_text(OFFICE_COPY + "\nFORWARDER COPY")

    def test_rejects_mismatched_manifest_total(self):
        invalid = OFFICE_COPY.replace("Total Parcels: 1", "Total Parcels: 2")

        with self.assertRaisesRegex(ValueError, "does not match"):
            parse_gatepass_text(invalid)

    def test_rejects_non_pdf_upload(self):
        with self.assertRaisesRegex(ValueError, "valid PDF"):
            parse_gatepass_pdf(b"not a PDF")


if __name__ == "__main__":
    unittest.main()
