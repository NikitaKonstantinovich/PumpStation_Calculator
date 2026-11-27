"""Build an offline CDM nozzle report from the native audit and pinned variants."""
import argparse
from base64 import b64encode
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import hashlib
from html import escape
import math
from pathlib import Path
import re
import json

FRONT = Path(__file__).resolve().parents[1]


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def num(n):
    return f"{n:g}".replace(".", ",")


def natural(s):
    return [int(x) if x.isdigit() else x.lower() for x in re.split(r"(\d+)",s)]


def step_link(r):
    return f'<a href="#s{r["sourceHash"]}">{escape(r["model"]+" "+r["execution"])}</a>'


def port(r, key, detail=False):
    s = r.get("seats",{}).get(key,{})
    if not s:
        h = r.get("interfaces",{}).get(key,{}).get("hex",[])
        if len(h)==2:
            spacing=math.dist(h[0]["center"],h[1]["center"])
            cap=", выступ "+"/".join(num(v["cap"]) for v in h)+" мм" if all(v["cap"] is not None for v in h) else ""
            return ("Два шестигранника S"+"/".join(num(v["flats"]) for v in h)+
                    ", межосевое "+num(spacing)+" мм"+cap+". Отдельный стержень и резьба требуют чертежа.")
        return "Свободные сквозные отверстия и задняя опора не подтверждены."
    base=f'{s["holes"]} × Ø{num(s["bore"])} на Ø{num(s["pcd"])}. До опоры {num(s["grip"])} мм.'
    if not s.get("lands") or not all(s["lands"]) or not s.get("seal"):
        return base+" Геометрия непрерывной опорной или привалочной площадки требует сверки."
    limits = s.get("freeProjection",[s["projection"] if c[2] else None for c in s["clear"]])
    limit = min(limits) if all(x is not None for x in limits) else None
    text = f' М{s["bolt"]}, шайба Ø{num(s["washerOD"])}.'
    if not all(l[1]>=s["washerOD"]/2 and l[0]<s["washerOD"]/2 for l in s["lands"]):
        text+=" Шайба выходит за границу плоской опоры."
    if not all(c[0] and c[1] for c in s["clear"]):
        text+=" Огибающая шайбы или шестигранника пересекает корпус."
    if limit is None:
        text+=" Свободный проход стержня через весь фланец не подтверждён."
    else:
        text+=f' Свободный выступ стержня за опору проверен до {num(limit)} мм.'
        if limit < s["projection"]:
            text+=f' При {num(limit+1)} мм обнаружено пересечение.'
    if detail:
        margin=min(l[1] for l in s["lands"])-s["washerOD"]/2
        band=", ".join("Ø"+num(v[0])+"–"+num(v[1]) for v in s["seal"])
        text+=f' Торец X={num(s["point"][0])}, опора X={num(s["back"])} мм. Уплотнительное кольцо поверхности {band} мм. Наименьший запас у края шайбы {num(margin)} мм. Контрольная гайка S{num(s["flats"])}, высота {num(s["nut"])} мм, толщина шайбы {num(s["washer"])} мм.'
    return base+text


def tr(cells, anchor=""):
    return ("<tr"+(f' id="{anchor}"' if anchor else "")+"><td>"+"</td><td>".join(cells)+"</td></tr>")


def table(id_,title,explanation,headers,rows):
    return (f'<section id="{id_}"><h2>{title} · {len(rows)}</h2><p>{explanation}</p>'
            f'<label>Поиск в таблице <input type="search" aria-controls="t{id_}" placeholder="Модель, артикул или размер"></label> '
            f'<output aria-live="polite">{len(rows)}</output><div class="wrap"><table id="t{id_}"><thead><tr>'+
            "".join("<th>"+s+"</th>" for s in headers)+"</tr></thead><tbody>"+"".join(rows)+"</tbody></table></div></section>")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("solids",type=Path); parser.add_argument("variants",type=Path); parser.add_argument("output",type=Path)
    parser.add_argument("--cad-root",type=Path,required=True,help="Library containing original STEP files and the normalization index")
    parser.add_argument("--section",type=Path,help="Verified PNG showing the CDM3-10 nozzle cross-sections")
    args=parser.parse_args()
    rows=sorted((read(p) for p in args.solids.glob("*.json")),key=lambda r:(natural(r["model"]),not r["selected"],r["execution"]))
    variants=read(args.variants)
    coverage=read(FRONT/"artifacts/cdm-flow-audit-2026-10-26/catalog-coverage.json")
    expected=read(FRONT/"artifacts/cdm-flow-audit-2026-10-26/report.json")["models"]
    if len(rows)!=len(expected) or any(r.get("error") or len(r["seats"])+len(r.get("interfaces",{}))!=2 for r in rows):
        raise ValueError("Missing native port measurements")
    index=read(args.cad_root/"Equipment/Pumps/3D_Normalized/normalization-index.json")
    originals={r["outputSha256"]:r for r in index["models"] if r.get("manufacturer")=="CNP" and r.get("series")=="CDM"}
    raw_folder=args.cad_root/"Equipment/Pumps/3D/vertical_multistage/CNP/CDM"
    supplied={p.resolve() for p in raw_folder.rglob("*") if p.suffix.lower() in (".step",".stp")}
    indexed={(args.cad_root/r["sourceFile"]).resolve() for r in originals.values()}
    if supplied!=indexed or len(indexed)!=len(rows):
        raise ValueError("Original STEP inventory differs from the normalized models")
    def verify_original(entry):
        with (args.cad_root/entry["sourceFile"]).open("rb") as f:
            digest=hashlib.file_digest(f,"sha256").hexdigest()
        if digest!=entry["sourceSha256"] or not entry["originalGeometryDefinitionsPreserved"]:
            raise ValueError("Original STEP changed: "+entry["sourceFile"])
    with ThreadPoolExecutor(max_workers=4) as workers:
        list(workers.map(verify_original,originals.values()))
    profiles=read(FRONT/"public/model-assets/manifest.json")["profiles"]
    by_hash={r["sourceHash"]:r for r in rows}
    by_model=defaultdict(list)
    for r in rows: by_model[r["model"]].append(r)
    flow=read(FRONT/"data/cdm-reviewed-cad-ports.json")
    exact=sum(v["scope"]=="variant_step" for v in variants["items"])
    ref=sum(v["scope"]=="model_reference" for v in variants["items"])
    missing=sum(not v["cad"] for v in variants["items"])
    special=len(variants["items"])-exact-ref-missing
    articles=[]
    for v in sorted(variants["items"],key=lambda v:(natural(v["model"]),v["article"])):
        r=by_hash.get(v["cad"])
        if v["cad"] and not r: raise ValueError("Unexamined registered STEP: "+v["id"])
        if v["scope"]=="variant_step": status="STEP привязан к этому артикулу."
        elif v["scope"]=="model_reference": status="Компоновочная модель. Принадлежность этого корпуса артикулу требует сверки."
        elif r: status="Отдельная компоновочная привязка CDM15-6 с другим исполнением двигателя."
        else:
            status="У артикула отсутствует зарегистрированный STEP."
            if v["nonRound"]:
                candidates=[m for m in by_model[v["model"]] if not m["selected"] and m["execution"].startswith("Y")]
                if len(candidates)==1:
                    r=candidates[0]
                    status+=" Овальное исполнение. Для сравнения приведён отдельный корпус того же типоразмера."
        cols=[escape(v["model"]),escape(v["article"]),escape(v["execution"] or "—"),status]
        cols += [step_link(r) if r else "—"]
        for side in ("inlet","outlet"):
            cat=v.get(side) or {}
            designation=f'DN{cat["dn"]}' if cat.get("dn") else "DN не указан"
            if cat.get("maxPressure"): designation+=f', предел {num(cat["maxPressure"])} бар'
            cols.append(designation+"<br>"+(port(r,side) if r else "Обмер отсутствует."))
        if r and r["flow"] not in ("confirmed_matches","confirmed_corrected"):
            cols[3]+=" Направление потока не подтверждено. Столбцы показывают физические стороны A и B."
        articles.append(tr(cols))
    models=[]
    for ident,name in sorted([(r["pumpId"],r["model"]) for r in rows if r["selected"]]+
                             [(r["id"],r["model"]) for r in coverage["withoutCad"]],key=lambda r:natural(r[1])):
        entries=[r for r in by_model[name] if r["pumpId"]==ident]
        models.append(tr([escape(name),escape(ident)," / ".join(step_link(r) for r in entries) or "В библиотеке исходный STEP отсутствует."]))
    if len(models)!=coverage["catalogueCount"]: raise ValueError("Legacy model coverage mismatch")
    steps=[]
    for r in rows:
        raw_key=r["sourceHash"] if r["sourceHash"] in originals else profiles[r["pumpId"]]["flowReview"]["previousNormalizedHash"]
        raw=originals[raw_key]
        description=("Основной" if r["selected"] else "Альтернативный корпус")
        if r["flow"] in ("confirmed_matches","confirmed_corrected"):
            description+=". Направление подтверждено."
        else:
            description+=". Указаны физические стороны A и B, направление требует подтверждения."
        steps.append(tr([escape(r["model"]+" "+r["execution"]),description,port(r,"inlet",True),port(r,"outlet",True),
                         "Исходный STEP<br>"+escape(raw["sourceFile"])+f'<br><code>{raw["sourceSha256"]}</code><br>Система координат калькулятора<br>'+
                         escape(r["source"])+f'<br><code>{r["sourceHash"]}</code>'],"s"+r["sourceHash"]))
    groups=Counter(("round" if len(r["seats"])==2 else "hex" if len(r.get("interfaces",{}))==2 and
                    all(len(p.get("hex",[]))==2 for p in r["interfaces"].values()) else "open") for r in rows)
    selected=next(r for r in rows if r["pumpId"]=="95" and r["selected"])
    html="""<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Посадка крепежа CNP CDM</title><style>
*{box-sizing:border-box}body{font:16px/1.48 system-ui,sans-serif;color:#172c37;margin:auto;padding:24px;max-width:1500px}h1{font-size:2rem}h2{margin-top:2.2rem}p{max-width:92ch}a{color:#005980}nav a{margin-right:1em}label{font-weight:600}input{padding:.42em;width:min(22em,75vw)}.wrap{margin-top:.75rem;max-height:68vh;overflow:auto;border:1px solid #c1cdd1}table{width:100%;border-collapse:separate;border-spacing:0;font-size:.87rem}th,td{text-align:left;vertical-align:top;border-bottom:1px solid #d9dfe1;padding:.45em .65em}th{position:sticky;top:0;background:#e3f0f3}td{overflow-wrap:anywhere}tr:target{background:#fff2b6}code{font-size:.8em}output{color:#456} @media print{input,label,output,nav{display:none}.wrap{max-height:none;overflow:visible}th{position:static}}
</style><h1>Посадка крепежа на патрубках CNP CDM</h1>
<p>27 ноября 2026 г. Рабочая копия калькулятора, каталог проекта 5454184. Все линейные размеры даны в миллиметрах.</p>
<nav><a href="#articles">Артикулы</a><a href="#models">Типоразмеры</a><a href="#steps">Исходные STEP</a></nav>"""
    html+=f'<p>Сверено {len(articles)} артикулов. Привязка к исполнению есть у {exact}, компоновочная модель у {ref}, отдельная привязка у {special}. Для {missing} артикулов STEP не зарегистрирован. В библиотеке {len(models)} типоразмера, из них для {coverage["withoutCadCount"]} отсутствует исходный файл.</p>'
    overview=f'Проверено {len(rows)} файлов и {len(rows)*2} патрубков. В {groups["round"]} файлах обмерены пары круглых фланцев, в {groups["hex"]} обнаружены по два шестигранника на каждой стороне.'
    if groups["open"]:
        overview+=f' Для {groups["open"]} файлов тип посадки требует отдельной сверки.'
    html+='<p>'+overview+'</p>'
    clearance=defaultdict(set)
    for r in rows:
        family=r["model"].split("-")[0]
        for s in r["seats"].values():
            if not s.get("clear") or not all(s.get("lands",[])): continue
            if not all(c[0] for c in s["clear"]):
                clearance["Пересечение шайбы с корпусом"].add(f'{family} (Ø{num(s["washerOD"])})')
            margin=s["washerOD"]/2-min(l[1] for l in s["lands"])
            if margin>.001:
                clearance["Край шайбы выступает за сплошную площадку"].add(f'{family} (Ø{num(s["washerOD"])} на {num(margin)} мм)')
            lengths=s.get("freeProjection",[])
            if lengths and all(v is not None for v in lengths) and min(lengths)<s["projection"]:
                clearance["Ограничен выступ стержня за заднюю опору"].add(f'{family} (М{s["bolt"]}, до {num(min(lengths))} мм)')
    if clearance:
        html+='<h2>Ограничения по геометрии корпуса</h2><ul>'
        for title, findings in clearance.items():
            html+='<li>'+title+' — '+', '.join(sorted(findings,key=natural))+'.</li>'
        html+='</ul>'
    html+=f'<h2>CDM3-10 в проекте 5454184</h2><p>Артикул 1100092239, FSWPC, второй контур. С обеих сторон четыре М12×55, головкой к вставке, с шайбой и гайкой у насоса. Пакет 36 мм состоит из фланца насоса 18 мм, прокладки 2 мм и ответного фланца 16 мм. Шайба Ø24 × 2,5 мм, гайка S19 высотой 10 мм. От задней опоры до конца болта 19 мм, за гайкой 6,5 мм. <a href="#s{selected["sourceHash"]}">Измерения обоих патрубков</a>.</p>'
    if args.section:
        png=args.section.read_bytes()
        if not png.startswith(b"\x89PNG\r\n\x1a\n"): raise ValueError("Expected a PNG cross-section")
        html+='<figure style="max-width:1100px;margin:1em 0"><img style="width:100%;height:auto" alt="Разрез через ось болта на обоих патрубках. Шайба и гайка опираются на корпус, за гайкой остаётся 6,5 мм." src="data:image/png;base64,'+b64encode(png).decode("ascii")+'"><figcaption>Сечение обоих фланцев насоса по STEP проходит через ось трубы и ось болта. Крепёж показан в номинальных размерах с упрощённым контуром резьбы и фасок.</figcaption></figure>'
    html+='<p>Для прокладки исполнения А DN25 её STEP даёт Ø69 × Ø29 × 2 мм. Размеры кольца совпадают для PN10, 16, 25 и 40. <a href="https://www.zaar.ru/gosty/gost-15180-86.pdf">ГОСТ 15180-86, таблица 3</a>.</p>'
    html+='<p>В исходных STEP измерены плоскости, стенки отверстий, непрерывная опора вокруг каждого отверстия и свободное пространство для стержня, шайбы и описанной окружности шестигранника. Свободный выступ отсчитывается от задней опоры. Если длинный стержень пересекает корпус, последняя свободная длина проверена с шагом 1 мм. Для прочих артикулов конкретная длина болта зависит от ответного фланца и прокладки. Затяжка и расчёт прочности в объём геометрического обмера не входят.</p>'
    html+=table("articles","Артикулы закреплённого каталога","У компоновочных и альтернативных STEP размеры относятся к показанному корпусу. Для проектного комплекта дополнительно сверяются выбранные DN, PN, ответный фланец и длина болта.",
                ["Типоразмер","Артикул","Исполнение","Применимость","STEP","Вход / A","Выход / B"],articles)
    html+=table("models","Типоразмеры библиотеки","Идентификаторы и варианты исходных STEP из каталога геометрии.",["Типоразмер","ID","Исходные STEP"],models)
    html+=table("steps","Обмеры исходных STEP","Имена и SHA-256 относятся к реально обмеренной геометрии. Исправленная по стрелкам копия одного корпуса учтена один раз.",
                ["Модель и исполнение","Назначение","Всасывание / A","Напор / B","Файл и SHA-256"],steps)
    html+=f'<p>Версия каталога <code>{escape(variants["snapshot"])}</code>. По стрелкам и координатам в реестре приложения закреплено {len(flow)} обмеренных моделей CDM.</p>'
    html+="""<script>for(const s of document.querySelectorAll('section')){const input=s.querySelector('input'),out=s.querySelector('output'),rows=[...s.querySelectorAll('tbody tr')];input.addEventListener('input',()=>{const q=input.value.toLocaleLowerCase().trim();let n=0;for(const r of rows){r.hidden=!r.textContent.toLocaleLowerCase().includes(q);if(!r.hidden)n++}out.value=n})}function reveal(){const r=document.getElementById(location.hash.slice(1));if(r?.tagName==='TR'){const input=r.closest('section').querySelector('input');if(r.hidden){input.value='';input.dispatchEvent(new Event('input'))}r.scrollIntoView({block:'center'})}}window.addEventListener('hashchange',reveal);reveal()</script></html>"""
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(html,encoding="utf8")
    print(json.dumps(dict(articles=len(articles),models=len(models),files=len(rows),**dict(groups)),ensure_ascii=False))


if __name__=="__main__":
    main()
