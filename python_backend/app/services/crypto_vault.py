import base64
import hashlib
from cryptography.fernet import Fernet, InvalidToken
from app.config import settings


def _get_fernet() -> Fernet:
    raw = settings.credential_encryption_key
    if not raw:
        raise RuntimeError("CREDENTIAL_ENCRYPTION_KEY must be set in environment")
    try:
        return Fernet(raw.encode("utf-8"))
    except Exception:
        digest = hashlib.sha256(raw.encode("utf-8")).digest()
        return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_secret(plaintext: str) -> str:
    if not plaintext:
        return ""
    return _get_fernet().encrypt(plaintext.encode("utf-8")).decode("utf-8")


def decrypt_secret(ciphertext: str) -> str:
    if not ciphertext:
        return ""
    try:
        return _get_fernet().decrypt(ciphertext.encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise ValueError("Failed to decrypt stored device credential") from exc
