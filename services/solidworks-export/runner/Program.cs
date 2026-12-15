using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;

record Subassembly(string Id, string Name, double[] Transform);
record Instance(string Id, string Name, string Path, double[] Transform, bool Hidden,
    string? DetailName = null, string? Configuration = null, string? Appearance = null, string? Material = null,
    string? SpecPosition = null, string? Origin = null, string? SourceFile = null, string? SourceHash = null, double[]? BrowserTransform = null,
    string? DocumentKey = null, Subassembly? Subassembly = null, bool SurfaceReference = false)
{
    public string Label => Program.SafeName(Regex.Replace(DetailName ?? Name, @" · \d+\.\d+$", ""));
    public string Document => DocumentKey ?? JsonSerializer.Serialize(new { Path, Configuration, Material });
}
record CachedSubassembly(string Id, string Path, Dictionary<string, string> References);
record Manifest(Instance[] Instances, CachedSubassembly[]? CachedSubassemblies = null);
record Omission(string Id, string Code, string Reason);

internal static class Program
{
    static readonly JsonSerializerOptions Json = new() { PropertyNameCaseInsensitive = true, WriteIndented = true };

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length is < 2 or > 3) { Console.Error.WriteLine("Usage: SolidWorksExport <job-directory> <assembly-template> [part-template]"); return 2; }
        bool export = args[0] == "--edrawings", verify = args[0] == "--verify-snapshot";
        var folder = System.IO.Path.GetFullPath(export || verify ? args[1] : args[0]);
        SldWorks? sw = null;
        System.Diagnostics.Process? cadProcess = null;
        bool? oldInterconnect = null;
        bool? oldSurface = null;
        int? oldSew = null;
        using var sessionLock = new Mutex(false, @"Local\PumpStationCalculator.SolidWorksExport");
        bool ownsSession = false;
        bool? oldDefaultTemplates = null;
        string? oldPartTemplate = null;
        string? oldAssemblyTemplate = null;
        try
        {
            try { ownsSession = sessionLock.WaitOne(0); }
            catch (AbandonedMutexException) { ownsSession = true; }
            if (!ownsSession) throw new InvalidOperationException("В этой Windows-сессии уже выполняется сборка SOLIDWORKS. Дождитесь её завершения и повторите попытку.");
            SessionPreparation.Prepare(!export && !verify, WindowsCadProcess.Current, WindowsCadConnection.Connect,
                () => { Console.WriteLine("Closing existing SOLIDWORKS session"); Progress(folder, "session", 0, 0); });
            Console.WriteLine("Starting SOLIDWORKS");
            sw = new SldWorks { Visible = System.Environment.GetEnvironmentVariable("CAD_EXPORT_DIAGNOSTIC_UI") == "1", UserControl = false };
            cadProcess = System.Diagnostics.Process.GetProcessById(sw.GetProcessID());
            sw.CommandInProgress = true;
            if (verify)
            {
                var inputs = JsonSerializer.Deserialize<Manifest>(File.ReadAllText(Path.Combine(folder, "resolved.json")), Json)!;
                var omitted = JsonSerializer.Deserialize<Omission[]>(File.ReadAllText(Path.Combine(folder, "runner-omissions.json")), Json)!;
                var skipped = omitted.Select(o => o.Id).ToHashSet();
                VerifyPacked(sw, folder, inputs.Instances.Where(i => !skipped.Contains(i.Id)).ToDictionary(i => i.Id));
                return 0;
            }
            if (export)
            {
                var packed = OpenSnapshot(sw, folder);
                ((AssemblyDoc)packed).ResolveAllLightWeightComponents(false);
                packed.ClearSelection2(true);
                Save(packed, Path.Combine(folder, "assembly.easm"));
                return 0;
            }
            oldInterconnect = sw.GetUserPreferenceToggle((int)swUserPreferenceToggle_e.swMultiCAD_Enable3DInterconnect);
            sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swMultiCAD_Enable3DInterconnect, false);
            oldSurface = sw.GetUserPreferenceToggle((int)swUserPreferenceToggle_e.swImportSolidSurface);
            oldSew = sw.GetUserPreferenceIntegerValue((int)swUserPreferenceIntegerValue_e.swCreateBodyFromSurfacesOption);
            sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swImportSolidSurface,true);
            sw.SetUserPreferenceIntegerValue((int)swUserPreferenceIntegerValue_e.swCreateBodyFromSurfacesOption,(int)swGeneralImportSurfaceSolidEntityOptions_e.swGeneralImportTryFormingSolids);
            if (args.Length == 3)
            {
                oldDefaultTemplates = sw.GetUserPreferenceToggle((int)swUserPreferenceToggle_e.swAlwaysUseDefaultTemplates);
                oldPartTemplate = sw.GetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplatePart);
                oldAssemblyTemplate = sw.GetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplateAssembly);
                sw.SetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplatePart, System.IO.Path.GetFullPath(args[2]));
                sw.SetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplateAssembly, System.IO.Path.GetFullPath(args[1]));
                sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swAlwaysUseDefaultTemplates, true);
            }
            var manifest = JsonSerializer.Deserialize<Manifest>(File.ReadAllText(Path.Combine(folder, "resolved.json")), Json)
                ?? throw new Exception("Нет компоновки");
            Build(sw, folder, args[1], manifest);
            return 0;
        }
        catch (Exception error)
        {
            File.WriteAllText(System.IO.Path.Combine(folder, "error.json"), JsonSerializer.Serialize(new { error = error.Message }, Json));
            Console.Error.WriteLine(error);
            return 1;
        }
        finally
        {
            if (sw is not null)
            {
                try
                {
                    if (oldInterconnect.HasValue) sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swMultiCAD_Enable3DInterconnect, oldInterconnect.Value);
                    if (oldSurface.HasValue) sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swImportSolidSurface,oldSurface.Value);
                    if (oldSew.HasValue) sw.SetUserPreferenceIntegerValue((int)swUserPreferenceIntegerValue_e.swCreateBodyFromSurfacesOption,oldSew.Value);
                    if (oldDefaultTemplates.HasValue)
                    {
                        sw.SetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplatePart, oldPartTemplate);
                        sw.SetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplateAssembly, oldAssemblyTemplate);
                        sw.SetUserPreferenceToggle((int)swUserPreferenceToggle_e.swAlwaysUseDefaultTemplates, oldDefaultTemplates.Value);
                    }
                    sw.CloseAllDocuments(true);
                    sw.CommandInProgress = false;
                    sw.ExitApp();
                }
                catch (Exception error) { Console.Error.WriteLine($"Cleanup: {error.Message}"); }
                finally {
                    if (Marshal.IsComObject(sw)) Marshal.FinalReleaseComObject(sw);
                    sw = null;
                    GC.Collect(); GC.WaitForPendingFinalizers();
                    // ExitApp is asynchronous. A queued EASM may start immediately
                    // after the assembly and must not collide with our closing session.
                    if (cadProcess != null && !cadProcess.WaitForExit(30000))
                        Console.Error.WriteLine("SOLIDWORKS still closing after ExitApp.");
                    cadProcess?.Dispose();
                }
            }
            if (ownsSession) sessionLock.ReleaseMutex();
        }
    }

    static void Build(SldWorks sw, string folder, string template, Manifest manifest)
    {
        var instances = manifest.Instances;
        var native = Path.Combine(folder, "native");
        Directory.CreateDirectory(native);
        var files = new Dictionary<string, string>();
        var omissions = new List<Omission>();
        var diagnostics = new List<object>();
        // Keep one root document alive while converting parts. Closing the last
        // document in an automation-owned background session exits SOLIDWORKS.
        var model = (ModelDoc2)sw.NewDocument(Path.GetFullPath(template), 0, 0, 0);
        if (model is null || model.GetType() != 2) throw new Exception("Не удалось создать сборку по шаблону.");
        var included = new Dictionary<string, Instance>();
        var reused = new Dictionary<string, string>();
        var reusedNodes = new List<Instance>();
        var assemblies = instances.Where(p => p.Subassembly is not null).GroupBy(p => p.Subassembly!.Id).ToArray();
        var cacheIndex = 0;
        foreach (var cached in manifest.CachedSubassemblies ?? Array.Empty<CachedSubassembly>())
        {
            var group = assemblies.FirstOrDefault(g => g.Key == cached.Id);
            if (group is null) continue;
            var owner = group.First().Subassembly!;
            var path = TryStageCachedAssembly(sw, native, owner, group.ToArray(), cached, cacheIndex++);
            if (path is null) continue;
            var node = new Instance("subassembly:" + owner.Id, owner.Name, path, owner.Transform, false, owner.Name, DocumentKey: "subassembly:" + owner.Id);
            files.Add(node.Document, path);
            reusedNodes.Add(node);
            reused.Add(owner.Id, owner.Name);
            foreach (var part in group) included.Add(part.Id, part);
        }
        var groups = instances.Where(part => !included.ContainsKey(part.Id)).GroupBy(i => i.Document).ToArray();
        int imported = 0;
        Progress(folder, "import", 0, groups.Length);
        foreach (var group in groups)
        {
            var part = group.First();
            var source = part.Path;
            var code = "import_error";
            ModelDoc2? doc = null;
            try
            {
                int errors = 0, warnings = 0;
                var extension = Path.GetExtension(source).ToLowerInvariant();
                doc = extension is ".sldprt" or ".sldasm"
                    ? sw.OpenDoc6(source, extension == ".sldasm" ? 2 : 1, 3, part.Configuration ?? "", ref errors, ref warnings)
                    : OpenStep(sw, part, ref errors);
                if (doc is null || errors != 0) throw new InvalidDataException($"Не удалось открыть модель (код {errors}).");
                code = "part_creation";
                if (part.Configuration is string cfg && doc.ConfigurationManager.ActiveConfiguration.Name != cfg && !doc.ShowConfiguration2(cfg))
                    throw new InvalidDataException($"Не открылась конфигурация {cfg}.");
                code = "import_error";
                // Diagnose only staged assembly dependencies, never the catalogue originals.
                if (doc.GetType()==2) {
                    // Pack and Go can save the active assembly while remapping references.
                    // Give it a working root document before copying its dependencies.
                    Save(doc,Path.Combine(native,"source-"+part.Document[..16]+".SLDASM"));
                    doc=StageAssembly(sw,doc,Path.Combine(native,"import-"+part.Document[..16]));
                }
                DiagnoseImport(sw, doc, part, diagnostics);
                var counts = BodyCounts(doc);
                if (!ImportQuality.HasGeometry(part.Origin, part.SurfaceReference, counts.Solids, counts.Surfaces))
                    throw new InvalidDataException("В исходной модели отсутствуют требуемые тела.");
                var name = $"{part.Label} ({files.Count + 1:D3})";
                var path = Path.Combine(native, name + (doc.GetType() == 2 ? ".sldasm" : ".sldprt"));
                Save(doc, path);
                var props = doc.Extension.CustomPropertyManager[""];
                props.Add3("Наименование", 30, part.DetailName ?? part.Name, 2);
                props.Add3("Источник модели", 30, part.SourceFile ?? "Параметрическая деталь установки", 2);
                props.Add3("Код детали", 30, part.Document, 2);
                if (part.Material is string material) props.Add3("Материал обвязки",30,material,2);
                if (!doc.Save3(1,ref errors,ref warnings) || errors!=0) throw new InvalidDataException("Не удалось сохранить свойства документа.");
                files.Add(group.Key, path);
            }
            catch (Exception error) when (error is COMException or InvalidDataException)
            {
                Console.Error.WriteLine($"Import {part.Name}: {error}");
                omissions.AddRange(group.Select(p => new Omission(p.Id, code, error.Message)));
            }
            finally
            {
                // AddComponents3 reads the saved native path. Keeping imported
                // document windows open exhausts GDI handles on large stations.
                if (doc is not null) sw.CloseDoc(doc.GetTitle());
            }
            Progress(folder, "import", ++imported, groups.Length);
        }
        File.WriteAllText(Path.Combine(folder,"import-diagnostics.json"),JsonSerializer.Serialize(diagnostics,Json));

        var top = instances.Where(p => p.Subassembly is null && files.ContainsKey(p.Document)).ToList();
        top.AddRange(reusedNodes);
        foreach (var assemblyGroup in assemblies.Where(g => !reused.ContainsKey(g.Key)))
        {
            var owner=assemblyGroup.First().Subassembly!;
            var group=assemblyGroup.Where(p=>files.ContainsKey(p.Document)).ToArray();
            if (group.Length == 0) continue;
            if(group.Any(p => p.Subassembly!.Name!=owner.Name || !SamePose(p.Subassembly.Transform,owner.Transform)))
                throw new InvalidDataException("Несогласованная база подсборки.");
            var sub=(ModelDoc2)sw.NewDocument(Path.GetFullPath(template),0,0,0);
            if(sub is null || sub.GetType()!=2)throw new InvalidDataException("Не удалось создать подсборку.");
            var local=group.Select(p => p with {Transform=RelativeTransform(owner.Transform,p.Transform)}).ToArray();
            var placed=Populate(sw,sub,local,files,omissions,folder);
            if(placed.Count>0){
                var path=Path.Combine(native,$"{SafeName(owner.Name)} ({top.Count+1:D3}-узел).SLDASM");
                Save(sub,path);
                var props=sub.Extension.CustomPropertyManager[""];
                props.Add3("Наименование",30,owner.Name,2);
                Save(sub,path);
                var node=new Instance("subassembly:"+owner.Id,owner.Name,path,owner.Transform,false,owner.Name,DocumentKey:"subassembly:"+owner.Id);
                files.Add(node.Document,path); top.Add(node);
                foreach(var p in group.Where(p=>placed.ContainsKey(p.Id)))included.Add(p.Id,p);
            }
            sw.CloseDoc(sub.GetTitle());
        }
        var rootOmissions=new List<Omission>();
        var roots=Populate(sw,model,top.ToArray(),files,rootOmissions,folder);
        foreach(var omission in rootOmissions){
            if(omission.Id.StartsWith("subassembly:")){
                var owner=omission.Id[12..];
                reused.Remove(owner);
                foreach(var p in included.Values.Where(p=>p.Subassembly?.Id==owner).ToArray()){
                    included.Remove(p.Id); omissions.Add(omission with {Id=p.Id});
                }
            } else omissions.Add(omission);
        }
        foreach(var p in roots.Values.Where(p=>!p.Id.StartsWith("subassembly:")))included.Add(p.Id,p);
        var assembly=(AssemblyDoc)model;
        File.WriteAllText(Path.Combine(folder, "runner-omissions.json"), JsonSerializer.Serialize(omissions,
            new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase }));
        if (included.Count == 0) throw new Exception("Ни одного физического элемента собрать не удалось.");
        Progress(folder, "rebuild", 0, 0);
        model.ClearSelection2(true);
        model.FeatureManager.EnableFeatureTree = true;
        assembly.EnableAssemblyRebuild = false;
        if (!model.EditRebuild3()) throw new Exception("Ошибка перестроения сборки.");
        Verify(assembly, included);
        model.ShowNamedView2("", 7);
        model.ViewZoomtofit2();
        Save(model, Path.Combine(native, "PumpStation.SLDASM"));

        Progress(folder, "pack", 0, 0);
        var snapshot = Path.Combine(folder, "snapshot");
        Directory.CreateDirectory(snapshot);
        var pack = model.Extension.GetPackAndGo();
        pack.IncludeDrawings = false;
        if (!pack.GetDocumentNames(out object names) || names is not string[] references)
            throw new Exception("Не удалось получить список файлов Pack and Go.");
        var assemblyPath = model.GetPathName();
        var stagedFiles=files.Values.ToHashSet(StringComparer.OrdinalIgnoreCase);
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {"PumpStation.SLDASM"};
        var destinations = references.Select(path => {
            if(path.Equals(assemblyPath,StringComparison.OrdinalIgnoreCase))return Path.Combine(snapshot,"PumpStation.SLDASM");
            var stem=Path.GetFileNameWithoutExtension(path);
            if(!stagedFiles.Contains(path))stem=SafeName(stem);
            var ext=Path.GetExtension(path);
            var name=stem+ext; int n=0;
            while(!used.Add(name)) name=$"{stem} ({++n}){ext}";
            return Path.Combine(snapshot,name);
        }).ToArray();
        if (!pack.SetDocumentSaveToNames(destinations)) throw new Exception("Не удалось назначить пути Pack and Go.");
        var statuses = model.Extension.SavePackAndGo(pack) as int[];
        if (statuses is null || statuses.Length == 0 || statuses.Any(x => x != 0)) throw new Exception("Ошибка Pack and Go.");
        sw.CloseAllDocuments(true);
        Progress(folder, "verify", 0, 0);
        var verifiedFiles = new Dictionary<string, string>();
        var verified = VerifyPacked(sw, folder, included, verifiedFiles);
        File.WriteAllText(Path.Combine(folder, "verification.json"), JsonSerializer.Serialize(new { count = included.Count, instances = verified }, Json));
        var bom=included.Values.GroupBy(p=>p.Document).Select((g,i)=>new {
            position=i+1, name=g.First().DetailName??g.First().Name, quantity=g.Count(), unit="шт.",
            documentKey=g.Key, file=verifiedFiles[g.First().Id], material=g.First().Material,
            instances=g.Select(p=>p.Id).ToArray(), assemblies=g.Select(p=>p.Subassembly?.Id??"PumpStation").Distinct().ToArray()
        }).ToArray();
        File.WriteAllText(Path.Combine(folder,"bill-of-materials.json"),JsonSerializer.Serialize(new {complete=omissions.Count==0,omitted=omissions.Count,items=bom},Json));
        string Csv(object? v)=>"\""+(v?.ToString()??"").Replace("\"","\"\"")+"\"";
        File.WriteAllLines(Path.Combine(folder,"bill-of-materials.csv"),new[]{"Позиция;Наименование;Количество;Единица;Файл;Материал"}
            .Concat(bom.Select(p=>string.Join(";",new object?[]{p.position,p.name,p.quantity,p.unit,p.file,p.material}.Select(Csv)))),new System.Text.UTF8Encoding(true));
        if (reused.Count > 0)
            File.WriteAllText(Path.Combine(folder, "reused-components.json"), JsonSerializer.Serialize(reused.Values, Json));
    }

    static ModelDoc2 OpenStep(SldWorks sw, Instance instance, ref int errors)
    {
        string path = instance.Path;
        if (instance.SourceFile is not string source ||
            !(source.StartsWith("Equipment/Pumps/3D_Vertical_Prepared/EVR/", StringComparison.Ordinal) ||
              source.StartsWith("Equipment/Pumps/PreparedForAssembly/drawing-reference/EVR/", StringComparison.Ordinal) ||
              source.StartsWith("Equipment/Pumps/PreparedForAssembly/step/AQUASTRONG-EVR-", StringComparison.Ordinal)))
            return sw.LoadFile4(path, "r", sw.GetImportFileData(path), ref errors);

        // The STEP importer evaluates the large-assembly thresholds even for a
        // single multibody part. The EVR20-2 exterior contains 3479 surface bodies.
        int mapping = (int)swUserPreferenceIntegerValue_e.swImportNeutralAssemblyStructureMapping;
        int split = (int)swUserPreferenceToggle_e.swImportMultBodyAsPartData;
        int large = (int)swUserPreferenceToggle_e.swLargeAsmModeEnabled;
        int review = (int)swUserPreferenceToggle_e.swLargeAsmModeUseLargeDesignReview;
        int limit = (int)swUserPreferenceIntegerValue_e.swLargeAsmModeThreshold;
        int reviewLimit = (int)swUserPreferenceIntegerValue_e.swLargeAsmModeLargeDesignReviewThreshhold;
        int previousMapping = sw.GetUserPreferenceIntegerValue(mapping);
        bool previousSplit = sw.GetUserPreferenceToggle(split);
        bool previousLarge = sw.GetUserPreferenceToggle(large), previousReview = sw.GetUserPreferenceToggle(review);
        int previousLimit = sw.GetUserPreferenceIntegerValue(limit), previousReviewLimit = sw.GetUserPreferenceIntegerValue(reviewLimit);
        try {
            sw.SetUserPreferenceToggle(large, false);
            sw.SetUserPreferenceToggle(review, false);
            sw.SetUserPreferenceIntegerValue(limit, 1_000_000);
            sw.SetUserPreferenceIntegerValue(reviewLimit, 1_000_000);
            sw.SetUserPreferenceToggle(split, false);
            sw.SetUserPreferenceIntegerValue(mapping, (int)swImportNeutralAssemblyStructureMapping_e.swImportNeutralAssemblyStructureMapping_MultibodyPart);
            return sw.LoadFile4(path, "r", sw.GetImportFileData(path), ref errors);
        } finally {
            sw.SetUserPreferenceIntegerValue(limit, previousLimit);
            sw.SetUserPreferenceIntegerValue(reviewLimit, previousReviewLimit);
            sw.SetUserPreferenceToggle(large, previousLarge);
            sw.SetUserPreferenceToggle(review, previousReview);
            sw.SetUserPreferenceToggle(split, previousSplit);
            sw.SetUserPreferenceIntegerValue(mapping, previousMapping);
        }
    }

    static void DiagnoseImport(SldWorks sw, ModelDoc2 doc, Instance instance, List<object> report, bool assemblyChild = false)
    {
        if(doc.GetType()==2) {
            var assembly=(AssemblyDoc)doc;
            assembly.ResolveAllLightWeightComponents(false);
            var checkedParts=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var component in (assembly.GetComponents(false) as object[]??Array.Empty<object>()).Cast<Component2>().Where(c=>!c.IsSuppressed())) {
                if(component.GetModelDoc2() is not ModelDoc2 loaded || loaded.GetType()!=1)continue;
                var path=loaded.GetPathName();
                if(!Path.GetFullPath(path).StartsWith(Path.GetDirectoryName(doc.GetPathName())+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Вложенная деталь находится вне рабочей копии импортированной сборки.");
                if(!checkedParts.Add(path+"|"+component.ReferencedConfiguration))continue;
                int errors=0,warnings=0;
                var child=sw.OpenDoc6(path,1,1,component.ReferencedConfiguration,ref errors,ref warnings);
                if(child is null||errors!=0)throw new InvalidDataException("Не открылась рабочая копия вложенной детали.");
                try {
                    if(child.ConfigurationManager.ActiveConfiguration.Name!=component.ReferencedConfiguration && !child.ShowConfiguration2(component.ReferencedConfiguration))
                        throw new InvalidDataException("Не открылась конфигурация импортированной детали.");
                    DiagnoseImport(sw,child,instance with {Path=child.GetPathName(),DetailName=(instance.DetailName??instance.Name)+" / "+component.Name2},report,assemblyChild:true);
                    if(!child.Save3(1,ref errors,ref warnings)||errors!=0)throw new InvalidDataException("Не сохранилось исправление импортированной детали.");
                }
                finally { sw.CloseDoc(child.GetTitle()); }
            }
            int activationError=0;
            sw.ActivateDoc3(doc.GetTitle(),false,(int)swRebuildOnActivation_e.swDontRebuildActiveDoc,ref activationError);
            return;
        }
        int error=0;
        if(sw.ActivateDoc3(doc.GetTitle(),false,(int)swRebuildOnActivation_e.swDontRebuildActiveDoc,ref error) is null||error!=0)
            throw new InvalidDataException("Не удалось активировать деталь для диагностики импортирования.");
        var part=(PartDoc)doc;
        object[] Bodies(int type)=>part.GetBodies2(type,false) as object[]??Array.Empty<object>();
        int Faults()=>Bodies(-1).Cast<Body2>().Sum(b=>b.Check3?.Count??0);
        bool imported=instance.Origin=="generated" || Path.GetExtension(instance.Path).Equals(".step",StringComparison.OrdinalIgnoreCase)
            || Path.GetExtension(instance.Path).Equals(".stp",StringComparison.OrdinalIgnoreCase);
        for(var feature=doc.FirstFeature() as Feature;feature!=null&&!imported;feature=feature.GetNextFeature() as Feature)
            imported=feature.GetTypeName2() is "Imported" or "ImportedBody" or "BaseBody";
        var before=Faults(); int? result=null;
        // Aquastrong supplies some complete pump exteriors as open shells.
        // Retain these measured faces without asking the healer to close them.
        bool diagnose=imported && !(instance.SurfaceReference && instance.Origin=="library" && Bodies(0).Length==0 && Bodies(1).Length>0);
        if(diagnose) result=part.ImportDiagnosis(true,false,true,0);
        var after=Faults(); var solids=Bodies(0).Length; var surfaces=Bodies(1).Length;
        var warning=ImportQuality.Warning(instance.Origin,result,after,solids,surfaces,assemblyChild,instance.SurfaceReference);
        report.Add(new {documentKey=instance.Document,name=instance.DetailName??instance.Name,
            attempted=diagnose,result,faultsBefore=before,faultsAfter=after,solids,surfaces,warning});
    }

    static ModelDoc2 StageAssembly(SldWorks sw, ModelDoc2 doc, string destination, string? suffix = null)
    {
        Directory.CreateDirectory(destination);
        if(string.IsNullOrEmpty(doc.GetPathName()))Save(doc,Path.Combine(destination,"import.SLDASM"));
        var source=doc.GetPathName();
        var pack=doc.Extension.GetPackAndGo();pack.FlattenToSingleFolder=true;
        if(!pack.GetDocumentNames(out var names)||names is not string[] paths)throw new InvalidDataException("Не получены зависимости импортированной сборки.");
        // SOLIDWORKS resolves open documents by filename even across staging directories.
        var prefix=Path.GetFileName(destination);
        var targets=paths.Select((path,i)=>Path.Combine(destination,
            (suffix is null ? $"{prefix}-{i:D4}" : Path.GetFileNameWithoutExtension(path) + suffix) + Path.GetExtension(path))).ToArray();
        var index=Array.FindIndex(paths,path=>path.Equals(source,StringComparison.OrdinalIgnoreCase));
        if(index<0||!pack.SetDocumentSaveToNames(targets))throw new InvalidDataException("Не подготовлена копия импортированной сборки.");
        var statuses=doc.Extension.SavePackAndGo(pack) as int[];
        if(statuses is null||statuses.Length==0||statuses.Any(s=>s!=0))throw new InvalidDataException("Не скопированы зависимости импортированной сборки.");
        // Keep the destination station document alive throughout preparation.
        sw.CloseDoc(doc.GetTitle());
        int errors=0,warnings=0;
        var staged=sw.OpenDoc6(targets[index],2,1,"",ref errors,ref warnings);
        if(staged is null||errors!=0)throw new InvalidDataException("Не открылась рабочая копия импортированной сборки.");
        return staged;
    }

    static string? TryStageCachedAssembly(SldWorks sw, string native, Subassembly owner, Instance[] parts, CachedSubassembly cached, int index)
    {
        var sourceFolder = Path.Combine(native, $"cached-source-{index:D3}");
        var destination = Path.Combine(native, $"cached-{index:D3}");
        // Save Pack and Go may save the active document. Give it a disposable copy.
        var source = Path.Combine(sourceFolder, Path.GetFileName(cached.Path));
        ModelDoc2? staged = null;
        try
        {
            if (Directory.Exists(sourceFolder) || Directory.Exists(destination)) return null;
            Directory.CreateDirectory(sourceFolder);
            foreach (var file in Directory.EnumerateFiles(Path.GetDirectoryName(cached.Path)!))
                File.Copy(file, Path.Combine(sourceFolder, Path.GetFileName(file)));
            int errors = 0, warnings = 0;
            var doc = sw.OpenDoc6(source, 2, 1, "", ref errors, ref warnings);
            if (doc is null || errors != 0) throw new InvalidDataException($"Не открылась сохранённая подсборка (код {errors}).");
            staged = StageAssembly(sw, doc, destination, $" (узел {index+1:D3})");
            var assembly = (AssemblyDoc)staged;
            assembly.ResolveAllLightWeightComponents(false);
            var expected = parts.ToDictionary(p => p.Id, p => p with { Transform = RelativeTransform(owner.Transform, p.Transform) });
            var components = (assembly.GetComponents(true) as object[] ?? Array.Empty<object>()).Cast<Component2>().ToArray();
            if (components.Length != parts.Length) throw new InvalidDataException("Состав сохранённого узла изменился.");
            var seen = new HashSet<string>();
            foreach (var component in components)
            {
                var stored = Path.GetFullPath(component.GetPathName(), destination);
                if (!stored.StartsWith(destination + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(stored))
                    throw new InvalidDataException("Не скопирована зависимость сохранённого узла.");
                if (!cached.References.TryGetValue(component.ComponentReference, out var id) || !seen.Add(id) || !expected.TryGetValue(id, out var part))
                    throw new InvalidDataException("Не удалось сопоставить детали сохранённого узла.");
                if (!SamePose((double[])component.Transform2.ArrayData, part.Transform))
                    throw new InvalidDataException("Положение детали в сохранённом узле изменилось.");
                component.ComponentReference = id;
                var visibility = part.Hidden ? swComponentVisibilityState_e.swComponentHidden : swComponentVisibilityState_e.swComponentVisible;
                if (component.Visible != (int)visibility) component.Visible = (int)visibility;
            }
            Verify(assembly, expected, true);
            var path = Path.Combine(destination, $"{SafeName(owner.Name)} ({index+1:D3}-повтор).SLDASM");
            staged.Extension.CustomPropertyManager[""].Add3("Наименование", 30, owner.Name, 2);
            Save(staged, path);
            return path;
        }
        catch (Exception error) when (error is COMException or IOException or InvalidDataException)
        {
            Console.Error.WriteLine($"Cached assembly {owner.Name}: {error.Message}; rebuilding.");
            return null;
        }
        finally
        {
            if (staged is not null) sw.CloseDoc(staged.GetTitle());
            if (sw.GetOpenDocumentByName(source) is ModelDoc2 sourceDoc) sw.CloseDoc(sourceDoc.GetTitle());
        }
    }

    static Dictionary<string, Instance> Populate(SldWorks sw, ModelDoc2 model, Instance[] instances,
        Dictionary<string,string> files, List<Omission> omissions, string folder)
    {
        int activationError = 0;
        if (sw.ActivateDoc3(model.GetTitle(), false, (int)swRebuildOnActivation_e.swDontRebuildActiveDoc, ref activationError) is null || activationError != 0)
            throw new InvalidDataException("Не удалось активировать сборку после подготовки компонентов.");
        var assembly = (AssemblyDoc)model;
        var included = new Dictionary<string, Instance>();
        // This API uses true to suspend automatic rebuilds of the root assembly.
        assembly.EnableAssemblyRebuild = true;
        model.FeatureManager.EnableFeatureTree = false;
        var candidates = instances.Where(part => files.ContainsKey(part.Document)).ToArray();
        int processed = 0;
        Progress(folder, "insert", 0, candidates.Length);
        void Insert(Instance[] batch)
        {
            object[]? added = null;
            string reason = "SOLIDWORKS не вставил деталь в сборку.";
            try
            {
                added = assembly.AddComponents3(batch.Select(p => files[p.Document]).ToArray(),
                    batch.SelectMany(p => p.Transform).ToArray(), batch.Select(_ => "").ToArray()) as object[];
            }
            catch (COMException error) { reason = error.Message; }
            // After a partial COM failure, reconcile actual insertions before retrying singles.
            // Every component from earlier batches already has its snapshot ID.
            var inserted = added?.OfType<Component2>().ToArray();
            if (inserted?.Length != batch.Length)
                inserted = (assembly.GetComponents(true) as object[] ?? Array.Empty<object>()).Cast<Component2>()
                    .Where(c => !included.ContainsKey(c.ComponentReference ?? "")).ToArray();
            var missing = batch.ToList();
            foreach (var component in inserted)
            {
                string path = component.GetPathName();
                var actual = (double[])component.Transform2.ArrayData;
                int i = missing.FindIndex(p => files[p.Document].Equals(path, StringComparison.OrdinalIgnoreCase) && SamePose(actual, p.Transform));
                if (i < 0) throw new InvalidDataException("Не удалось сопоставить вставленный компонент со снимком.");
                var part = missing[i]; missing.RemoveAt(i);
                component.ComponentReference = part.Id;
                if (part.Configuration is string conf && component.ReferencedConfiguration != conf) component.ReferencedConfiguration = conf;
                if (Finish(part.Appearance) is double[] color) component.SetMaterialPropertyValues2(color,1,null);
                int visibility = part.Hidden ? (int)swComponentVisibilityState_e.swComponentHidden : (int)swComponentVisibilityState_e.swComponentVisible;
                if (component.Visible != visibility) component.Visible = visibility;
                included.Add(part.Id, part);
            }
            if (inserted.Length > 0)
            {
                model.ClearSelection2(true);
                if (model.Extension.MultiSelect2(inserted.Select(c => new DispatchWrapper(c)).ToArray(), false, null) == inserted.Length)
                    assembly.FixComponent();
                foreach (var c in inserted.Where(c => !c.IsFixed()))
                {
                    if (!c.Select4(false, null, false)) throw new InvalidDataException("Не удалось выбрать компонент для фиксации.");
                    assembly.FixComponent();
                    if (!c.IsFixed()) throw new InvalidDataException("Не удалось зафиксировать компонент.");
                }
            }
            if (batch.Length > 1) foreach (var p in missing) Insert(new[] { p });
            else if (missing.Count > 0) omissions.Add(new Omission(batch[0].Id, "part_creation", reason));
        }
        foreach (var batch in candidates.Chunk(32))
        {
            Insert(batch);
            processed += batch.Length;
            Progress(folder, "insert", processed, candidates.Length);
        }
        model.ClearSelection2(true);
        model.FeatureManager.EnableFeatureTree = true;
        assembly.EnableAssemblyRebuild = false;
        if (!model.EditRebuild3()) throw new InvalidDataException("Ошибка перестроения подсборки.");
        Verify(assembly, included, true);
        return included;
    }

    static void Progress(string folder, string phase, int done, int total)
    {
        // Progress is advisory. A concurrent status read must never fail a good build.
        var path = Path.Combine(folder, "progress.json");
        try {
            File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(new { phase, done, total }));
            File.Move(path + ".tmp", path, true);
        } catch (IOException) { }
    }

    static List<object> VerifyPacked(SldWorks sw, string folder, Dictionary<string, Instance> included, Dictionary<string, string>? files = null)
    {
        var snapshot = Path.Combine(folder, "snapshot");
        var reopened = (AssemblyDoc)OpenSnapshot(sw, folder);
        reopened.ResolveAllLightWeightComponents(false);
        Verify(reopened, included);
        var checkedDocuments = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (Component2 c in (object[])reopened.GetComponents(false))
        {
            var stored = c.GetPathName();
            if (string.IsNullOrEmpty(stored)) throw new InvalidDataException($"У компонента {c.Name2} отсутствует путь к файлу.");
            var path = Path.GetFullPath(stored, snapshot);
            if (!path.StartsWith(snapshot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(path))
                throw new InvalidDataException($"Компонент {c.Name2} ссылается на внешний или отсутствующий файл: {path}");
            var doc = c.GetModelDoc2() as ModelDoc2;
            if (doc == null && !checkedDocuments.Contains(path))
            {
                // Hidden or lightweight instances can have no in-memory document.
                // Open the exact packaged reference before accepting it.
                int errors = 0, warnings = 0;
                int type = Path.GetExtension(path).Equals(".sldasm", StringComparison.OrdinalIgnoreCase) ? 2 : 1;
                doc = sw.OpenDoc6(path, type, ResolvedReadOnly, "", ref errors, ref warnings);
                if (doc == null || errors != 0) throw new InvalidDataException($"Не удалось открыть зависимость {c.Name2} из снимка (код {errors}).");
            }
            if (doc != null && !Path.GetFullPath(doc.GetPathName()).Equals(path, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException($"Для {c.Name2} загружен другой файл: {doc.GetPathName()}");
            checkedDocuments.Add(path);
        }
        Console.WriteLine($"Verified {included.Count} instances and {checkedDocuments.Count} packaged documents");
        var report=new List<object>();
        var bodies=new Dictionary<(string,string),(int Solids,int Surfaces)>();
        foreach(Component2 c in PhysicalComponents(reopened)){
            var p=included[c.ComponentReference]; string path=c.GetPathName(), conf=c.ReferencedConfiguration;
            var doc=c.GetModelDoc2() as ModelDoc2 ?? sw.GetOpenDocumentByName(path) as ModelDoc2;
            if(doc is null)throw new InvalidDataException($"Не открылась деталь {p.Name}.");
            if(!bodies.TryGetValue((path,conf),out var counts)) bodies[(path,conf)]=counts=BodyCounts(doc);
            if(!ImportQuality.HasGeometry(p.Origin,p.SurfaceReference,counts.Solids,counts.Surfaces) || p.Configuration!=null && conf!=p.Configuration)
                throw new InvalidDataException($"Неверное тело или конфигурация: {p.Name}.");
            var actualColor=c.GetMaterialPropertyValues2(1,null) as double[];
            if(Finish(p.Appearance) is double[] wanted && (actualColor==null || actualColor.Length<3 || Enumerable.Range(0,3).Any(i=>Math.Abs(actualColor[i]-wanted[i])>.005)))
                throw new InvalidDataException($"Не сохранился цвет {p.Name}.");
            if(!Path.GetFileNameWithoutExtension(path).StartsWith(p.Label,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException($"Потеряно имя экземпляра {p.Name}: {c.Name2}");
            files?.Add(p.Id, Path.GetFileName(path));
            report.Add(new { id=p.Id,name=p.Name,component=c.Name2,file=Path.GetFileName(path),configuration=conf,solids=counts.Solids,surfaces=counts.Surfaces,
                origin=p.Origin,source=p.SourceFile,sourceHash=p.SourceHash,specPosition=p.SpecPosition,appearance=p.Appearance,documentKey=p.Document,subassembly=p.Subassembly?.Id,
                rgb=actualColor?.Take(3),transform=p.BrowserTransform??p.Transform,nativeTransform=(double[])c.Transform2.ArrayData });
        }
        return report;
    }

    internal static string SafeName(string value) {
        // The EASM publisher uses commas as tree-field separators, even inside
        // component names. Preserve the unabridged Russian text in Наименование.
        var clean=Regex.Replace(value.Replace('/','⁄').Replace(',','.'),@"[^\p{L}\p{N} Øø×()._=+⁄\-–—]+"," ");
        clean=Regex.Replace(clean,@"\s+"," ").Trim(' ','.');
        return string.IsNullOrEmpty(clean)?"Деталь":clean[..Math.Min(80,clean.Length)].TrimEnd(' ','.');
    }

    static double[]? Finish(string? color) => color switch {
        "red" => new[]{.75,.045,.03,.3,.75,.35,.35,0,0},
        "blue" => new[]{.035,.22,.65,.3,.75,.35,.35,0,0},
        "metal" => new[]{.72,.74,.76,.3,.70,.9,.8,0,0}, _=>null };

    static (int Solids,int Surfaces) BodyCounts(ModelDoc2 doc) {
        static int Count(PartDoc p,int type)=>(p.GetBodies2(type,false) as object[])?.Length??0;
        if(doc.GetType()==1) return (Count((PartDoc)doc,0),Count((PartDoc)doc,1));
        var a=(AssemblyDoc)doc;
        a.ResolveAllLightWeightComponents(false);
        var parts=(a.GetComponents(false) as object[]??Array.Empty<object>()).Cast<Component2>()
            .Where(c=>!c.IsSuppressed()).Select(c=>c.GetModelDoc2()).OfType<PartDoc>().ToArray();
        return (parts.Sum(p=>Count(p,0)),parts.Sum(p=>Count(p,1)));
    }

    const int ResolvedReadOnly = (int)swOpenDocOptions_e.swOpenDocOptions_Silent |
        (int)swOpenDocOptions_e.swOpenDocOptions_ReadOnly |
        (int)swOpenDocOptions_e.swOpenDocOptions_OverrideDefaultLoadLightweight;

    static ModelDoc2 OpenSnapshot(SldWorks sw, string folder)
    {
        var path = Directory.GetFiles(Path.Combine(folder, "snapshot"), "PumpStation.SLDASM", SearchOption.AllDirectories).Single();
        int errors = 0, warnings = 0;
        var model = sw.OpenDoc6(path, 2, ResolvedReadOnly, "", ref errors, ref warnings);
        if (model is null || errors != 0) throw new Exception($"Не удалось открыть готовую сборку (код {errors}).");
        return model;
    }

    static IEnumerable<Component2> PhysicalComponents(AssemblyDoc assembly)
    {
        IEnumerable<Component2> Walk(object[] items) {
            foreach(var c in items.Cast<Component2>()) {
                if((c.ComponentReference??"").StartsWith("subassembly:")) {
                    foreach(var child in Walk(c.GetChildren() as object[] ?? Array.Empty<object>())) yield return child;
                } else yield return c;
            }
        }
        return Walk(assembly.GetComponents(true) as object[] ?? Array.Empty<object>());
    }

    static double[] RelativeTransform(double[] parent, double[] world)
    {
        double[] InverseRotate(double[] v) => Enumerable.Range(0,3).Select(i=>Enumerable.Range(0,3).Sum(j=>v[j]*parent[3*i+j])).ToArray();
        return new[]{0,3,6}.SelectMany(i=>InverseRotate(world.Skip(i).Take(3).ToArray()))
            .Concat(InverseRotate(Enumerable.Range(9,3).Select(i=>world[i]-parent[i]).ToArray())).Concat(new double[]{1,0,0,0}).ToArray();
    }

    static void Verify(AssemblyDoc assembly, Dictionary<string, Instance> expected, bool topOnly=false)
    {
        var top = topOnly ? (assembly.GetComponents(true) as object[] ?? Array.Empty<object>()).Cast<Component2>().ToArray() : PhysicalComponents(assembly).ToArray();
        if (top.Length != expected.Count) throw new Exception("Состав сборки не совпадает с отчётом.");
        var seen = new HashSet<string>();
        foreach (Component2 c in top)
        {
            if (!seen.Add(c.ComponentReference)) throw new InvalidDataException("В сборке повторяется ID экземпляра.");
            if(!expected.TryGetValue(c.ComponentReference,out var part))throw new InvalidDataException("Неизвестный экземпляр в сборке.");
            var actual = (double[])c.Transform2.ArrayData;
            if (!SamePose(actual, part.Transform))
                throw new Exception($"Изменилось положение детали {part.Name}.");
        }
    }

    static bool SamePose(double[] actual, double[] wanted) => actual.Length >= 13 &&
        Enumerable.Range(0, 13).All(i => Math.Abs(actual[i] - wanted[i]) <= (i is >= 9 and <= 11 ? 1e-7 : 1e-8));

    static void Save(ModelDoc2 model, string path)
    {
        int errors = 0, warnings = 0;
        if (!model.Extension.SaveAs(path, 0, 1, null, ref errors, ref warnings) || errors != 0 || !File.Exists(path))
            throw new InvalidDataException($"Не удалось сохранить {System.IO.Path.GetFileName(path)} (код {errors}, предупреждения {warnings})");
    }
}
