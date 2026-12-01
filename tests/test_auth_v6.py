"""V6 security regression tests; runs without a database or external services."""
import unittest
from auth_v6 import normalize_email, hash_password, verify_password

class CredentialTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.password = "Example-test-password-42"
        cls.encoded = hash_password(cls.password)

    def test_correct_password(self):
        self.assertTrue(verify_password(self.password, self.encoded))

    def test_wrong_password(self):
        self.assertFalse(verify_password("incorrect-password", self.encoded))

    def test_random_salt(self):
        self.assertNotEqual(hash_password(self.password), self.encoded)

    def test_invalid_hashes(self):
        for value in (None, "", "invalid", "pbkdf2_sha256$99999999$00$00",
                      "pbkdf2_sha256$1$00$00"):
            self.assertFalse(verify_password(self.password, value))

    def test_password_length(self):
        for value in ("short", "x" * 129, None):
            with self.assertRaises(ValueError):
                hash_password(value)

    def test_email_normalization(self):
        self.assertEqual(normalize_email(" Test@Example.COM "), "test@example.com")

    def test_invalid_email(self):
        for value in ("test", "a@@example.com", "a b@example.com", None):
            with self.assertRaises(ValueError):
                normalize_email(value)

if __name__ == "__main__":
    unittest.main()
