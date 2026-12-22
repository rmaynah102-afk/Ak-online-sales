import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from verify_apk_signer_sha1 import extract_sha1


class ExtractApkSignerSha1Tests(unittest.TestCase):
    def test_parses_apksigner_v2_signer_output(self):
        output = """Verifies
Verified using v2 scheme (APK Signature Scheme v2): true
V2 Signer: certificate DN: CN=AK Sale Software
V2 Signer: certificate SHA-256 digest: 0123456789abcdef
V2 Signer: certificate SHA-1 digest: 38:16:82:d4:6f:6d:6f:5a:9e:0d:3e:ad:91:59:f3:63:c0:3c:2b:3b
V2 Signer: certificate MD5 digest: 0123456789abcdef
"""
        self.assertEqual(
            extract_sha1(output),
            "381682D46F6D6F5A9E0D3EAD9159F363C03C2B3B",
        )

    def test_parses_apksigner_numbered_signer_line(self):
        output = """Signer #1 certificate SHA-256 digest: 0123456789abcdef
Signer #1 certificate SHA-1 digest: aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd
"""
        self.assertEqual(
            extract_sha1(output),
            "AABBCCDDEEFF00112233445566778899AABBCCDD",
        )

    def test_parses_legacy_line_without_signer_prefix(self):
        output = "certificate SHA-1 digest: 00112233445566778899aabbccddeeff00112233\\n"
        self.assertEqual(extract_sha1(output), "00112233445566778899AABBCCDDEEFF00112233")

    def test_does_not_confuse_sha256_for_sha1(self):
        output = "V2 Signer: certificate SHA-256 digest: " + "A" * 64
        with self.assertRaises(ValueError):
            extract_sha1(output)

    def test_rejects_malformed_fingerprint(self):
        output = "V2 Signer: certificate SHA-1 digest: 00:11:22"
        with self.assertRaises(ValueError):
            extract_sha1(output)

    def test_rejects_different_multiple_signers(self):
        output = (
            "V2 Signer: certificate SHA-1 digest: " + "A" * 40 + "\\n"
            + "V3 Signer: certificate SHA-1 digest: " + "B" * 40
        )
        with self.assertRaises(ValueError):
            extract_sha1(output)


if __name__ == "__main__":
    unittest.main()
