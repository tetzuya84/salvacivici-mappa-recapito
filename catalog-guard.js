/* SalvaCivici 0.7.0 - modulo candidato per il catalogo pubblicato.
 * Nessuna dipendenza di rete/DOM. Non modifica acquisizioni, Firebase o IndexedDB.
 * Il chiamante deve leggere una pubblicazione privata autenticata, validare e
 * salvare atomicamente la cache per account. SHA-256 verifica integrità, NON autorizzazione.
 */
(function(root){
  'use strict';
  const SCHEMA='salvacivici-published-catalog/1';
  const HASH=/^[a-f0-9]{64}$/;
  const MAX_PAYLOAD_BYTES=700*1024;
  const str=x=>typeof x==='string'&&x.trim().length>0;
  const fail=m=>{throw new Error(m);};
  const sortObject=x=>Array.isArray(x)?x.map(sortObject):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,sortObject(x[k])])):x;
  const canonical=x=>JSON.stringify(sortObject(x));
  const same=(a,b)=>canonical(a)===canonical(b);
  const encoder=new TextEncoder();
  const norm=x=>String(x).trim().replace(/\s+/gu,' ').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('it-IT').replace(/[.]/g,'');
  const keyOf=r=>[norm(r.comune),norm(r.via),norm(r.civico).replace(/[\s/._-]/g,'')].join('|');
  const validPoint=r=>r&&typeof r==='object'&&str(r.id)&&str(r.masterKey)&&str(r.comune)&&str(r.via)&&str(r.civico)&&
    Number.isFinite(r.lat)&&Math.abs(r.lat)<=90&&Number.isFinite(r.lon)&&Math.abs(r.lon)<=180&&
    str(r.createdAt)&&Number.isFinite(Date.parse(r.createdAt))&&r.masterKey===[r.comune,r.via,r.civico].join('|');
  const validAcquisition=r=>r&&typeof r==='object'&&str(r.id)&&str(r.comune)&&str(r.via)&&str(r.civico)&&
    Number.isFinite(r.lat)&&Math.abs(r.lat)<=90&&Number.isFinite(r.lon)&&Math.abs(r.lon)<=180&&str(r.createdAt)&&Number.isFinite(Date.parse(r.createdAt));
  async function sha256(text){
    if(!root.crypto?.subtle)fail('Contesto HTTPS/WebCrypto richiesto per la verifica di integrità.');
    const bytes=await root.crypto.subtle.digest('SHA-256',encoder.encode(text));
    return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
  }
  function uniqueRecords(records,validate){
    if(!Array.isArray(records)||records.some(r=>!validate(r)))fail('Record non validi.');
    const ids=new Set(records.map(r=>r.id));
    if(ids.size!==records.length)fail('Identificativi duplicati.');
    return ids;
  }
  async function validatePublication(envelope,{ownerUid,previous=null}={}){
    if(!str(ownerUid)||!envelope||envelope.schema!==SCHEMA||envelope.ownerUid!==ownerUid)fail('Catalogo o account non riconosciuto.');
    if(!Number.isSafeInteger(envelope.revision)||envelope.revision<1||!Number.isSafeInteger(envelope.count)||envelope.count<1||!HASH.test(envelope.sha256||'')||typeof envelope.payload!=='string')fail('Metadati catalogo non validi.');
    if(encoder.encode(envelope.payload).length>MAX_PAYLOAD_BYTES)fail('Catalogo troppo grande.');
    if(await sha256(envelope.payload)!==envelope.sha256)fail('Contenuto catalogo alterato.');
    let body;try{body=JSON.parse(envelope.payload);}catch(_){fail('JSON catalogo non valido.');}
    if(!body||body.schema!==SCHEMA||body.ownerUid!==ownerUid||body.revision!==envelope.revision||body.count!==envelope.count)fail('Metadati interni non corrispondenti.');
    if(!str(body.sourceDate)||!/^\d{4}-\d{2}-\d{2}$/.test(body.sourceDate))fail('Data fonte assente o non valida.');
    const ids=uniqueRecords(body.records,validPoint);
    if(body.records.length!==body.count)fail('Conteggio catalogo non corrispondente.');
    if(new Set(body.records.map(r=>r.masterKey)).size!==body.records.length||new Set(body.records.map(keyOf)).size!==body.records.length)fail('Indirizzi duplicati nel catalogo.');
    if(!Array.isArray(body.receipts))fail('Ricevute di pubblicazione non valide.');
    const backupProofs=body.backupProofs??[];
    if(!Array.isArray(backupProofs)||backupProofs.some(b=>!b||b.ownerUid!==ownerUid||!HASH.test(b.sha256||'')||!str(b.fileId))||new Set(backupProofs.map(b=>b.sha256)).size!==backupProofs.length)fail('Prove backup non valide.');
    const receipts=new Set();
    for(const r of body.receipts){
      if(!r||!str(r.acquisitionId)||!HASH.test(r.acquisitionSha256||'')||!ids.has(r.catalogId))fail('Ricevuta senza acquisizione o civico catalogato.');
      const k=r.acquisitionId+'\u0000'+r.acquisitionSha256;
      if(receipts.has(k))fail('Ricevuta duplicata.');
      receipts.add(k);
    }
    if(previous){
      if(previous.ownerUid!==ownerUid||!Number.isSafeInteger(previous.revision)||!HASH.test(previous.sha256||''))fail('Cache precedente non valida per questo account.');
      if(envelope.revision<previous.revision)fail('Revisione precedente: cache mantenuta.');
      if(envelope.revision===previous.revision&&envelope.sha256!==previous.sha256)fail('Stessa revisione con dati diversi: cache mantenuta.');
    }
    return {ownerUid,revision:envelope.revision,sha256:envelope.sha256,records:body.records,receipts:body.receipts,backupProofs,sourceDate:body.sourceDate,changed:!previous||previous.sha256!==envelope.sha256};
  }
  const snapshotDigest=records=>sha256(canonical([...records].sort((a,b)=>a.id.localeCompare(b.id))));
  const acquisitionDigest=record=>{if(!validAcquisition(record))fail('Acquisizione non valida.');return sha256(canonical(record));};
  function compareSnapshots(a,b){
    uniqueRecords(a,validAcquisition);uniqueRecords(b,validAcquisition);
    return same([...a].sort((x,y)=>x.id.localeCompare(y.id)),[...b].sort((x,y)=>x.id.localeCompare(y.id)));
  }
  async function canClear({local,remote,catalog,ownerUid,backupProof,remoteUpdateTime}){
    // Chiamare solo DOPO lettura cloud e catalogo correnti autenticati. Il token
    // di concorrenza remoteUpdateTime deve essere usato nella PATCH condizionale.
    if(!str(ownerUid)||!catalog||catalog.ownerUid!==ownerUid||!Number.isSafeInteger(catalog.revision)||!Array.isArray(catalog.receipts)||!HASH.test(catalog.sha256||''))return {ok:false,reason:'catalog-not-verified'};
    if(!str(remoteUpdateTime))return {ok:false,reason:'remote-version-missing'};
    try{if(!compareSnapshots(local,remote))return {ok:false,reason:'device-conflict'};}catch(_){return {ok:false,reason:'invalid-acquisitions'};}
    if(!local.length)return {ok:false,reason:'empty'};
    const digest=await snapshotDigest(local);
    // backupProof deve provenire da una rilettura verificata del backup del turno,
    // non da un flag locale o dall'apertura della scheda Condividi.
    if(!backupProof||backupProof.ownerUid!==ownerUid||backupProof.sha256!==digest||!str(backupProof.fileId))return {ok:false,reason:'backup-not-verified'};
    const all=new Set(catalog.records.map(r=>r.id)),missing=[];
    for(const r of local){
      const hash=await acquisitionDigest(r);
      if(!catalog.receipts.some(p=>p.acquisitionId===r.id&&p.acquisitionSha256===hash&&all.has(p.catalogId)))missing.push(r.id);
    }
    if(missing.length)return {ok:false,reason:'not-published',missing};
    return {ok:true,count:local.length,sha256:digest,remoteUpdateTime,catalogRevision:catalog.revision};
  }
  function mayPull({local,remote,base}){
    // Ricezione automatica non può perdere acquisizioni o sovrascrivere modifiche locali.
    try{uniqueRecords(local,validAcquisition);uniqueRecords(remote,validAcquisition);uniqueRecords(base,validAcquisition);}catch(_){return {ok:false,reason:'invalid-acquisitions'};}
    if(!compareSnapshots(local,base))return {ok:false,reason:'local-changes'};
    const target=new Set(remote.map(x=>x.id));
    const removed=local.filter(x=>!target.has(x.id));
    if(removed.length)return {ok:false,reason:'remote-removal-needs-verification',removed:removed.map(x=>x.id)};
    return {ok:true,changed:!compareSnapshots(local,remote)};
  }
  function createTurnExport(records,exportedAt=new Date().toISOString()){
    uniqueRecords(records,validAcquisition);
    return {app:'SalvaCivici',version:1,exportedAt,records:JSON.parse(JSON.stringify(records))};
  }
  const api={SCHEMA,sha256,canonical,validatePublication,acquisitionDigest,snapshotDigest,compareSnapshots,canClear,mayPull,createTurnExport};
  root.SCCatalog=api;
  if(typeof module==='object'&&module.exports)module.exports=api;
})(typeof window==='object'?window:globalThis);
