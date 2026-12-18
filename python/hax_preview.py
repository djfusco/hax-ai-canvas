"""Preview the course as a HAX site (real HAX theme) in the browser.

A static HAX site is an index.html that loads HAX's web components (from
HAX's CDN), which read site.json and render the pages with a theme. This
module produces those files from the course site items. No HAX server is
needed.

Security: HAX's components are third-party JavaScript. The preview is
served at a signed, short-lived link that needs no sign-in cookie, with a
Content-Security-Policy ``sandbox`` (no allow-same-origin), so the scripts
run in an isolated origin and can never see or use the instructor's session.
"""

from __future__ import annotations

from html import escape
import json
import os
import re
import time

DEFAULT_CDN = "https://cdn.hax.cloud/cdn/"
# HAX themes offered for the course site, chosen after rendering real built courses in each:
# Learn Two (sidebar course outline) reads most like a course; the others are cleaner alternatives.
THEMES = {
    "learn-two-theme": ("Learn Two", "@haxtheweb/learn-two-theme/learn-two-theme.js"),
    # Clean Two currently leaves a 224px editor column at a 360px viewport.
    # Re-enable only after the opt-in live mobile-edit test passes upstream.
    "twenty-six-theme": ("Twenty Six", "@haxtheweb/twenty-six-theme/twenty-six-theme.js"),
    "clean-one": ("Clean One", "@haxtheweb/clean-one/clean-one.js"),
}
DEFAULT_THEME = "learn-two-theme"


def theme(element=None):
    element = element if element in THEMES else DEFAULT_THEME
    name, path = THEMES[element]
    return {"element": element, "path": path, "name": name, "variables": {}}


THEME = theme()
TOKEN_SECONDS = 2 * 3600


def cdn():
    value = os.environ.get("HAX_CDN_URL", DEFAULT_CDN).strip()
    return value if value.endswith("/") else value + "/"


def safe_site_name(value):
    """A portable machine/folder name, never the display title verbatim."""
    name = re.sub(r"[^a-z0-9]+", "-", str(value or "").lower()).strip("-")[:60].rstrip("-")
    return name if name and name != "x" else "course-site"


def export_metadata(settings=None):
    """Explicit public attribution only; absence of a license grants no rights."""
    settings = settings or {}
    if not isinstance(settings, dict):
        raise ValueError("Export settings must be an object.")
    clean = {}
    for key in ("author", "license", "source"):
        value = settings.get(key, "")
        if not isinstance(value, str):
            raise ValueError(f"Export {key} must be text.")
        clean[key] = value.strip()
    if "rights_confirmed" in settings and not isinstance(settings["rights_confirmed"], bool):
        raise ValueError("Export rights confirmation must be true or false.")
    clean["rights_confirmed"] = settings.get("rights_confirmed") is True
    return clean


def site_json(site_id, title, items, places, theme_element=None, *, export_settings=None,
              site_name=None, created=None, updated=None, page_files=None, stored=None):
    """HAX JSON Outline Schema manifest for the course site."""
    import course_site
    entries = []
    parent = None
    settings = export_metadata(export_settings)
    now = int(time.time())
    addresses = course_site.slugs(items)
    if page_files is None:
        available = {"files/" + name for name in (stored or {}).values()}
        page_files = {item["id"]: course_site._asset_references(
            page_html(item, addresses, stored), available) for item in items}
    for order, item in enumerate(items):
        slug = places[item["id"]].split("/")[1]  # the page's folder; its web address is the readable slug
        is_module = item["id"].startswith("module--")
        entries.append({
            "id": "item-" + slug, "title": item["title"], "location": f"pages/{slug}/index.html",
            "slug": addresses[item["id"]], "order": order,
            "indent": 0 if is_module or item.get("module") is None else 1,
            "parent": None if is_module or item.get("module") is None else parent,
            "description": "", "metadata": {"published": True, "revised": bool(item.get("revised")),
                         "audience": item.get("audience", "student"), "created": created or now,
                         "updated": updated or now,
                         "files": [{"url": path} for path in (page_files or {}).get(item["id"], [])]},
        })
        if is_module:
            parent = "item-" + slug
    return {
        "id": site_id, "title": title, "author": settings["author"], "description": f"Course site for {title}",
        "license": settings["license"],
        "metadata": {"site": {"name": safe_site_name(site_name or site_id),
                             "created": created or now, "updated": updated or now},
                     "theme": theme(theme_element), "source": settings["source"],
                     "rightsConfirmed": settings["rights_confirmed"],
                     "node": {"fields": {}}},
        "items": entries,
    }


def index_html(title, base_path, *, private_preview=True, fallback=""):
    base = cdn()
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base href="{escape(base_path, quote=True)}">
<title>{escape(title)}{': HAX preview' if private_preview else ''}</title>
<link rel="preconnect" href="{escape(base, quote=True)}" crossorigin>
<style>
  .cc-hax-banner {{ position: fixed; z-index: 10000; bottom: 12px; right: 12px; background: #142e50; color: #fff;
    font: 600 13px/1.4 system-ui, sans-serif; padding: 8px 12px; border-radius: 8px; box-shadow: 0 2px 8px #0004; }}
</style>
<script src="config.js"></script>
</head>
<body>
{'<div class="cc-hax-banner" role="note">Private HAX preview, not published</div>' if private_preview else ''}
<haxcms-site-builder id="site" file="site.json"></haxcms-site-builder>
{fallback}
<script src="{escape(base, quote=True)}build-haxcms.js"></script>
<script src="{escape(base, quote=True)}build.js"></script>
</body>
</html>
"""


def config_js():
    """Globals HAX's loaders read; served as a file so the page needs no inline script."""
    base = json.dumps(cdn())
    return ("globalThis.MicroFrontendRegistryConfig = globalThis.MicroFrontendRegistryConfig || {};\n"
            "globalThis.HAXCMSContext = 'published';\n"
            f"globalThis.__appCDN = {base};\nglobalThis.WCGlobalCDNPath = {base};\n"
            "globalThis.__appCustomEnv = true; // no site-specific custom bundle\n"
            "globalThis.__appCDNBlockFallback = true;\n")


def page_html(item, addresses=None, stored=None):
    """A HAX page is an HTML fragment (already sanitized by the course pipeline).

    It keeps the HAX elements listed in ``hax_elements``; HAX loads each one when the page is
    shown. Links between course pages become links to the other page's address in the HAX site
    (its slug from ``course_site.slugs``, relative to the site root, as HAX routes them).
    """
    from imscc_content import rewrite_import_item_links, sanitize_import_html
    import course_files
    html = sanitize_import_html(item["html"])
    if addresses:
        html = rewrite_import_item_links(html, addresses)
    # Images the instructor included are in the site's files/ folder; anything else that only
    # Canvas could show becomes a short note instead of a broken image or dead link.
    return course_files.resolve(html, stored or {}, "files/")


def policy(app_origin):
    """Isolated origin for third-party HAX scripts; content comes only from here and HAX's CDN."""
    base = cdn().rstrip("/")
    origin = base.split("/", 3)[:3]
    cdn_origin = "/".join(origin)
    return ("sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; "
            f"default-src 'none'; script-src {app_origin} {cdn_origin}; "
            f"style-src 'unsafe-inline' {cdn_origin} https://fonts.googleapis.com https://cdnjs.cloudflare.com; "
            f"font-src {cdn_origin} https://fonts.gstatic.com https://cdnjs.cloudflare.com data:; "
            f"img-src {app_origin} {cdn_origin} https: data:; media-src https:; "
            f"connect-src {app_origin} {cdn_origin}; frame-src https:; base-uri {app_origin}; "
            "form-action 'none'; object-src 'none'")
