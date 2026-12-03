import difflib
import hashlib


def compute_sha256(config_text: str) -> str:
    return hashlib.sha256(config_text.encode("utf-8")).hexdigest()


def generate_unified_diff(old_text: str, new_text: str, from_label: str, to_label: str) -> dict:
    old_lines = old_text.splitlines()
    new_lines = new_text.splitlines()
    diff_lines = list(
        difflib.unified_diff(
            old_lines,
            new_lines,
            fromfile=from_label,
            tofile=to_label,
            lineterm="",
        )
    )
    added = sum(1 for line in diff_lines if line.startswith("+") and not line.startswith("+++"))
    removed = sum(1 for line in diff_lines if line.startswith("-") and not line.startswith("---"))
    return {
        "has_changes": bool(diff_lines),
        "added_count": added,
        "removed_count": removed,
        "unified_diff": "\n".join(diff_lines),
    }
