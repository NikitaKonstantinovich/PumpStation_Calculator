"""Private, persistent single-worker CAD export queue. No CAD runs in HTTP handlers."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import math
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlparse
import uuid
import zipfile
from functools import lru_cache

MAX_BYTES = 64_000_000
ACTIVE = {"queued", "building"}
HERE = Path(__file__).resolve().parent


READY = {"completed", "partial"}
PHASES = ("session", "import", "insert", "rebuild", "pack", "verify")
FORMATS = {"solidworks": "project.zip", "edrawings": "assembly.easm", "edrawings-exe": "assembly.exe"}
EXPORT_RETENTION_SECONDS = 24 * 60 * 60
EXPORT_CLEANUP_INTERVAL_SECONDS = 60
EXPORT_EXPIRED_MESSAGE = "Срок хранения файла истёк. Сформируйте выгрузку заново."
REMEDIES = {
    "source_missing": "Привяжите детализированную модель нужного исполнения в библиотеке.",
    "source_changed": "Обновите привязку к проверенной версии CAD и повторите сборку.",
    "unsupported_geometry": "Задайте точную CAD-модель или поддерживаемую параметрическую геометрию.",
    "import_error": "Проверьте открытие исходника и его зависимости в установленной версии SOLIDWORKS.",
    "part_creation": "Проверьте геометрические параметры, монтажные базы и возможность создания детали.",
}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def verify_viewer_exe(path):
    with path.open("rb") as stream:
        header = stream.read(64)
        if len(header) == 64 and header[:2] == b"MZ":
            stream.seek(int.from_bytes(header[60:64], "little"))
            if stream.read(6) == b"PE\x00\x00\x64\x86":
                return
    raise ValueError("eDrawings не создал исполняемый файл Windows x64.")


def progress_position(folder):
    try:
        p = read_json(folder / "progress.json")
        phase, done, total = p["phase"], p["done"], p["total"]
        if type(done) is int and type(total) is int and 0 <= done <= total:
            return PHASES.index(phase), done
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return -1, -1


def wait_stage(process, folder, name, idle_timeout, max_runtime, clock=time.monotonic):
    start = clock()
    last_advance, best = start, (-1, -1)
    while True:
        now = clock()
        if name == "solidworks":
            pos = progress_position(folder)
            if pos > best:
                last_advance, best = now, pos
        remaining = min(start + max_runtime, last_advance + idle_timeout) - now
        if remaining <= 0:
            code = process.poll()
            if code is not None:
                return code
            raise TimeoutError("Превышено предельное время этапа" if now >= start + max_runtime
                               else "Нет прогресса в течение отведённого времени")
        try:
            return process.wait(timeout=min(5, remaining))
        except subprocess.TimeoutExpired:
            pass


@lru_cache(maxsize=8192)
def source_hash(path, size, modified, changed):
    with open(path, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def stale_source(folder):
    try:
        sources = read_json(folder / "sources.json")
    except (OSError, ValueError):
        return "Данные о версиях исходных файлов недоступны. Повторите сборку."
    for path, expected in sources.items():
        try:
            stat = os.stat(path)
            if source_hash(path, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns) == expected:
                continue
        except OSError:
            pass
        return f"Изменился или отсутствует исходный CAD-файл {Path(path).name}. Повторите сборку."
    return None


def snapshot_files(folder):
    snapshot = folder / "snapshot"
    if not (snapshot / "PumpStation.SLDASM").is_file():
        raise ValueError("Файл сохранённой сборки отсутствует")
    result = {}
    for path in sorted(snapshot.rglob("*")):
        if path.is_symlink() or path.resolve() != path.absolute():
            raise ValueError("Зависимость сохранённой сборки находится вне снимка")
        if path.is_file():
            stat = path.stat()
            if not stat.st_size:
                raise ValueError("Пустая зависимость сохранённой сборки")
            result[path.relative_to(snapshot).as_posix()] = source_hash(str(path), stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
    return result


def seal_snapshot(folder):
    index = json.dumps(dict(version=1, files=snapshot_files(folder)), sort_keys=True, ensure_ascii=False).encode()
    (folder / "snapshot-index.json").write_bytes(index)
    return hashlib.sha256(index).hexdigest()


def snapshot_problem(folder, expected):
    if not expected:  # Legacy jobs retain their existing export contract.
        return None
    try:
        index = (folder / "snapshot-index.json").read_bytes()
        manifest = json.loads(index)
        if hashlib.sha256(index).hexdigest() == expected and manifest["version"] == 1 and manifest["files"] == snapshot_files(folder):
            return None
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return "Сохранённая CAD-сборка или её зависимости изменились. Повторите сборку."


def validate_transform(t):
    if not isinstance(t, list) or len(t) != 16 or any(type(x) not in (int, float) or not math.isfinite(x) or abs(x) > 10000 for x in t):
        raise ValueError("Некорректная матрица детали")
    rows = [t[i:i+3] for i in (0, 3, 6)]
    dot = lambda a, b: sum(x*y for x, y in zip(a, b))
    if any(abs(dot(a, b) - (1 if i == j else 0)) > 1e-7 for i, a in enumerate(rows) for j, b in enumerate(rows)) or t[12:] != [1, 0, 0, 0]:
        raise ValueError("Масштабирование и деформированные системы координат запрещены")
    a, b, c = rows
    determinant = a[0]*(b[1]*c[2]-b[2]*c[1])-a[1]*(b[0]*c[2]-b[2]*c[0])+a[2]*(b[0]*c[1]-b[1]*c[0])
    if abs(determinant-1) > 1e-7:
        raise ValueError("Зеркальная система координат не поддерживается")


COMPONENT_PROJECT = re.compile(r"cad-component/(collector|insertion|channel-frame|frame)/([0-9a-f]{64})")
REUSABLE_COMPONENTS = {"collector", "insertion", "channel-frame", "frame"}


def component_pose(transform, datum=None):
    if datum is None:
        return transform
    def inverse_rotate(vector):
        return [sum(a*b for a, b in zip(vector, datum[start:start+3])) for start in (0, 3, 6)]
    origin = [n-datum[9+i] for i, n in enumerate(transform[9:12])]
    return [n for start in (0, 3, 6) for n in inverse_rotate(transform[start:start+3])] + inverse_rotate(origin) + [1, 0, 0, 0]


def component_layout(kind, instances, datum=None):
    # Match real CAD documents and their placements, independent of project IDs and station position.
    layout = sorted((json.dumps([
        part["documentKey"], part["detailName"], part.get("appearance"),
        [int(round(n*100_000_000)) for n in component_pose(part["transform"], datum)[:12]],
    ], ensure_ascii=False), part["id"]) for part in instances)
    signature = hashlib.sha256(json.dumps([1, kind, [part[0] for part in layout]], ensure_ascii=False).encode()).hexdigest()
    return signature, [part[1] for part in layout]


def validate(payload):
    if not isinstance(payload, dict) or not re.fullmatch("[0-9a-f]{64}", str(payload.get("snapshotKey", ""))):
        raise ValueError("Не задан идентификатор снимка")
    if not isinstance(payload.get("requestId"), str) or not re.fullmatch(r"[\w-]{1,100}", payload["requestId"]):
        raise ValueError("Некорректный ID запроса")
    m = payload.get("manifest")
    if not isinstance(m, dict) or m.get("version") != 1 or m.get("coordinates") != "right-handed-z-up-mm" or m.get("transformConvention") != "solidworks-row-axes-metres":
        raise ValueError("Неизвестный формат компоновки")
    if not isinstance(m.get("projectId"), str) or not 1 <= len(m["projectId"]) <= 240:
        raise ValueError("Не указан проект")
    component = COMPONENT_PROJECT.fullmatch(m["projectId"])
    if m["projectId"].startswith("cad-component/") and (not component or component[2] != payload["snapshotKey"]):
        raise ValueError("Некорректный идентификатор комплектующего")
    parts = m.get("instances")
    if not isinstance(parts, list) or not 1 <= len(parts) <= 30000:
        raise ValueError("Допускается от 1 до 30000 физических деталей")
    ids = set()
    owners = {}
    owner_parts = {}
    for p in parts:
        if not isinstance(p, dict) or not isinstance(p.get("id"), str) or not 1 <= len(p["id"]) <= 1000 or p["id"] in ids or p["id"].startswith("subassembly:"):
            raise ValueError("Повторный или некорректный ID детали")
        ids.add(p["id"])
        if not isinstance(p.get("name"), str) or len(p["name"]) > 1000 or not isinstance(p.get("geometry"), dict) or not isinstance(p.get("hidden"), bool):
            raise ValueError("Некорректное описание детали")
        validate_transform(p.get("transform"))
        owner=p.get("subassembly")
        if owner is not None:
            if component:
                raise ValueError("Комплектующее должно строиться в собственной системе координат")
            if not isinstance(owner,dict) or not isinstance(owner.get("id"),str) or not 1<=len(owner["id"])<=240 or not isinstance(owner.get("name"),str) or not 1<=len(owner["name"])<=1000:
                raise ValueError("Некорректная подсборка")
            if owner.get("kind") not in (None, *REUSABLE_COMPONENTS):
                raise ValueError("Неизвестный тип подсборки")
            validate_transform(owner.get("transform"))
            if owner["id"] in owners and owner!=owners[owner["id"]]:
                raise ValueError("Несогласованная база подсборки")
            owners[owner["id"]]=owner
            owner_parts.setdefault(owner["id"], set()).add(p["id"])
    if not isinstance(m.get("warnings"), list) or len(m["warnings"]) > 10000 or any(not isinstance(w, str) or len(w) > 20000 for w in m["warnings"]):
        raise ValueError("Некорректные примечания")
    builds = payload.get("componentBuilds", [])
    if not isinstance(builds, list) or len(builds) > len(owners) or component and builds:
        raise ValueError("Некорректный план сборки комплектующих")
    planned_owners, planned_keys = set(), set()
    for build in builds:
        if not isinstance(build, dict) or build.get("kind") not in REUSABLE_COMPONENTS or not isinstance(build.get("name"), str) or not 1 <= len(build["name"]) <= 1000:
            raise ValueError("Некорректное комплектующее в плане сборки")
        key = build.get("snapshotKey")
        if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{64}", key) or (build["kind"], key) in planned_keys:
            raise ValueError("Повторное или некорректное определение комплектующего")
        planned_keys.add((build["kind"], key))
        if not isinstance(build.get("instances"), list):
            raise ValueError("Не указан состав комплектующего")
        child = component_payload(build, "validate-component")
        validate(child)
        occurrences = build.get("occurrences")
        if not isinstance(occurrences, list) or not occurrences:
            raise ValueError("Не указаны экземпляры комплектующего")
        for occurrence in occurrences:
            if not isinstance(occurrence, dict) or occurrence.get("id") not in owners or occurrence["id"] in planned_owners:
                raise ValueError("Некорректный или повторный экземпляр комплектующего")
            owner = owners[occurrence["id"]]
            part_ids = occurrence.get("partIds")
            if (owner.get("kind") != build["kind"] or not isinstance(part_ids, list) or
                len(part_ids) != len(build["instances"]) or any(not isinstance(part_id, str) for part_id in part_ids) or
                len(set(part_ids)) != len(part_ids) or
                set(part_ids) != owner_parts[owner["id"]]):
                raise ValueError("Состав экземпляра комплектующего не совпадает с проектом")
            planned_owners.add(owner["id"])
    return payload


def component_payload(build, request_id):
    return dict(requestId=request_id, snapshotKey=build["snapshotKey"], manifest=dict(
        version=1, projectId=f'cad-component/{build["kind"]}/{build["snapshotKey"]}', projectName=build["name"],
        coordinates="right-handed-z-up-mm", transformConvention="solidworks-row-axes-metres",
        instances=build["instances"], warnings=build.get("warnings", [])))


class Jobs:
    def __init__(self, state, root, runner, template, python=sys.executable, timeout=1800, part_template=None, max_runtime=14400):
        if timeout <= 0 or max_runtime <= 0:
            raise ValueError("Тайм-ауты должны быть положительными")
        self.max_runtime = max_runtime
        self.state, self.root = Path(state).resolve(), Path(root).resolve()
        self.state.mkdir(parents=True, exist_ok=True)
        # OS lock is released on crash; do not run two COM queues on this state.
        self.lockfile = (self.state / "worker.lock").open("a+b")
        if os.name == "nt":
            import msvcrt
            self.lockfile.seek(0); self.lockfile.write(b"0"); self.lockfile.flush(); self.lockfile.seek(0)
            msvcrt.locking(self.lockfile.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(self.lockfile, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.runner, self.template, self.python, self.timeout = str(Path(runner).resolve()), str(Path(template).resolve()), python, timeout
        self.part_template = str(Path(part_template).resolve()) if part_template else None
        self.lock, self.halted = threading.RLock(), False
        self.db = sqlite3.connect(self.state / "jobs.sqlite", check_same_thread=False)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, owner TEXT, project TEXT, request TEXT, digest TEXT, body TEXT, UNIQUE(owner,request))")
        self.db.execute("CREATE INDEX IF NOT EXISTS jobs_owner_project ON jobs(owner,project)")
        self.db.execute("CREATE TABLE IF NOT EXISTS component_models(owner TEXT, signature TEXT, job_id TEXT NOT NULL, PRIMARY KEY(owner,signature))")
        for job_id, raw in self.db.execute("SELECT id,body FROM jobs").fetchall():
            job = json.loads(raw)
            interrupted = False
            for fmt, status in job.get("artifacts", {}).items():
                if status == "queued":
                    job["artifacts"][fmt] = "failed"
                    job["exportError"] = "Экспорт прерван. Выберите формат повторно."
                    interrupted = True
            if job["status"] in ACTIVE:
                interrupted = True
                job.update(status="failed", stage="Сборка прервана", error="Исполнитель перезапущен. Проверьте SOLIDWORKS и сформируйте файл повторно.")
            if interrupted:
                self.db.execute("UPDATE jobs SET body=? WHERE id=?", (json.dumps(job, ensure_ascii=False), job_id))
        self.db.commit()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="solidworks")

    def close(self):
        self.executor.shutdown(wait=True)
        self.db.close(); self.lockfile.close()

    def get(self, job_id, owner):
        with self.lock:
            row = self.db.execute("SELECT body FROM jobs WHERE id=? AND owner=?", (job_id, owner)).fetchone()
            return self.expire_job_artifacts(json.loads(row[0]), time.time()) if row else None

    def latest(self, owner, project):
        with self.lock:
            row = self.db.execute("SELECT body FROM jobs WHERE owner=? AND project=? ORDER BY rowid DESC LIMIT 1", (owner, project)).fetchone()
            return self.expire_job_artifacts(json.loads(row[0]), time.time()) if row else None

    def project_status(self, owner, project):
        job = self.checked(self.latest(owner, project))
        if not job or job["status"] in READY or not COMPONENT_PROJECT.fullmatch(project):
            return job
        with self.lock:
            previous = self.db.execute(
                "SELECT body FROM jobs WHERE owner=? AND project=? AND json_extract(body,'$.status') IN ('completed','partial') ORDER BY rowid DESC LIMIT 1",
                (owner, project)).fetchone()
            if previous:
                job = {**job, "previousAssembly": self.checked(self.expire_job_artifacts(json.loads(previous[0]), time.time()))}
        return job

    def component_job(self, owner, build, request_id, prepared):
        project = f'cad-component/{build["kind"]}/{build["snapshotKey"]}'
        with self.lock:
            rows = self.db.execute("SELECT body FROM jobs WHERE owner=? AND project=? ORDER BY rowid DESC", (owner, project)).fetchall()
            candidates = [json.loads(row[0]) for row in rows]
            active = next((item for item in candidates if item["status"] in ACTIVE), None)
            if active:
                return active
            for item in candidates:
                if (item["status"] in READY and not self.checked(item).get("staleReason") and
                    not self.partial_recovered(item, build, prepared) and self.component_references(item, build, prepared)):
                    return item
            # Dependencies run in this same single-worker queue, without a future
            # that would be waiting behind the currently executing parent.
            return self.submit(owner, component_payload(build, request_id), enqueue=False)

    def partial_recovered(self, child, build, prepared):
        if child["status"] != "partial":
            return False
        try:
            omitted = {part["id"] for part in read_json(self.state / child["id"] / "resolved.json")["omissions"]}
            piece_ids = [part["id"] for part in build["instances"]]
            return any(target in prepared["instances"] for occurrence in build["occurrences"]
                       for source, target in zip(piece_ids, occurrence["partIds"], strict=True) if source in omitted)
        except (OSError, ValueError, TypeError, KeyError):
            return True

    def component_references(self, child, build, prepared):
        folder = self.state / child["id"]
        if child["status"] not in READY or self.checked(child).get("staleReason"):
            return []
        try:
            old_prepared = read_json(folder / "resolved.json")
            old = old_prepared["instances"]
            verified = [part["id"] for part in read_json(folder / "verification.json")["instances"]]
            old_by_id = {part["id"]: part for part in old}
            piece_ids = [part["id"] for part in build["instances"]]
            old_omissions = {part["id"]: part for part in old_prepared.get("omissions", [])}
            omission_data = lambda rows: sorted((part["id"], part["code"], part["reason"]) for part in rows)
            # A prepared partial component is reusable only for exactly the same
            # unavailable inputs. Native import/insert omissions always get a retry.
            if (len(old_by_id) != len(old) or sorted(old_by_id) != sorted(verified) or
                set(piece_ids) != set(old_by_id) | set(old_omissions) or set(old_by_id) & set(old_omissions) or
                omission_data(child.get("omissions", [])) != omission_data(old_prepared.get("omissions", [])) or
                (folder / "runner-omissions.json").exists() and read_json(folder / "runner-omissions.json")):
                return []
            if not child.get("nativeSnapshotHash"):
                child["nativeSnapshotHash"] = seal_snapshot(folder)
                self.save(child)
            targets, target_omissions = prepared["instances"], prepared["omissions"]
            cached = []
            for occurrence in build["occurrences"]:
                target_ids = occurrence["partIds"]
                mapping = dict(zip(piece_ids, target_ids, strict=True))
                if ({target for target in target_ids if target in targets} != {mapping[source] for source in old_by_id} or
                    any(target_omissions.get(mapping[source], {}).get("code") != omitted["code"] or
                        target_omissions.get(mapping[source], {}).get("reason") != omitted["reason"]
                        for source, omitted in old_omissions.items())):
                    continue
                for piece_id, source in old_by_id.items():
                    target = targets[mapping[piece_id]]
                    owner = target.get("subassembly")
                    if not owner or owner["id"] != occurrence["id"] or owner.get("kind") != build["kind"]:
                        break
                    pose = component_pose(target["transform"], owner["transform"])
                    if (source["documentKey"] != target["documentKey"] or source.get("appearance") != target.get("appearance") or
                        any(source.get(key) != target.get(key) for key in ("sourceHash", "configuration", "material", "standard", "strengthClass", "coating")) or
                        source["detailName"] != target["detailName"] or
                        any(abs(a-b) > 1e-7 for a, b in zip(source["transform"][:12], pose[:12], strict=True))):
                        break
                else:
                    cached.append(dict(id=occurrence["id"], path=str(folder / "snapshot" / "PumpStation.SLDASM"),
                                       references={source: mapping[source] for source in old_by_id}))
            return cached
        except (OSError, ValueError, TypeError, KeyError):
            return []

    def build_components(self, owner, job, builds, resolved):
        cached = []
        job["componentBuilds"] = []
        prepared = dict(instances={part["id"]: part for part in resolved["instances"]},
                        omissions={part["id"]: part for part in resolved["omissions"]})
        for index, build in enumerate(builds):
            job.update(stage=f'Подготовка комплектующего {index+1} из {len(builds)}: {build["name"]}')
            self.save(job)
            try:
                child = self.component_job(owner, build, f'auto-{job["id"]}-{index}', prepared)
                if child["status"] == "queued":
                    self.run(child, self.state / child["id"], owner)
                    child = self.get(child["id"], owner)
                entries = self.component_references(child, build, prepared)
                cached += entries
                summary = {key: child[key] for key in ("id", "projectId", "snapshotKey", "status", "completed", "total")}
                summary.update(kind=build["kind"], name=build["name"], occurrences=[item["id"] for item in build["occurrences"]],
                               reusedOccurrences=[entry["id"] for entry in entries])
                if child.get("error"):
                    summary["error"] = child["error"]
            except (ValueError, OSError) as error:
                summary = dict(kind=build["kind"], name=build["name"], snapshotKey=build["snapshotKey"], status="failed", error=str(error))
            job["componentBuilds"].append(summary)
            if summary["status"] != "completed":
                job["warnings"] = list(dict.fromkeys(job["warnings"] + [f'{build["name"]}: комплектующее не собрано полностью; доступные детали проверяются в сборке проекта.']))
            self.save(job)
            if self.halted:
                raise RuntimeError("Очередь остановлена после тайм-аута SOLIDWORKS.")
        return cached

    def reusable_components(self, owner, requested, resolved):
        groups = {}
        for part in resolved:
            group = part.get("subassembly")
            if group and group.get("kind") in REUSABLE_COMPONENTS:
                groups.setdefault(group["id"], []).append(part)
        resolved_ids = {part["id"] for part in resolved}
        omitted_groups = {p["subassembly"]["id"] for p in requested if p.get("subassembly") and p["id"] not in resolved_ids}
        cached = []
        for group_id, parts in groups.items():
            if group_id in omitted_groups:
                continue
            group = parts[0]["subassembly"]
            signature, target_ids = component_layout(group["kind"], parts, group["transform"])
            with self.lock:
                row = self.db.execute("SELECT job_id FROM component_models WHERE owner=? AND signature=?", (owner, signature)).fetchone()
            if not row:
                continue
            folder = self.state / row[0]
            path = folder / "snapshot" / "PumpStation.SLDASM"
            if not path.is_file() or stale_source(folder):
                continue
            try:
                cached_job = self.get(row[0], owner)
                if cached_job and (cached_job["status"] != "completed" or self.checked(cached_job).get("staleReason")):
                    continue
                old = read_json(folder / "resolved.json")["instances"]
                verified = {p["id"] for p in read_json(folder / "verification.json")["instances"]}
                old_signature, source_ids = component_layout(group["kind"], old)
                if old_signature == signature and set(source_ids) == verified:
                    if cached_job and not cached_job.get("nativeSnapshotHash"):
                        cached_job["nativeSnapshotHash"] = seal_snapshot(folder)
                        self.save(cached_job)
                    cached.append(dict(id=group_id, path=str(path), references=dict(zip(source_ids, target_ids, strict=True))))
            except (OSError, ValueError, TypeError, KeyError):
                # An unavailable cached snapshot falls back to ordinary generation.
                continue
        return cached

    def expire_exports(self):
        with self.lock:
            now = time.time()
            for (body,) in self.db.execute("SELECT body FROM jobs").fetchall():
                self.expire_job_artifacts(json.loads(body), now)

    def expire_job_artifacts(self, job, now):
        # Callers hold the queue lock while reading the current record and opening or removing a result.
        if job["status"] not in READY:
            return job
        artifacts = job.get("artifacts", {})
        legacy_format = job.get("format") if not job.get("snapshotKey") and job["status"] == "completed" else None
        if not artifacts and legacy_format not in FORMATS:
            return job
        folder = self.state / job["id"]
        if folder.parent != self.state or folder.resolve() != folder:
            return job
        ready_at = job.get("artifactReadyAt", {})
        pending = "queued" in artifacts.values()
        expired = []
        changed = False
        for fmt, filename in FORMATS.items():
            status = artifacts.get(fmt, "ready" if fmt == legacy_format else None)
            path = folder / filename
            if status == "ready":
                stamp = ready_at.get(fmt)
                if stamp is None:
                    # Files produced before timestamps were stored use their last write time.
                    try:
                        stamp = path.lstat().st_mtime
                    except FileNotFoundError:
                        continue
                    except OSError:
                        logging.exception("Could not check CAD export %s/%s", job["id"], fmt)
                        continue
                if now < stamp + EXPORT_RETENTION_SECONDS:
                    continue
                artifacts[fmt] = "expired"
                changed = True
            elif status != "expired":
                continue
            if not pending:
                expired.append(path)
        if changed:
            job["artifacts"] = artifacts
            self.save(job)
        # Persist expiration before unlinking, so a failed or interrupted deletion can be retried.
        # A pending export may be using another format from the same job as input.
        for path in expired:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                logging.warning("Will retry removal of expired CAD export %s/%s", job["id"], path.name)
        return job

    def save(self, job):
        with self.lock:
            self.db.execute("UPDATE jobs SET body=? WHERE id=?", (json.dumps(job, ensure_ascii=False), job["id"]))
            self.db.commit()

    def submit(self, owner, payload, *, enqueue=True):
        validate(payload)
        digest = hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        with self.lock:
            previous = self.db.execute("SELECT digest,body FROM jobs WHERE owner=? AND request=?", (owner, payload["requestId"])).fetchone()
            if previous:
                if previous[0] != digest:
                    raise ValueError("ID запроса уже использован для другой компоновки")
                return self.expire_job_artifacts(json.loads(previous[1]), time.time())
            project = payload["manifest"]["projectId"]
            active = self.project_status(owner, project) if COMPONENT_PROJECT.fullmatch(project) else self.latest(owner, project)
            if active and (active["status"] in ACTIVE or enqueue and ("queued" in active.get("artifacts", {}).values() or
                           "queued" in active.get("previousAssembly", {}).get("artifacts", {}).values())):
                raise ValueError("Для этого проекта уже формируется 3D-файл. Дождитесь завершения.")
            if self.halted:
                raise ValueError("Исполнитель остановлен после тайм-аута. Требуется проверка SOLIDWORKS администратором.")
            queued = [json.loads(r[0]) for r in self.db.execute("SELECT body FROM jobs").fetchall()]
            if enqueue and sum(j["status"] in ACTIVE for j in queued) >= 20:
                raise ValueError("Очередь заполнена. Повторите позже.")
            job = dict(id=str(uuid.uuid4()), projectId=payload["manifest"]["projectId"], snapshotKey=payload["snapshotKey"], status="queued",
                       artifacts={}, omissions=[],
                       stage="Ожидание сборки", completed=0, total=len(payload["manifest"]["instances"]), warnings=payload["manifest"]["warnings"],
                       createdAt=datetime.now(timezone.utc).isoformat())
            folder = self.state / job["id"]
            folder.mkdir()
            (folder / "request.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            self.db.execute("INSERT INTO jobs VALUES(?,?,?,?,?,?)", (job["id"], owner, job["projectId"], payload["requestId"], digest, json.dumps(job, ensure_ascii=False)))
            self.db.commit()
            if enqueue:
                self.executor.submit(self.run, job, folder, owner)
            return job.copy()

    def command(self, command, folder, name):
        with (folder / f"{name}.log").open("wb") as log:
            process = subprocess.Popen(command, stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
            try:
                code = wait_stage(process, folder, name, self.timeout, self.max_runtime)
            except TimeoutError as error:
                process.kill(); process.wait()
                if name in ("check-edrawings", "publish-exe"):
                    raise RuntimeError("Не завершилась проверка файла в eDrawings.") from error
                if name == "prepare":
                    raise RuntimeError(f"{error}: подготовка моделей прервана.") from error
                # A COM server can outlive its caller. Do not use an unknown session.
                self.halted = True
                raise RuntimeError(f"{error}. Исполнитель остановлен до проверки SOLIDWORKS.") from error
        if code:
            if name == "publish-exe":
                raise RuntimeError("eDrawings не подготовил автономный EXE. Выберите формат повторно; подробности в журнале исполнителя.")
            if name == "check-edrawings":
                raise RuntimeError("eDrawings не подтвердил состав файла. Выберите формат повторно; подробности в журнале исполнителя.")
            result = folder / "error.json"
            message = json.loads(result.read_text(encoding="utf-8-sig")).get("error") if result.exists() else None
            raise RuntimeError(message or f"Ошибка этапа {name}; подробности в журнале сервера.")

    def run(self, job, folder, owner):
        signature = None
        # A parent can claim an already queued standalone job inline. Its old
        # executor callback must then be a no-op, rather than running COM twice.
        with self.lock:
            current = self.get(job["id"], owner)
            if not current or current["status"] != "queued":
                return
            job = current
            job.update(status="building", stage="Проверка исходных моделей и подготовка деталей")
            self.save(job)
        try:
            if self.halted:
                raise RuntimeError("Очередь остановлена после тайм-аута SOLIDWORKS.")
            self.command([self.python, str(HERE / "prepare.py"), "--root", str(self.root), "--job", str(folder)], folder, "prepare")
            resolved = read_json(folder / "resolved.json")
            job["warnings"] = list(dict.fromkeys(job["warnings"] + resolved.get("warnings", [])))
            payload = read_json(folder / "request.json")
            request = payload["manifest"]
            instances = {part["id"]: part for part in request["instances"]}
            self.record_omissions(job, resolved["omissions"], instances)
            component = COMPONENT_PROJECT.fullmatch(job["projectId"])
            if component is None:
                reused = self.build_components(owner, job, payload.get("componentBuilds", []), resolved)
                covered = {item["id"] for item in reused}
                reused += [item for item in self.reusable_components(owner, request["instances"], resolved["instances"]) if item["id"] not in covered]
                if reused:
                    resolved["cachedSubassemblies"] = reused
                    (folder / "resolved.json").write_text(json.dumps(resolved, ensure_ascii=False), encoding="utf-8")
            if not resolved["instances"]:
                raise ValueError("Ни одного физического элемента собрать не удалось.")
            job.update(stage="Сборка в SOLIDWORKS и проверка положений")
            self.save(job)
            try:
                self.command([self.runner, str(folder), self.template] + ([self.part_template] if self.part_template else []), folder, "solidworks")
            finally:
                runner_report = folder / "runner-omissions.json"
                if runner_report.exists():
                    self.record_omissions(job, read_json(runner_report), instances)
            included = [p["id"] for p in read_json(folder / "verification.json")["instances"]]
            omitted = [p["id"] for p in job["omissions"]]
            if not included or sorted(included + omitted) != sorted(instances):
                raise RuntimeError("Состав готовой сборки не совпадает со снимком и отчётом.")
            job["nativeSnapshotHash"] = seal_snapshot(folder)
            job.update(completed=len(included), status="partial" if omitted else "completed",
                       stage="Сборка готова с предупреждениями" if omitted else "Сборка готова")
            diagnostics = folder / "import-diagnostics.json"
            if diagnostics.is_file():
                import_warnings = [
                    f'{row["name"]}: {row["warning"]}' for row in read_json(diagnostics) if row.get("warning")
                ]
                job["warnings"] = list(dict.fromkeys(job["warnings"] + import_warnings))
                if import_warnings and not omitted:
                    job["stage"] = "Сборка готова; есть замечания к исходным CAD-моделям"
            report = {key: job[key] for key in ("id", "projectId", "snapshotKey", "createdAt", "total", "completed", "omissions", "warnings")}
            report["excluded"] = len(omitted)
            if job.get("componentBuilds"):
                report["componentBuilds"] = job["componentBuilds"]
            reuse_report = folder / "reused-components.json"
            if reuse_report.is_file():
                job["reusedComponents"] = report["reusedComponents"] = read_json(reuse_report)
            (folder / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            if component and component[1] in REUSABLE_COMPONENTS and not omitted:
                signature = component_layout(component[1], resolved["instances"])[0]
        except Exception as error:
            job.update(status="failed", stage="Не удалось сформировать 3D", error=str(error))
        with self.lock:
            if signature:
                self.db.execute("INSERT OR REPLACE INTO component_models VALUES(?,?,?)", (owner, signature, job["id"]))
            self.save(job)

    @staticmethod
    def record_omissions(job, omissions, instances):
        for omitted in omissions:
            p = instances[omitted["id"]]
            job["omissions"].append({**{k: p[k] for k in ("componentId", "pieceId", "name", "specPosition", "group") if k in p},
                                     **omitted, "remedy": REMEDIES[omitted["code"]]})

    def checked(self, job):
        if job and job["status"] == "building":
            # The runner writes this atomically. Only surface progress for the active snapshot.
            try:
                progress = read_json(self.state / job["id"] / "progress.json")
                phase, done, total = progress["phase"], progress["done"], progress["total"]
                label = {"session": "Закрытие текущего сеанса SOLIDWORKS",
                         "import": "Подготовка CAD-моделей", "insert": "Размещение элементов",
                         "rebuild": "Проверка положений", "pack": "Упаковка зависимостей",
                         "verify": "Проверка упакованной сборки"}[phase]
                if type(done) is int and type(total) is int and 0 <= done <= total:
                    return {**job, "stage": f"{label}: {done} из {total}" if total else label}
            except (OSError, ValueError, KeyError, TypeError):
                pass
        if job and job.get("snapshotKey") and job["status"] in READY:
            folder = self.state / job["id"]
            reason = stale_source(folder) or snapshot_problem(folder, job.get("nativeSnapshotHash"))
            if reason:
                return {**job, "staleReason": reason}
        return job

    def export(self, owner, job_id, fmt, key):
        if fmt not in FORMATS:
            raise ValueError("Неизвестный формат")
        with self.lock:
            job = self.checked(self.get(job_id, owner))
            if not job:
                raise LookupError("Задание не найдено")
            if job["status"] not in READY or not key or key != job.get("snapshotKey") or job.get("staleReason"):
                raise ValueError("Нужна актуальная готовая сборка")
            status = job["artifacts"].get(fmt)
            path = self.state / job_id / FORMATS[fmt]
            if status == "ready" and path.is_file():
                return job
            if status == "queued":
                return job
            if status == "expired" and path.exists():
                raise ValueError("Файл ещё удаляется. Повторите выгрузку позже.")
            job["artifacts"][fmt] = "queued"
            job.get("artifactReadyAt", {}).pop(fmt, None)
            job.pop("exportError", None)
            self.save(job)
            self.executor.submit(self.write_format, owner, job_id, fmt)
            return job

    def viewer_command(self, folder):
        verified = read_json(folder / "verification.json")["instances"]
        checker = HERE / "acceptance" / "check-edrawings.ps1"
        args = ["powershell.exe", "-NoProfile", "-NonInteractive", "-File", str(checker),
                "-Drawing", str(folder / FORMATS["edrawings"]), "-MinimumComponents", str(len(verified))]
        # Legacy verification records stored the snapshot ID as "component".
        if all(v.get("file") and v.get("component") for v in verified):
            names = folder / "verified-tree.txt"
            names.write_text("\n".join(v["component"] for v in verified), encoding="utf-8-sig")
            args.extend(["-ExpectedNames", str(names)])
        return args

    def artifact_state(self, owner, job_id, fmt, status, error=None):
        with self.lock:
            job = self.get(job_id, owner)
            job["artifacts"][fmt] = status
            if status == "ready":
                job.setdefault("artifactReadyAt", {})[fmt] = time.time()
            else:
                job.get("artifactReadyAt", {}).pop(fmt, None)
            if error:
                job["exportError"] = error
            self.save(job)

    def ensure_easm(self, owner, job_id, folder):
        # The executor is serial. An EXE request and a queued EASM request share this result.
        path = folder / FORMATS["edrawings"]
        status = self.get(job_id, owner)["artifacts"].get("edrawings")
        if status in ("ready", "expired") and path.is_file() and path.stat().st_size:
            return
        self.artifact_state(owner, job_id, "edrawings", "queued")
        try:
            if self.halted:
                raise RuntimeError("Исполнитель SOLIDWORKS остановлен после тайм-аута.")
            self.command([self.runner, "--edrawings", str(folder)], folder, "edrawings")
            if not path.is_file() or not path.stat().st_size:
                raise RuntimeError("Пустой файл EASM")
            if os.name == "nt":
                self.command(self.viewer_command(folder), folder, "check-edrawings")
        except Exception:
            self.artifact_state(owner, job_id, "edrawings", "failed")
            raise
        self.artifact_state(owner, job_id, "edrawings", "ready")

    def write_format(self, owner, job_id, fmt):
        folder = self.state / job_id
        error = None
        try:
            current = self.checked(self.get(job_id, owner))
            if not current or current["status"] not in READY or current.get("staleReason"):
                raise ValueError("Нужна актуальная готовая сборка")
            if fmt in ("edrawings", "edrawings-exe"):
                self.ensure_easm(owner, job_id, folder)
                if fmt == "edrawings-exe":
                    pending = folder / ("viewer-" + uuid.uuid4().hex + ".pending.exe")
                    try:
                        self.command(self.viewer_command(folder) + ["-PublishExe", str(pending)], folder, "publish-exe")
                        verify_viewer_exe(pending)
                        pending.replace(folder / FORMATS[fmt])
                    finally:
                        pending.unlink(missing_ok=True)
            else:
                snapshot = folder / "snapshot"
                if not any(snapshot.rglob("PumpStation.SLDASM")):
                    raise RuntimeError("Файл проверенной сборки отсутствует.")
                temp = folder / "project.pending.zip"
                with zipfile.ZipFile(temp, "w", zipfile.ZIP_DEFLATED) as archive:
                    for file in snapshot.rglob("*"):
                        if file.is_file():
                            archive.write(file, file.relative_to(snapshot))
                    for name in ("report.json", "request.json", "verification.json"):
                        archive.write(folder / name, "export/" + name)
                    for name in ("import-diagnostics.json", "bill-of-materials.json", "bill-of-materials.csv"):
                        if (folder / name).is_file(): archive.write(folder / name, "export/" + name)
                temp.replace(folder / "project.zip")
            if not (folder / FORMATS[fmt]).stat().st_size:
                raise ValueError("Пустой файл экспорта")
        except Exception as exc:
            error = str(exc)
        self.artifact_state(owner, job_id, fmt, "failed" if error else "ready", error)


def handler(jobs, token):
    class Handler(BaseHTTPRequestHandler):
        def json(self, value, status=200):
            body = json.dumps(value, ensure_ascii=False).encode()
            self.send_response(status); self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body))); self.send_header("Cache-Control", "no-store"); self.end_headers(); self.wfile.write(body)

        def owner(self):
            if not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + token):
                self.json({"error": "Unauthorized"}, 401); return None
            owner = self.headers.get("X-Cad-Owner", "")
            if not owner or len(owner) > 240:
                self.json({"error": "Unauthorized"}, 401); return None
            return owner

        def do_POST(self):
            owner = self.owner()
            if owner is None: return
            export = re.fullmatch(r"/v1/jobs/([a-f0-9-]{36})/export/(solidworks|edrawings|edrawings-exe)", self.path)
            if self.path != "/v1/jobs" and not export: self.json({"error": "Not found"}, 404); return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= MAX_BYTES:
                    self.json({"error": "Недопустимый размер компоновки"}, 413); return
                self.connection.settimeout(20)
                payload = json.loads(self.rfile.read(length))
                job = jobs.export(owner, export[1], export[2], payload.get("snapshotKey")) if export else jobs.submit(owner, payload)
                self.json({"job": job}, 202)
            except LookupError:
                self.json({"error": "Задание не найдено"}, 404)
            except (ValueError, TypeError, KeyError):
                # Validation messages contain no paths or secrets.
                error = sys.exception()
                self.json({"error": str(error)}, 400)
            except Exception:
                self.json({"error": "Ошибка очереди сборки"}, 500)

        def do_GET(self):
            owner = self.owner()
            if owner is None: return
            url = urlparse(self.path)
            if url.path == "/v1/jobs":
                project = parse_qs(url.query).get("projectId", [""])[0]
                if not project or len(project) > 240: self.json({"error": "Не указан проект"}, 400); return
                self.json({"job": jobs.project_status(owner, project)}); return
            match = re.fullmatch(r"/v1/jobs/([a-f0-9-]{36})/download", url.path)
            job = jobs.get(match[1], owner) if match else None
            if not job: self.json({"error": "Задание не найдено"}, 404); return
            query = parse_qs(url.query)
            fmt = query.get("format", [job.get("format")])[0]
            if job.get("snapshotKey"):
                if job["status"] not in READY or query.get("snapshotKey", [""])[0] != job["snapshotKey"] or jobs.checked(job).get("staleReason"):
                    self.json({"error": "Требуется актуальная сборка"}, 409); return
            elif job["status"] != "completed" or fmt != job.get("format"):
                self.json({"error": "Файл ещё не готов"}, 409); return
            filenames = {**FORMATS, "report": "report.json"}
            if fmt not in filenames:
                self.json({"error": "Неизвестный формат"}, 400); return
            path = jobs.state / job["id"] / filenames[fmt]
            with jobs.lock:
                if fmt != "report":
                    current = jobs.get(job["id"], owner)
                    status = current.get("artifacts", {}).get(fmt)
                    if status == "expired":
                        self.json({"error": EXPORT_EXPIRED_MESSAGE}, 410); return
                    if current.get("snapshotKey") and status != "ready":
                        self.json({"error": "Файл ещё не готов"}, 409); return
                if not path.is_file(): self.json({"error": "Файл результата отсутствует"}, 404); return
                stream = path.open("rb")
            with stream:
                self.send_response(200)
                mime = {"solidworks": "application/zip", "edrawings": "application/octet-stream", "edrawings-exe": "application/octet-stream", "report": "application/json"}
                self.send_header("Content-Type", mime[fmt])
                self.send_header("Content-Length", str(os.fstat(stream.fileno()).st_size)); self.end_headers()
                try:
                    while chunk := stream.read(1024 * 1024): self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError): pass
    return Handler


class CadExportServer(ThreadingHTTPServer):
    def __init__(self, address, jobs, token):
        super().__init__(address, handler(jobs, token))
        self.jobs = jobs
        self.next_cleanup = 0

    def service_actions(self):
        now = time.monotonic()
        if now >= self.next_cleanup:
            self.next_cleanup = now + EXPORT_CLEANUP_INTERVAL_SECONDS
            try:
                self.jobs.expire_exports()
            except (OSError, sqlite3.Error):
                logging.exception("CAD export cleanup will be retried")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1"); parser.add_argument("--port", type=int, default=8767)
    parser.add_argument("--root", type=Path, required=True); parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--runner", type=Path, required=True); parser.add_argument("--template", type=Path, required=True)
    parser.add_argument("--part-template", type=Path)
    parser.add_argument("--timeout", type=int, default=1800, help="Seconds without forward progress")
    parser.add_argument("--max-runtime", type=int, default=14400, help="Absolute safety limit per stage in seconds")
    args = parser.parse_args()
    token = os.environ.get("CAD_EXPORT_TOKEN", "")
    if len(token) < 24: parser.error("Задайте CAD_EXPORT_TOKEN длиной не менее 24 символов")
    if not args.runner.is_file() or not args.template.is_file(): parser.error("Не найден исполнитель или шаблон сборки")
    if args.part_template and not args.part_template.is_file(): parser.error("Не найден шаблон детали")
    jobs = Jobs(args.state, args.root, args.runner, args.template, timeout=args.timeout, part_template=args.part_template, max_runtime=args.max_runtime)
    server = CadExportServer((args.host, args.port), jobs, token)
    try: server.serve_forever()
    finally: server.server_close(); jobs.close()


if __name__ == "__main__": main()
