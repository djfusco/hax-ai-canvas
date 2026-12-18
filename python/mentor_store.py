"""Durable browser-owner-scoped mentor state; no provider credentials belong here.

All state transitions use SQLite write transactions, including revision checks.
Connections are per operation, so an instance can be shared by worker threads.
Payloads must be JSON objects and may not contain credential-named fields.
Free text is instructor content: callers must never put credentials into it.
"""

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import sqlite3
from uuid import uuid4


class WorkspaceNotFound(LookupError):
    """The workspace does not exist or does not belong to this browser owner."""


class WorkspaceConflict(RuntimeError):
    """A revision, approval or workflow precondition was not satisfied."""


SOURCE_TYPES = frozenset(("blank", "api", "imscc", "prepared", "export", "extension", "documents", "canvas"))
INTAKE_CHUNK_TABLE = (
    "CREATE TABLE IF NOT EXISTS mentor_intake_chunks ("
    "upload_id TEXT NOT NULL, owner TEXT NOT NULL, workspace_id TEXT NOT NULL, idx INTEGER NOT NULL, "
    "total INTEGER NOT NULL, data BYTEA NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(upload_id, idx))"
)
MAX_INTAKE_CHUNK = 4 * 1024 * 1024 - 64 * 1024  # stays under hosting request limits with form overhead
MAX_INTAKE_CHUNKS = 16
COURSE_MODEL_TABLE = (
    "CREATE TABLE IF NOT EXISTS mentor_course_models ("
    "workspace_id TEXT PRIMARY KEY, owner TEXT NOT NULL, model TEXT NOT NULL, "
    "updated_at TEXT NOT NULL)"
)
# Images the instructor chose to include (course_files); small, and deleted with the course.
COURSE_FILE_TABLE = (
    "CREATE TABLE IF NOT EXISTS mentor_course_files ("
    "workspace_id TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, "
    "data BYTEA NOT NULL, PRIMARY KEY(workspace_id, name))"
)
_SECRET_FIELDS = frozenset((
    "apikey", "token", "accesstoken", "refreshtoken", "canvastoken",
    "password", "secret", "clientsecret", "authorization", "cookie",
    "cookies", "credentials", "privatekey", "providerkey",
    "openaiapikey", "anthropicapikey", "encryptionkey",
))


def _now():
    return datetime.now(timezone.utc).isoformat()


def _text(value, label, *, empty=False):
    if not isinstance(value, str) or (not empty and not value.strip()):
        raise ValueError("Invalid " + label + ".")
    return value


def _revision(value):
    if type(value) is not int or value < 0:
        raise ValueError("Invalid revision.")
    return value


def _object(value):
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object.")

    def check(item):
        if isinstance(item, dict):
            for key, child in item.items():
                if not isinstance(key, str):
                    raise ValueError("JSON object keys must be strings.")
                normalized = re.sub(r"[^a-z0-9]", "", key.lower())
                if normalized in _SECRET_FIELDS or normalized.endswith(
                    ("apikey", "accesstoken", "refreshtoken", "password", "secret")
                ):
                    raise ValueError("Credential fields are not workspace data.")
                check(child)
        elif isinstance(item, list):
            for child in item:
                check(child)
        elif item is not None and type(item) not in (str, int, float, bool):
            raise ValueError("Expected JSON data.")

    try:
        check(value)
        return json.loads(json.dumps(value, allow_nan=False))
    except (TypeError, OverflowError, RecursionError, ValueError):
        raise ValueError("Invalid JSON workspace data or credential field.") from None


def _reset_for_new_course(state, model):
    """Clear work tied to the old course's items; keep the conversation and the plan."""
    known = {i["id"] for i in model["items"]} | {o["id"] for o in model["outcomes"]}
    known |= {m["id"] for m in model["materials"]} | set(model["rubrics"])
    known |= {"syllabus", "instructor", "course-map"}
    items = {i["id"] for i in model["items"]}
    state["build"] = None
    state["documents"] = []
    state["consult_busy"] = None
    state.pop("hax_lite_pending", None)
    state.pop("site_export", None)  # Permission for the previous course never applies to replacement content.
    design = state.get("design")
    if isinstance(design, dict):  # the understandings stay; evidence named the old course's graded work
        design["evidence"] = [e for e in design.get("evidence", []) if e.get("item_id") in model["assignments"]]
    consultation = state.get("consultation")
    if isinstance(consultation, dict):
        for topic in (consultation.get("topics") or {}).values():
            for fact in topic.get("facts", []):
                fact["evidence"] = [e for e in fact.get("evidence", []) if e in known]
        for proposal in consultation.get("proposals", []):
            proposal["evidence"] = [e for e in proposal.get("evidence", []) if e in known]
            proposal["affected_items"] = [i for i in proposal.get("affected_items", []) if i in items]


class MentorStore:
    def __init__(self, db_path):
        self.db_path = str(Path(db_path))
        if str(db_path) == ":memory:":
            raise ValueError("A durable database path is required.")
        with self._connection() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute(
                "CREATE TABLE IF NOT EXISTS mentor_workspaces ("
                "id TEXT PRIMARY KEY, owner TEXT NOT NULL, state TEXT NOT NULL)"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS mentor_workspaces_owner "
                "ON mentor_workspaces(owner)"
            )
            conn.execute(COURSE_MODEL_TABLE)
            conn.execute(INTAKE_CHUNK_TABLE)
            conn.execute(COURSE_FILE_TABLE)

    @contextmanager
    def _connection(self):
        conn = sqlite3.connect(self.db_path, timeout=30, isolation_level=None)
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def _transaction(self):
        with self._connection() as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                yield conn
                conn.commit()
            except BaseException:
                conn.rollback()
                raise

    @staticmethod
    def _decode(encoded):
        state = json.loads(encoded)
        return state

    @staticmethod
    def _load(conn, owner, workspace_id):
        _text(owner, "owner")
        _text(workspace_id, "workspace ID")
        row = conn.execute(
            "SELECT state FROM mentor_workspaces WHERE owner = ? AND id = ?",
            (owner, workspace_id),
        ).fetchone()
        if row is None:
            raise WorkspaceNotFound("Workspace not found.")
        return MentorStore._decode(row[0])

    @staticmethod
    def _write(conn, owner, state):
        state["updated_at"] = _now()
        encoded = json.dumps(state, allow_nan=False)
        conn.execute(
            "UPDATE mentor_workspaces SET state = ? WHERE owner = ? AND id = ?",
            (encoded, owner, state["id"]),
        )

    def _change(self, owner, workspace_id, transition):
        with self._transaction() as conn:
            state = self._load(conn, owner, workspace_id)
            transition(state)
            self._write(conn, owner, state)
        return state

    @staticmethod
    def _idle(state):
        if state.get("active_job") is not None:
            raise WorkspaceConflict("A job is already running.")

    @staticmethod
    def _exact(state, revision, key="revision"):
        if state[key] != _revision(revision):
            raise WorkspaceConflict("Workspace revision is stale.")

    @staticmethod
    def _invalidate(state):
        state["revision"] += 1

    def create(self, owner, title, source_type="blank", course_id=None, export_dir=None):
        _text(owner, "owner")
        _text(title, "title")
        if not isinstance(source_type, str) or source_type not in SOURCE_TYPES:
            raise ValueError("Invalid source type.")
        for value in (course_id, export_dir):
            if value is not None:
                _text(value, "source metadata")
        now = _now()
        state = dict(
            id=uuid4().hex, title=title, source_type=source_type,
            course_id=course_id, export_dir=export_dir, source={},
            revision=1, messages=[], active_job=None,
            created_at=now, updated_at=now,
        )
        with self._transaction() as conn:
            conn.execute(
                "INSERT INTO mentor_workspaces (id, owner, state) VALUES (?, ?, ?)",
                (state["id"], owner, json.dumps(state)),
            )
        return state

    def list_workspaces(self, owner):
        _text(owner, "owner")
        with self._connection() as conn:
            rows = conn.execute(
                "SELECT state FROM mentor_workspaces WHERE owner = ?", (owner,)
            ).fetchall()
        return sorted((self._decode(row[0]) for row in rows),
                      key=lambda state: (state["updated_at"], state["id"]), reverse=True)

    def get(self, owner, id):
        with self._connection() as conn:
            return self._load(conn, owner, id)

    def delete(self, owner, id):
        """Delete one workspace and everything stored for it: the course, the conversation, the
        plan, documents, built course and any upload in progress. Its share links stop working."""
        with self._transaction() as conn:
            self._load(conn, owner, id)
            conn.execute("DELETE FROM mentor_intake_chunks WHERE owner = ? AND workspace_id = ?", (owner, id))
            conn.execute("DELETE FROM mentor_course_models WHERE owner = ? AND workspace_id = ?", (owner, id))
            conn.execute("DELETE FROM mentor_course_files WHERE owner = ? AND workspace_id = ?", (owner, id))
            conn.execute("DELETE FROM mentor_workspaces WHERE owner = ? AND id = ?", (owner, id))

    def delete_owner(self, owner):
        """Delete every workspace an account owns. Returns how many were deleted."""
        _text(owner, "owner")
        with self._transaction() as conn:
            count = conn.execute("SELECT COUNT(*) FROM mentor_workspaces WHERE owner = ?", (owner,)).fetchone()[0]
            conn.execute("DELETE FROM mentor_intake_chunks WHERE owner = ?", (owner,))
            conn.execute("DELETE FROM mentor_course_models WHERE owner = ?", (owner,))
            conn.execute("DELETE FROM mentor_course_files WHERE owner = ?", (owner,))
            conn.execute("DELETE FROM mentor_workspaces WHERE owner = ?", (owner,))
        return count

    def count(self, owner):
        _text(owner, "owner")
        with self._connection() as conn:
            return conn.execute("SELECT COUNT(*) FROM mentor_workspaces WHERE owner = ?", (owner,)).fetchone()[0]

    def course_file(self, owner, id, name):
        """One stored image as (mime, bytes), or None."""
        with self._connection() as conn:
            row = conn.execute("SELECT mime, data FROM mentor_course_files WHERE owner = ? AND workspace_id = ? "
                               "AND name = ?", (owner, id, name)).fetchone()
        return (row[0], bytes(row[1])) if row else None

    def course_files(self, owner, id):
        """Every stored image of a course: [(name, mime, bytes)]."""
        with self._connection() as conn:
            rows = conn.execute("SELECT name, mime, data FROM mentor_course_files WHERE owner = ? AND "
                                "workspace_id = ? ORDER BY name", (owner, id)).fetchall()
        return [(row[0], row[1], bytes(row[2])) for row in rows]

    def save_course_model(self, owner, id, revision, model, privacy, files=()):
        """Store a validated, privacy-stripped course model as the workspace source.

        The model lives in its own table (it can be several MiB); the workspace
        state keeps only a summary.

        Replacing a course keeps the conversation and the plan, which are about the
        course as a whole, and clears what was written for the old course's items:
        the built course and the revised documents. References to items that no
        longer exist are dropped from the consultation, so nothing points at a
        missing page. (An export import gives every item a new ID.)
        """
        import course_model as cm
        cm.validate_course(model)
        privacy = _object(privacy)
        source_type = model["provenance"]["source"]
        if source_type not in SOURCE_TYPES:
            raise ValueError("Invalid source type.")
        encoded = json.dumps(model, allow_nan=False)
        summary = {
            "title": model["course"]["title"], "source": source_type,
            "imported_at": model["provenance"].get("imported_at"),
            "counts": model["provenance"].get("counts", {}),
            "warnings": model["provenance"].get("warnings", [])[:20],
            "warning_count": len(model["provenance"].get("warnings", [])),
            "privacy": privacy,
        }
        with self._transaction() as conn:
            state = self._load(conn, owner, id)
            self._exact(state, revision)
            self._idle(state)
            busy = state.get("consult_busy")
            if busy and (datetime.now(timezone.utc) - datetime.fromisoformat(busy)).total_seconds() \
                    < self.CONSULT_LEASE_SECONDS:
                raise WorkspaceConflict("The AI is still working on this course. Wait for it to finish, "
                                        "then replace the course.")
            replaced = bool((state.get("source") or {}).get("course_model"))
            state["source"] = {"source_type": source_type, "course_model": summary}
            state["source_type"] = source_type
            if replaced:
                _reset_for_new_course(state, model)
            self._invalidate(state)
            conn.execute(
                "INSERT INTO mentor_course_models (workspace_id, owner, model, updated_at) "
                "VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id) DO UPDATE SET "
                "owner = excluded.owner, model = excluded.model, updated_at = excluded.updated_at",
                (id, owner, encoded, _now()),
            )
            # The course's images are replaced with it (none, unless the instructor included them).
            conn.execute("DELETE FROM mentor_course_files WHERE owner = ? AND workspace_id = ?", (owner, id))
            for image in files:
                conn.execute("INSERT INTO mentor_course_files (workspace_id, owner, name, mime, data) "
                             "VALUES (?, ?, ?, ?, ?)", (id, owner, image["name"], image["mime"], bytes(image["data"])))
            self._write(conn, owner, state)
        return state

    def save_course_alignment(self, owner, id, imported_at, alignment):
        """Attach a proposed outcome alignment to the current course model.

        ``imported_at`` must match the stored course, so a proposal computed for
        a course that was since replaced is rejected rather than misapplied.
        """
        alignment = _object(alignment)

        def transition(state):
            summary = (state.get("source") or {}).get("course_model")
            if not summary or summary.get("imported_at") != imported_at:
                raise WorkspaceConflict("The course changed while outcomes were being mapped. Try again.")
            state["source"]["alignment"] = alignment
        return self._change(owner, id, transition)

    def put_intake_chunk(self, owner, id, upload_id, index, total, data):
        """Hold one piece of an uploaded slim package until it is assembled."""
        if not isinstance(upload_id, str) or not re.fullmatch(r"[a-f0-9]{32}", upload_id):
            raise ValueError("Invalid upload.")
        if type(total) is not int or not 1 <= total <= MAX_INTAKE_CHUNKS or type(index) is not int or not 0 <= index < total:
            raise ValueError("The course package is too large to upload.")
        if not isinstance(data, (bytes, bytearray)) or not data or len(data) > MAX_INTAKE_CHUNK:
            raise ValueError("Invalid upload piece.")
        cutoff = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
        with self._transaction() as conn:
            self._load(conn, owner, id)
            conn.execute("DELETE FROM mentor_intake_chunks WHERE created_at < ?", (cutoff,))
            conn.execute(
                "INSERT INTO mentor_intake_chunks (upload_id, owner, workspace_id, idx, total, data, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (upload_id, idx) DO UPDATE SET "
                "owner = excluded.owner, workspace_id = excluded.workspace_id, total = excluded.total, "
                "data = excluded.data, created_at = excluded.created_at",
                (upload_id, owner, id, index, total, bytes(data), _now()),
            )

    def take_intake_upload(self, owner, id, upload_id):
        """Assemble and remove an uploaded package; all pieces must be present."""
        if not isinstance(upload_id, str) or not re.fullmatch(r"[a-f0-9]{32}", upload_id):
            raise ValueError("Invalid upload.")
        with self._transaction() as conn:
            self._load(conn, owner, id)
            rows = conn.execute(
                "SELECT idx, total, data FROM mentor_intake_chunks "
                "WHERE upload_id = ? AND owner = ? AND workspace_id = ? ORDER BY idx",
                (upload_id, owner, id)).fetchall()
            conn.execute("DELETE FROM mentor_intake_chunks WHERE upload_id = ?", (upload_id,))
        if not rows or [r[0] for r in rows] != list(range(rows[0][1])) or any(r[1] != rows[0][1] for r in rows):
            raise ValueError("The course upload was incomplete. Try importing again.")
        return b"".join(bytes(r[2]) for r in rows)

    def get_course_model(self, owner, id):
        """Return the stored course model, or None if the workspace has none."""
        with self._connection() as conn:
            self._load(conn, owner, id)
            row = conn.execute(
                "SELECT model FROM mentor_course_models WHERE owner = ? AND workspace_id = ?",
                (owner, id),
            ).fetchone()
        return json.loads(row[0]) if row else None

    def add_message(self, owner, id, role, content, kind="interview"):
        if role not in ("user", "assistant", "instructor", "system"):
            raise ValueError("Invalid message role.")
        _text(content, "message content")
        if kind not in ("interview", "review", "consult"):
            raise ValueError("Invalid message kind.")
        message = dict(id=uuid4().hex, role=role, content=content, kind=kind, created_at=_now())
        return self._change(owner, id, lambda state: state["messages"].append(message))

    # ── consultation ─────────────────────────────────────────────────────────
    CONSULT_LEASE_SECONDS = 300

    def begin_consult(self, owner, id):
        """Reserve the workspace for one consultation turn (one at a time)."""
        def transition(state):
            self._idle(state)
            busy = state.get("consult_busy")
            if busy:
                age = (datetime.now(timezone.utc) - datetime.fromisoformat(busy)).total_seconds()
                if age < self.CONSULT_LEASE_SECONDS:
                    raise WorkspaceConflict("The consultant is still answering. Wait a moment.")
            if not (state.get("source") or {}).get("course_model"):
                raise WorkspaceConflict("Import a course before starting the consultation.")
            state["consult_busy"] = _now()
        return self._change(owner, id, transition)

    def finish_consult(self, owner, id, consultation, messages):
        """Save the new consultation state and the turn's messages, and release the lease."""
        consultation = _object(consultation)
        stamped = []
        for role, content in messages:
            if role not in ("user", "assistant"):
                raise ValueError("Invalid message role.")
            _text(content, "message content")
            stamped.append(dict(id=uuid4().hex, role=role, content=content, kind="consult", created_at=_now()))

        def transition(state):
            state["consultation"] = consultation
            state["messages"].extend(stamped)
            state["consult_busy"] = None
        return self._change(owner, id, transition)

    def save_consultant_fields(self, owner, id, *, release=False, **fields):
        """Save plan/documents/consultation fields; optionally release the AI lease."""
        allowed = {"consultation", "plan", "documents", "build", "site_theme", "design", "site_export"}
        if not set(fields) <= allowed:
            raise ValueError("Invalid consultant field.")
        values = {key: _object({"value": value})["value"] for key, value in fields.items()}

        def transition(state):
            if not release and state.get("consult_busy"):
                raise WorkspaceConflict("The consultant is still working. Wait a moment.")
            state.update(values)
            if release:
                state["consult_busy"] = None
        return self._change(owner, id, transition)

    def set_share(self, owner, id, enabled):
        """Turn the read-only share link on or off. Turning it off (or on again)
        changes the version, so every earlier link stops working."""
        def transition(state):
            share = state.get("share") or {"version": 0, "enabled": False}
            if enabled and share.get("enabled"):
                return
            state["share"] = {"version": int(share.get("version", 0)) + 1, "enabled": bool(enabled),
                              "updated_at": _now()}
        return self._change(owner, id, transition)

    def set_publish_pending(self, owner, id, pending):
        """Remember one pending 'Publish to HAX Lite' approval (state, PKCE verifier, addresses).
        Never holds a HAX Lite pass. Starting again replaces it."""
        pending = _object(pending)
        return self._change(owner, id, lambda state: state.update(hax_lite_pending=pending))

    def take_publish_pending(self, owner, id, state_value):
        """Use the pending approval once: returns it if ``state_value`` matches, and clears it either way."""
        import hmac as _hmac
        found = {}

        def transition(state):
            pending = state.pop("hax_lite_pending", None)
            if (isinstance(pending, dict) and isinstance(state_value, str)
                    and _hmac.compare_digest(pending.get("state", "").encode(), state_value.encode())):
                found.update(pending)
        self._change(owner, id, transition)
        return found or None

    def release_consult(self, owner, id):
        return self._change(owner, id, lambda state: state.update(consult_busy=None))

    def save_consultation(self, owner, id, consultation):
        consultation = _object(consultation)

        def transition(state):
            if state.get("consult_busy"):
                raise WorkspaceConflict("The consultant is still answering. Wait a moment.")
            state["consultation"] = consultation
        return self._change(owner, id, transition)
