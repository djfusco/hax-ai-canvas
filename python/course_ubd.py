"""Student-safe, present-but-draft PRAW UbD manifests.

Contract: haxtheweb/praw@846905d8acb9774b38905d8dadf4f1591ee2424d,
skills/hax-ubd-backward-design/references/manifest-schema.md. Upstream defines
the shape in Markdown, not JSON Schema, and explicitly permits partial drafts.
Private evidence notes, misconceptions, consultation and build notes are never
serialized. Missing GRASPS/validity/WHERETO decisions are left missing, not made up.
"""
from __future__ import annotations

from datetime import datetime, timezone
import re


def _strings(values):
    return [v for v in values if isinstance(v, str) and v.strip()] if isinstance(values, list) else []


def manifests(design, build, model, items, outline, source=""):
    """Return {unit item id: manifest}, only for actual exported outline nodes.

    Weekly objectives/understandings have a known scope. Course-wide results
    must not be falsely attributed to an imported module with no unit mapping.
    """
    if not design or not items:
        return {}
    entries = {item["id"]: node for item, node in zip(items, outline["items"])}
    weeks = ((build or {}).get("blueprint") or {}).get("weeks") or []
    units = [(f"module--week-{w['number']}", w) for w in weeks]
    if not weeks:
        roots = [i for i in items if i["id"].startswith("module--")] or [items[0]]
        units = [(root["id"], None) for root in roots]
    known = _strings(design.get("understandings"))
    known = [u for u in known if re.match(r"^Students will understand that\s+\S", u)]
    result = {}
    for item_id, week in units:
        if item_id not in entries:
            continue
        node = entries[item_id]
        understanding = [u for u in _strings(week.get("understandings")) if u in known] if week else []
        goals = _strings(week.get("objectives")) if week else []
        children = [n for n in outline["items"] if n.get("parent") == node["id"]]
        manifest = {
            "unitId": node["slug"], "title": node["title"],
            "source": {"type": "import", "ref": source or node["location"]},
            "courseContext": {"programBigIdeas": _strings(design.get("big_ideas")), "strand": ""},
            "stage1": {
                "goals": goals, "bigIdeas": [],
                "understandings": understanding,
                "essentialQuestions": {
                    "overarching": _strings(design.get("overarching_questions")),
                    "topical": [],
                },
                "entryQuestions": [],
                "knowledge": [],
                "skills": [],
                # These are instructor planning, not student-facing learning results.
                "misunderstandings": [],
            },
            "stage2": {"performanceTasks": [], "academicPrompts": [], "quizTestItems": [],
                       "informalChecks": [], "longitudinalEvidence": []},
            # Outline order alone cannot establish WHERETO roles or alignment.
            "stage3": {"whereto": {}, "sequence": []},
            "siteJsonPatch": {"node": node["slug"], "children": [n["slug"] for n in children]},
            "metadata": {"oerSchema": {"learningOutcome": understanding}},
            "validation": {
                "lastCheckedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "designStandardsPass": False, "validitySelfTestPass": False,
                "alignmentTriangulated": False,
            },
        }
        validate_manifest(manifest, outline)
        result[item_id] = manifest
    return result


def validate_manifest(manifest, outline):
    """Check this partial export against PRAW's documented shape and joins.

    This is not a UbD quality certification. The official audit recomputes
    validation; these draft manifests deliberately make no quality-pass claims.
    """
    nodes = {node["slug"]: node for node in outline["items"]}
    if manifest.get("unitId") not in nodes:
        raise ValueError("UbD unitId must match an exported page slug.")
    unit = manifest["unitId"]
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", unit):
        raise ValueError("UbD unitId must be kebab-case.")
    if manifest["siteJsonPatch"]["node"] != unit:
        raise ValueError("UbD siteJsonPatch must reference its unit.")
    node = nodes[unit]
    children = [n["slug"] for n in outline["items"] if n.get("parent") == node["id"]]
    if manifest["siteJsonPatch"]["children"] != children:
        raise ValueError("UbD children must match the exported outline.")
    for field in ("goals", "bigIdeas", "understandings", "entryQuestions", "knowledge", "skills"):
        value = manifest["stage1"][field]
        if not isinstance(value, list) or any(not isinstance(v, str) for v in value):
            raise ValueError(f"UbD stage1.{field} must contain strings.")
    understandings = manifest["stage1"]["understandings"]
    if any(not re.match(r"^Students will understand that\s+\S", u) for u in understandings):
        raise ValueError("UbD understandings must use the full-sentence stem.")
    evidence = manifest["stage2"]
    ids = {e["id"] for key in ("performanceTasks", "academicPrompts", "quizTestItems", "informalChecks")
           for e in evidence[key]}
    for task in evidence["performanceTasks"]:
        if task["targetsUnderstanding"] not in understandings:
            raise ValueError("UbD performance task targets must match Stage 1.")
    exhibit = manifest["stage3"]["whereto"].get("exhibit")
    if exhibit and exhibit["taskRef"] not in {t["id"] for t in evidence["performanceTasks"]}:
        raise ValueError("UbD exhibit must reference a performance task.")
    paths = {n["location"] for n in outline["items"]}
    for step in manifest["stage3"]["sequence"]:
        if step["page"] not in paths or (step["evidenceRef"] is not None and step["evidenceRef"] not in ids):
            raise ValueError("UbD sequence must reference exported pages and real evidence.")
    if any(manifest["validation"][key] is not False for key in (
            "designStandardsPass", "validitySelfTestPass", "alignmentTriangulated")):
        raise ValueError("Partial exports must not claim verified UbD alignment.")
