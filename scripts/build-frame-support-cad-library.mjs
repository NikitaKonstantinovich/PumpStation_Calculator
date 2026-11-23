// Native files use the same origin as the browser meshes; no placement correction.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const catalog=JSON.parse(await readFile(new URL('../data/frame-catalog-import.json',import.meta.url),'utf8'));
const rows=[];
for(const item of catalog.items.filter(i=>/^frame-support-[1-8]$/.test(i.id))){
 const cad=item.fields.find(f=>f.column==='FRAME_CAD')?.value;
 if(!cad)throw Error('Missing support CAD: '+item.id);
 const original=cad.source.replaceAll('\\','/'),offset=original.indexOf('/Equipment/');
 const source=offset>=0?original.slice(offset+1):original;
 if(!/^Equipment\/Fasteners\/3D\/Виброопоры\/[^/]+\.sldprt$/i.test(source)||source.split('/').includes('..'))throw Error('Invalid support CAD path: '+item.id);
 const digest=createHash('sha256').update(await readFile(cad.source)).digest('hex');
 if(digest!==cad.sourceHash)throw Error('Support CAD checksum mismatch: '+item.id);
 rows.push({equipmentId:item.id,source,sourceHash:digest});
}
if(rows.length!==8)throw Error('Expected the eight approved support models');
await writeFile(new URL('../data/frame-support-models.json',import.meta.url),JSON.stringify(rows,null,2)+'\n');
console.log('Verified native vibration support models: '+rows.length);
