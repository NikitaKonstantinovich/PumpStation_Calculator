"""Technical references only: do not invent supplier prices or component masses."""
import argparse
import hashlib
import json
from pathlib import Path

app=Path(__file__).resolve().parents[1]
reference=Path('outputs/pump-fasteners-2026-11-10/rivkle.pdf')
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--rivkle-pdf',type=Path,help='Local copy of Böllhoff RIVKLE 2307')
pdf=parser.parse_args().rivkle_pdf or next(parent/reference for parent in app.parents if (parent/reference).is_file())
source='https://media.boellhoff.com/files/pdf13/rivkle-blind-rivet-nuts-and-studs-en-2307.pdf'
items=[]
def item(ident,name,fields=None):
    items.append({'id':ident,'catalogId':'метизы','family':name,'fields':[{'column':k,'headerPath':[k],'value':v} for k,v in {'Наименование':name,**(fields or {})}.items()],'prices':[]})

def rivkle(d,lo,hi,head,tail,code,document,sha256=None):
    hole,head_diameter={6:(9,13),8:(11,16),10:(13,19),12:(16,23),14:(18,24)}[d]
    spec={'verified':True,'source':f'{document} · {code}','threadMm':d,'gripMinMm':lo,'gripMaxMm':hi,
          'headThicknessMm':head,'installedProjectionMm':tail,'holeDiameterMm':hole,'headDiameterMm':head_diameter}
    if sha256:
        spec['sourceSha256']=sha256
    item('frame-hardware-rivkle-'+code,f'Гайка-заклёпка М{d} RIVKLE {code}',
         {'FRAME_PUMP_FASTENER':True,'FRAME_RIVET':spec,'Диаметр резьбы, мм':d})

for side,label in [('left','левая'),('right','правая')]:
    item('frame-hardware-stand-'+side,'Стойка шкафа управления '+label,{'Источник':'Комплектация задана пользователем: одна левая и одна правая стойка','Исполнение':side})
for length in [25,35]:
    item(f'frame-hardware-bolt-m8-{length}',f'Болт М8×{length}',{'Диаметр резьбы, мм':8,'Длина болта, мм':length,'Источник':'Размер задан пользователем'})
for width in [600,800]:
    item(f'frame-hardware-profile-{width}',f'Профиль С-образный 40×40×20, L={width} мм',{'Источник':'Задано пользователем; учёт в штуках, цена не зависит от длины','Длина, мм':width})
# Steel, flat head, open end, page 22. L2 is the installed projection below
# the sheet, not a guessed multiple of the thread diameter.
source_hash=hashlib.sha256(pdf.read_bytes()).hexdigest()
for d,lo,hi,head,tail,code in [(6,3,5.5,1.5,9.3,'23301060055'),(8,3,5.5,1.5,11,'23301080055'),(10,1,3.5,2,15,'23301100035'),(10,3.5,6,2,15,'23301100060'),(12,1,4,2,17.1,'23301120040'),(12,4,7,2,17.1,'23301120070'),(6,5.5,8,1.5,10,'23301060080'),(8,.5,3,1.5,11,'23301080030'),(8,5.5,8,1.5,11.7,'23301080080'),(8,8,10.5,1.5,11.8,'23301080105'),(10,6,8.5,2,15,'23301100085'),(12,7,10,2,17.5,'23301120100'),(14,4.5,6,2.5,23.2,'23301140600')]:
    rivkle(d,lo,hi,head,tail,code,source+' · стр. 22',source_hash)
# The smaller M14 grip ranges have their own published installed length.
small_grip='https://media.boellhoff.com/files/pdf12/rivnut-en-fr-de-it-es.pdf · стр. 20'
rivkle(14,1.5,3,2.5,21.8,'23301140300',small_grip)
rivkle(14,3,4.5,2.5,21.8,'23301140450',small_grip)
# Complete the M12 length series needed by the reviewed raised pump bases.
# Standard sizes, not an assertion that these are already priced/stocked.
for length in [45,50,55,60,65,70,75,80]:
    item(f'frame-hardware-bolt-m12-{length}',f'Болт М12×{length} DIN933 Ц 8,8',{'FRAME_PUMP_FASTENER':True,'Диаметр резьбы, мм':12,'Длина болта, мм':length,'Источник':'Размерный ряд DIN 933; полная резьба. Цена и масса поставщика не заданы.','Справочный каталог':'https://www.fabory.com/en_NL/hexagon-head-screw-din-933-steel-zinc-plated-8-8-m12x60-s%3D19/p/01210120060'})
items.extend(json.loads((app/'data/frame-pump-standard-bolts.json').read_text(encoding='utf-8')))
for length in (50,55):
    item(f'frame-hardware-bolt-m14-{length}',f'Болт М14×{length} DIN933 Ц 8,8',
         {'FRAME_PUMP_FASTENER':True,'Диаметр резьбы, мм':14,'Длина болта, мм':length,
          'Источник':f'Fabory DIN 933, 8.8, 01210.140.{length:03d} · https://www.fabory.com/p/01210140{length:03d}'})
# Preserve reviewed prices, source notes, CAD and technical edits. Regeneration
# supplements the seed; it must never reset an already reviewed catalogue.
target=app/'data/frame-fasteners-import.json'
existing=json.loads(target.read_text(encoding='utf-8')) if target.exists() else {'schema':1,'prepared':'2026-11-15','items':[]}
known={row['id'] for row in existing['items']}
existing['items'].extend(row for row in items if row['id'] not in known)
target.write_text(json.dumps(existing,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(len(items))
