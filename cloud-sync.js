/* SalvaCivici Beta 0.7.0 - CANDIDATO NON DISTRIBUITO.
 * Turno privato /turn/current; catalogo amministrato /catalog/published.
 * Nessuna scrittura a snapshots/main o catalog/published dal client.
 */
(function(root){
'use strict';
const $=id=>document.getElementById(id), SESSION='sc-cloud-session-v1', OWNER='sc-cloud-owner-v1', BASE='sc-turn-base-v1-', CACHE='sc-catalog-v1-';
const DEFAULT_CONFIG={projectId:'salvacivici-mappa-recapito',apiKey:'AIzaSyAZfrIhmPy25_xDLIvb2SMPPsw_5H8hnCg'};
const M=root.SCCloudMerge,C=root.SCCatalog;
let engine=null,session=null,token='',expires=0,busy=false,catalog=null,lastAuto=0;
function read(k,d=null){try{return JSON.parse(localStorage.getItem(k))??d}catch(_){return d}}
function store(k,v){localStorage.setItem(k,JSON.stringify(v))}
const key=(prefix,uid=session?.uid)=>prefix+DEFAULT_CONFIG.projectId+'-'+uid;
function message(text,warning=false){const n=$('cloud-status');if(n){n.textContent=text;n.classList.toggle('warning',warning);}}
function showState(){const active=!!session?.uid;$('cloud-google-entry').hidden=active;$('cloud-account').hidden=!active;$('cloud-identity').textContent=active?'Account: '+session.email:'';$('cloud-sync-now').disabled=!active||busy;$('cloud-logout').disabled=busy;}
function assertOwner(uid){if(!uid||session?.uid!==uid||(read(OWNER)&&read(OWNER)!==uid))throw Error('Account non corrispondente; nessun dato modificato.');}
function validRecords(a){if(!Array.isArray(a)||a.some(r=>!root.SC.isRecord(r))||new Set(a.map(r=>r.id)).size!==a.length)throw Error('Acquisizioni non valide o ID duplicati.');return a;}
function sameRecords(a,b){return C.compareSnapshots(a,b);}
async function freshToken(){const uid=session?.uid;assertOwner(uid);if(token&&Date.now()<expires)return token;
 if(!session.refreshToken)throw Error('Accedi con Google.');
 const res=await fetch('https://securetoken.googleapis.com/v1/token?key='+encodeURIComponent(DEFAULT_CONFIG.apiKey),{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'grant_type=refresh_token&refresh_token='+encodeURIComponent(session.refreshToken)});
 const d=await res.json().catch(()=>({}));assertOwner(uid);if(!res.ok||!d.id_token||!d.refresh_token||d.user_id!==uid)throw Error('Accesso scaduto; accedi nuovamente.');token=d.id_token;expires=Date.now()+Math.max(30,Number(d.expires_in||3600)-120)*1000;session.refreshToken=d.refresh_token;store(SESSION,session);return token;
}
function url(uid,path){return 'https://firestore.googleapis.com/v1/projects/'+encodeURIComponent(DEFAULT_CONFIG.projectId)+'/databases/(default)/documents/users/'+encodeURIComponent(uid)+'/'+path;}
async function readDoc(uid,path){assertOwner(uid);const bearer=await freshToken();assertOwner(uid);const r=await fetch(url(uid,path),{headers:{Authorization:'Bearer '+bearer},cache:'no-store'});assertOwner(uid);const d=await r.json().catch(()=>({}));if(!r.ok){const e=Error(r.status===404?'Archivio non ancora predisposto: completare la migrazione.':(d.error?.message||'Firestore HTTP '+r.status));e.status=r.status;throw e;}return d;}
async function getCloud(uid){const d=await readDoc(uid,'turn/current'),f=d.fields||{};if(f.schema?.stringValue!=='salvacivici-turn/1'||typeof f.payload?.stringValue!=='string'||!d.updateTime)throw Error('Turno cloud non inizializzato: nessuna migrazione automatica.');
 const records=validRecords(JSON.parse(f.payload.stringValue));let clearReceipt=null;try{clearReceipt=JSON.parse(f.clearReceipt?.stringValue||'null')}catch(_){}return {records,clearReceipt,updateTime:d.updateTime};}
async function setCloud(uid,records,updateTime,clearReceipt){validRecords(records);assertOwner(uid);if(!updateTime)throw Error('Precondizione cloud assente.');const payload=JSON.stringify(records);if(new TextEncoder().encode(payload).length>700*1024)throw Error('Acquisizioni troppo grandi.');
 const fields={payload:{stringValue:payload}},q=['updateMask.fieldPaths=payload','currentDocument.updateTime='+encodeURIComponent(updateTime)];
 if(clearReceipt!==undefined){fields.clearReceipt={stringValue:JSON.stringify(clearReceipt)};q.push('updateMask.fieldPaths=clearReceipt');}
 const bearer=await freshToken();assertOwner(uid);const res=await fetch(url(uid,'turn/current')+'?'+q.join('&'),{method:'PATCH',headers:{Authorization:'Bearer '+bearer,'Content-Type':'application/json'},body:JSON.stringify({fields})});const d=await res.json().catch(()=>({}));assertOwner(uid);if(!res.ok)throw Error('Invio non riuscito; verifica e riprova senza sovrascrivere. '+String(d.error?.message||res.status).slice(0,160));if(!d.updateTime)throw Error('Conferma di scrittura assente. Rileggi il turno.');return d.updateTime;}
function docEnvelope(f){return {schema:f.schema?.stringValue,ownerUid:f.ownerUid?.stringValue,revision:Number(f.revision?.integerValue),count:Number(f.count?.integerValue),sha256:f.sha256?.stringValue,payload:f.payload?.stringValue};}
async function loadCached(uid){assertOwner(uid);const e=read(key(CACHE,uid));if(!e)return;try{const next=await C.validatePublication(e,{ownerUid:uid});assertOwner(uid);await engine.applyCatalog(next);assertOwner(uid);catalog=next;}catch(_){message('Cache catalogo non valida: attendo la pubblicazione verificata.',true);}}
async function getCatalog(uid){const d=await readDoc(uid,'catalog/published'),e=docEnvelope(d.fields||{});const next=await C.validatePublication(e,{ownerUid:uid,previous:catalog?.ownerUid===uid?catalog:null});assertOwner(uid);
 // setItem atomico; mai unione con dati locali o fallback sulla vecchia Mappa.
 store(key(CACHE,uid),e);const needsApply=next.changed||!catalog;if(needsApply)await engine.applyCatalog(next);assertOwner(uid);catalog=next;return next;}
async function pullPublishedMap(){if(busy)return{ok:false,reason:'busy'};if(!session?.uid)return{ok:false,reason:'not-connected'};if(!navigator.onLine)return{ok:false,reason:'offline'};busy=true;showState();try{const c=await getCatalog(session.uid);return{ok:true,count:c.records.length,changed:c.changed};}catch(e){return{ok:false,reason:e.status===404?'catalog-unavailable':'error'};}finally{busy=false;showState();}}
function saveBase(uid,records){store(key(BASE,uid),records);store(OWNER,uid);}
function baseSnapshot(uid){const x=read(key(BASE,uid));return Array.isArray(x)?validRecords(x):null;}
async function isPublished(record){if(!catalog||catalog.ownerUid!==session?.uid)return false;const hash=await C.acquisitionDigest(record);return catalog.receipts.some(x=>x.acquisitionId===record.id&&x.acquisitionSha256===hash);}
async function proofFor(records,uid,c){const digest=await C.snapshotDigest(records);return c.backupProofs.find(x=>x.ownerUid===uid&&x.sha256===digest)||null;}
// Al ricevimento di una cancellazione remota, verifica l'esatto lotto pubblicato
// e conservato. Il catalogo è riletto dal server prima di autorizzare la rimozione.
async function verifiedRemoteRemoval(uid,local,remote,c,updateTime,receipt){
 const remoteIds=new Set(remote.map(x=>x.id)),removed=local.filter(x=>!remoteIds.has(x.id));
 if(!removed.length)return true;
 if(!receipt||receipt.ownerUid!==uid||!Array.isArray(receipt.ids)||receipt.ids.length!==removed.length||new Set(receipt.ids).size!==removed.length||removed.some(r=>!receipt.ids.includes(r.id)))return false;
 const hash=await C.snapshotDigest(removed);if(receipt.sha256!==hash||!Number.isSafeInteger(receipt.catalogRevision)||receipt.catalogRevision>c.revision)return false;
 const proof=await proofFor(removed,uid,c);
 const check=await C.canClear({local:removed,remote:removed,catalog:c,ownerUid:uid,backupProof:proof,remoteUpdateTime:updateTime});return check.ok;
}
async function pullIfSafe({quiet=true}={}){if(busy||!session?.uid||!navigator.onLine)return{ok:false};busy=true;showState();const uid=session.uid;try{
 const local=validRecords(await engine.getRecords()),base=baseSnapshot(uid);if(!base&&local.length)return{ok:false,reason:'first-sync'};
 if(base&&!sameRecords(base,local))return{ok:false,reason:'local-changes'};
 const cloud=await getCloud(uid),decision=C.mayPull({local,remote:cloud.records,base:base||[]});
 if(!decision.ok){if(decision.reason!=='remote-removal-needs-verification')return decision;
  const c=await getCatalog(uid);if(!await verifiedRemoteRemoval(uid,local,cloud.records,c,cloud.updateTime,cloud.clearReceipt))throw Error('Cancellazione remota non verificata: acquisizioni locali conservate.');}
 assertOwner(uid);if(!sameRecords(local,cloud.records))await engine.applySnapshot(cloud.records,local);
 saveBase(uid,cloud.records);if(!quiet)message('Acquisizioni aggiornate: '+cloud.records.length+'.');return{ok:true,count:cloud.records.length};
 }catch(e){if(!quiet)message(String(e.message),true);return{ok:false,reason:'error'};}finally{busy=false;showState();}}
async function synchronize({confirm=true}={}){
 if(busy)return{ok:false,description:'Sincronizzazione in corso.'};if(!session?.uid||!navigator.onLine)return{ok:false,description:'Accedi con Google e verifica la connessione; acquisizioni conservate.'};
 busy=true;showState();const uid=session.uid;message('Confronto le acquisizioni dei dispositivi…');try{
  const local=validRecords(await engine.getRecords()),cloud=await getCloud(uid),base=baseSnapshot(uid)||[],result=M.merge(base,local,cloud.records);
  if(result.conflicts.length)throw Error('Conflitti su '+result.conflicts.length+' acquisizioni: nessuna sovrascrittura.');
  const next=validRecords(result.records),nextIds=new Set(next.map(x=>x.id)),removedLocal=local.filter(x=>!nextIds.has(x.id)),removedRemote=cloud.records.filter(x=>!nextIds.has(x.id));
  if(removedLocal.length){const c=await getCatalog(uid);if(!await verifiedRemoteRemoval(uid,local,cloud.records,c,cloud.updateTime,cloud.clearReceipt))throw Error('Cancellazione remota non verificata: acquisizioni locali conservate.');}
  // Eliminazioni individuali richieste esplicitamente dall'utente: conferma
  // ulteriore prima di inviarle agli altri dispositivi. Il bulk usa clearAll.
  if(confirm||removedRemote.length||!baseSnapshot(uid)||!read(OWNER)){if(!await engine.confirmAction('Sincronizzare i dispositivi?', 'Risultato: '+next.length+' acquisizioni.'+(removedRemote.length?' '+removedRemote.length+' eliminazioni individuali saranno inviate al cloud.':'')+' Il catalogo non viene modificato.','Sincronizza'))return{ok:false,description:'Operazione annullata.'};}
  assertOwner(uid);if(!sameRecords(local,await engine.getRecords()))throw Error('Acquisizioni cambiate durante la verifica. Riprova.');
  const changedCloud=!sameRecords(next,cloud.records);if(changedCloud)await setCloud(uid,next,cloud.updateTime,removedRemote.length?null:undefined);
  const after=await getCloud(uid);if(!sameRecords(after.records,next))throw Error('Cloud cambiato dopo l’invio: rileggi e sincronizza nuovamente.');
  if(!sameRecords(local,next))await engine.applySnapshot(next,local);else if(!sameRecords(local,await engine.getRecords()))throw Error('Acquisizioni locali cambiate durante la sincronizzazione.');
  saveBase(uid,next);message('Acquisizioni sincronizzate: '+next.length+'. Catalogo indipendente.');engine.toast('Sincronizzazione dispositivi completata.');return{ok:true,count:next.length,mapCount:catalog?.records.length??0,changedCloud};
 }catch(e){const description='Sincronizzazione non completata: '+String(e.message).slice(0,300);message(description,true);return{ok:false,description};}finally{busy=false;showState();}}
async function clearAllAcquisitions({expectedCount}={}){
 if(busy||!session?.uid||!navigator.onLine)return{ok:false,description:'Serve accesso Google e connessione; nessun dato eliminato.'};busy=true;showState();const uid=session.uid;let cloudCleared=false;
 try{const local=validRecords(await engine.getRecords());if(!local.length||local.length!==expectedCount)throw Error('Archivio cambiato dopo le conferme.');
  const remote=await getCloud(uid),c=await getCatalog(uid),backupProof=await proofFor(local,uid,c);
  const check=await C.canClear({local,remote:remote.records,catalog:c,ownerUid:uid,backupProof,remoteUpdateTime:remote.updateTime});
  if(!check.ok)throw Error('Cancellazione bloccata: '+({'not-published':'alcune acquisizioni non risultano pubblicate','backup-not-verified':'backup del lotto non verificato','device-conflict':'i dispositivi hanno acquisizioni differenti'}[check.reason]||check.reason)+'.');
  if(!sameRecords(local,await engine.getRecords()))throw Error('Archivio cambiato durante la verifica.');
  const receipt={ownerUid:uid,ids:local.map(x=>x.id),sha256:check.sha256,catalogRevision:check.catalogRevision,at:new Date().toISOString()};
  await setCloud(uid,[],remote.updateTime,receipt);cloudCleared=true;
  const after=await getCloud(uid);if(after.records.length||!M.same(after.clearReceipt,receipt))throw Error('Cloud modificato dopo la cancellazione: acquisizioni locali conservate, sincronizzare nuovamente.');
  await engine.applySnapshot([],local);saveBase(uid,[]);message('Acquisizioni eliminate: '+local.length+'. Catalogo conservato: '+c.records.length+'.');engine.toast('Archivio del turno svuotato.');return{ok:true,count:0,removed:local.length};
 }catch(e){const description=(cloudCleared?'Cloud aggiornato; pulizia locale non conclusa. ':'Cancellazione non eseguita. ')+String(e.message).slice(0,300);message(description,true);return{ok:false,description,cloudCleared};}finally{busy=false;showState();}}
async function initialReceive(){if(!session?.uid||busy)return;const uid=session.uid;try{assertOwner(uid);if(!catalog)await loadCached(uid);if(navigator.onLine){await pullPublishedMap();await pullIfSafe({quiet:false});}}catch(e){message(String(e.message),true);}}
function autoReceive(){if(document.visibilityState!=='visible'||Date.now()-lastAuto<30000||busy)return;lastAuto=Date.now();void initialReceive();}
function acceptGoogleAuth(data){if(!data?.localId||!data?.refreshToken||!data?.idToken)throw Error('Sessione Google non valida.');const owner=read(OWNER);if((owner&&owner!==data.localId)||(session?.uid&&session.uid!==data.localId))throw Error('Account Google diverso dall’archivio già associato.');session={uid:data.localId,email:data.email||'',refreshToken:data.refreshToken};token=data.idToken;expires=Date.now()+Math.max(30,Number(data.expiresIn||3600)-120)*1000;store(SESSION,session);showState();void initialReceive();}
function logout(){if(busy)return;session=null;token='';expires=0;catalog=null;localStorage.removeItem(SESSION);void engine.applyCatalog(null);void root.SCGoogleAuth?.logout?.();showState();message('Disconnesso. Acquisizioni e copie locali conservate.');}
function init(options){engine=options;session=read(SESSION);$('cloud-logout').addEventListener('click',logout);$('cloud-sync-now').addEventListener('click',()=>void synchronize());document.addEventListener('visibilitychange',autoReceive);root.addEventListener('focus',autoReceive);root.addEventListener('online',autoReceive);setInterval(autoReceive,30000);showState();if(session?.uid)void initialReceive();else message('Accedi con Google per sincronizzare.');}
root.SCCloud={init,acceptGoogleAuth,notice:message,getIdentity:()=>session?{uid:session.uid,email:session.email}:null,syncFromArchive:()=>synchronize({confirm:false}),refreshForMap:pullPublishedMap,clearAll:clearAllAcquisitions,isPublished};
})(window);
