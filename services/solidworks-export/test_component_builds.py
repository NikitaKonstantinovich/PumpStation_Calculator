"""Queue/cache contract tests. No SOLIDWORKS process is started."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent


def module(name):
    spec = importlib.util.spec_from_file_location("components_" + name, HERE / f"{name}.py")
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


server, prepare = module("server"), module("prepare")


def request(project="station-1", kind="insertion", missing=False, count=2):
    local = [dict(id=f"piece-{i+1}", name=f"Труба {i+1}", hidden=False,
                  transform=prepare.IDENTITY[:9]+[i/10, 0, 0]+prepare.IDENTITY[12:],
                  geometry=dict(kind="unavailable" if missing and i else "tube", outerMm=60,
                                innerMm=54, lengthMm=100+i)) for i in range(count)]
    parts, occurrences = [], []
    for index in range(2):
        pose = [0,1,0,-1,0,0,0,0,1,index+1,.4,.5,1,0,0,0]
        owner = dict(id=f"{project}-node-{index}", name="Узел", kind=kind, transform=pose)
        ids = []
        for part in local:
            target = dict(part, id=f'{owner["id"]}-{part["id"]}', subassembly=owner,
                          transform=prepare.compose_transform(pose, part["transform"]))
            parts.append(target)
            ids.append(target["id"])
        occurrences.append(dict(id=owner["id"], partIds=ids))
    return dict(requestId=project, snapshotKey=hashlib.sha256(project.encode()).hexdigest(),
                manifest=dict(version=1, projectId=project, projectName=project, warnings=[],
                              coordinates="right-handed-z-up-mm", transformConvention="solidworks-row-axes-metres", instances=parts),
                componentBuilds=[dict(kind=kind, name="Узел", snapshotKey="a"*64,
                                      instances=local, warnings=[], occurrences=occurrences)])


class FixtureJobs(server.Jobs):
    def __init__(self, state):
        self.native_runs = []
        self.missing_lengths, self.unavailable_ids, self.runner_omitted_ids = set(), set(), set()
        self.omission_reason = "Нет модели"
        super().__init__(state, state, "fixture-runner.exe", "fixture.asmdot")
        self.source = self.state / "source.step"
        if not self.source.exists():
            self.source.write_bytes(b"revision-1")

    def command(self, cmd, folder, stage):
        if stage == "prepare":
            parts = server.read_json(folder / "request.json")["manifest"]["instances"]
            resolved, omitted = [], []
            for part in parts:
                if part["geometry"]["kind"] == "unavailable" or part["geometry"].get("lengthMm") in self.missing_lengths or part["id"] in self.unavailable_ids:
                    omitted.append(dict(id=part["id"], code="unsupported_geometry", reason=self.omission_reason))
                else:
                    geometry = json.dumps(part["geometry"], sort_keys=True).encode()
                    resolved.append(dict(part, detailName=prepare.canonical_label(part, part["geometry"]),
                                         documentKey=hashlib.sha256(geometry).hexdigest()))
            (folder / "resolved.json").write_text(json.dumps(dict(instances=resolved, omissions=omitted)), encoding="utf8")
            (folder / "sources.json").write_text(json.dumps({str(self.source):hashlib.sha256(self.source.read_bytes()).hexdigest()}), encoding="utf8")
        elif stage == "solidworks":
            payload = server.read_json(folder / "request.json")
            resolved = server.read_json(folder / "resolved.json")
            self.native_runs.append((payload["manifest"]["projectId"], resolved.get("cachedSubassemblies", [])))
            snapshot = folder / "snapshot"
            snapshot.mkdir()
            (snapshot / "PumpStation.SLDASM").write_bytes(b"native fixture " + folder.name.encode())
            (snapshot / "pipe.SLDPRT").write_bytes(b"native dependency")
            included = [part for part in resolved["instances"] if part["id"] not in self.runner_omitted_ids]
            omitted = [dict(id=part["id"], code="import_error", reason="Native import failed") for part in resolved["instances"] if part["id"] in self.runner_omitted_ids]
            (folder / "verification.json").write_text(json.dumps(dict(instances=included)), encoding="utf8")
            (folder / "runner-omissions.json").write_text(json.dumps(omitted), encoding="utf8")
            (folder / "reused-components.json").write_text(json.dumps([item["id"] for item in resolved.get("cachedSubassemblies", [])]), encoding="utf8")
        else:
            raise AssertionError(f"Unexpected native stage: {stage}")


class ComponentBuildTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.jobs = FixtureJobs(self.temp.name)

    def tearDown(self):
        self.jobs.close()
        self.temp.cleanup()

    def submit(self, payload, owner="alice"):
        job = self.jobs.submit(owner, payload)
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        result = self.jobs.get(job["id"], owner)
        self.assertEqual(result["status"], "completed", result)
        return result

    def test_builds_once_before_project_reuses_across_projects_and_persists_after_restart(self):
        first = self.submit(request())
        self.assertEqual(len(self.jobs.native_runs), 2)
        self.assertTrue(self.jobs.native_runs[0][0].startswith("cad-component/insertion/"))
        self.assertEqual(len(self.jobs.native_runs[1][1]), 2)
        child_id = first["componentBuilds"][0]["id"]
        child_folder = self.jobs.state / child_id
        index_before = (child_folder / "snapshot-index.json").read_bytes()
        second = self.submit(request("station-2"))
        self.assertEqual(second["componentBuilds"][0]["id"], child_id)
        self.assertEqual(len(self.jobs.native_runs), 3)
        self.assertEqual((child_folder / "snapshot-index.json").read_bytes(), index_before)
        self.jobs.close()
        self.jobs = FixtureJobs(self.temp.name)
        third = self.submit(request("station-3"))
        self.assertEqual(third["componentBuilds"][0]["id"], child_id)
        self.assertEqual(len(self.jobs.native_runs), 1)
        # A ready component can be exported again without opening SOLIDWORKS.
        self.jobs.export("alice", child_id, "solidworks", "a"*64)
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        self.assertEqual(self.jobs.get(child_id, "alice")["artifacts"]["solidworks"], "ready")
        self.assertEqual(len(self.jobs.native_runs), 1)
        with patch.object(server.time, "time", return_value=server.time.time()+server.EXPORT_RETENTION_SECONDS+1):
            self.jobs.expire_exports()
        self.assertTrue((child_folder / "snapshot/PumpStation.SLDASM").is_file())
        self.assertFalse((child_folder / "project.zip").exists())
        self.jobs.export("alice", child_id, "solidworks", "a"*64)
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        self.assertEqual(self.jobs.get(child_id, "alice")["artifacts"]["solidworks"], "ready")

    def test_other_owner_builds_its_own_native_component(self):
        first = self.submit(request())
        second = self.submit(request("station-2"), "bob")
        self.assertNotEqual(first["componentBuilds"][0]["id"], second["componentBuilds"][0]["id"])
        self.assertEqual(len(self.jobs.native_runs), 4)
        self.assertIsNone(self.jobs.get(first["componentBuilds"][0]["id"], "bob"))

    def test_queued_manual_component_is_claimed_inline_and_callback_does_not_rebuild(self):
        release, entered = threading.Event(), threading.Event()
        def block():
            entered.set()
            release.wait(10)
        self.jobs.executor.submit(block)
        entered.wait(5)
        try:
            parent = self.jobs.submit("alice", request())
            standalone = self.jobs.submit("alice", server.component_payload(request()["componentBuilds"][0], "manual"))
        finally:
            release.set()
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        self.assertEqual(self.jobs.get(parent["id"], "alice")["componentBuilds"][0]["id"], standalone["id"])
        self.assertEqual(self.jobs.get(standalone["id"], "alice")["status"], "completed")
        self.assertEqual(len(self.jobs.native_runs), 2)

    def test_running_manual_component_completes_before_queued_parent_and_is_reused(self):
        release, entered = threading.Event(), threading.Event()
        command = self.jobs.command
        def block_child(cmd, folder, stage):
            if stage == "solidworks" and server.read_json(folder / "request.json")["manifest"]["projectId"].startswith("cad-component/"):
                entered.set()
                release.wait(10)
            command(cmd, folder, stage)
        self.jobs.command = block_child
        standalone = self.jobs.submit("alice", server.component_payload(request()["componentBuilds"][0], "manual"))
        entered.wait(5)
        try:
            self.assertEqual(self.jobs.get(standalone["id"], "alice")["status"], "building")
            parent = self.jobs.submit("alice", request())
        finally:
            release.set()
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        self.assertEqual(self.jobs.get(parent["id"], "alice")["componentBuilds"][0]["id"], standalone["id"])
        self.assertEqual(len(self.jobs.native_runs), 2)

    def test_source_changes_and_corrupt_native_dependencies_force_new_child(self):
        first = self.submit(request())
        old_id = first["componentBuilds"][0]["id"]
        self.jobs.source.write_bytes(b"revision-2")
        self.assertIn("staleReason", self.jobs.checked(self.jobs.get(old_id, "alice")))
        second = self.submit(request("station-2"))
        second_id = second["componentBuilds"][0]["id"]
        self.assertNotEqual(old_id, second_id)
        (self.jobs.state / second_id / "snapshot/pipe.SLDPRT").write_bytes(b"corrupt dependency")
        with self.assertRaises(ValueError):
            self.jobs.export("alice", second_id, "solidworks", "a"*64)
        third = self.submit(request("station-3"))
        self.assertNotEqual(third["componentBuilds"][0]["id"], second_id)
        self.assertEqual(len(self.jobs.native_runs), 6)

    def test_four_component_kinds_use_the_same_native_contract(self):
        for index, kind in enumerate(("collector", "insertion", "channel-frame", "frame")):
            result = self.submit(request(f"station-{index}", kind))
            self.assertEqual(result["componentBuilds"][0]["kind"], kind)
            self.assertEqual(len(result["componentBuilds"][0]["reusedOccurrences"]), 2)

    def test_missing_child_geometry_keeps_project_partial_and_limits_references_to_included_parts(self):
        p = request(missing=True)
        job = self.jobs.submit("alice", p)
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        result = self.jobs.get(job["id"], "alice")
        self.assertEqual((result["status"], result["completed"], result["total"]), ("partial", 2, 4))
        self.assertEqual(result["componentBuilds"][0]["status"], "partial")
        self.assertEqual(len(result["componentBuilds"][0]["reusedOccurrences"]), 2)
        self.assertEqual(self.jobs.native_runs[1][1][0]["references"], {"piece-1":"station-1-node-0-piece-1"})
        self.assertEqual(self.jobs.db.execute("SELECT count(*) FROM component_models").fetchone()[0], 0)

    def test_partial_six_of_seven_is_reused_across_projects_then_rebuilt_when_source_appears(self):
        self.jobs.missing_lengths = {106}
        def submit_partial(p):
            queued = self.jobs.submit("alice", p)
            self.jobs.executor.submit(lambda: None).result(timeout=10)
            result = self.jobs.get(queued["id"], "alice")
            self.assertEqual((result["status"], result["completed"], result["total"]), ("partial", 12, 14), result)
            self.assertEqual(len(result["componentBuilds"][0]["reusedOccurrences"]), 2)
            return result
        first = submit_partial(request(count=7))
        second = submit_partial(request("station-2", count=7))
        child_id = first["componentBuilds"][0]["id"]
        self.assertEqual(second["componentBuilds"][0]["id"], child_id)
        self.assertEqual(len(self.jobs.native_runs), 3)
        self.assertEqual(len(self.jobs.native_runs[-1][1][0]["references"]), 6)
        self.jobs.missing_lengths.clear()
        third = self.submit(request("station-3", count=7))
        self.assertNotEqual(third["componentBuilds"][0]["id"], child_id)
        self.assertEqual(third["completed"], 14)
        self.assertEqual(len(self.jobs.native_runs), 5)

    def test_partial_cache_requires_the_same_omission_reason_and_retries_native_omissions(self):
        self.jobs.missing_lengths = {101}
        first = self.jobs.submit("alice", request())
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        first_child = self.jobs.get(first["id"], "alice")["componentBuilds"][0]["id"]
        self.jobs.omission_reason = "Source version is no longer available"
        second = self.jobs.submit("alice", request("station-2"))
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        self.assertNotEqual(self.jobs.get(second["id"], "alice")["componentBuilds"][0]["id"], first_child)
        self.jobs.missing_lengths.clear()
        self.jobs.runner_omitted_ids = {"piece-2"}
        third = self.submit(request("station-3"))
        fourth = self.submit(request("station-4"))
        self.assertEqual(third["componentBuilds"][0]["status"], "partial")
        self.assertEqual(third["componentBuilds"][0]["reusedOccurrences"], [])
        self.assertNotEqual(third["componentBuilds"][0]["id"], fourth["componentBuilds"][0]["id"])

    def test_mixed_availability_reuses_only_compatible_occurrence(self):
        self.jobs.missing_lengths = {101}
        first = self.jobs.submit("alice", request())
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        first_child = self.jobs.get(first["id"], "alice")["componentBuilds"][0]["id"]
        self.jobs.missing_lengths.clear()
        self.jobs.unavailable_ids = {"station-2-node-1-piece-2"}
        second = self.jobs.submit("alice", request("station-2"))
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        result = self.jobs.get(second["id"], "alice")
        self.assertEqual((result["status"], result["completed"]), ("partial", 3))
        self.assertNotEqual(result["componentBuilds"][0]["id"], first_child)
        self.assertEqual(result["componentBuilds"][0]["reusedOccurrences"], ["station-2-node-0"])

    def test_mapping_rejects_a_physically_different_project_part(self):
        p = request()
        p["manifest"]["instances"][0]["geometry"] = dict(kind="tube", outerMm=600, innerMm=54, lengthMm=100)
        result = self.submit(p)
        self.assertEqual(result["componentBuilds"][0]["reusedOccurrences"], ["station-1-node-1"])

    def test_entirely_omitted_project_still_records_failed_component_attempt(self):
        p = request()
        for part in p["manifest"]["instances"] + p["componentBuilds"][0]["instances"]:
            part["geometry"] = dict(kind="unavailable")
        job = self.jobs.submit("alice", p)
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        result = self.jobs.get(job["id"], "alice")
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["componentBuilds"][0]["status"], "failed")
        self.assertEqual(self.jobs.native_runs, [])

    def test_queued_export_checks_source_freshness_again_before_writing(self):
        result = self.submit(request())
        child_id = result["componentBuilds"][0]["id"]
        release, entered = threading.Event(), threading.Event()
        def block():
            entered.set()
            release.wait(10)
        self.jobs.executor.submit(block)
        entered.wait(5)
        try:
            self.jobs.export("alice", child_id, "solidworks", "a"*64)
            self.jobs.source.write_bytes(b"changed after export was queued")
        finally:
            release.set()
        self.jobs.executor.submit(lambda: None).result(timeout=10)
        child = self.jobs.get(child_id, "alice")
        self.assertEqual(child["artifacts"]["solidworks"], "failed")
        self.assertFalse((self.jobs.state / child_id / "project.zip").exists())

    def test_plan_rejects_duplicate_owner_wrong_order_length_and_nested_children(self):
        for change in (lambda p:p["componentBuilds"][0]["occurrences"].append(copy.deepcopy(p["componentBuilds"][0]["occurrences"][0])),
                       lambda p:p["componentBuilds"][0]["occurrences"][0]["partIds"].pop(),
                       lambda p:p["componentBuilds"][0]["instances"][0].update(subassembly=p["manifest"]["instances"][0]["subassembly"]),
                       lambda p:p["componentBuilds"][0].pop("instances")):
            p = copy.deepcopy(request())
            change(p)
            with self.assertRaises(ValueError):
                server.validate(p)

    def test_labels_and_geometry_are_independent_of_parent_ids_and_order(self):
        part = dict(name="Кран LD Pride DN15 · сгон вставки · pump-1-CNP:CDM:1100-0")
        self.assertEqual(prepare.canonical_label(part, dict(kind="native")), "Кран LD Pride DN15")
        original = dict(kind="channel-member", owner="frame-a", member=dict(id="rail-a", start=0, end=1234.567),
                        holes=[dict(memberId="rail-a", id="h2", x=20), dict(memberId="rail-a", id="h1", x=10)])
        child = dict(original, owner="frame-b", member=dict(original["member"], id="member"),
                     holes=[dict(memberId="member", id="new1", x=10), dict(memberId="member", id="new2", x=20)])
        self.assertEqual(prepare.canonical_geometry(original), prepare.canonical_geometry(child))
        self.assertEqual(prepare.canonical_label(dict(name="Рама: швеллер"), dict(original, profile=dict(name="8П"))), "Швеллер 8П · L=1234,567 мм")


if __name__ == "__main__":
    unittest.main()
