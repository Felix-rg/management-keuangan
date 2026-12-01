"""V6 credential primitives. Independent of legacy owner login.
Registration remains disabled until tenant isolation and integration tests pass.
"""
import hashlib
import hmac
import secrets
import re

ITERATIONS = 600_000

def normalize_email(value):
    if not isinstance(value, str):
        raise ValueError("Email tidak valid")
    value = value.strip().lower()
    if len(value) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
        raise ValueError("Email tidak valid")
    return value

def hash_password(password):
    if not isinstance(password, str) or not 12 <= len(password) <= 128:
        raise ValueError("Kata sandi harus 12–128 karakter")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS)
    return f"pbkdf2_sha256${ITERATIONS}${salt.hex()}${digest.hex()}"

def verify_password(password, encoded):
    if not isinstance(password, str) or len(password) > 128 or not isinstance(encoded, str):
        return False
    try:
        algorithm, rounds, salt, digest = encoded.split("$")
        rounds = int(rounds)
        if algorithm != "pbkdf2_sha256" or not ITERATIONS <= rounds <= 2_000_000:
            return False
        salt, digest = bytes.fromhex(salt), bytes.fromhex(digest)
        if len(salt) != 16 or len(digest) != 32:
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, rounds)
        return hmac.compare_digest(actual, digest)
    except (ValueError, TypeError, OverflowError):
        return False
