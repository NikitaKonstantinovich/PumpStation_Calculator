int checks=0;
void Check(bool ok){if(!ok)throw new Exception("Import quality assertion failed");checks++;}
void Reject(string? origin,int? result,int faults,int solids,int surfaces,bool assemblyChild=false){
    try{ImportQuality.Warning(origin,result,faults,solids,surfaces,assemblyChild);throw new Exception("Invalid geometry was accepted");}
    catch(InvalidDataException){checks++;}
}
Check(ImportQuality.Warning("library",0,0,1,0)==null);
Check(ImportQuality.Warning("generated",0,0,1,0)==null);
Check(ImportQuality.Warning("library",0,1,1,1)?.Contains("поверхностных тел 1")==true);
Check(ImportQuality.Warning("library",0,6,1,0)?.Contains("замечаний геометрии 6")==true);
Reject("generated",0,1,1,0);
Reject("generated",0,0,1,1);
Reject("library",0,0,0,1);
Check(ImportQuality.Warning("library",null,0,0,1,assemblyChild:true)?.Contains("Поверхностных тел 1")==true);
Reject("library",0,0,0,0,assemblyChild:true);
Reject("library",-1,0,0,1,assemblyChild:true);
Reject("generated",0,0,0,1,assemblyChild:true);
Reject("library",-1,0,1,0);
Reject(null,0,1,1,0);
Check(ImportQuality.HasGeometry("library",true,0,3));
Check(!ImportQuality.HasGeometry("library",true,0,0));
Check(!ImportQuality.HasGeometry("generated",true,0,3));
Check(!ImportQuality.HasGeometry("library",false,0,3));
Check(ImportQuality.Warning("library",null,0,0,3,surfaceReference:true)?.Contains("Поверхностных тел 3")==true);
Console.WriteLine($"PASS {checks} import quality checks");
