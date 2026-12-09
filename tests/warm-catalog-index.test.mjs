import test from 'node:test';
import assert from 'node:assert/strict';
import {warmCatalogIndexes} from './warm-catalog-index.mjs';
test('prepara la generación exacta, espera su propagación y verifica búsquedas nuevas sin caché de palabra',async()=>{
 let attempts=0,pauses=0;const queries=[];
 const fetcher=async(input,options)=>{const url=new URL(input);if(url.pathname.endsWith('/prepare')){if(!options)return Response.json({regions:[]});const body=JSON.parse(options.body);assert.equal(body.expectedGeneration,'test-generation');if(++attempts===1)return Response.json({generation:'old'},{status:409});return Response.json({ready:true,records:123,generation:'test-generation'});}queries.push(url);assert.equal(url.searchParams.has('snapshot'),false);return Response.json({data:{total:5},coverage:{indexed:true,generatedAt:'test-generation'}},{headers:{'Server-Timing':'catalog;dur=120'}});};
 const report=await warmCatalogIndexes({origin:'https://example.invalid',fetcher,readIndex:async()=>({generatedAt:'test-generation'}),pause:async()=>{pauses++;}});
 assert.equal(report.success,true);assert.equal(pauses,1);assert.equal(queries.length,5);assert.equal(report.regions[0].records,123);
});
test('un catálogo sin índice no se presenta como una optimización exitosa',async()=>{
 const fetcher=async(input,options)=>String(input).includes('/prepare')?Response.json(options?{ready:true,records:10,generation:'test-generation'}:{regions:[]}):Response.json({data:{total:1},coverage:{indexed:false}},{headers:{'Server-Timing':'catalog;dur=15000'}});
 const report=await warmCatalogIndexes({origin:'https://example.invalid',fetcher,readIndex:async()=>({generatedAt:'test-generation'})});assert.equal(report.success,false);assert.equal(report.errors.length,5);
});
test('una cabecera rápida no oculta una respuesta completa lenta',async()=>{
 let now=0;
 const fetcher=async(input,options)=>{
  if(String(input).includes('/prepare'))return Response.json(options?{ready:true,records:10,generation:'test-generation'}:{regions:[]});
  now+=2500;return Response.json({data:{total:1},coverage:{indexed:true}},{headers:{'Server-Timing':'catalog;dur=10'}});
 };
 const report=await warmCatalogIndexes({origin:'https://example.invalid',fetcher,clock:()=>now,readIndex:async()=>({generatedAt:'test-generation'})});
 assert.equal(report.success,false);assert.equal(report.queries.length,0);assert.equal(report.errors.length,5);
 assert.ok(report.errors.every(error=>/respuesta completa/.test(error.error)));
});

test('retiene medición completa de búsquedas que fallan por latencia',async()=>{
 let now=0;
 const fetcher=async(input,options)=>{
  if(String(input).includes('/prepare'))return Response.json(options.body?{ready:true,records:10,generation:'g'}:{regions:[]});
  now+=2300;return Response.json({data:{total:2},coverage:{indexed:true,generatedAt:'g'}},{headers:{'Server-Timing':'catalog;dur=70','x-catalog-cache':'hit'}});
 };
 const report=await warmCatalogIndexes({origin:'https://example.invalid',fetcher,clock:()=>now,readIndex:async()=>({generatedAt:'g'})});
 assert.equal(report.success,false);
 for(const e of report.errors){
  assert.equal(e.http,200);assert.equal(e.headersMs,2300);assert.equal(e.elapsedMs,2300);
  assert.equal(e.serverMs,70);assert.equal(e.indexed,true);assert.equal(e.generation,'g');
  assert.equal(e.cache,'hit');assert.ok(e.bytes>0);
 }
});

test('distingue cambios de zona y registra HTTP, tiempo e identificador sin coordenadas',async()=>{
 const one={province:'AR-C',storeIds:['a','b'],lat:-34,lon:-58,radiusKm:25};
 let now=0;
 const fetcher=async(input,options)=>{
  if(String(input).includes('/prepare')){
   if(!options.body)return Response.json({regions:[one,{...one,radiusKm:40},{...one,storeIds:['b','a']}]});
   const scope=JSON.parse(options.body);
   if(scope.province==='AR-J')return Response.json({ready:true,generation:'g',records:11});
   now+=100;
   return Response.json({error:'Una sucursal elegida ya no tiene precios recientes en este radio. Volvé a elegirla.'},{status:503});
  }
  return Response.json({data:{total:2},coverage:{indexed:true,generatedAt:'g'}},{headers:{'Server-Timing':'catalog;dur=70'}});
 };
 const report=await warmCatalogIndexes({origin:'https://example.invalid',fetcher,clock:()=>now,readIndex:async()=>({generatedAt:'g'})});
 assert.equal(report.success,false);assert.equal(report.errors.length,2);
 assert.notEqual(report.errors[0].fixture,report.errors[1].fixture);
 assert.ok(report.errors.every(e=>e.failureKind==='scope_not_eligible'&&e.http===503&&e.attempts===1&&e.elapsedMs===100&&e.storeCount===2&&!('lat' in e)));
});
