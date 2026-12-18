"""Explicit, portable attribution choices; imported content is never silently relicensed."""

from urllib.parse import urlsplit

LICENSES = ("", "CC-BY-4.0", "CC-BY-SA-4.0", "CC0-1.0", "all-rights-reserved")
FIELDS = frozenset(("author", "license", "source", "rights_confirmed"))


def defaults():
    return {"author": "", "license": "", "source": "", "rights_confirmed": False}


def validate(data):
    """Accept only a person's explicit export choices, not extra workspace fields."""
    if not isinstance(data, dict) or not set(data) <= FIELDS:
        raise ValueError("Expected author, license, source and rights confirmation only.")
    result = defaults()
    for field, limit in (("author", 200), ("license", 40), ("source", 2048)):
        value = data.get(field, "")
        if not isinstance(value, str) or len(value) > limit or any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError(f"Use plain text within the length limit for {field}.")
        result[field] = value.strip()
    if result["license"] not in LICENSES:
        raise ValueError("Choose one of the offered content licenses.")
    if type(data.get("rights_confirmed", False)) is not bool:
        raise ValueError("Confirm copying permission with the checkbox.")
    result["rights_confirmed"] = data.get("rights_confirmed", False)
    if result["license"] and (not result["author"] or not result["rights_confirmed"]):
        raise ValueError("Name the author and confirm you may apply this license before assigning it.")
    if result["source"]:
        try:
            source = urlsplit(result["source"])
            valid = (source.scheme in ("http", "https") and source.hostname and
                     source.username is None and source.password is None and
                     "\\" not in result["source"] and not any(c.isspace() for c in result["source"]))
            source.port
        except ValueError:
            valid = False
        if not valid:
            raise ValueError("Use an HTTP or HTTPS source address without embedded credentials.")
    return result


def view(workspace):
    """Safe defaults for old workspaces; no attribution is inferred from account data."""
    return validate(workspace.get("site_export") or {})
