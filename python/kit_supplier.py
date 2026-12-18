"""Public, version-one hosted Kit supplier metadata (no user/course data).

Contract: haxtheweb/kit-schema c736a95c4f4b6376d6e2efeefad4da26fadd4d25.
The request origin must come from the deployment's trusted host configuration.
"""
from urllib.parse import urlsplit


THEMES = (
    ("learn-two-theme", "Learn Two"),
    ("twenty-six-theme", "Twenty Six"),
    ("clean-one", "Clean One"),
)


def definition(origin: str) -> dict:
    """Return a fresh supplier definition for a validated HTTP(S) origin."""
    parsed = urlsplit(origin)
    if (
        parsed.scheme not in ("https", "http")
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("A supplier needs an HTTP(S) origin, not a URL path.")
    # Accessing port deliberately rejects malformed/out-of-range ports.
    parsed.port
    base = f"{parsed.scheme}://{parsed.netloc}".rstrip("/")
    machine_name = parsed.hostname.lower()
    # The spec's domain-shaped identifier excludes IPv6 punctuation. Development
    # on an IPv6 loopback uses a stable identifier, not a fabricated domain.
    if ":" in machine_name:
        machine_name = "course-consultant"
    return {
        "kitSupplier": 1,
        "identity": {
            "name": "Course Consultant",
            "machineName": machine_name,
            "description": (
                "A hosted, server-processed course-to-HAX Kit with theme choices. "
                "AI features use your chosen model/provider; paid model usage is "
                "billed by that provider. Course content is not processed only in your browser."
            ),
            "icon": base + "/static/course-kit.svg",
            "owner": "Course Consultant project",
            "url": base + "/mentor",
            "source": "https://github.com/djfusco/hax-ai-canvas",
        },
        "capabilities": {
            "buildsInBrowser": {"available": False},
            "customCode": {"available": False},
            "plugins": {"available": False},
            "choices": {"available": True},
        },
        "cost": "free",
        "kits": [
            {
                "id": "course-" + element,
                "name": "Course — " + label,
                "description": (
                    "Create a student-facing HAX course site using the built-in "
                    + label + " theme. Instructor review and theme choices come before export."
                ),
                "icon": base + "/static/course-kit.svg",
                "kind": "hosted",
                "url": base + "/mentor?theme=" + element,
                "includes": {
                    "theme": element,
                    "customCode": False,
                    "plugins": [],
                    "choices": True,
                },
            }
            for element, label in THEMES
        ],
    }
