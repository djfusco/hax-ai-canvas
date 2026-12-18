"""The whole course as a site: revised versions where approved, originals elsewhere.

Used for the in-app preview (stable page addresses, rendered on request) and
for the downloadable HAX-compatible package. Pages follow the course's module
order, starting with the syllabus. Quizzes show their instructions and
question count only, never questions or answers.
"""

from __future__ import annotations

from html import escape
import hashlib

from course_map import html_text

TYPE = {"page": "pages", "assignment": "assignments", "quiz": "quizzes", "discussion": "discussions",
        "external_link": "pages", "external_tool": "pages"}


def _approved(documents, kind, item_id=None):
    """The most recently approved document of a kind (for an item), if any."""
    matches = [d for d in documents or [] if d["status"] == "approved" and d["kind"] == kind
               and (item_id is None or d.get("item_id") == item_id)]
    return matches[-1] if matches else None


def _latest_revision(documents, item_id):
    """The most recently approved assignment or page revision of an item."""
    matches = [d for d in documents or [] if d["status"] == "approved" and d["kind"] in ("assignment", "page")
               and d.get("item_id") == item_id]
    return max(matches, key=lambda d: d.get("updated_at") or d.get("created_at") or "", default=None)


def _details(model, item):
    details = model["assignments"].get(item["id"])
    if not details:
        return ""
    parts = []
    if details.get("points") is not None:
        parts.append(f"{details['points']:g} points")
    if details.get("due_at"):
        parts.append("due " + escape(details["due_at"][:10]))
    return f"<p><em>{' · '.join(parts)}</em></p>" if parts else ""


def _original(model, item):
    if item["kind"] in ("external_link", "external_tool"):
        url = item.get("url") or ""
        link = f'<a href="{escape(url, quote=True)}">{escape(item["title"])}</a>' if url.startswith(("http://", "https://")) else escape(item["title"])
        kind = "External tool" if item["kind"] == "external_tool" else "External link"
        return f"<p>{kind}: {link}</p>"
    html = item.get("html") or ""
    if item["kind"] == "quiz":
        quiz = model["quizzes"].get(item["id"]) or {}
        count = len(quiz.get("questions", []))
        html += f"<p><em>Quiz with {count} question{'s' if count != 1 else ''}, taken in Canvas.</em></p>"
    if not html_text(html)[0]:
        html += "<p><em>No text content.</em></p>"
    return _details(model, item) + html


def build_items(model, documents):
    """Ordered site items: [{id, title, type, html, revised, module}]."""
    items, used = [], set()

    def add(ident, title, kind, html, revised=False, module=None):
        items.append({"id": ident, "title": title or "Untitled", "type": kind, "html": html,
                      "revised": revised, "module": module})

    syllabus = _approved(documents, "syllabus")
    if syllabus:
        add("syllabus", syllabus["title"], "syllabus", syllabus["html"], True)
    elif model["course"].get("syllabus_html", "").strip():
        add("syllabus", "Syllabus", "syllabus", model["course"]["syllabus_html"])
    by_id = {i["id"]: i for i in model["items"]}
    modules = sorted(model["modules"], key=lambda m: (m.get("position") is None, m.get("position") or 0))

    def add_item(item, module):
        if item["id"] in used:
            return
        used.add(item["id"])
        revised = _latest_revision(documents, item["id"])
        if revised:
            add(item["id"], revised["title"], TYPE[item["kind"]], _details(model, item) + revised["html"], True, module)
        else:
            add(item["id"], item["title"], TYPE[item["kind"]], _original(model, item), False, module)
        rubric = _approved(documents, "rubric", item["id"])
        if rubric:
            add(f"{item['id']}--rubric", rubric["title"], "pages", rubric["html"], True, module)

    for module in modules:
        members = [by_id[i] for i in module["items"] if i in by_id]
        if not members:
            continue
        listing = "".join(f"<li>{escape(m['title'])}</li>" for m in members)
        add(f"module--{module['id']}", module["title"] or "Module", "pages",
            f"<p>In this module:</p><ol>{listing}</ol>", False, module["title"])
        for member in members:
            add_item(member, module["title"])
    loose = [i for i in model["items"] if i["id"] not in used]
    if loose:
        add("module--other", "Other course content", "pages",
            "<ol>" + "".join(f"<li>{escape(i['title'])}</li>" for i in loose) + "</ol>", False, "Other")
        for item in loose:
            add_item(item, "Other")
    return items


def course_items(model, workspace, *, students_only=False):
    """The course as students and instructors will see it: the AI-built course when one has been
    built, otherwise the original course with approved revisions in place.

    ``students_only`` leaves out everything meant for the instructor. Use it for anything that
    leaves the instructor's own signed-in view (a published or downloaded site, a shared link).
    """
    import course_build
    documents = workspace.get("documents") or []
    built = course_build.site_items(workspace.get("build"), model, documents, workspace.get("consultation"),
                                    workspace.get("design"))
    items = built if built is not None else build_items(model, documents)
    return student_items(model, items) if students_only else items


def student_items(model, items):
    """Only what students may see: no instructor section, answer keys or unpublished items.

    A built course marks each page's audience. The original course has no such marking, so its
    items are checked the same way the build decides (title or Canvas state).
    """
    import course_build
    by_id = {i["id"]: i for i in model["items"]}
    hidden = course_build.instructor_only_ids(model)
    modules = {"module--" + m["id"]: m for m in model["modules"]}
    kept = []
    for item in items:
        if item.get("audience") == "instructor":
            continue
        source = item["id"][:-len("--rubric")] if item["id"].endswith("--rubric") else item["id"]
        if "audience" not in item and source in by_id and source in hidden:
            continue
        if "audience" not in item and item["id"] in modules:
            # The original course's module page lists its items: list only what students may see,
            # and leave the module out when nothing in it is for them.
            visible = [by_id[i]["title"] for i in modules[item["id"]]["items"] if i in by_id and i not in hidden]
            if not visible or course_build.INSTRUCTOR_TITLE.search(item["title"] or ""):
                continue
            item = dict(item, html="<p>In this module:</p><ol>" + "".join(f"<li>{escape(t)}</li>" for t in visible) + "</ol>")
        kept.append(item)
    return kept


def locations(items):
    """Stable page addresses (same across requests), keyed by item id."""
    result, seen = {}, set()
    for item in items:
        slug = hashlib.sha256(item["id"].encode()).hexdigest()[:12]
        while slug in seen:
            slug = hashlib.sha256(slug.encode()).hexdigest()[:12]
        seen.add(slug)
        result[item["id"]] = f"pages/{slug}/preview.html"
    return result


def slugs(items):
    """Readable, unique page addresses for the HAX site, keyed by item id ("week-1-cells").

    HAX keeps the slug it is given as the page's web address, so it should say what the page is.
    ``x`` is avoided: HAX reserves the ``x/`` routes.
    """
    import re
    result, seen = {}, set()
    for item in items:
        base = re.sub(r"[^a-z0-9]+", "-", (item.get("title") or "").lower()).strip("-")[:60].strip("-")
        if not base or base in ("x", "preview", "files", "pages"):
            base = "page"
        slug, number = base, 1
        while slug in seen:
            number += 1
            slug = f"{base}-{number}"
        seen.add(slug)
        result[item["id"]] = slug
    return result


def render(title, items, path, stored=None, *, exported=False):
    """HTML for one preview path ('index.html' or a page location), or None.

    This preview runs no JavaScript, so HAX elements are shown in their plain form. ``stored``
    (export path -> file name) names the images kept with the course; they are served beside
    the preview at ``files/<name>``.
    """
    import course_files
    import hax_elements
    from mentor_preview import render_preview
    stored = stored or {}
    from imscc_content import sanitize_import_html
    # Sanitize first: that is where an embedded video becomes a HAX element, which then gets its plain form.
    file_base = "../files/" if exported else "files/"
    items = [dict(item, html=course_files.resolve(hax_elements.to_plain(sanitize_import_html(item["html"])),
                                                  stored, file_base)) for item in items]
    places = locations(items)
    assets = {file_base + name for name in stored.values()}
    workspace = {"title": title, "draft": {"items": items}}
    if path in ("", "index.html"):
        html = render_preview(workspace, places, assets)
        return _exported_preview(html) if exported else html
    for position, item in enumerate(items):
        if places[item["id"]] == path:
            html = render_preview(workspace, places, assets, position=position)
            return _exported_preview(html) if exported else html
    return None


def _exported_preview(html):
    """Label downloadable static content honestly; private routes retain their banner/CSP."""
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(html, "html.parser")
    soup.title.string = soup.title.get_text().removesuffix(" — Private course preview") + " — Course site"
    banner = soup.select_one(".preview-banner")
    banner.string = "Course site — offline reading view"
    for notice in soup.select(".preview-note"):
        notice.string = "Some linked resources were not retained or require an internet connection."
    footer = soup.select_one(".preview-footer")
    footer.string = ("Course content export. Only retained resources are available offline. "
                     "This is not the HAX editor or a restored Canvas LMS.")
    return str(soup)


def _asset_references(html, available):
    """Only real ZIP assets a page uses; HAX stages metadata.files, not arbitrary ZIP entries."""
    from bs4 import BeautifulSoup
    from urllib.parse import unquote, urlsplit
    references = set()
    for node in BeautifulSoup(html, "html.parser").find_all(True):
        for attr in ("src", "href", "poster", "source"):
            value = node.get(attr)
            if not isinstance(value, str):
                continue
            path = urlsplit(value)
            if not path.scheme and not path.netloc:
                name = unquote(path.path)
                if name in available:
                    references.add(name)
    return sorted(references)


def package(workspace_id, title, items, destination, theme_element=None, files=(), stored=None, *,
            export_settings=None, design=None, build=None, model=None):
    """The downloadable course site: a static HAX site plus an offline plain preview.

    Top level: HAX's site shell (index.html, config.js), a HAX-format site.json
    and one page fragment per item; served from any static host it renders
    with a HAX theme. preview/: plain pages that open offline with a double-click.
    """
    import json
    import zipfile
    from pathlib import Path
    import hax_preview
    import course_ubd
    import course_files
    import course_build
    import re
    settings = hax_preview.export_metadata(export_settings)
    # Public packages never carry explicit instructor pages, even if a caller forgot to filter.
    items = student_items(model, items) if model is not None else [
        i for i in items if i.get("audience") != "instructor"
        and not course_build.INSTRUCTOR_TITLE.search(i.get("title") or "")]
    items = [i for i in items if not re.match(r"^\s*instructor[- ](?:notes|guide)\b", i.get("title") or "", re.I)]
    attribution = any(settings[k] for k in ("author", "license", "source"))
    if attribution and items:
        notice = "<h2>Course attribution</h2>" + "".join(
            f"<p><strong>{label}:</strong> {escape(settings[key])}</p>"
            for key, label in (("author", "Author"), ("license", "License"), ("source", "Source"))
            if settings[key])
        items = [dict(items[0], html=items[0]["html"] + notice), *items[1:]]
    destination = Path(destination)
    destination = destination.with_name(hax_preview.safe_site_name(destination.name))
    destination.mkdir(parents=True, exist_ok=False)
    places = locations(items)
    images, stored = list(files), stored or {}
    if any(not course_files.NAME.fullmatch(name) for name, _, _ in images):
        raise ValueError("Course image names must be safe stored file names.")
    if len({name for name, _, _ in images}) != len(images):
        raise ValueError("Course images must have unique stored file names.")
    available = {"files/" + name for name, _, _ in images}
    stored = {path: name for path, name in stored.items() if "files/" + name in available}
    addresses = slugs(items)
    bodies = {item["id"]: hax_preview.page_html(item, addresses, stored) for item in items}
    page_files = {ident: _asset_references(html, available) for ident, html in bodies.items()}
    used_assets = {path for paths in page_files.values() for path in paths}
    images = [(name, mime, data) for name, mime, data in images if "files/" + name in used_assets]
    outline = hax_preview.site_json(workspace_id, title, items, places, theme_element,
                                   export_settings=export_settings, site_name=destination.name,
                                   page_files=page_files)
    units = course_ubd.manifests(design, build, model, items, outline, settings["source"])
    assets = {}
    if attribution and items:
        # Workbench's siteZip importer currently drops site-scope author/license.
        # Keep the explicit values as a declared asset AND visible content, not invented lineage.
        path = "files/attribution.json"
        assets[path] = json.dumps({"title": title, **settings}, ensure_ascii=False, indent=2)
        outline["items"][0]["metadata"]["files"].append({"url": path})
    for item, node in zip(items, outline["items"]):
        if item["id"] in units:
            path = f"files/ubd/{node['slug']}.manifest.json"
            assets[path] = json.dumps(units[item["id"]], ensure_ascii=False, indent=2)
            node["metadata"]["files"].append({"url": path})
    fallback = ('<nav aria-label="Plain course content"><p>'
                '<a href="preview/index.html">Read the course without HAX (also works offline)</a>. '
                'The interactive theme needs an internet connection.</p></nav>')
    files = {
        "index.html": hax_preview.index_html(title, "./", private_preview=False, fallback=fallback),
        "config.js": hax_preview.config_js(),
        "site.json": json.dumps(outline, indent=2),
        "preview/index.html": render(title, items, "index.html", stored, exported=True),
        ".nojekyll": "",
        "README.txt": (
            f"{title}: course site from Course Consultant\n\n"
            "Quick look (works offline): open preview/index.html in your browser.\n\n"
            "HAX theme: put this folder on any static web host (GitHub Pages, Netlify, your web server), or run\n"
            "  python3 -m http.server 8000\n"
            "in this folder and open http://localhost:8000/ . The site loads HAX's components from cdn.hax.cloud.\n\n"
            "To keep editing in HAX: create a HAX site and import site.json and the pages/ folder.\n"),
    }
    if units:
        files["README.txt"] += ("\nUbD manifests in files/ubd/ are partial, student-safe drafts, not certified aligned designs.\n"
                                "Missing assessment/GRASPS, validity and WHERETO decisions need instructor review;\n"
                                "no private planning notes or quiz answers are included in those manifests.\n")
    files.update(assets)
    for item in items:
        slug = places[item["id"]].split("/")[1]
        files[f"pages/{slug}/index.html"] = bodies[item["id"]]
        files[f"preview/{places[item['id']]}"] = render(title, items, places[item["id"]], stored, exported=True)
        # Static hosts cannot generally rewrite an extensionless HAX SPA route. A direct
        # visit/reload of its slug still offers the exact page in the script-free view.
        target = "../preview/" + places[item["id"]]
        files[f"{addresses[item['id']]}/index.html"] = (
            '<!doctype html><html lang="en"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            f'<title>{escape(item["title"])}</title><h1>{escape(item["title"])}</h1>'
            f'<p><a href="{escape(target, quote=True)}">Read this course page</a></p>'
            '<p><a href="../index.html">Open the interactive course</a> (requires internet).</p></html>')
    package_path = destination.with_suffix(".zip")
    with zipfile.ZipFile(package_path, "x", zipfile.ZIP_DEFLATED) as archive:
        for name, body in files.items():
            archive.writestr(name, body)
        for name, _, data in images:  # HAX's files/ folder: the images the pages show
            archive.writestr("files/" + name, data, zipfile.ZIP_STORED)
    return {"path": str(package_path), "items": len(items), "kind": "course-site", "ubd_drafts": len(units)}
