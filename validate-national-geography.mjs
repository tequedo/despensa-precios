import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {provinceFor,PROVINCES} from './price-safety.mjs';
// Versioned official Georef/IGN export, fetched 2026-12-09.
const source='https://infra.datos.gob.ar/georef/provincias.geojson';
const snapshotSha256='b086852064c26813d9f607c82c91b4e74e18ea83fd21993ddedd473cf8495af5';
const snapshot=await readFile(new URL('./geography/provincias.geojson',import.meta.url));
if(createHash('sha256').update(snapshot).digest('hex')!==snapshotSha256)throw new Error('Georef: SHA-256 del mapa local no coincide');
const data=JSON.parse(snapshot);
if(data.type!=='FeatureCollection'||!Array.isArray(data.features)||data.features.length!==PROVINCES.length)throw new Error('Georef: colección inválida');
const geometries=new Map();
function validPosition(p){return Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<=90;}
function validRing(r){return Array.isArray(r)&&r.length>=4&&r.every(validPosition)&&r[0][0]===r.at(-1)[0]&&r[0][1]===r.at(-1)[1];}
function validPolygon(p){return Array.isArray(p)&&p.length>0&&p.every(validRing);}
for(const f of data.features){
 const p=PROVINCES.find(p=>p.code===f.properties?.iso_id&&provinceFor(f.properties?.id)?.code===p.code);
 const g=f.geometry;
 const valid=g?.type==='Polygon'?validPolygon(g.coordinates):g?.type==='MultiPolygon'&&Array.isArray(g.coordinates)&&g.coordinates.length>0&&g.coordinates.every(validPolygon);
 if(f.type!=='Feature'||!p||!valid||geometries.has(p.code))throw new Error('Georef: jurisdicción inválida o duplicada: '+f.properties?.id);
 geometries.set(p.code,g);
}
if(geometries.size!==PROVINCES.length)throw new Error('Georef no contiene todas las jurisdicciones');
function inRing(x,y,ring){let inside=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const [xi,yi]=ring[i],[xj,yj]=ring[j];if(((yi>y)!==(yj>y))&&(x<(xj-xi)*(y-yi)/(yj-yi)+xi))inside=!inside;}return inside;}
function contains(geometry,x,y){if(!Number.isFinite(x)||!Number.isFinite(y))return false;const polygons=geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates;return polygons.some(poly=>inRing(x,y,poly[0])&&!poly.slice(1).some(ring=>inRing(x,y,ring)));}
const root=process.env.NATIONAL_OUTPUT_DIR??'data/national',coverage=JSON.parse(await readFile(join(root,'coverage.json'),'utf8')),rejected=[];
for(const p of PROVINCES){
 const path=join(root,p.code,'index.json'),index=JSON.parse(await readFile(path,'utf8'));
 index.stores=index.stores.filter(store=>{const valid=contains(geometries.get(p.code),store.longitude,store.latitude);if(!valid)rejected.push({externalId:store.externalId,declaredProvince:p.name,locality:store.locality,latitude:store.latitude,longitude:store.longitude,reason:'coordinates_do_not_confirm_declared_province'});return valid;});
 index.geographyVerified=true;index.geographySource=source;
 await writeFile(path,JSON.stringify(index)+'\n');
 const summary=coverage.provinces.find(entry=>entry.code===p.code);summary.stores=index.stores.length;summary.records=index.stores.reduce((n,s)=>n+s.records,0);
}
coverage.geographyVerified=true;coverage.geographyCheckedAt=new Date().toISOString();coverage.geographySource=source;
await writeFile(join(root,'coverage.json'),JSON.stringify(coverage)+'\n');
await writeFile(process.env.GEOGRAPHY_AUDIT_FILE??'data/national-geography-audit.json',JSON.stringify({checkedAt:coverage.geographyCheckedAt,source,snapshotSha256,rejectedCount:rejected.length,rejected},null,2)+'\n');
console.log(JSON.stringify({validatedProvinces:24,excludedStores:rejected.length,stores:coverage.provinces.reduce((n,p)=>n+p.stores,0),records:coverage.provinces.reduce((n,p)=>n+p.records,0)}));
