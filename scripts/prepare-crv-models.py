"""Register the VANDJORD DWG conversions and prepare layout STEP files for CRV B/N."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile

from model_assets import convert_step, file_hash, valid_stl

FRONT = Path(__file__).resolve().parents[1]
DRAWING = 'database/catalog-v2/documents/vandjord/vandjord-crv-old.pdf'
# PDF page, base L/W, mounting pitches along/across flow, base hole, base height,
# flange OD and drawn bore. The two CRV 5 bases use different factory drawings.
BASES = {
    '1N': (18,150,210,100,180,13,32,115,32), '3N': (22,150,210,100,180,13,32,115,32),
    '5N': (26,150,210,100,180,13,32,140,32), '5B': (24,141,220,100,180,13.5,30,140,35),
    '10': (28,199,247,130,215,14,25,145,40), '15': (30,199,247,130,215,14,35,160,50),
    '20': (32,199,247,130,215,14,35,160,50), '32': (34,225,298,170,240,14,30,185,74),
    '45': (36,245,330,190,266,14,45,200,80), '64': (38,245,330,190,266,14,45,220,100),
    '90': (40,255,348,199,280,14,45,220,100), '120': (42,340,472,275,380,18,40,270,125),
    '150': (44,340,472,275,380,18,40,270,125), '200': (46,460,600,385,500,20,40,300,150),
}
DRAWING_NOTE = 'Компоновочная модель по габаритному чертежу VANDJORD. Корпус, двигатель и фланцы упрощены. Сверление ответных фланцев — по паспорту исполнения.'


def read(path):
    return json.loads(path.read_bytes())


def write(path, content):
    text = json.dumps(content, ensure_ascii=False, separators=(',', ':')) + '\n'
    if not path.exists() or path.read_text('utf8') != text:
        with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
            staged = Path(tmp)/path.name
            staged.write_text(text, 'utf8', newline='\n')
            staged.replace(path)


def publish(src, dest, digest):
    if dest.exists():
        if file_hash(dest) != digest:
            raise ValueError(f'Existing file differs from indexed CAD: {dest}')
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        copy = Path(tmp) / dest.name
        shutil.copyfile(src, copy)
        if file_hash(copy) != digest:
            raise ValueError(f'Source checksum mismatch: {src}')
        copy.replace(dest)


def register_factory(root, dwg_dir):
    path = FRONT / 'data/crv-mounting.json'
    registry = read(path)
    models = registry['models']
    profiles = {}
    if any('originalHash' not in row for row in models.values()):
        directory = root/'work/vertical-pump-models-2026-11-19/CRV-profiles'
        profiles = {p['sourceHash']:p for f in directory.glob('*.json') if (p := read(f))}
    supplied = {f.name.casefold():file_hash(f) for f in dwg_dir.glob('*.dwg')} if dwg_dir else {}
    if dwg_dir is not None and not supplied:
        raise ValueError(f'No DWG files found in {dwg_dir}')
    matched = set()
    for digest, model in models.items():
        p = model if 'originalHash' in model else profiles[digest]
        mesh_name = f'model-{digest}-v1.stl'
        if (p['source'] != model['source'] or p['bounds'] != model['bounds'] or
                p['article'] != model['article'] or model['pumpId'] != p['pumpId'] or
                p['meshUrl'] != '/model-assets/'+mesh_name or file_hash(root/model['source']) != digest):
            raise ValueError(f'Invalid CRV binding: {digest}')
        original = root/p['originalSource']
        if file_hash(original) != p['originalHash']:
            raise ValueError(f'Original DWG checksum mismatch: {original}')
        filename = original.name.casefold()
        if filename in supplied and supplied[filename] == p['originalHash']:
            matched.add(filename)
        mesh = root/'frontend/public/model-assets'/mesh_name
        if not valid_stl(mesh) or file_hash(mesh) != p['meshHash']:
            raise ValueError(f'Invalid CRV mesh: {mesh}')
        publish(mesh, FRONT/'public/model-assets'/mesh_name, p['meshHash'])
        model.update(sourceHash=digest, meshUrl=p['meshUrl'], meshHash=p['meshHash'],
                     originalSource=p['originalSource'], originalHash=p['originalHash'])
    if supplied.keys()-matched:
        raise ValueError(f'No matching DWG conversion: {sorted(supplied.keys()-matched)}')
    write(path,registry)
    print(f'Factory STEP and STL verified: {len(models)}. Matching supplied DWG: {len(matched)}.', flush=True)
    return {p['article']: registry['patterns'][p['pattern']]['dn'] for p in models.values() if p['pumpId']}


def stable_step(content, article):
    # OCCT adds a per-process counter to PRODUCT and wraps that entity according to its length.
    # Both the counter and the export time would change the public, content-addressed URL.
    content = re.sub(rb"FILE_NAME\('[^']*',\s*'[^']+'",f"FILE_NAME('CRV-{article}.step','2000-01-01T00:00:00'".encode(),content,count=1)
    name = b"'VANDJORD CRV "+article.encode()
    pattern = rb"(#\d+ = PRODUCT\()"+name+rb" \d+',\s*"+name+rb" \d+',\s*'',\s*\(\s*(#\d+)\s*\)\s*\);"
    normalized,count = re.subn(pattern, lambda m: m[1]+name+b"',"+name+b"','',("+m[2]+b"));", content)
    if count != 1:
        raise ValueError(f'Unexpected STEP product record for {article}')
    return normalized


def drawing_model(task):
    root, row, dims, dn = task
    from OCP.Bnd import Bnd_Box
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
    from OCP.BRepBndLib import BRepBndLib
    from OCP.BRepCheck import BRepCheck_Analyzer
    from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
    from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
    from OCP.Interface import Interface_Static
    from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer
    from OCP.TopAbs import TopAbs_SOLID
    from OCP.TopExp import TopExp_Explorer

    def box(x,y,z,l,w,h):
        return BRepPrimAPI_MakeBox(gp_Pnt(x,y,z), l,w,h).Shape()

    def cylinder(x,y,z,axis,radius,length):
        return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x,y,z),gp_Dir(*axis)),radius,length).Shape()

    article, designation = row['article'], row['designation']
    family, suffix = re.fullmatch(r'CRV (\d+)-\S*?([BN]) .+', designation).groups()
    page,l,w,px,py,hole,base,od,bore = BASES.get(family+suffix) or BASES[family]
    span, axis = (row['dimensions'][k] for k in ('flange_face_to_face','flange_center_height'))
    b1,total,d1,d2 = (dims[k] for k in ('B1','overall_height','D1','D2'))
    motor = d1/2
    if not (0 < base < axis < b1 < total and d2 > .85*motor and px+hole < l and py+hole < w):
        raise ValueError(f'Inconsistent drawing dimensions for {article}')
    # Preserve overall height where a printed B1 + B2 total differs from its addends.
    motor_height = total-b1
    casing_radius = min(od*.41, l*.43)
    shape = box(-l/2,-w/2,0,l,w,base)
    z_axis = (0,0,1)
    def join(piece):
        nonlocal shape
        shape = BRepAlgoAPI_Fuse(shape,piece).Shape()
    def cut(piece):
        nonlocal shape
        shape = BRepAlgoAPI_Cut(shape,piece).Shape()
    join(cylinder(0,0,base-1,z_axis,casing_radius,b1-base+2))
    join(cylinder(0,0,b1-1,z_axis,motor,motor_height+1))
    join(box(.83*motor,-motor*.32,b1+.27*motor_height,d2-.83*motor,.64*motor,.35*motor_height))
    for z in (axis+od*.48,b1*.71,b1-8):
        if z>base and z+8<b1+1:
            join(cylinder(0,0,z,z_axis,casing_radius*1.10,8))
    # Only the mounting grid and mating faces are dimensioned here. A blank flange
    # rim avoids inventing bolt drilling or bolt grip for a pressure variant.
    thickness = min(20,od*.1)
    for side in (-1,1):
        direction = (side,0,0)
        join(cylinder(0,0,axis,direction,max(bore*.55,od*.31),span/2-1))
        join(cylinder(side*(span/2-thickness),0,axis,direction,od/2,thickness))
        cut(cylinder(side*(span/2-thickness-3),0,axis,direction,bore/2,thickness+4))
    for x in (-px/2,px/2):
        for y in (-py/2,py/2):
            cut(cylinder(x,y,-1,z_axis,hole/2,base+2))
    folder = root/'Equipment/Pumps/PreparedForAssembly/drawing-reference/VANDJORD-CRV'
    folder.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        step, mesh = Path(tmp)/'pump.step', Path(tmp)/'pump.stl'
        writer = STEPControl_Writer()
        Interface_Static.SetCVal_s('write.step.schema','AP214IS')
        Interface_Static.SetCVal_s('write.step.product.name','VANDJORD CRV '+article)
        if int(writer.Transfer(shape,STEPControl_AsIs)) != 1 or int(writer.Write(str(step))) != 1:
            raise ValueError(f'Could not write STEP: {article}')
        step.write_bytes(stable_step(step.read_bytes(),article))
        reader = STEPControl_Reader()
        if int(reader.ReadFile(str(step))) != 1 or not reader.TransferRoots():
            raise ValueError(f'Could not reopen STEP: {article}')
        solid = reader.OneShape()
        solids = TopExp_Explorer(solid,TopAbs_SOLID)
        if not solids.More() or not BRepCheck_Analyzer(solid).IsValid():
            raise ValueError(f'Invalid solid: {article}')
        solids.Next()
        if solids.More():
            raise ValueError(f'Disconnected pump bodies: {article}')
        bounds = Bnd_Box()
        BRepBndLib.AddOptimal_s(solid,bounds,False,False)
        actual = [round(x,3) for x in (*bounds.CornerMin().Coord(),*bounds.CornerMax().Coord())]
        expected = [-max(span/2,l/2,motor),-max(w/2,motor),0,max(span/2,l/2,d2),max(w/2,motor),total]
        if any(abs(a-b)>.05 for a,b in zip(actual,expected)):
            raise ValueError(f'Envelope differs from drawing: {article}: {actual} / {expected}')
        convert_step(step,mesh)
        if not valid_stl(mesh):
            raise ValueError(f'Empty display mesh: {article}')
        digest, mesh_hash = file_hash(step), file_hash(mesh)
        source = folder/f'{article}-{digest[:12]}.step'
        filename = f'model-{digest}-v1.stl'
        publish(step,source,digest)
        for target in (root/'Equipment/Pumps/PreparedForAssembly/meshes', FRONT/'public/model-assets'):
            publish(mesh,target/filename,mesh_hash)
    evidence = f'VANDJORD CRV · {DRAWING}, PDF {page} · {designation}'
    ports = [dict(id=id_,point=[sign*span/2,0,axis],axis=[sign,0,0],up=[0,0,1],dn=dn,
                  connection='flanged',plane='mating-face',provisional=True,source=evidence) for id_,sign in [('inlet',-1),('outlet',1)]]
    profile = dict(key='pump:'+row['variantId'],pumpId=row['variantId'],source=source.relative_to(root).as_posix(),
                   sourceHash=digest,meshUrl='/model-assets/'+filename,meshHash=mesh_hash,bounds=actual,units='mm',
                   mapping='crv_drawing_reference',ports=ports,warnings=[DRAWING_NOTE],evidence=evidence)
    return row['variantId'],dict(scope='drawing_reference',manufacturer='VANDJORD',series='CRV',model=designation,
             execution=designation,article=article,powerKw=row['motor']['power_kw'],frequencyHz=row['motor']['frequency_hz'],profile=profile)


def prepare(root, dwgs, jobs):
    factory = register_factory(root,dwgs)
    reviewed = [r for r in read(FRONT/'data/vertical-pump-installation-reviewed.json')['rows'] if r['series']=='CRV']
    legacy = {p['id']:p for p in read(FRONT/'public/pumps.json') if p['series']=='CRV'}
    if len(legacy)!=len(reviewed):
        raise ValueError('CRV catalogue and installation review differ')
    connections, tasks, aliases = {}, [], {}
    with sqlite3.connect((root/'database/catalog-v2/pumps.sqlite').as_uri()+'?mode=ro',uri=True) as db:
        for row in reviewed:
            article, variant, model_id = row['article'],row['variantId'],row['modelId']
            pump = legacy[model_id]
            if pump['model']!=row['designation'] or pump['article']!=article or variant!='VANDJORD:CRV:'+article:
                raise ValueError(f'CRV identity differs: {variant}')
            ports = list(db.execute('select side,dn,pn_nominal_bar,connection_type from ports where variant_id=? order by side',(variant,)))
            if len(ports)!=2 or [p[0] for p in ports]!=['inlet','outlet'] or ports[0][1:]!=ports[1][1:] or ports[0][3]!='round_flange':
                raise ValueError(f'Review asymmetric or changed CRV ports: {variant}')
            dn,pn = ports[0][1:3]
            options = sorted(v[0] for v in db.execute('select distinct dn from port_dn_options where variant_id=?',(variant,)))
            if dn is None:
                dn = factory[article]
                if dn not in options:
                    raise ValueError(f'BIM nozzle outside published options: {variant}')
            elif article in factory and dn!=factory[article]:
                raise ValueError(f'CAD/selector DN conflict: {variant}')
            connections[article] = dict(id=model_id,name=row['designation'],dn=int(dn),pn=int(pn),**({'options':options} if len(options)>1 else {}))
            if article not in factory:
                tasks.append((root,row,pump['dimensions'],int(dn)))
                aliases[model_id]=variant
    if tasks and file_hash(root/DRAWING) != next(e['sha256'] for e in tasks[0][1]['evidence'] if e['path']==DRAWING):
        raise ValueError('CRV dimension catalogue changed')
    with ProcessPoolExecutor(max_workers=jobs) as pool:
        drawings=dict(pool.map(drawing_model,tasks))
    write(FRONT/'data/crv-drawing-models.json',dict(models=drawings,legacyIds=aliases))
    write(FRONT/'data/crv-connections.json',connections)
    print(f'Catalogue articles: {len(reviewed)}. Drawing STEP models: {len(drawings)}.',flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',required=True,type=Path)
    parser.add_argument('--dwgs',type=Path)
    parser.add_argument('--jobs',type=int,default=4)
    args=parser.parse_args()
    prepare(args.root.resolve(),args.dwgs,args.jobs)
