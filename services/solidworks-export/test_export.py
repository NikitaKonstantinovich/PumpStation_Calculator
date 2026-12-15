import json
import hashlib
import os
import zipfile
import importlib.util
from pathlib import Path
import tempfile
import shutil
import subprocess
import sys
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from http.server import ThreadingHTTPServer

HERE = Path(__file__).resolve().parent
LIBRARY_ROOT = next((p for p in HERE.parents if (p / "Equipment").is_dir() and (p / "frontend/scripts/model_assets.py").is_file()), HERE.parents[2])


def module(name):
    spec = importlib.util.spec_from_file_location("cad_" + name, HERE / (name + ".py"))
    result = importlib.util.module_from_spec(spec); spec.loader.exec_module(result)
    return result


server, prepare = module("server"), module("prepare")


def payload():
    return dict(requestId="request-1", snapshotKey="a"*64, manifest=dict(version=1, projectId="p", projectName="Test",
        coordinates="right-handed-z-up-mm", transformConvention="solidworks-row-axes-metres", warnings=[],
        instances=[dict(id="part", name="Fixture", hidden=False, transform=[1,0,0,0,1,0,0,0,1,1,.2,.3,1,0,0,0], geometry={"kind":"tube","outerMm":60,"innerMm":54,"lengthMm":100})]))


class ComponentReuseTests(unittest.TestCase):
    def test_catalogue_reuses_only_matching_complete_models_for_same_account(self):
        pose = [0,1,0,-1,0,0,0,0,1,2,.4,1,1,0,0,0]
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            jobs = server.Jobs(state, state, state/"runner.exe", state/"template")
            try:
                model = state / "saved"
                (model/"snapshot").mkdir(parents=True)
                (model/"snapshot/PumpStation.SLDASM").write_bytes(b"CAD")
                original = dict(id="piece-1", detailName="Труба", documentKey="geometry", transform=prepare.IDENTITY)
                (model/"resolved.json").write_text(json.dumps(dict(instances=[original])), encoding="utf8")
                (model/"sources.json").write_text("{}", encoding="utf8")
                (model/"verification.json").write_text(json.dumps(dict(instances=[{"id":"piece-1"}])), encoding="utf8")
                signature = server.component_layout("insertion", [original])[0]
                jobs.db.execute("INSERT INTO component_models VALUES(?,?,?)", ("alice", signature, "saved"))
                node = dict(id="insert", name="Вставка", kind="insertion", transform=pose)
                placed = dict(original, id="next-project-piece", transform=pose, subassembly=node, hidden=True)
                reuse, = jobs.reusable_components("alice", [placed], [placed])
                self.assertEqual(reuse["references"], {"piece-1":"next-project-piece"})
                self.assertEqual(jobs.reusable_components("bob", [placed], [placed]), [])
                changed = dict(placed, documentKey="different")
                self.assertEqual(jobs.reusable_components("alice", [changed], [changed]), [])
                missing = dict(placed, id="omitted")
                self.assertEqual(jobs.reusable_components("alice", [placed, missing], [placed]), [])
                (model/"verification.json").write_text('{"instances":[]}', encoding="utf8")
                self.assertEqual(jobs.reusable_components("alice", [placed], [placed]), [])
            finally:
                jobs.close()


class FrameRegistryTests(unittest.TestCase):
    def test_evr_surface_permission_follows_the_checked_step_across_releases(self):
        assets = Mock(load_library=Mock(return_value={}), file_hash=lambda path: hashlib.sha256(path.read_bytes()).hexdigest())
        with tempfile.TemporaryDirectory() as tmp, patch.object(prepare, "model_assets", return_value=assets):
            root = Path(tmp)
            service = root / "release/cad-service/prepare.py"
            data = service.with_name("data")
            data.mkdir(parents=True)
            source = root / "Equipment/Pumps/EVR20-2.step"
            source.parent.mkdir(parents=True)
            source.write_bytes(b"fixture for a registered Aquastrong STEP")
            profile = dict(source=source.relative_to(root).as_posix(), sourceHash=assets.file_hash(source), surfaceReference=True)
            registry = data / "evr-cad-models.json"
            job = root / "job"
            job.mkdir()
            request = payload()
            instance = request["manifest"]["instances"][0]
            instance.update(geometry=dict(kind="native", source=profile["source"], hash=profile["sourceHash"]), surfaceReference=True)
            (job / "request.json").write_text(json.dumps(request), encoding="utf8")
            with patch.object(prepare, "__file__", str(service)):
                for allowed in (True, False):
                    profile["surfaceReference"] = allowed
                    registry.write_text(json.dumps({"models":{"AQUASTRONG:EVR:EVR20-2":{"profile":profile}}}), encoding="utf8")
                    prepare.prepare(root, job)
                    report = json.loads((job / "resolved.json").read_bytes())
                    self.assertEqual(report["omissions"], [])
                    resolved, = report["instances"]
                    self.assertIs(resolved["surfaceReference"], allowed)
                    self.assertEqual(resolved["transform"], instance["transform"])
                source.write_bytes(b"another revision")
                prepare.prepare(root, job)
                self.assertEqual(json.loads((job / "resolved.json").read_bytes())["omissions"][0]["code"], "source_changed")

    def test_all_mh_steps_are_registered_without_an_installed_model_index(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(prepare, "model_assets") as assets:
            root = Path(temp)
            assets.return_value.load_library.return_value = {}
            data = HERE.parents[1] / "data"
            factory = json.loads((data / "onis-mh-factory-models.json").read_bytes())["models"]
            prepared = json.loads((data / "prepared-pump-cad-models.json").read_bytes())["models"]
            expected = {(m["profile"]["source"], m["profile"]["sourceHash"]) for m in (prepared | factory).values()
                        if m["manufacturer"] == "ONIS" and m["series"] == "MH"}
            self.assertEqual(len(expected), 37)
            registered = {(entry["source"], entry["sourceHash"]) for entry in prepare.library(root)}
            self.assertTrue(expected.issubset(registered))

    def test_threaded_valve_registry_uses_cad_path_hash_and_preserves_world_pose(self):
        assets = Mock(load_library=Mock(return_value={}), file_hash=lambda path: hashlib.sha256(path.read_bytes()).hexdigest())
        with tempfile.TemporaryDirectory() as temp, patch.object(prepare, "model_assets", return_value=assets):
            root = Path(temp)
            service = root / "release/cad-service/prepare.py"
            registry = service.with_name("data") / "threaded-line-mounts.json"
            registry.parent.mkdir(parents=True)
            native = root / "Equipment/Valves/LD-DN50.step"
            native.parent.mkdir(parents=True)
            native.write_bytes(b"verified supplier STEP")
            row = dict(equipmentId="valve-50", source="Catalogue provenance, not a filename", cadPath=native.relative_to(root).as_posix(), meshHash=assets.file_hash(native), position=[57,0,0], rotation=[0,0,-90])
            previous = native.with_name("LD-DN50-previous.step")
            previous.write_bytes(b"previous supplier STEP")
            row["previousGeometry"] = dict(source=previous.relative_to(root).as_posix(), sourceHash=assets.file_hash(previous))
            registry.write_text(json.dumps([row]), encoding="utf8")
            part = payload()["manifest"]["instances"][0]
            part = dict(part, equipmentId=row["equipmentId"], geometry=dict(kind="native", hash=row["meshHash"], source=row["cadPath"]))
            old = dict(part, id="previous-1", geometry=dict(kind="native", hash=row["previousGeometry"]["sourceHash"], source=row["previousGeometry"]["source"]))
            job = root / "job"; job.mkdir()
            (job / "request.json").write_text(json.dumps(dict(manifest=dict(instances=[part, old]))), encoding="utf8")
            with patch.object(prepare, "__file__", str(service)):
                prepare.prepare(root, job)
                result = json.loads((job / "resolved.json").read_bytes())
                self.assertEqual(result["omissions"], [])
                self.assertEqual(result["instances"][0]["sourceFile"], row["cadPath"])
                self.assertEqual(result["instances"][1]["sourceFile"], row["previousGeometry"]["source"])
                self.assertEqual(result["instances"][0]["transform"], part["transform"])
                native.write_bytes(b"changed source")
                prepare.prepare(root, job)
                self.assertEqual(json.loads((job / "resolved.json").read_bytes())["omissions"][0]["code"], "source_changed")

    def test_spring_washer_label_keeps_its_standard_without_rejecting_geometry(self):
        g = dict(kind="tube", lengthMm=2.2, outerMm=18.1, innerMm=10.2, hardware="spring-washer", nominalMm=10)
        self.assertEqual(prepare.canonical_label(dict(name="Гровер М10 DIN 127 B", parameters={}), g), "Гровер DIN 127 M10")

    def test_support_native_models_resolve_all_instances_and_recheck_the_source(self):
        assets = Mock(load_library=Mock(return_value={}), file_hash=lambda path: hashlib.sha256(path.read_bytes()).hexdigest())
        with tempfile.TemporaryDirectory() as temp, patch.object(prepare, "model_assets", return_value=assets):
            root = Path(temp)
            service = root / "release/cad-service/prepare.py"
            registry = service.with_name("data") / "frame-support-models.json"
            registry.parent.mkdir(parents=True)
            native = root / "Equipment/Fasteners/3D/Виброопоры/Виброопора EC 70х60 А М10.SLDPRT"
            native.parent.mkdir(parents=True)
            native.write_bytes(b"verified native vibration support")
            row = dict(equipmentId="frame-support-6", source=native.relative_to(root).as_posix(), sourceHash=assets.file_hash(native))
            registry.write_text(json.dumps([row]), encoding="utf8")
            part = payload()["manifest"]["instances"][0]
            instances = [dict(part, id=f"support-{i}", geometry=dict(kind="native", hash=row["sourceHash"]),
                              transform=part["transform"][:9]+[i/10,.2,.3]+part["transform"][12:]) for i in range(8)]
            instances.append(dict(part, id="unregistered", geometry=dict(kind="native", hash="f"*64, source=str(native))))
            job = root / "job"
            job.mkdir()
            (job / "request.json").write_text(json.dumps(dict(manifest=dict(instances=instances))), encoding="utf8")
            with patch.object(prepare, "__file__", str(service)):
                prepare.prepare(root, job)
                result = json.loads((job / "resolved.json").read_bytes())
                self.assertEqual(len(result["instances"]), 8)
                for actual, expected in zip(result["instances"], instances):
                    self.assertEqual(actual["sourceFile"], row["source"])
                    self.assertEqual(actual["sourceHash"], row["sourceHash"])
                    self.assertEqual(actual["transform"], expected["transform"])
                self.assertEqual(result["omissions"][0]["code"], "source_missing")
                self.assertEqual(len({p["documentKey"] for p in result["instances"]}), 1)
                native.write_bytes(b"changed CAD revision")
                prepare.prepare(root, job)
                changed = json.loads((job / "resolved.json").read_bytes())
                self.assertEqual(changed["instances"], [])
                self.assertEqual([p["code"] for p in changed["omissions"][:8]], ["source_changed"]*8)

    def test_catalogue_lookup_prefers_packaged_then_matching_checkout_then_installation(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            service = root / "frontend/work/release/services/solidworks-export/prepare.py"
            locations = [service.with_name("data"), service.parents[2]/"data", root/"frontend/data"]
            with patch.object(prepare, "__file__", str(service)):
                for folder in reversed(locations):
                    folder.mkdir(parents=True, exist_ok=True)
                    (folder/"frame-support-models.json").write_text("[]", encoding="utf8")
                    self.assertEqual(prepare.data_file(root, "frame-support-models.json"), folder/"frame-support-models.json")

    def test_native_frame_uses_verified_registry_and_rechecks_source_hash(self):
        assets = Mock(load_library=Mock(return_value={}), file_hash=lambda path: hashlib.sha256(path.read_bytes()).hexdigest())
        with tempfile.TemporaryDirectory() as temp, patch.object(prepare, "model_assets", return_value=assets):
            root = Path(temp)
            frame_dir = root / "Equipment/Frames/Generated/bent-410-v1"
            frame_dir.mkdir(parents=True)
            rows = []
            for name, verified in [("frame-410-900-5-red.SLDPRT", True), ("unverified.SLDPRT", False), ("changed.SLDPRT", True)]:
                part_file = frame_dir / name
                part_file.write_bytes(name.encode())
                rows.append(dict(native=name, nativeHash=assets.file_hash(part_file), verified=verified))
            (frame_dir / "manifest.json").write_text(json.dumps(rows), encoding="utf8")
            (frame_dir / "changed.SLDPRT").write_bytes(b"different source version")
            job = root / "job"
            job.mkdir()
            instance = payload()["manifest"]["instances"][0]
            request = {"manifest": {"instances": [dict(instance, id=str(i), geometry={"kind": "native", "hash": row["nativeHash"],
                "source": str(frame_dir / row["native"])}) for i, row in enumerate(rows)]}}
            (job / "request.json").write_text(json.dumps(request), encoding="utf8")
            prepare.prepare(root, job)
            result = json.loads((job / "resolved.json").read_bytes())
            part, = result["instances"]
            self.assertEqual(part["sourceFile"], "Equipment/Frames/Generated/bent-410-v1/frame-410-900-5-red.SLDPRT")
            self.assertEqual(part["sourceHash"], rows[0]["nativeHash"])
            self.assertEqual(part["transform"], instance["transform"])
            self.assertEqual([(item["id"], item["code"]) for item in result["omissions"]], [("1", "source_missing"), ("2", "source_changed")])


class ContractTests(unittest.TestCase):
    def test_export_retention_uses_per_file_ready_time_and_keeps_report_and_snapshot(self):
        with tempfile.TemporaryDirectory() as temp:
            jobs = server.Jobs(temp, HERE, "runner", "template")
            job_id = "00000000-0000-0000-0000-000000000001"
            try:
                folder = Path(temp) / job_id
                snapshot = folder / "snapshot" / "PumpStation.SLDASM"
                snapshot.parent.mkdir(parents=True)
                snapshot.write_bytes(b"assembly")
                for name in ("report.json", "request.json", "verification.json", "sources.json"):
                    (folder / name).write_text("{}", encoding="utf8")
                for filename in server.FORMATS.values():
                    (folder / filename).write_bytes(b"download")
                now = server.time.time()
                cutoff = now - server.EXPORT_RETENTION_SECONDS
                os.utime(folder / "assembly.easm", (cutoff - 1, cutoff - 1))
                job = dict(id=job_id, projectId="p", status="completed", snapshotKey="a"*64,
                           artifacts=dict.fromkeys(server.FORMATS, "ready"),
                           artifactReadyAt={"solidworks": cutoff, "edrawings-exe": cutoff + 1})
                jobs.db.execute("INSERT INTO jobs VALUES (?,?,?,?,?,?)", (job_id, "owner", "p", "req", "digest", json.dumps(job)))
                jobs.db.commit()
                with patch.object(server.time, "time", return_value=now):
                    with server.CadExportServer(("127.0.0.1", 0), jobs, "token") as http:
                        http.service_actions()
                        self.assertFalse((folder / "project.zip").exists())
                        self.assertFalse((folder / "assembly.easm").exists())
                        self.assertTrue((folder / "assembly.exe").is_file())
                        self.assertTrue(snapshot.is_file())
                        self.assertTrue((folder / "request.json").is_file())
                        ready = jobs.latest("owner", "p")
                        self.assertEqual(ready["status"], "completed")
                        self.assertEqual(ready["artifacts"], {"solidworks": "expired", "edrawings": "expired", "edrawings-exe": "ready"})
                        thread = threading.Thread(target=http.serve_forever, daemon=True)
                        thread.start()
                        try:
                            def request(fmt):
                                url = f"http://127.0.0.1:{http.server_port}/v1/jobs/{job_id}/download?format={fmt}&snapshotKey=" + job["snapshotKey"]
                                return urlopen(Request(url, headers={"Authorization": "Bearer token", "X-Cad-Owner": "owner"}), timeout=5)

                            with self.assertRaises(HTTPError) as error:
                                request("solidworks")
                            self.assertEqual(error.exception.code, 410)
                            error.exception.close()
                            with request("report") as response:
                                self.assertEqual(json.load(response), {})
                            jobs.export("owner", job_id, "solidworks", job["snapshotKey"])
                            jobs.executor.submit(lambda: None).result(timeout=5)
                            renewed = jobs.get(job_id, "owner")
                            self.assertEqual(renewed["artifactReadyAt"]["solidworks"], now)
                            with request("solidworks") as response:
                                self.assertTrue(response.read().startswith(b"PK"))
                        finally:
                            http.shutdown()
                            thread.join()
            finally:
                jobs.close()

    def test_expired_easm_is_kept_during_pending_export_and_retried_on_unlink_failure(self):
        with tempfile.TemporaryDirectory() as temp:
            jobs = server.Jobs(temp, HERE, "runner", "template")
            try:
                folder = Path(temp) / "job"
                folder.mkdir()
                easm = folder / "assembly.easm"
                easm.write_bytes(b"viewer input")
                now = server.time.time()
                job = dict(id="job", status="partial", artifacts={"edrawings": "ready", "edrawings-exe": "queued"},
                           artifactReadyAt={"edrawings": now - server.EXPORT_RETENTION_SECONDS - 1})
                jobs.db.execute("INSERT INTO jobs VALUES (?,?,?,?,?,?)", ("job", "owner", "p", "req", "digest", json.dumps(job)))
                jobs.db.commit()
                jobs.expire_exports()
                self.assertEqual(jobs.get("job", "owner")["artifacts"]["edrawings"], "expired")
                self.assertTrue(easm.is_file())
                jobs.artifact_state("owner", "job", "edrawings-exe", "failed")
                with patch.object(Path, "unlink", side_effect=PermissionError), self.assertLogs(level="WARNING"):
                    jobs.expire_exports()
                self.assertTrue(easm.is_file())
                jobs.expire_exports()
                self.assertFalse(easm.exists())
            finally:
                jobs.close()

    def test_release_catalogue_resolves_new_four_hole_pump_flange(self):
        with tempfile.TemporaryDirectory() as temp:
            work=Path(temp); script=work/"release/prepare.py";script.parent.mkdir()
            shutil.copyfile(HERE/"prepare.py",script)
            data_dir=script.parent/"data";data_dir.mkdir()
            catalogue=json.loads((HERE.parents[1]/"data/stamped-loose-flanges.json").read_bytes())
            (data_dir/"stamped-loose-flanges.json").write_text(json.dumps(catalogue),encoding="utf8")
            row=catalogue["catalog"]["фланцы-006-r0116:4-hole"];stock=catalogue["parts"][row["model"]]
            data=payload();data["manifest"]["instances"][0].update(equipmentId="фланцы-006-r0116:4-hole",geometry=dict(kind="flange",stampedHash=stock["sourceHash"],**stock["dimensions"]))
            job=work/"job";job.mkdir();(job/"request.json").write_text(json.dumps(data),encoding="utf8")
            result=subprocess.run([sys.executable,"-I",str(script),"--root",str(LIBRARY_ROOT),"--job",str(job)],capture_output=True)
            self.assertEqual(result.returncode,0,result.stderr)
            resolved=json.loads((job/"resolved.json").read_bytes())
            self.assertEqual(resolved["omissions"],[])
            self.assertEqual(resolved["instances"][0]["sourceHash"],stock["sourceHash"])

    def test_purchased_cad_quality_warning_is_visible_without_losing_the_instance(self):
        class FixtureJobs(server.Jobs):
            def command(self,cmd,folder,stage):
                parts=server.read_json(folder/"request.json")["manifest"]["instances"]
                if stage=="prepare":
                    (folder/"resolved.json").write_text(json.dumps(dict(instances=parts,omissions=[])))
                    (folder/"sources.json").write_text("{}")
                elif stage=="solidworks":
                    (folder/"snapshot").mkdir()
                    (folder/"snapshot/PumpStation.SLDASM").write_bytes(b"verified native fixture")
                    (folder/"verification.json").write_text(json.dumps(dict(instances=parts)))
                    (folder/"import-diagnostics.json").write_text(json.dumps([dict(name="Затвор",warning="Поверхностное тело сохранено")]))
        with tempfile.TemporaryDirectory() as temp:
            jobs=FixtureJobs(temp,HERE,"runner","template")
            try:
                submitted=jobs.submit("owner",payload());jobs.executor.submit(lambda:None).result()
                job=jobs.get(submitted["id"],"owner")
                self.assertEqual((job["status"],job["completed"],job["omissions"]),("completed",1,[]))
                self.assertIn("Затвор: Поверхностное тело сохранено",job["warnings"])
                self.assertIn("замечания",job["stage"])
                self.assertEqual(server.read_json(Path(temp)/job["id"]/"report.json")["warnings"],job["warnings"])
            finally:jobs.close()

    def test_document_identity_ignores_location_but_preserves_execution(self):
        part=dict(path="shared.step",sourceHash="a"*64,configuration="M16x80",name="Болт M16x80 DIN933 Ц 8,8 для левой стойки")
        key=prepare.document_key(part)
        self.assertEqual(key,prepare.document_key({**part,"name":"Болт M16x80 DIN 933 Ц 8.8 для правой стойки"}))
        for patch in [dict(name="Болт M16x80 DIN933 Ц 10,9"),dict(material="aisi304"),dict(configuration="M16x90"),dict(coating="black"),dict(sourceHash="b"*64),dict(name="Болт M16x80 DIN931 Ц 8.8")]:
            self.assertNotEqual(key,prepare.document_key({**part,**patch}))
        label=prepare.canonical_label(part,dict(kind="rod",hardware="bolt",nominalMm=16,lengthMm=80))
        self.assertEqual(label,"Болт DIN 933 M16×80 · 8.8 · Ц")
        rivet={**part,"name":"Гайка-заклёпка RIVKLE 34355080130 M8 для левой стойки"}
        self.assertEqual(prepare.document_key(rivet),prepare.document_key({**rivet,"name":rivet["name"].replace("левой","правой")}))
        self.assertNotEqual(prepare.document_key(rivet),prepare.document_key({**rivet,"name":rivet["name"].replace("34355080130","34355080131")}))

    def test_subassembly_pose_is_validated_and_cannot_disagree_between_children(self):
        data=payload();part=data["manifest"]["instances"][0]
        part["subassembly"]=dict(id="collector",name="Коллектор",transform=list(prepare.IDENTITY))
        server.validate(data)
        part["subassembly"]["transform"][0]=2
        with self.assertRaises(ValueError):server.validate(data)
        part["subassembly"]["transform"][0]=1
        clone=json.loads(json.dumps(part));clone["id"]="another";clone["subassembly"]["transform"][9]=1
        data["manifest"]["instances"].append(clone)
        with self.assertRaises(ValueError):server.validate(data)

    def test_saddles_share_local_geometry_but_not_different_radius_or_thread(self):
        main=dict(lengthMm=900,outerMm=114.3,innerMm=108.3)
        branch=dict(id="one",name="Патрубок 1",origin=[100,0,0],axis=[0,1,0],endMm=120,outerMm=60.3,innerMm=54.3)
        a,ta=prepare.canonical_geometry(dict(kind="collector-branch",main=main,branch=branch))
        b,tb=prepare.canonical_geometry(dict(kind="collector-branch",main={**main,"lengthMm":1200},branch={**branch,"id":"two","name":"Патрубок 2","origin":[-100,0,0],"axis":[0,0,-1]}))
        self.assertEqual(a,b);self.assertNotEqual(ta,tb)
        for change in [dict(outerMm=76),dict(thread=dict(designation="G2",lengthMm=20)),dict(origin=[100,0,10])]:
            c,_=prepare.canonical_geometry(dict(kind="collector-branch",main=main,branch={**branch,**change}))
            self.assertNotEqual(a,c)

    def test_prepare_runs_from_staged_worker_using_only_configured_root(self):
        root = LIBRARY_ROOT
        with tempfile.TemporaryDirectory() as temp:
            work = Path(temp)
            script = work / "release" / "service" / "prepare.py"
            script.parent.mkdir(parents=True)
            shutil.copyfile(HERE / "prepare.py", script)
            job = work / "job"
            job.mkdir()
            data = payload()
            # A real library flange exercises both registry loading and the source hash check.
            stock = json.loads((root / "frontend/data/stamped-loose-flanges.json").read_bytes())["parts"]["100"]
            data["manifest"]["instances"][0].update(equipmentId="фланцы-006-r0118",
                geometry=dict(kind="flange", stampedHash=stock["sourceHash"], **stock["dimensions"]))
            (job / "request.json").write_text(json.dumps(data), encoding="utf-8")
            result = subprocess.run([sys.executable, "-I", str(script), "--root", str(root), "--job", str(job)],
                                    cwd=work, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            resolved = json.loads((job / "resolved.json").read_bytes())
            self.assertEqual(resolved["omissions"], [])
            self.assertEqual(resolved["instances"][0]["sourceHash"], stock["sourceHash"])

    def test_stamp_requires_the_reviewed_file_and_exact_mount_never_a_generated_plate(self):
        root = LIBRARY_ROOT
        index = json.loads((root/"frontend/data/stamped-loose-flanges.json").read_bytes())
        sku = "фланцы-006-r0118"
        source = index["parts"]["100"]
        original = payload()["manifest"]["instances"][0]
        good = {"kind":"flange", **source["dimensions"], "stampedHash":source["sourceHash"]}
        cases = [good, dict(good,innerMm=130), {"kind":"flange",**index["catalog"][sku]["previous"]},
                 {"kind":"unavailable","shape":dict(good),"reason":"Посадка не подтверждена"}]
        with tempfile.TemporaryDirectory() as temp, patch.object(prepare,"library",return_value=[]):
            folder = Path(temp)
            request = {"manifest":{"instances":[dict(original,id=str(i),geometry=g,equipmentId=sku) for i,g in enumerate(cases)]}}
            (folder/"request.json").write_text(json.dumps(request),encoding="utf8")
            prepare.prepare(root,folder)
            result = json.loads((folder/"resolved.json").read_bytes())
            part, = result["instances"]
            self.assertEqual((part["id"],part["sourceFile"],part["origin"]),("0",source["source"],"library"))
            self.assertEqual([(w["id"],w["code"]) for w in result["omissions"]],[(str(i),"unsupported_geometry") for i in (1,2,3)])

    @unittest.skipUnless(server.os.name=="nt","Windows eDrawings acceptance")
    def test_viewer_mismatch_rejects_only_easm_and_can_retry(self):
        class ViewerJobs(server.Jobs):
            reject=True
            def command(self, cmd, folder, stage):
                if stage=="edrawings": (folder/"assembly.easm").write_bytes(b"fixture")
                elif stage=="check-edrawings":
                    self.expected=(folder/"verified-tree.txt").read_text(encoding="utf-8-sig").splitlines()
                    if self.reject:raise RuntimeError("missing occurrence in eDrawings")
                else:raise AssertionError("format export attempted to rebuild")
        with tempfile.TemporaryDirectory() as temporary:
            data=Path(temporary); jobs=ViewerJobs(data,HERE,"runner","template")
            try:
                folder=data/"fixture";folder.mkdir()
                (folder/"sources.json").write_text("{}")
                (folder/"verification.json").write_text(json.dumps(dict(instances=[dict(component="Труба-1",file="pipe.sldprt")])))
                ready=dict(id="fixture",projectId="p",status="partial",artifacts={"solidworks":"ready"},snapshotKey="a"*64)
                jobs.db.execute("insert into jobs values (?,?,?,?,?,?)",("fixture","owner","p","req","digest",json.dumps(ready)));jobs.db.commit()
                for status in ("failed","ready"):
                    jobs.export("owner","fixture","edrawings",ready["snapshotKey"])
                    jobs.executor.submit(lambda:None).result()
                    j=jobs.get("fixture","owner")
                    self.assertEqual(j["artifacts"],{"solidworks":"ready","edrawings":status})
                    self.assertEqual(j["status"],"partial")
                    self.assertEqual(jobs.expected,["Труба-1"])
                    jobs.reject=False
            finally:jobs.close()

    @unittest.skipUnless(server.os.name=="nt","Windows eDrawings publisher")
    def test_exe_first_reuses_checked_easm_and_a_failed_exe_does_not_remove_it(self):
        class ViewerJobs(server.Jobs):
            stages=[]
            invalid=True
            def command(self, cmd, folder, stage):
                self.stages.append(stage)
                if stage=="edrawings": (folder/"assembly.easm").write_bytes(b"station")
                elif stage=="publish-exe":
                    self.assert_names=Path(cmd[cmd.index("-ExpectedNames")+1]).read_text(encoding="utf-8-sig")
                    Path(cmd[-1]).write_bytes(b"not an exe" if self.invalid else b"MZ"+bytes(58)+bytes([64,0,0,0])+b"PE\0\0\x64\x86")
                elif stage!="check-edrawings": raise AssertionError("Unexpected rebuild")
        with tempfile.TemporaryDirectory() as tmp:
            jobs=ViewerJobs(Path(tmp),HERE,"runner","template")
            try:
                folder=Path(tmp)/"j";folder.mkdir()
                (folder/"sources.json").write_text("{}")
                (folder/"verification.json").write_text(json.dumps({"instances":[{"component":"Pipe-1","file":"pipe.sldprt"}]}))
                key="b"*64
                ready=dict(id="j",projectId="p",status="partial",artifacts={"solidworks":"ready"},snapshotKey=key)
                jobs.db.execute("insert into jobs values (?,?,?,?,?,?)",("j","owner","p","req","digest",json.dumps(ready)));jobs.db.commit()
                with self.assertRaises(LookupError): jobs.export("other","j","edrawings-exe",key)
                with self.assertRaises(ValueError): jobs.export("owner","j","edrawings-exe","c"*64)
                for expected in ["failed","ready"]:
                    jobs.export("owner","j","edrawings-exe",key)
                    jobs.executor.submit(lambda: None).result()
                    self.assertEqual(jobs.get("j","owner")["artifacts"], {"solidworks":"ready","edrawings":"ready","edrawings-exe":expected})
                    self.assertEqual((folder/"assembly.exe").exists(),expected=="ready")
                    self.assertEqual(list(folder.glob("*.pending.exe")),[])
                    jobs.invalid=False
                jobs.export("owner","j","edrawings",key)
                jobs.export("owner","j","edrawings-exe",key)
                jobs.executor.submit(lambda: None).result()
                self.assertEqual(jobs.stages,["edrawings","check-edrawings","publish-exe","publish-exe"])
                self.assertEqual(jobs.assert_names,"Pipe-1")
            finally:jobs.close()

    def test_catalog_configs_and_bearing_datum(self):
        rows=json.loads((HERE.parents[1]/"data/solidworks-parts.json").read_text(encoding="utf8"))
        part={"name":"Болт М16×130 DIN 933 Ц", "geometry":dict(kind="rod",hardware="bolt",nominalMm=16,lengthMm=130,flatsMm=24,headMm=10)}
        entry,t=prepare.library_part(part,rows)
        self.assertIn("130",entry["configuration"])
        # Native bolt shank runs towards -Z, head bears at Z=0. CAD placement
        # must send its tip to X=130 mm in the fastener's local coordinates.
        self.assertAlmostEqual(-.13*t[6]+t[9],.13)
        nut={"name":"Гайка М16 DIN934 Ц", "geometry":dict(kind="hex",hardware="nut",nominalMm=16,lengthMm=13,flatsMm=24,seatAtEnd=True,maxNutMm=16)}
        original,t=prepare.library_part(nut,rows)
        self.assertAlmostEqual(t[9]+original["dimensions"]["lengthMm"]/1000,.013)
        nut["geometry"]["maxNutMm"]=13
        self.assertIsNone(prepare.library_part(nut,rows))
        flange={"name":"Фланец свободный","equipmentId":"фланцы-006-r0118","geometry":dict(kind="flange",lengthMm=22,outerMm=220,innerMm=120,boltCircleMm=180,boltHoles=8,boltHoleMm=18)}
        self.assertIn("HECO",prepare.library_part(flange,rows)[0]["source"])
        flange["geometry"]["innerMm"]=118
        self.assertIsNone(prepare.library_part(flange,rows))
        gaskets=json.loads((HERE.parents[1]/"data/solidworks-gaskets.json").read_text(encoding="utf8"))
        gasket=dict(name="Прокладка DN100",componentId="line-test-gasket",equipmentId="прокладки-001-r0012",geometry=dict(kind="catalogue",parameters={"length":2}))
        chosen,t=prepare.library_part(gasket,gaskets)
        self.assertEqual(chosen["dimensions"],{"innerMm":105,"outerMm":160,"lengthMm":2})
        self.assertEqual(t[3:6],[1,0,0])  # native Y becomes the pipe axis
        gasket["geometry"]["parameters"]["length"]=3
        self.assertIsNone(prepare.library_part(gasket,gaskets))

    def test_watchdog_observes_only_forward_progress_and_keeps_absolute_limit(self):
        def simulate(ticks, *, stage="solidworks", cap=100):
            class Process:
                now = 0
                def poll(self): return None
                def wait(self, timeout):
                    self.now += timeout
                    if not ticks: return 0
                    phase, done = ticks.pop(0)
                    (folder / "progress.json").write_text(json.dumps(dict(phase=phase, done=done, total=10)))
                    raise server.subprocess.TimeoutExpired("runner", timeout)
            proc = Process()
            with tempfile.TemporaryDirectory() as temp:
                folder = Path(temp)
                try: result = server.wait_stage(proc, folder, stage, 10, cap, lambda:proc.now)
                except TimeoutError: result = "timeout"
            return result, proc.now
        forward = [("import", 5), ("import", 10), ("insert", 0), ("insert", 2), ("rebuild", 0)]
        self.assertEqual(simulate(forward[:]), (0, 30))
        self.assertEqual(simulate(forward[:], cap=16), ("timeout", 16))
        self.assertEqual(simulate([("insert", 4), ("insert", 4), ("import", 10)]), ("timeout", 15))
        self.assertEqual(simulate(forward[:], stage="edrawings"), ("timeout", 10))

    def test_prepare_timeout_keeps_queue_available_but_stuck_com_is_quarantined(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp); jobs = server.Jobs(folder, HERE, "runner", "template")
            try:
                for stage, quarantine in (("prepare", False), ("solidworks", True)):
                    proc = Mock()
                    with patch.object(server.subprocess, "Popen", return_value=proc), patch.object(server, "wait_stage", side_effect=TimeoutError("Нет прогресса")):
                        with self.assertRaisesRegex(RuntimeError, "Нет прогресса"):
                            jobs.command(["test"], folder, stage)
                    proc.kill.assert_called_once(); proc.wait.assert_called_once()
                    self.assertEqual(jobs.halted, quarantine)
            finally: jobs.close()

    def test_active_snapshot_progress_cannot_make_a_job_downloadable(self):
        with tempfile.TemporaryDirectory() as temp:
            jobs = server.Jobs(temp, HERE, "runner.exe", "assembly.asmdot")
            try:
                folder = Path(temp) / "job"; folder.mkdir()
                job = dict(id="job", status="building", stage="Подготовка", completed=0)
                path = folder / "progress.json"
                path.write_text(json.dumps(dict(phase="session", done=0, total=0)))
                self.assertEqual(jobs.checked(job)["stage"], "Закрытие текущего сеанса SOLIDWORKS")
                path.write_text(json.dumps(dict(phase="insert", done=20, total=50)))
                current = jobs.checked(job)
                self.assertEqual(current["stage"], "Размещение элементов: 20 из 50")
                self.assertEqual((current["status"], current["completed"]), ("building", 0))
                path.write_text("{")
                self.assertEqual(jobs.checked(job), job)
                path.write_text(json.dumps(dict(phase="verify", done=0, total=0)))
                failed = {**job, "status":"failed", "stage":"Ошибка"}
                self.assertEqual(jobs.checked(failed), failed)
            finally: jobs.close()

    def test_reject_scaled_mirrored_and_duplicate_placements(self):
        for patch in ([2,0,0,0,1,0,0,0,1], [-1,0,0,0,1,0,0,0,1]):
            p = payload(); p["manifest"]["instances"][0]["transform"][:9] = patch
            with self.assertRaises(ValueError): server.validate(p)
        p = payload(); p["manifest"]["instances"] *= 2
        with self.assertRaises(ValueError): server.validate(p)

    def test_partial_snapshot_recovery_lazy_formats_and_ownership(self):
        class FixtureJobs(server.Jobs):
            def command(self, cmd, folder, stage):
                if stage == "prepare":
                    parts = server.read_json(folder / "request.json")["manifest"]["instances"]
                    resolved = [p for p in parts if p["geometry"]["kind"] != "unavailable"]
                    omitted = [dict(id=p["id"], code="unsupported_geometry", reason="Нет геометрии") for p in parts if p not in resolved]
                    (folder / "resolved.json").write_text(json.dumps(dict(instances=resolved, omissions=omitted)))
                    (folder / "sources.json").write_text("{}")
                elif stage == "solidworks":
                    if server.read_json(folder / "request.json")["requestId"] == "technical":
                        raise RuntimeError("Ошибка перестроения сборки")
                    resolved = server.read_json(folder / "resolved.json")["instances"]
                    (folder / "snapshot").mkdir()
                    (folder / "snapshot/PumpStation.SLDASM").write_bytes(b"assembly fixture")
                    (folder / "verification.json").write_text(json.dumps(dict(instances=resolved)))
                elif stage == "edrawings":
                    (folder / "assembly.easm").write_bytes(b"viewer fixture")
        with tempfile.TemporaryDirectory() as temp:
            def open_jobs(): return FixtureJobs(temp, HERE, "runner.exe", "assembly.asmdot")
            jobs = open_jobs()
            p = payload()
            missing = dict(id="missing", componentId="c2", specPosition="42", group="Контур 2", name="Кран", hidden=True,
                           transform=p["manifest"]["instances"][0]["transform"], geometry={"kind":"unavailable"})
            p["manifest"]["instances"].append(missing)
            job_id = jobs.submit("owner", p)["id"]
            jobs.close()
            jobs = open_jobs()
            try:
                ready = jobs.latest("owner","p")
                self.assertEqual((ready["status"],ready["completed"],ready["total"]), ("partial",1,2))
                self.assertEqual(ready["omissions"][0]["specPosition"], "42")
                self.assertEqual(jobs.submit("owner",p)["id"],job_id)
                self.assertIsNone(jobs.get(job_id,"other"))
                with self.assertRaises(LookupError): jobs.export("other",job_id,"solidworks","a"*64)
                with self.assertRaises(ValueError): jobs.export("owner",job_id,"solidworks","b"*64)
                self.assertEqual(ready["artifacts"],{})
                jobs.export("owner",job_id,"solidworks","a"*64)
                jobs.export("owner",job_id,"edrawings","a"*64)
                jobs.executor.submit(lambda: None).result()
                with zipfile.ZipFile(Path(temp)/job_id/"project.zip") as archive:
                    report=json.loads(archive.read("export/report.json"))
                    self.assertEqual(report["omissions"],ready["omissions"])
                self.assertEqual(jobs.export("owner",job_id,"edrawings","a"*64)["artifacts"]["edrawings"],"ready")
                # A failing new attempt cannot overwrite either artifact from the old one.
                p["requestId"]="empty"
                p["manifest"]["instances"]=[missing]
                jobs.submit("owner",p)
                jobs.executor.submit(lambda: None).result()
                self.assertEqual(jobs.latest("owner","p")["status"],"failed")
                self.assertEqual(jobs.get(job_id,"owner")["status"],"partial")
                for request_id, status in [("complete","completed"), ("technical","failed")]:
                    attempt = payload()
                    attempt["requestId"] = request_id
                    attempt_id = jobs.submit("owner",attempt)["id"]
                    jobs.executor.submit(lambda: None).result()
                    result = jobs.get(attempt_id,"owner")
                    self.assertEqual(result["status"], status)
                    if status == "failed":
                        with self.assertRaises(ValueError): jobs.export("owner",attempt_id,"solidworks","a"*64)
                    else:
                        self.assertEqual(result["completed"],1)
                        jobs.export("owner",attempt_id,"solidworks","a"*64)
                        jobs.executor.submit(lambda: None).result()
                        self.assertEqual(jobs.get(attempt_id,"owner")["artifacts"]["solidworks"],"ready")
                http = ThreadingHTTPServer(("127.0.0.1",0),server.handler(jobs,"test-token"))
                thread=threading.Thread(target=http.serve_forever,daemon=True); thread.start()
                try:
                    url=f"http://127.0.0.1:{http.server_port}/v1/jobs/{job_id}/download?format=report&snapshotKey="+"a"*64
                    for owner, status in [("other",404),("owner",200)]:
                        req=Request(url,headers={"Authorization":"Bearer test-token","X-Cad-Owner":owner})
                        if status==200:
                            with urlopen(req) as response: self.assertEqual(json.load(response), report)
                        else:
                            with self.assertRaises(HTTPError) as e: urlopen(req)
                            self.assertEqual(e.exception.code,status)
                finally:
                    http.shutdown(); http.server_close(); thread.join()
            finally: jobs.close()

    def test_external_source_change_invalidates_artifacts(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp); cad=folder/"source.step"; cad.write_bytes(b"v1")
            (folder/"sources.json").write_text(json.dumps({str(cad):hashlib.sha256(b"v1").hexdigest()}))
            self.assertIsNone(server.stale_source(folder))
            cad.write_bytes(b"revision2")
            self.assertIn("source.step",server.stale_source(folder))
    def test_source_path_cannot_escape_library(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for path in ["../secret.step", "C:/secret.sldprt", "frontend/source.step"]:
                with self.assertRaises(ValueError): prepare.source(root, dict(source=path, sourceHash="a"*64))


try:
    import OCP  # noqa: F401
    HAS_OCP = True
except ImportError: HAS_OCP = False


@unittest.skipUnless(HAS_OCP, "OCP Python required")
class GeometryTests(unittest.TestCase):
    def test_evr_ap242_translation_retains_geometry_and_leaves_the_source_intact(self):
        from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
        from OCP.IFSelect import IFSelect_RetDone
        from OCP.Interface import Interface_Static
        from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer
        from OCP.gp import gp_Pnt

        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            original = directory / "supplier.step"
            writer = STEPControl_Writer()
            previous = Interface_Static.CVal_s("write.step.schema")
            try:
                self.assertTrue(Interface_Static.SetCVal_s("write.step.schema", "AP242DIS"))
                writer = STEPControl_Writer()
                body = BRepPrimAPI_MakeBox(gp_Pnt(-70, 25, -90), 160, 81, 715).Shape()
                self.assertEqual(writer.Transfer(body, STEPControl_AsIs), IFSelect_RetDone)
                self.assertEqual(writer.Write(str(original)), IFSelect_RetDone)
            finally:
                Interface_Static.SetCVal_s("write.step.schema", previous)
            source_hash = hashlib.sha256(original.read_bytes()).hexdigest()
            translated = prepare.stage_evr_step(original, directory, source_hash)
            self.assertNotEqual(translated, original)
            self.assertIn(b"AUTOMOTIVE_DESIGN", translated.read_bytes()[:2048])
            self.assertEqual(prepare.stage_evr_step(translated, directory, source_hash), translated)
            self.assertEqual(hashlib.sha256(original.read_bytes()).hexdigest(), source_hash)

    def test_elevation_elbows_are_exported_as_hollow_solids_with_two_matching_weld_faces(self):
        import math
        from OCP.BRepCheck import BRepCheck_Analyzer
        from OCP.BRepClass3d import BRepClass3d_SolidClassifier
        from OCP.BRepGProp import BRepGProp
        from OCP.GProp import GProp_GProps
        from OCP.IFSelect import IFSelect_RetDone
        from OCP.STEPControl import STEPControl_Reader
        from OCP.TopAbs import TopAbs_FACE, TopAbs_IN, TopAbs_OUT, TopAbs_SOLID
        from OCP.TopExp import TopExp_Explorer
        from OCP.gp import gp_Pnt

        for outer, inner, radius, angle in ((42.4,36.4,48,45), (21.3,17.3,29,7.5), (820,800,1200,22.5)):
            with self.subTest(outer=outer, angle=angle), tempfile.TemporaryDirectory() as tmp, patch.object(prepare, "library", return_value=[]):
                folder = Path(tmp)
                geometry = dict(kind="elbow", outerMm=outer, innerMm=inner, bendRadiusMm=radius, bendAngleDeg=angle)
                poses = [prepare.IDENTITY, [-1,0,0,0,1,0,0,0,-1,.25,0,.1,1,0,0,0]]
                instances = [dict(id=str(i), name="Отвод", geometry=geometry, transform=p) for i,p in enumerate(poses)]
                (folder / "request.json").write_text(json.dumps(dict(manifest=dict(instances=instances))), encoding="utf8")
                prepare.prepare(folder, folder)
                resolved = json.loads((folder / "resolved.json").read_bytes())
                self.assertEqual(resolved["omissions"], [])
                parts = resolved["instances"]
                self.assertEqual([part["transform"] for part in parts], poses)
                self.assertEqual(parts[0]["path"], parts[1]["path"])
                # SOLIDWORKS 2023 imported a STEP toroidal surface as the long
                # way around even though OCCT's reader reported the correct volume.
                exchange = Path(parts[0]["path"]).read_bytes()
                self.assertNotIn(b"TOROIDAL_SURFACE(", exchange)
                self.assertIn(b"RATIONAL_B_SPLINE_SURFACE(", exchange)
                reader = STEPControl_Reader()
                self.assertEqual(reader.ReadFile(parts[0]["path"]), IFSelect_RetDone)
                self.assertEqual(reader.TransferRoots(), 1)
                body = reader.OneShape()
                self.assertEqual(body.ShapeType(), TopAbs_SOLID)
                self.assertTrue(BRepCheck_Analyzer(body).IsValid())
                section = math.pi * (outer**2 - inner**2) / 4
                radians = math.radians(angle)
                volume = section * radius * radians
                properties = GProp_GProps()
                BRepGProp.VolumeProperties_s(body, properties, 1e-9)
                self.assertAlmostEqual(properties.Mass(), volume, delta=volume*1e-8)

                # The two annular end faces connect to the pipe at its nominal bore.
                ends = []
                faces = TopExp_Explorer(body, TopAbs_FACE)
                while faces.More():
                    props = GProp_GProps()
                    BRepGProp.SurfaceProperties_s(faces.Current(), props, 1e-9)
                    if math.isclose(props.Mass(), section, rel_tol=1e-8):
                        ends.append(props.CentreOfMass().Coord())
                    faces.Next()
                expected = [(0,0,0), (radius*math.sin(radians), 0, radius*(1-math.cos(radians)))]
                self.assertEqual(len(ends), 2)
                for actual, target in zip(sorted(ends), expected):
                    self.assertLess(math.dist(actual, target), 1e-6)
                # Probe both sides of each weld face in the wall, along the
                # outward inlet and outlet normals. The central bore stays open.
                for center, normal in zip(expected, [(-1,0,0),(math.cos(radians),0,math.sin(radians))]):
                    for offset, state in [(-0.01, TopAbs_IN), (0.01, TopAbs_OUT)]:
                        x, y, z = [c + offset*n for c, n in zip(center, normal)]
                        point = gp_Pnt(x, y + (outer+inner)/4, z)
                        self.assertEqual(BRepClass3d_SolidClassifier(body, point, 1e-6).State(), state)
                    self.assertEqual(BRepClass3d_SolidClassifier(body, gp_Pnt(*center), 1e-6).State(), TopAbs_OUT)

    def test_reon_step_keeps_source_placements_and_uses_short_unique_product_names(self):
        from collections import Counter
        from io import BytesIO
        from OCP.Bnd import Bnd_Box
        from OCP.BRepBndLib import BRepBndLib
        from OCP.IFSelect import IFSelect_RetDone
        from OCP.STEPControl import STEPControl_Reader
        from OCP.StepBasic import StepBasic_Product
        from OCP.StepRepr import StepRepr_NextAssemblyUsageOccurrence
        from OCP.TopAbs import TopAbs_SOLID
        from OCP.TopExp import TopExp_Explorer

        def inspect(path):
            reader = STEPControl_Reader()
            self.assertEqual(reader.ReadStream(path.name, BytesIO(path.read_bytes())), IFSelect_RetDone)
            model = reader.StepModel()
            names, types = [], Counter()
            for i in range(1, model.NbEntities()+1):
                entity = model.Value(i)
                types[type(entity).__name__] += 1
                if isinstance(entity, (StepBasic_Product, StepRepr_NextAssemblyUsageOccurrence)):
                    names.append(entity.Name().ToCString())
            self.assertGreater(reader.TransferRoots(), 0)
            bounds = []
            explorer = TopExp_Explorer(reader.OneShape(), TopAbs_SOLID)
            while explorer.More():
                box = Bnd_Box()
                BRepBndLib.AddOptimal_s(explorer.Current(), box, False, False)
                bounds.append(tuple(round(v, 5) for v in (*box.CornerMin().Coord(), *box.CornerMax().Coord())))
                explorer.Next()
            return types, sorted(bounds), names

        models = prepare.read_catalog(LIBRARY_ROOT, "reon-valve-models.json")
        row = next(r for r in models["rows"] if r["series"] == "RSV811" and r["dn"] == 100)
        native = LIBRARY_ROOT / row["source"]
        if not native.is_file():
            self.skipTest("Install the REON valve STEP library to compare the source assembly")
        instance = dict(payload()["manifest"]["instances"][0], geometry=dict(kind="native", hash=row["sourceHash"], source=row["source"]))
        with tempfile.TemporaryDirectory() as tmp:
            job = Path(tmp)
            (job/"request.json").write_text(json.dumps(dict(manifest=dict(instances=[instance]))), encoding="utf8")
            prepare.prepare(LIBRARY_ROOT, job)
            result = json.loads((job/"resolved.json").read_bytes())
            self.assertFalse(result["omissions"])
            part, = result["instances"]
            self.assertEqual((part["sourceFile"], part["sourceHash"], part["transform"]), (row["source"], row["sourceHash"], instance["transform"]))
            self.assertEqual(json.loads((job/"sources.json").read_bytes()), {str(native):row["sourceHash"]})
            staged = Path(part["path"])
            self.assertEqual(staged.parent, job/"inputs")
            original_types, original_bounds, _ = inspect(native)
            types, bounds, names = inspect(staged)
            self.assertEqual(types, original_types)
            self.assertTrue(bounds)
            self.assertEqual(bounds, original_bounds)
            self.assertTrue(names)
            for name in names:
                self.assertRegex(name, r"^rv-[0-9a-f]{12}-(part|inst)-[0-9]+$")
            self.assertEqual(len(names), len(set(names)))

    def test_prepares_both_switches_and_the_registered_layout_plates_in_saved_poses(self):
        from OCP.Bnd import Bnd_Box
        from OCP.BRepBndLib import BRepBndLib
        registry = prepare.read_catalog(LIBRARY_ROOT, "reon-valve-models.json")
        controls = registry["controls"]
        assets = [controls["switch"], controls["switch"], *(r["bracket"] for r in controls["rows"] if not r["bracket"].get("source"))]
        instances = []
        for i, asset in enumerate(assets):
            transform = list(prepare.IDENTITY)
            transform[9] = i / 10
            instances.append(dict(id=str(i), name=asset["name"], transform=transform, geometry=dict(kind="native", hash=asset["sourceHash"])))
        with tempfile.TemporaryDirectory() as tmp, patch.object(prepare, "library", return_value=[]):
            job = Path(tmp)
            (job/"request.json").write_text(json.dumps(dict(manifest=dict(instances=instances))), encoding="utf8")
            prepare.prepare(job, job)
            result = json.loads((job/"resolved.json").read_bytes())
            self.assertEqual(result["omissions"], [])
            self.assertEqual(len(result["instances"]), len(instances))
            self.assertEqual(result["instances"][0]["documentKey"], result["instances"][1]["documentKey"])
            for part, asset, requested in zip(result["instances"], assets, instances):
                self.assertEqual(part["origin"], "generated")
                self.assertEqual(part["transform"], requested["transform"])
                self.assertTrue(Path(part["path"]).is_file())
                box = Bnd_Box()
                BRepBndLib.AddOptimal_s(prepare.generate(part["geometry"]), box, False, False)
                for actual, expected in zip((*box.CornerMin().Coord(), *box.CornerMax().Coord()), asset["bounds"]):
                    self.assertAlmostEqual(actual, expected, places=5)

    def test_new_and_saved_insertion_nipples_use_their_bore_and_keep_unresolved_articles_out(self):
        import math
        steel, stainless = "сгоны-резьба-001-r0005", "сгоны-резьба-002-r0017"
        shape = dict(kind="tube", outerMm=21.3, lengthMm=60)
        old = dict(kind="unavailable", shape=shape)
        pose = [0,0,1,0,1,0,-1,0,0,.49,.156,.274,1,0,0,0]
        with tempfile.TemporaryDirectory() as tmp, patch.object(prepare, "library", return_value=[]):
            job = Path(tmp)
            for component_only in (True, False):
                pieces = [] if component_only else [("sensor-nipple", steel, old)]
                pieces += [(None, steel, old if component_only else dict(shape, kind="insertion-nipple")),
                           (None, stainless, dict(shape, kind="insertion-nipple", innerMm=16.1)),
                           ("sensor-nipple", "unknown", old),
                           ("sensor-nipple", steel, dict(kind="unavailable", shape=dict(shape, outerMm=28)))]
                instances = [dict(id=str(i), pieceId=piece, name="Сгон", equipmentId=sku, geometry=g, transform=pose)
                             for i, (piece, sku, g) in enumerate(pieces)]
                manifest = dict(projectId="cad-component/insertion/example" if component_only else "station", instances=instances)
                (job/"request.json").write_text(json.dumps(dict(manifest=manifest)), encoding="utf8")
                prepare.prepare(job, job)
                result = json.loads((job/"resolved.json").read_bytes())
                self.assertEqual([p["id"] for p in result["omissions"]], [p["id"] for p in instances[-2:]])
                self.assertEqual(len(result["instances"]), len(instances)-2)
                for part in result["instances"]:
                    bore = 15.7 if part["equipmentId"] == steel else 16.1
                    self.assertEqual(part["transform"], pose)
                    self.assertAlmostEqual(part["geometry"]["innerMm"], bore)
                    self.assertAlmostEqual(self.volume(prepare.generate(part["geometry"])), math.pi/4*60*(21.3**2-bore**2), places=6)

    def test_channel_drilling_survives_prepare_canonicalization(self):
        profile=dict(width=40,height=80,flange=7.4,web=4.5,rootRadius=6.5,toeRadius=3.5)
        g=dict(kind="channel-member",profile=profile,member=dict(id="rear",axis="x",opening=1,start=0,end=600,cross=100),
               section=[[0,0],[40,0],[40,7.4],[4.5,7.4],[4.5,72.6],[40,72.6],[40,80],[0,80]],
               holes=[dict(id="h",memberId="rear",valid=True,x=300,y=120,diameterMm=9,face="top")])
        normalized,_=prepare.canonical_geometry(g)
        self.assertAlmostEqual(self.volume(prepare.generate(g)),self.volume(prepare.generate(normalized)),places=6)
        g["holes"][0]["memberId"]="another"
        with self.assertRaises(ValueError):prepare.canonical_geometry(g)

    def test_concentric_and_eccentric_reducers_have_open_bores_and_expected_volume(self):
        import math
        from OCP.BRepClass3d import BRepClass3d_SolidClassifier
        from OCP.TopAbs import TopAbs_OUT, TopAbs_SOLID
        from OCP.TopExp import TopExp_Explorer
        from OCP.TopoDS import TopoDS
        from OCP.gp import gp_Pnt
        for offset in ([0,0,0],[0,0,25.4]):
            g=dict(kind="reducer",lengthMm=127,outerMm=139.7,innerMm=127.1,smallOuterMm=88.9,smallInnerMm=77.7,offset=offset)
            body=prepare.generate(g)
            expected=math.pi*127/12*(139.7**2+139.7*88.9+88.9**2-127.1**2-127.1*77.7-77.7**2)
            self.assertAlmostEqual(self.volume(body),expected,delta=.001)
            cast=getattr(TopoDS,"Solid_s",None) or TopoDS.Solid
            solid=cast(TopExp_Explorer(body,TopAbs_SOLID).Current())
            for fraction in (.01,.5,.99):
                point=gp_Pnt(127*fraction,offset[1]*fraction,offset[2]*fraction)
                self.assertEqual(BRepClass3d_SolidClassifier(solid,point,1e-6).State(),TopAbs_OUT)

    def test_wav8_layout_preserves_browser_bounds(self):
        from OCP.Bnd import Bnd_Box
        from OCP.BRepBndLib import BRepBndLib
        body=prepare.generate(dict(kind="tank-envelope",diameterMm=200,heightMm=311))
        bounds=Bnd_Box();BRepBndLib.AddOptimal_s(body,bounds)
        for actual,expected in zip((*bounds.CornerMin().Coord(),*bounds.CornerMax().Coord()),(-100,-100,0,100,100,311)):
            self.assertAlmostEqual(actual,expected,places=5)

    def test_channel_member_drills_only_selected_flange_and_rejects_edge_breakout(self):
        import math
        profile=dict(width=52,height=120,flange=7.8,web=4.8,rootRadius=7.5,toeRadius=4.5)
        # Straight-corner control section isolates the prism and bore volume checks.
        section=[[0,0],[52,0],[52,7.8],[4.8,7.8],[4.8,112.2],[52,112.2],[52,120],[0,120]]
        for axis in ("x","y"):
            for opening in (-1,1):
                m=dict(id="rail",axis=axis,opening=opening,start=0,end=1000,cross=0)
                offset=30 if opening==1 else 22
                x,y=(500,offset) if axis=="x" else (offset,500)
                base=dict(kind="channel-member",profile=profile,member=m,section=section,holes=[])
                plain=prepare.generate(base)
                for face in ("top","bottom"):
                    hole=dict(memberId="rail",valid=True,x=x,y=y,diameterMm=17,face=face)
                    drilled=prepare.generate({**base,"holes":[hole]})
                    self.assertAlmostEqual(self.volume(plain)-self.volume(drilled),math.pi*8.5**2*7.8,places=5)
                    with self.assertRaises(ValueError):prepare.generate({**base,"holes":[{**hole,"diameterMm":100}]})

    def test_rivet_nut_is_one_solid_with_a_through_bore(self):
        import math
        from OCP.TopAbs import TopAbs_SOLID
        from OCP.TopExp import TopExp_Explorer
        shape=prepare.generate(dict(kind="rivet-nut",headLengthMm=1.5,headOuterMm=16,bodyLengthMm=16,bodyOuterMm=11,innerMm=8))
        solids=TopExp_Explorer(shape,TopAbs_SOLID)
        self.assertTrue(solids.More());solids.Next();self.assertFalse(solids.More())
        self.assertAlmostEqual(self.volume(shape),math.pi*((8**2-4**2)*1.5+(5.5**2-4**2)*16),places=5)

    @staticmethod
    def volume(shape):
        from OCP.BRepGProp import BRepGProp
        from OCP.GProp import GProp_GProps
        props = GProp_GProps(); BRepGProp.VolumeProperties_s(shape, props)
        return props.Mass()

    def test_profile_has_rounded_section_and_drilled_web_in_the_editor_axes(self):
        import math
        from OCP.Bnd import Bnd_Box
        from OCP.BRepBndLib import BRepBndLib
        from OCP.TopAbs import TopAbs_SOLID
        from OCP.TopExp import TopExp_Explorer

        section_area = 2 * (32 + 2 * 12 + 2 * 6) + 4 * math.pi * (4**2 - 2**2) / 4
        for length in (600, 800):
            slots = [[20, 55], [75, 75], [length - 20, length - 5.51]]
            shape = prepare.generate(dict(kind="frame-profile", lengthMm=length, slots=slots))
            solids = TopExp_Explorer(shape, TopAbs_SOLID)
            self.assertTrue(solids.More())
            solids.Next()
            self.assertFalse(solids.More())
            bounds = Bnd_Box()
            BRepBndLib.AddOptimal_s(shape, bounds)
            for actual, expected in zip((*bounds.CornerMin().Coord(), *bounds.CornerMax().Coord()), (0, -20, 0, 20, 20, length)):
                self.assertAlmostEqual(actual, expected, places=5)
            removed = sum(2 * (11 * (hi - lo) + math.pi * 5.5**2) for lo, hi in slots)
            self.assertAlmostEqual(self.volume(shape), section_area * length - removed, places=4)

    def test_profile_rejects_overlapping_slots_and_invalid_lengths(self):
        for length, slots in ((700, []), (600, [[5.5, 60]]), (800, [[20, 60], [65, 85]])):
            with self.assertRaises(ValueError):
                prepare.generate(dict(kind="frame-profile", lengthMm=length, slots=slots))

    def test_profile_rivet_seats_cut_the_web_at_the_specified_centers(self):
        import math
        from OCP.BRepClass3d import BRepClass3d_SolidClassifier
        from OCP.TopAbs import TopAbs_IN, TopAbs_OUT
        from OCP.gp import gp_Pnt

        stock = dict(kind="frame-profile", lengthMm=600, slots=[[20, 50], [90, 120], [370, 400]])
        holes = [dict(centerMm=z, diameterMm=9) for z in (62, 414)]
        plain = prepare.generate(stock)
        drilled = prepare.generate({**stock, "roundHoles": holes})
        self.assertAlmostEqual(self.volume(plain) - self.volume(drilled), 2 * math.pi * 4.5**2 * 2, places=5)
        for hole in holes:
            z = hole["centerMm"]
            for y, expected in ((0, TopAbs_OUT), (4.6, TopAbs_IN)):
                self.assertEqual(BRepClass3d_SolidClassifier(drilled, gp_Pnt(1, y, z), 1e-6).State(), expected)
        for invalid in ([holes[0], holes[0]], [dict(centerMm=60, diameterMm=9)], [dict(centerMm=61, diameterMm=9)],
                        [dict(centerMm=597, diameterMm=9)], [dict(centerMm=250, diameterMm=35)]):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                prepare.generate({**stock, "roundHoles": invalid})
        # Wider SMART installations use cut lengths rounded up to 50 mm.
        custom = {**stock, "lengthMm": 950, "roundHoles": holes}
        self.assertAlmostEqual(self.volume(prepare.generate({**custom, "roundHoles": []})) -
                               self.volume(prepare.generate(custom)), 2 * math.pi * 4.5**2 * 2, places=5)
        self.assertAlmostEqual(self.volume(prepare.generate(custom)) - self.volume(drilled),
                               self.volume(prepare.generate({**stock, "slots": []})) * 350 / 600, places=4)

    def test_exact_tube_volume_and_flange_holes(self):
        import math
        tube = dict(kind="tube", lengthMm=100, outerMm=60, innerMm=54)
        self.assertAlmostEqual(self.volume(prepare.generate(tube)), math.pi*(30**2-27**2)*100, places=5)
        flange = dict(kind="flange", lengthMm=20, outerMm=165, innerMm=60, boltCircleMm=125, boltHoles=4, boltHoleMm=18)
        self.assertAlmostEqual(self.volume(prepare.generate(flange)), math.pi*((165/2)**2-30**2-4*9**2)*20, places=5)

    def test_saddle_branch_and_collector_bore_reduce_metal_volume(self):
        main = dict(lengthMm=500, outerMm=114.3, innerMm=108.3)
        branch = dict(origin=[0,0,0], axis=[0,1,0], endMm=120, outerMm=60.3, innerMm=56.3)
        plain = prepare.generate(dict(kind="tube", **main))
        drilled = prepare.generate(dict(kind="collector-main", **main, branches=[branch]))
        saddle = prepare.generate(dict(kind="collector-branch", main=main, branch=branch))
        self.assertGreater(self.volume(drilled), 0); self.assertLess(self.volume(drilled), self.volume(plain))
        self.assertGreater(self.volume(saddle), 0)
        # The branch cannot extend inside the closed outer collector cylinder.
        from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
        outer = prepare.generate(dict(kind="tube", lengthMm=main["lengthMm"], outerMm=main["outerMm"], innerMm=0))
        from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
        from OCP.gp import gp_Trsf, gp_Vec
        move = gp_Trsf(); move.SetTranslation(gp_Vec(-250,0,0))
        outer = BRepBuilderAPI_Transform(outer, move, True).Shape()
        self.assertAlmostEqual(self.volume(BRepAlgoAPI_Common(outer, saddle).Shape()), 0, places=5)

    def test_unknown_geometry_and_invalid_wall_fail(self):
        for g in [dict(kind="frame-envelope"), dict(kind="tube", lengthMm=100, outerMm=50, innerMm=55)]:
            with self.assertRaises(ValueError): prepare.generate(g)

    def test_cap_is_closed_and_hardware_has_positive_volume(self):
        for g in [dict(kind="hex-cap", lengthMm=20, outerMm=40, innerMm=25),
                  dict(kind="rod", lengthMm=80, outerMm=12, headMm=8, flatsMm=19),
                  dict(kind="hex", lengthMm=10, flatsMm=19, innerMm=12),
                  dict(kind="collar", lengthMm=40, outerMm=60, innerMm=54, lipOuterMm=80, lipThicknessMm=5)]:
            self.assertGreater(self.volume(prepare.generate(g)), 0)


if __name__ == "__main__": unittest.main()
