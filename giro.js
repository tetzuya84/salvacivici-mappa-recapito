/* SalvaCivici Beta 0.6.61 — Giro: ordine di selezione distinto da ottimizzazione.
 * I tap seguono ESATTAMENTE la sequenza di scelta dell'utente, tracciata su strada
 * dalla preview; SOLO «Ottimizza percorso» puo' riordinare via matrice Valhalla.
 * Nessun dato salvato, civico o coordinata permanente viene modificato.
 */
(function(root){
'use strict';
const LIMIT=20, STORAGE='salvacivici-giro-v1';
const $=id=>document.getElementById(id);
const safe=v=>v&&Number.isFinite(v.lat)&&Math.abs(v.lat)<=90&&Number.isFinite(v.lon)&&Math.abs(v.lon)<=180;
const label=r=>r.via+', '+r.civico+' · '+r.comune;
const normalize=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
  .toLocaleLowerCase('it-IT').replace(/[^a-z0-9]+/g,' ').trim();
function distance(a,b){
 const rad=Math.PI/180,dLat=(b.lat-a.lat)*rad,dLon=(b.lon-a.lon)*rad;
 const h=Math.sin(dLat/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(dLon/2)**2;
 return 12742000*Math.asin(Math.min(1,Math.sqrt(h)));
}
function routeDistance(start,stops){
 let total=0,previous=start;
 for(const p of stops){total+=distance(previous,p);previous=p;}
 return total;
}
function heuristic(start,stops){
 if(!safe(start)||stops.some(r=>!safe(r)))throw Error('Coordinate non valide.');
 const left=[...stops],ordered=[];let last=start;
 while(left.length){
  let idx=0;
  for(let i=1;i<left.length;i++)
   if(distance(last,left[i])<distance(last,left[idx]))idx=i;
  const chosen=left.splice(idx,1)[0];ordered.push(chosen);last=chosen;
 }
 // Miglioramento 2-opt di un percorso aperto. NON stima tempi stradali.
 let improved=true,passes=0;
 while(improved&&passes++<30){
  improved=false;let bestCost=routeDistance(start,ordered);
  for(let i=0;i<ordered.length-1;i++){
   for(let j=i+1;j<ordered.length;j++){
    const candidate=ordered.slice(0,i).concat(ordered.slice(i,j+1).reverse(),ordered.slice(j+1));
    const cost=routeDistance(start,candidate);
    if(cost+0.01<bestCost){ordered.splice(0,ordered.length,...candidate);bestCost=cost;improved=true;}
   }
  }
 }
 return ordered;
}
// Un link di navigazione trasferisce un ordine, non ottimizza il tragitto.
// Limiti prudenti: Apple 14 fermate, Google 3 waypoint + destinazione
// su browser mobile. Oltre tali limiti si crea una tranche esplicita.
const APPLE_STOPS=14,GOOGLE_STOPS=4;
const coord=r=>r.lat+','+r.lon;
function apple(r){return 'https://maps.apple.com/?daddr='+coord(r)+'&dirflg=d';}
function google(r){return 'https://www.google.com/maps/dir/?api=1&destination='+coord(r)+'&travelmode=driving';}
function appleRoute(stops){
 if(!Array.isArray(stops)||!stops.length||stops.length>APPLE_STOPS||stops.some(r=>!safe(r)))
  throw Error('Apple Mappe: da 1 a '+APPLE_STOPS+' fermate valide.');
 if(stops.length===1)return apple(stops[0]);
 const dest=stops.at(-1),via=stops.slice(0,-1);
 return 'https://maps.apple.com/directions?destination='+encodeURIComponent(coord(dest))+
  via.map(r=>'&waypoint='+encodeURIComponent(coord(r))).join('')+'&mode=driving';
}
function googleRoute(stops){
 if(!Array.isArray(stops)||!stops.length||stops.length>GOOGLE_STOPS||stops.some(r=>!safe(r)))
  throw Error('Google Maps: da 1 a '+GOOGLE_STOPS+' fermate valide su browser mobile.');
 if(stops.length===1)return google(stops[0]);
 const dest=stops.at(-1),via=stops.slice(0,-1);
 return 'https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(coord(dest))+
  '&travelmode=driving&waypoints='+encodeURIComponent(via.map(coord).join('|'));
}
function create({getRecords,drawRoute,notify,areRecordsReady=()=>true}){
 const page=$('page-giro'),search=$('giro-search'),list=$('giro-stops'),
  count=$('giro-count'),status=$('giro-status'),steps=$('giro-itinerary'),
  next=$('giro-next'),appleLink=$('giro-apple'),
  googleLink=$('giro-google'),routeCoverage=$('giro-route-coverage'),
  gpsHelp=$('giro-gps-help');
 let selected=new Set(),order=[],origin=null,busy=false;
 let fingerprint='',revision=0,gpsInFlight=null,manualMode=false,manualOrderIds=[];
 function records(){return (getRecords()||[]).filter(r=>safe(r)&&typeof r.id==='string'&&!!r.id);}
 // Il Set conserva l'ordine dei tocchi; il catalogo puo' essere ordinato
 // alfabeticamente o caricato in un ordine diverso senza cambiare il giro.
 function current(){
  const byId=new Map(records().map(r=>[r.id,r]));
  return [...selected].map(id=>byId.get(id)).filter(Boolean);
 }
 // «Seleziona trovati» segue lo stesso ordine ALFABETICO mostrato a video;
 // i tap individuali rimangono invece nell'esatto ordine in cui avvengono.
 function matchingRecords(){
  const query=normalize(search.value);
  return records().filter(r=>!query||query.split(/\s+/).every(t=>normalize(label(r)).includes(t)))
   .sort((a,b)=>a.comune.localeCompare(b.comune,'it')||a.via.localeCompare(b.via,'it')||
    String(a.civico).localeCompare(String(b.civico),'it'));
 }
 function save(){
  try{localStorage.setItem(STORAGE,JSON.stringify({selected:[...selected],
   manualOrder:manualMode?manualOrderIds:[]}));}catch(_){}
 }
 function restore(){
  try{
   const v=JSON.parse(localStorage.getItem(STORAGE)||'{}');
   if(Array.isArray(v.selected))selected=new Set(v.selected.filter(x=>typeof x==='string').slice(0,LIMIT));
   if(Array.isArray(v.manualOrder)&&v.manualOrder.length){
    manualOrderIds=[...new Set(v.manualOrder.filter(x=>typeof x==='string'))].slice(0,LIMIT);
    manualMode=manualOrderIds.length>0;
   }
  }catch(_){}
 }
 function message(text,error=false){
  status.textContent=text;status.classList.toggle('warning',!!error);
 }
 function updateButtons(){
  const has=selected.size>0;

  $('giro-recalc').disabled=busy||!has;
  $('giro-select-all').disabled=busy;
  $('giro-clear').disabled=busy||!has;
  count.textContent=selected.size+' / '+LIMIT+' fermate selezionate';
 }
 function clearPath(){
  order=[];fingerprint='';drawRoute?.(null);renderItinerary();
 }
 function snapshot(){
  return JSON.stringify(current().map(r=>[r.id,r.lat,r.lon]).sort((a,b)=>a[0].localeCompare(b[0])));
 }
 function syncRecords(){
  const was=selected.size;
  // All'avvio IndexedDB non e' ancora stato aperto: non cancellare le fermate
  // salvate nella sessione precedente solo perche' il catalogo e' in caricamento.
  if(areRecordsReady()){
   const ids=new Set(records().map(r=>r.id));
   selected=new Set([...selected].filter(id=>ids.has(id)));
   if(manualMode){
    manualOrderIds=manualOrderIds.filter(id=>selected.has(id));
    if(!manualOrderIds.length)manualMode=false;
   }
  }
  const changed=order.length&&fingerprint!==snapshot();
  if(changed)clearPath();
  if(was!==selected.size)save();
  renderList();updateButtons();
  if(areRecordsReady()&&selected.size&&(!order.length||changed))void autoEstimate();
  if(areRecordsReady()&&!selected.size&&changed)void autoEstimate();
 }
 function renderList(){
  list.replaceChildren();
  const options=matchingRecords();
  for(const r of options){
   const row=document.createElement('label');row.className='giro-stop-row';
   const input=document.createElement('input');input.type='checkbox';input.checked=selected.has(r.id);
   input.disabled=busy||(!input.checked&&selected.size>=LIMIT);
   input.addEventListener('change',()=>{
    if(busy){input.checked=selected.has(r.id);return;}
    if(input.checked&&selected.size>=LIMIT){input.checked=false;message('Massimo '+LIMIT+' fermate per giro.',true);return;}
    if(input.checked)selected.add(r.id);else selected.delete(r.id);
    save();clearPath();renderList();updateButtons();void autoEstimate();
   });
   const title=document.createElement('span');title.textContent=label(r);
   row.append(input,title);list.append(row);
  }
  if(!options.length){const p=document.createElement('p');p.textContent='Nessun civico pubblicato corrisponde alla ricerca.';list.append(p);}
 }
 function refreshPath(){
  drawRoute?.(order.length&&origin?{origin,stops:order,road:false}:null);
 }
 // Riordina liberamente i civici selezionati, senza modificare i loro dati.
 function moveStop(from,to){
  if(busy||from===to||from<0||to<0||from>=order.length||to>=order.length)return false;
  const moved=order.splice(from,1)[0];order.splice(to,0,moved);
  ++revision;manualMode=true;manualOrderIds=order.map(r=>r.id);
  save();refreshPath();renderItinerary();
  message('Ordine personalizzato aggiornato.');
  return true;
 }
 // iPhone: trascina dalla sola maniglia, mentre il resto della pagina
 // conserva lo scroll verticale e lo swipe orizzontale fra le schede.
 function attachDrag(handle,item,index){
  let active=null;
  const scroller=document.querySelector?.('.app-shell > main');
  const clearVisual=()=>{
   item.classList.remove('giro-dragging');item.style.transform='';
   for(const row of steps.children){
    row.classList.remove('giro-drop-before');
    row.classList.remove('giro-drop-after');
   }
  };
  const findTarget=y=>{
   let target=index;
   const rows=Array.from(steps.children);
   if(y<active.startY){
    for(let k=index-1;k>=0;k--){
     const rect=rows[k].getBoundingClientRect();
     if(y<rect.top+rect.height/2)target=k;
    }
   }else if(y>active.startY){
    for(let k=index+1;k<rows.length;k++){
     const rect=rows[k].getBoundingClientRect();
     if(y>rect.top+rect.height/2)target=k;
    }
   }
   active.target=target;
   for(let k=0;k<rows.length;k++){
    rows[k].classList.toggle('giro-drop-before',k===target&&target<index);
    rows[k].classList.toggle('giro-drop-after',k===target&&target>index);
   }
  };
  // Continua a far scorrere main quando il dito rimane vicino al bordo,
  // cosi' si possono spostare anche le ultime fermate di un giro lungo.
  const autoScroll=()=>{
   if(!active||!active.moved)return;
   if(scroller?.getBoundingClientRect){
    const rect=scroller.getBoundingClientRect(),y=active.lastY;
    if(y<rect.top+48)scroller.scrollTop-=12;
    else if(y>rect.bottom-48)scroller.scrollTop+=12;
    findTarget(y);
   }
   active.frame=root.requestAnimationFrame?.(autoScroll)||null;
  };
  const stop=commit=>{
   if(!active)return;
   const {pointerId,moved,target,frame}=active;
   active=null;
   if(frame!=null)root.cancelAnimationFrame?.(frame);
   try{if(handle.hasPointerCapture?.(pointerId))handle.releasePointerCapture(pointerId);}catch(_){}
   clearVisual();
   if(commit&&moved&&target!==index)moveStop(index,target);
  };
  handle.addEventListener('pointerdown',event=>{
   if(handle.disabled||busy||active||event.isPrimary===false||
      (event.pointerType==='mouse'&&event.button!==0))return;
   active={pointerId:event.pointerId,startY:event.clientY,target:index,moved:false};
   try{handle.setPointerCapture?.(event.pointerId);}catch(_){}
   event.preventDefault?.();
  });
  handle.addEventListener('pointermove',event=>{
   if(!active||event.pointerId!==active.pointerId)return;
   active.lastY=event.clientY;
   if(!active.moved&&Math.abs(event.clientY-active.startY)<8)return;
   active.moved=true;
   item.classList.add('giro-dragging');
   item.style.transform='translateY('+(event.clientY-active.startY)+'px)';
   if(root.requestAnimationFrame){
    if(!active.frame)active.frame=root.requestAnimationFrame(autoScroll);
   }else if(scroller?.getBoundingClientRect){
    const rect=scroller.getBoundingClientRect();
    if(event.clientY<rect.top+48)scroller.scrollTop-=12;
    else if(event.clientY>rect.bottom-48)scroller.scrollTop+=12;
   }
   findTarget(event.clientY);
   event.preventDefault?.();
  });
  handle.addEventListener('pointerup',event=>{
   if(active&&event.pointerId===active.pointerId)stop(true);
  });
  handle.addEventListener('pointercancel',()=>stop(false));
  handle.addEventListener('lostpointercapture',()=>stop(false));
  handle.addEventListener('keydown',event=>{
   if(handle.disabled||busy||!['ArrowUp','ArrowDown'].includes(event.key))return;
   const to=index+(event.key==='ArrowUp'?-1:1);
   if(to<0||to>=order.length)return;
   event.preventDefault();
   if(moveStop(index,to)){
    steps.children[to]?.querySelector?.('.giro-drag-handle')?.focus?.({preventScroll:true});
   }
  });
 }
 function renderItinerary(){
  steps.replaceChildren();
  for(let i=0;i<order.length;i++){
   const r=order[i],item=document.createElement('li');
   const name=document.createElement('span');
   name.className='giro-itinerary-text';
   name.textContent=label(r);
   const handle=document.createElement('button');
   handle.type='button';handle.className='giro-drag-handle';
   handle.setAttribute('data-no-swipe','');
   handle.setAttribute('aria-label','Riordina '+label(r)+': trascina oppure usa freccia su o giù');
   handle.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown');
   handle.title='Tieni premuto e trascina per cambiare l’ordine';
   handle.disabled=order.length<2;
   const bars=document.createElement('span');
   bars.className='giro-grip-bars';bars.setAttribute('aria-hidden','true');
   for(let k=0;k<3;k++)bars.append(document.createElement('i'));
   handle.append(bars);
   item.append(name,handle);steps.append(item);
   attachDrag(handle,item,i);
  }
  const remaining=order;
  next.hidden=!remaining.length;
  if(remaining.length){
   const appleCount=Math.min(remaining.length,APPLE_STOPS);
   const googleCount=Math.min(remaining.length,GOOGLE_STOPS);
   appleLink.href=appleRoute(remaining.slice(0,appleCount));
   googleLink.href=googleRoute(remaining.slice(0,googleCount));
   appleLink.textContent='Naviga con Apple Mappe';
   googleLink.textContent='Naviga con Google Maps';
   routeCoverage.textContent='Apple Mappe: '+appleCount+' di '+remaining.length+' fermate\n'+
     'Google Maps: '+googleCount+' di '+remaining.length+' fermate'+
     (appleCount<remaining.length||googleCount<remaining.length?
      '\nPer le altre fermate, prepara un successivo segmento di navigazione (limiti dei navigatori mobili).':'');
  }
 }
 function applyOrder(result,labelText){
  order=result;
  fingerprint=snapshot();save();refreshPath();renderItinerary();
  message(labelText);
 }
 async function gps(){
  if(!navigator.geolocation?.getCurrentPosition){
   gpsHelp.hidden=false;
   throw Error('GPS non disponibile. Verifica la Localizzazione nelle impostazioni dell’iPhone.');
  }
  let pos;
  try{
   pos=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,{
    enableHighAccuracy:true,maximumAge:10000,timeout:15000
   }));
  }catch(error){
   if(error?.code===1){
    gpsHelp.hidden=false;
    throw Error('GPS non autorizzato. Segui le istruzioni qui sotto e premi «Riprova GPS».');
   }
   if(error?.code===3)throw Error('GPS lento: riprova all’aperto o in un punto con segnale migliore.');
   throw Error('Posizione GPS non disponibile. Riprova.');
  }
  const p={lat:pos.coords.latitude,lon:pos.coords.longitude,accuracy:pos.coords.accuracy};
  if(!safe(p))throw Error('GPS non valido, riprova all’aperto.');
  origin=p;
  gpsHelp.hidden=true;
  if(p.accuracy>100)message('Partenza GPS imprecisa (±'+Math.round(p.accuracy)+' m): riprova prima di guidare.',true);
  return p;
 }
 async function withBusy(task){
  if(busy)return;
  busy=true;updateButtons();
  try{await task();}
  catch(error){message(error.message||'Operazione non riuscita: dati invariati.',true);}
  finally{busy=false;updateButtons();}
 }
 function autoEstimate(){
  const ticket=++revision;
  if(!current().length){
   clearPath();message('Seleziona i civici da raggiungere.');return Promise.resolve();
  }
  const stops=current();
  if(!stops.length){clearPath();return Promise.resolve();}
  // Nessun nearest-neighbour o 2-opt qui: l'ordine dei tap e' gia' la rotta.
  // Se l'utente ha trascinato o ottimizzato, preservare la sua scelta e
  // aggiungere in fondo i civici eventualmente selezionati in seguito.
  let ordered=stops;
  if(manualMode&&manualOrderIds.length){
   const byId=new Map(stops.map(r=>[r.id,r]));
   const preserved=manualOrderIds.map(id=>byId.get(id)).filter(Boolean);
   const seen=new Set(preserved.map(r=>r.id));
   ordered=preserved.concat(stops.filter(r=>!seen.has(r.id)));
   manualOrderIds=ordered.map(r=>r.id);
  }
  const title=manualMode?'Ordine personalizzato':'Ordine di selezione';
  const info=title+' · '+ordered.length+(ordered.length===1?' fermata':' fermate')+
   '. Percorso su strada nell’ordine mostrato. «Ottimizza percorso» può riorganizzarlo.';
  // L'elenco è disponibile immediatamente, anche quando il GPS e' ancora in
  // acquisizione: il tracciato stradale parte appena arriva una posizione valida.
  applyOrder(ordered,info);
  if(origin)return Promise.resolve();
  if(!gpsInFlight)gpsInFlight=gps().finally(()=>{gpsInFlight=null;});
  return gpsInFlight.then(()=>{
   if(ticket!==revision)return;
   refreshPath();message(info);
  },error=>{
   if(ticket!==revision)return;
   message((error.message||'GPS non disponibile.')+' Ordine di selezione conservato.',true);
  });
 }
 // Ottimizzazione solo su comando esplicito: matrice dei tempi stradali
 // e ricerca del miglior ordine (fine libera). Non cambiare l'ordine se
 // il servizio non risponde o se la selezione cambia durante il calcolo.
 async function optimize(){
  await withBusy(async()=>{
   const ticket=++revision;
   if(!current().length){message('Seleziona almeno un civico da raggiungere.',true);return;}
   message('Acquisisco il GPS per ottimizzare la partenza…');
   await gps();
   if(ticket!==revision)return;
   // Ottimizza la sequenza che l'utente vede, NON quella del catalogo.
   // Questo preserva anche l'ordine preesistente come baseline dei tempi.
   const stops=order.length?[...order]:current(),solver=root.SCGiroOptimizer?.optimizeRoad;
   if(!stops.length)return;
   if(typeof solver!=='function')throw Error('Motore di ottimizzazione non disponibile. Ordine invariato.');
   message('Ottimizzo i tempi di guida sulle strade…');
   const ctrl=typeof AbortController==='function'?new AbortController():null;
   let timeout=null,result;
   try{
    if(ctrl)timeout=setTimeout(()=>ctrl.abort(),25000);
    result=await solver({origin,stops,signal:ctrl?.signal});
   }finally{if(timeout!==null)clearTimeout(timeout);}
   if(ticket!==revision)return;
   if(!result||result.stops.length!==stops.length||
     new Set(result.stops.map(r=>r.id)).size!==stops.length||
     result.stops.some(r=>!selected.has(r.id)))
    throw Error('Risposta di ottimizzazione incoerente. Ordine invariato.');
   manualMode=true;manualOrderIds=result.stops.map(r=>r.id);
   const reduction=Math.max(0,Math.round((result.beforeSeconds-result.seconds)/60));
   const summary=result.single?
    'Una fermata selezionata: nessun riordino necessario.':
    'Percorso ottimizzato su strada · '+result.km.toFixed(1).replace('.',',')+' km · '+
      Math.round(result.seconds/60)+' min stimati'+
      (reduction>0?' · '+reduction+' min stimati risparmiati':'')+
      '. Stima senza traffico in tempo reale.';
   applyOrder(result.stops,summary);
  });
 }
 // La nuova scheda Giro e' gestita dalla barra di navigazione principale.
 // Il passaggio Mappa/Giro non azzera selezione o sequenza.
 function remapCatalogIds(aliases,validIds){
  const previous=[...selected];
  const unresolved=previous.filter(id=>!validIds.has(id)&&!aliases.has(id));
  if(previous.some(id=>!validIds.has(id))){
    try{localStorage.setItem('salvacivici-giro-v1-before-catalog-'+Date.now(),JSON.stringify({selected:previous,manualOrder:manualOrderIds}));}catch(_){throw Error('Impossibile conservare il giro precedente.');}
  }
  const mapId=id=>validIds.has(id)?id:aliases.get(id);
  selected=new Set(previous.map(mapId).filter(Boolean));
  manualOrderIds=[...new Set(manualOrderIds.map(mapId).filter(Boolean))];
  manualMode=manualOrderIds.length>0;save();
  if(unresolved.length)notify?.('Giro precedente conservato: '+unresolved.length+' tappe richiedono riconciliazione.');
 }
 function open(){syncRecords();}
 function close(){/* Stato del Giro mantenuto sul dispositivo. */}

 $('giro-recalc').addEventListener('click',()=>void optimize());
 $('giro-gps-help-retry').addEventListener('click',()=>void withBusy(async()=>{
   await gps();
   if(selected.size)await autoEstimate();
   else message('GPS autorizzato. Posizione aggiornata.');
 }));

 $('giro-search').addEventListener('input',renderList);
 $('giro-select-all').addEventListener('click',()=>{
  const filtered=matchingRecords();
  for(const r of filtered){if(selected.size>=LIMIT)break;selected.add(r.id);}
  save();clearPath();renderList();updateButtons();void autoEstimate();
 });
 $('giro-clear').addEventListener('click',()=>{
  selected.clear();manualMode=false;manualOrderIds=[];save();clearPath();renderList();updateButtons();
  ++revision;message('Selezione azzerata. I civici sono invariati.');
 });
 root.addEventListener('salvacivici:mapchanged',syncRecords);
 restore();syncRecords();renderItinerary();
 return {refresh:syncRecords,open,close,remapCatalogIds,
  helpers:{heuristic,distance,routeDistance,appleRoute,googleRoute}};
}
root.SCGiro={create,helpers:{heuristic,distance,routeDistance,appleRoute,googleRoute}};
})(window);
