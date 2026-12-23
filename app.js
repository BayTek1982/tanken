/* Bayazit Tanken
   Regeln von Tankerkönig (creativecommons.tankerkoenig.de): etwa 1 Abfrage pro Minute, nur auf Wunsch des Nutzers,
   keine Massenabfragen. Deshalb: keine Automatik, Zwischenspeicher, große Umkreise nur auf Knopfdruck mit Pausen.
   Es wird ein persönlicher Schlüssel gebraucht. Er gehört NICHT in diesen Code oder auf GitHub. */
(function(){
  "use strict";
  const API = "https://creativecommons.tankerkoenig.de/json/";
  const GEO = "https://nominatim.openstreetmap.org/search";
  const FUELS = ["diesel","e5","e10"], FUEL_NAME = {diesel:"Diesel", e5:"Super E5", e10:"Super E10"};
  const MIN = 60000, KERN = 25, PAUSE = 61000, ALT = 5*MIN, RING_ALT = 30*MIN, UMWEG = 1.3;

  const store = {
    get(k,d){ try{ const v=localStorage.getItem("tanken_"+k); return v===null?d:JSON.parse(v); }catch(e){ return d; } },
    set(k,v){ try{ localStorage.setItem("tanken_"+k, JSON.stringify(v)); }catch(e){} }
  };
  const $ = id => document.getElementById(id);
  const S = {
    key:store.get("key",""), fuel:store.get("fuel","diesel"), radius:String(store.get("radius","10")), sort:store.get("sort","price"),
    filter:store.get("filter","open"), place:store.get("place",""), liter:store.get("liter",50), verbrauch:store.get("verbrauch",6.5),
    favs:store.get("favs",[]), favData:store.get("favData",{}), hist:store.get("hist",{}), details:store.get("details",{}),
    ansicht:"liste", pos:null, daten:store.get("daten",null), busy:false, fehler:null, frage:false
  };
  /* daten = {lat,lng,t, ring:{rad,fertig:[],t}|null, st:{id:Tankstelle}} – Mittelpunkt und alles, was dort geladen wurde */
  let letzte = store.get("letzte",0), lauf = 0, ringLauf = null, letzteDetails = 0;

  // ---------- Hilfen ----------
  const hasP = (s,f)=> typeof s[f]==="number" && s[f]>0;
  const komma = (x,n)=> x.toFixed(n).replace(".",",");
  const eur = p => komma(p,3)+" €";
  const esc = s => String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const uhr = t => new Date(t).toLocaleTimeString("de-DE",{hour:"2-digit",minute:"2-digit"});
  const zahl = (v,d,a,b)=>{ const n=parseFloat(String(v).replace(",",".")); return n>=a&&n<=b?n:d; };
  function vor(t){ const m=Math.floor((Date.now()-t)/MIN); return m<1?"gerade eben":m<60?"vor "+m+" Min.":m<1440?"vor "+Math.floor(m/60)+" Std.":"vom "+new Date(t).toLocaleDateString("de-DE",{day:"2-digit",month:"2-digit"}); }
  function distKm(a,b){
    const r=x=>x*Math.PI/180, h=Math.sin(r(b.lat-a.lat)/2)**2+Math.cos(r(a.lat))*Math.cos(r(b.lat))*Math.sin(r(b.lng-a.lng)/2)**2;
    return 12742*Math.asin(Math.sqrt(h));
  }
  const WORT = {hem:"HEM",bft:"bft",omv:"OMV",jet:"JET",avia:"AVIA",baywa:"BayWa",sb:"SB",ed:"ED","oil!":"OIL!",q1:"Q1",bk:"BK",gmbh:"GmbH",kg:"KG",ohg:"OHG",ag:"AG",ek:"e.K.",totalenergies:"TotalEnergies",
    am:"am",an:"an",auf:"auf",bei:"bei",der:"der",die:"die",dem:"dem",den:"den",im:"im",in:"in",und:"und",von:"von",zum:"zum",zur:"zur",ob:"ob"};
  function schoen(s){
    s=String(s||"").trim().replace(/\s+/g," ");
    const einheitlich = s===s.toUpperCase() || s===s.toLowerCase();
    return s.split(" ").map((w,i)=>{
      const k=w.toLowerCase();
      if(WORT[k] && (einheitlich || /[A-Z!0-9]{2}|^bft$|BayWa|Gmb|Total/.test(WORT[k]))) return i===0&&/^[a-zß-ü]+$/.test(WORT[k])&&k!=="bft" ? k[0].toUpperCase()+k.slice(1) : WORT[k];
      return einheitlich ? k.replace(/(^|[-\/(.])(\p{L})/gu,(m,a,b)=>a+b.toUpperCase()) : w;
    }).join(" ");
  }
  const marke = s => schoen(s.brand)||schoen(s.name)||"Tankstelle";
  const adresse = s => [(schoen(s.street)+" "+String(s.houseNumber||"").trim()).trim(), schoen(s.place)].filter(Boolean).join(", ");
  let toastT; function toast(t){ const e=$("toast"); e.textContent=t; e.hidden=false; clearTimeout(toastT); toastT=setTimeout(()=>e.hidden=true,4200); }

  // ---------- Netz ----------
  async function hole(url,wer){
    const ab=new AbortController(), uhrT=setTimeout(()=>ab.abort(),15000);
    try{
      const r=await fetch(url,{signal:ab.signal});
      if(!r.ok) throw {text:wer+" ist gerade gestört (Fehler "+r.status+"). Bitte später noch einmal versuchen."};
      try{ return await r.json(); }catch(e){ if(ab.signal.aborted) throw e; throw {text:wer+" hat eine unlesbare Antwort geschickt. Bitte später noch einmal versuchen."}; }
    }catch(e){
      if(e&&e.text) throw e;
      if(ab.signal.aborted) throw {text:wer+" hat 15 Sekunden lang nicht geantwortet."};
      throw {text:navigator.onLine===false?"Keine Internetverbindung.":wer+" ist gerade nicht erreichbar."};
    }finally{ clearTimeout(uhrT); }
  }
  async function tk(was,param){
    if(was!=="detail"){ letzte=Date.now(); store.set("letzte",letzte); }
    const j=await hole(API+was+".php?"+param+"&apikey="+encodeURIComponent(S.key),"Tankerkönig");
    if(!j.ok){ const m=String(j.message||j.status||"unbekannter Fehler"); throw {text:/key/i.test(m)?"Tankerkönig nimmt den Schlüssel nicht an.":"Tankerkönig meldet: "+m, key:/key/i.test(m)}; }
    return j;
  }
  const liste = p => tk("list","lat="+p.lat.toFixed(5)+"&lng="+p.lng.toFixed(5)+"&rad="+KERN+"&sort=dist&type=all").then(j=>j.stations||[]);

  // ---------- Standort ----------
  const gps = ()=> new Promise((res,rej)=>{
    if(!navigator.geolocation) return rej({text:"Dieses Gerät bietet keinen Standort an."});
    navigator.geolocation.getCurrentPosition(p=>res({lat:p.coords.latitude,lng:p.coords.longitude,name:"Mein Standort"}),
      e=>rej({text:e.code===1?"Der Standort ist für diese Seite nicht erlaubt.":e.code===3?"Die Standortsuche hat zu lange gedauert.":"Der Standort ist gerade nicht verfügbar."}),
      {enableHighAccuracy:false,timeout:12000,maximumAge:10000});
  });
  async function geocode(q){
    const c=store.get("ort",null); if(c&&c.q===q) return c;
    const j=await hole(GEO+"?format=json&limit=1&countrycodes=de&accept-language=de&q="+encodeURIComponent(q),"Die Ortssuche");
    if(!j.length) throw {text:"„"+q+"“ wurde nicht gefunden."};
    const o={q,lat:+j[0].lat,lng:+j[0].lon,name:j[0].display_name.split(",").slice(0,2).join(",")};
    store.set("ort",o); return o;
  }
  async function standort(){
    if(S.place) return geocode(S.place);
    try{ const p=await gps(); store.set("zuletzt",p); return p; }
    catch(e){ const z=store.get("zuletzt",null); if(z){ toast(e.text+" Ich nehme deinen letzten Standort."); return Object.assign({},z,{name:"Letzter Standort"}); } throw e; }
  }
  function zeigeOrt(){ $("locText").textContent = S.pos ? "📍 "+S.pos.name : "Ort wählen"; }

  // ---------- Laden ----------
  async function start(neu){
    if(!S.key){ zeigeOrt(); willkommen(); return; }
    const ich=++lauf; S.frage=false; S.fehler=null; S.busy=true; malen();
    let p; try{ p=await standort(); }
    catch(e){ if(ich!==lauf) return; S.busy=false; S.pos=null; S.frage=e.text; zeigeOrt(); malen(); return; }
    if(ich!==lauf) return;
    S.pos=p; zeigeOrt();
    const d=S.daten, da=d&&distKm(d,p)<2;
    if(da && Date.now()-d.t < (neu?MIN:ALT)){
      S.busy=false; malen(); favPreise();
      if(neu) toast("Die Preise sind von "+uhr(d.t)+" Uhr. Neu laden geht einmal pro Minute.");
      return;
    }
    malen(); await laden(ich);
  }
  async function laden(ich){
    const p=S.pos;
    if(ringLauf) ringStop();
    try{
      const st=await liste(p); if(ich!==lauf) return;
      const d=S.daten, behalten = d && distKm(d,p)<2 && d.ring && Date.now()-d.ring.t<RING_ALT;
      const neu={lat:p.lat,lng:p.lng,t:Date.now(),ring:behalten?d.ring:null,st:{}};
      if(behalten) for(const id in d.st) if(distKm(p,d.st[id])>KERN) neu.st[id]=d.st[id];
      S.daten=neu; aufnehmen(st); S.fehler=null;
    }catch(e){ if(ich!==lauf) return; S.fehler=e; }
    S.busy=false; malen(); favPreise();
  }
  function aufnehmen(st){
    const t=Date.now();
    st.forEach(s=>{ if(!(s.lat&&s.lng)) return;
      const k={id:s.id,name:s.name,brand:s.brand,street:s.street,houseNumber:s.houseNumber,place:s.place,lat:s.lat,lng:s.lng,isOpen:!!s.isOpen,t};
      FUELS.forEach(f=>k[f]=hasP(s,f)?s[f]:null); S.daten.st[s.id]=k;
      if(S.favs.includes(s.id)){ S.favData[s.id]=k; merke(k); } });
    store.set("daten",S.daten); store.set("favData",S.favData); store.set("hist",S.hist);
  }
  /* Preisverlauf: nur Favoriten, nur wenn sowieso geladen wird */
  function merke(s){
    const h=S.hist[s.id]=S.hist[s.id]||[], l=h[h.length-1], w=FUELS.map(f=>s[f]);
    if(!s.isOpen || !w.some(Boolean)) return;
    if(l && s.t-l[0]<60*MIN && w.every((x,i)=>x===l[i+1])) return;
    h.push([s.t,...w]); if(h.length>200) h.splice(0,h.length-200);
  }
  /* Favoriten außerhalb des geladenen Gebiets: höchstens 10 in einer Abfrage */
  async function favPreise(){
    if(S.filter!=="fav" || !S.key || S.busy || !S.pos) return;
    const alt=S.favs.filter(id=>{ const s=(S.daten&&S.daten.st[id])||S.favData[id]; return !s || Date.now()-s.t>ALT; }).slice(0,10);
    if(!alt.length) return;
    if(Date.now()-(S.favT||0)<MIN) return; S.favT=Date.now();
    try{
      const j=await tk("prices","ids="+alt.join(","));
      alt.forEach(id=>{ const p=j.prices&&j.prices[id], s=S.favData[id]; if(!p||!s) return;
        const n=Object.assign({},s,{isOpen:p.status==="open",t:Date.now()});
        if(p.status==="open") FUELS.forEach(f=>n[f]=hasP(p,f)?p[f]:null);
        S.favData[id]=n; if(S.daten&&S.daten.st[id]) S.daten.st[id]=n; merke(n); });
      store.set("favData",S.favData); store.set("hist",S.hist); malen();
    }catch(e){ toast(e.text); }
  }

  // ---------- Großer Umkreis: Ring aus 25-km-Kreisen um den Kern ----------
  function ringPunkte(rad){
    const n=rad<=35?4:6, d=rad<=35?24.5:43.3, p=S.daten;
    return Array.from({length:n},(_,i)=>{ const a=2*Math.PI*i/n; return {lat:p.lat+d*Math.cos(a)/111.2, lng:p.lng+d*Math.sin(a)/(111.2*Math.cos(p.lat*Math.PI/180))}; });
  }
  function ringOffen(){
    const rad=+S.radius, d=S.daten; if(rad<=KERN||!d||S.filter==="fav") return null;
    const r=d.ring, n=ringPunkte(rad).length;
    if(r && r.fertig.length===ringPunkte(r.rad).length && r.rad>=rad) return null;
    return {rad,n,fertig:r&&r.rad===rad?r.fertig.length:0};
  }
  async function ringLaden(){
    const rad=+S.radius, d=S.daten, ich={}; ringLauf=ich;
    if(!d.ring || d.ring.rad!==rad) d.ring={rad,fertig:[],t:Date.now()};
    const pkt=ringPunkte(rad);
    for(let i=0;i<pkt.length;i++){
      if(d.ring.fertig.includes(i)) continue;
      while(Date.now()-letzte<PAUSE){ malenRing(); await new Promise(r=>setTimeout(r,1000)); if(ringLauf!==ich||S.daten!==d) return; }
      try{ const st=await liste(pkt[i]); if(ringLauf!==ich||S.daten!==d) return;
        d.ring.fertig.push(i); aufnehmen(st.filter(s=>distKm(d,s)>KERN||!d.st[s.id])); malen(); }
      catch(e){ if(ringLauf===ich){ ringLauf=null; toast(e.text+" Die bisherigen Tankstellen bleiben stehen."); malen(); } return; }
    }
    ringLauf=null; malen(); toast("Umkreis "+rad+" km ist vollständig geladen.");
  }
  function ringStop(){ ringLauf=null; malenRing(); }
  function malenRing(){
    const o=ringOffen(), e=$("ring"); if(!o||S.busy){ e.innerHTML=""; return; }
    if(ringLauf){
      const s=Math.max(0,Math.ceil((PAUSE-(Date.now()-letzte))/1000));
      e.innerHTML='<div class="ring"><p>Bereich '+(o.fertig+1)+' von '+o.n+' lädt '+(s?"in "+s+" Sekunden":"jetzt")+'. Lass die App dabei offen.</p><div class="bar"><i style="width:'+Math.round(o.fertig/o.n*100)+'%"></i></div><button class="btn grau">Anhalten</button></div>';
      e.querySelector("button").onclick=ringStop;
    }else{
      const m=o.n-o.fertig;
      e.innerHTML='<div class="ring"><p>'+(o.fertig?"Erst "+o.fertig+" von "+o.n+" äußeren Bereichen sind geladen.":"Bis 25 km ist alles geladen.")+' Der Rest dauert etwa '+m+' '+(m===1?"Minute":"Minuten")+', weil Tankerkönig nur eine Abfrage pro Minute möchte.</p><button class="btn">Bis '+o.rad+' km laden</button></div>';
      e.querySelector("button").onclick=ringLaden;
    }
  }

  // ---------- Rechnen ----------
  function auswahl(){
    const f=S.fuel, d=S.daten; let a;
    if(S.filter==="fav") a=S.favs.map(id=>(d&&d.st[id])||S.favData[id]).filter(Boolean);
    else a=d?Object.values(d.st):[];
    a=a.map(s=>Object.assign({},s,{dist:distKm(S.pos,s)}));
    const umkreis = S.filter==="fav" ? a : a.filter(s=>s.dist<=+S.radius);
    const offen=umkreis.filter(s=>s.isOpen&&hasP(s,f));
    // Vergleich für den Umweg: die nächste geöffnete Tankstelle
    const ref=offen.slice().sort((x,y)=>x.dist-y.dist)[0]||null;
    const kosten=s=>s[f]*(S.liter+2*UMWEG*s.dist*S.verbrauch/100);
    offen.forEach(s=>s.spart=kosten(ref)-kosten(s));
    const min=offen.length?Math.min(...offen.map(s=>s[f])):0;
    umkreis.forEach(s=>{ const u=hasP(s,f)&&min?Math.round((s[f]-min)*1000)/10:null; s.mehr=u; s.klasse=u===null?"none":u<2?"good":u<5?"mid":"bad"; });
    const best=offen.filter(s=>s[f]===min).sort((x,y)=>x.dist-y.dist)[0];
    const pr=s=>hasP(s,f)?s[f]:99;
    const sicht=(S.filter==="open"?umkreis.filter(s=>s.isOpen):umkreis).sort((x,y)=>
      S.sort==="dist"?x.dist-y.dist : (y.isOpen-x.isOpen) || (S.sort==="net"&&x.spart!=null&&y.spart!=null?y.spart-x.spart:0) || pr(x)-pr(y) || x.dist-y.dist);
    return {umkreis,offen,sicht,ref,best,min};
  }

  // ---------- Anzeige ----------
  const preis = p => { if(!(p>0)) return "–"; const s=komma(p,3); return s.slice(0,-1)+"<sup>"+s.slice(-1)+"</sup>"; };
  const ROUTE='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M21 3 3 10.5l7.5 3L13.5 21z"/></svg>';
  const navi = s=>"https://www.google.com/maps/dir/?api=1&destination="+s.lat+","+s.lng;

  function karteHtml(s,x){
    const fav=S.favs.includes(s.id), best=x.best&&s.id===x.best.id, ist=S.filter==="fav"||s.t<S.daten.t-3*MIN;
    const m=[];
    if(best) m.push('<span class="g">Am günstigsten</span>'); else if(s.isOpen&&s.mehr>0) m.push('<span class="'+(s.klasse==="good"?"g":s.klasse==="mid"?"m":"b")+'">+'+String(s.mehr).replace(".",",")+' ct</span>');
    m.push('<span>'+komma(s.dist,1)+' km</span>');
    if(!s.isOpen) m.push('<span class="b">geschlossen</span>');
    if(s.spart>=.5) m.push('<span class="g">spart '+komma(s.spart,2)+' €</span>');
    else if(x.ref&&s.id!==x.ref.id&&s.isOpen&&s[S.fuel]<x.ref[S.fuel]) m.push('<span>Umweg lohnt kaum</span>');
    if(ist&&Date.now()-s.t>ALT) m.push('<span class="m">Preis '+vor(s.t)+'</span>');
    return '<div class="st'+(best?" best":"")+(s.isOpen?"":" closed")+'"><div class="price p-'+s.klasse+'">'+preis(s[S.fuel])+'</div>'+
      '<button class="info" data-id="'+esc(s.id)+'"><span class="name">'+esc(marke(s))+'</span><span class="addr">'+esc(adresse(s))+'</span><span class="meta">'+m.join("")+'</span></button>'+
      '<div class="nav"><a href="'+navi(s)+'" target="_blank" rel="noopener" aria-label="Route zu '+esc(marke(s))+'">'+ROUTE+'</a><button class="fav" data-fav="'+esc(s.id)+'" aria-pressed="'+fav+'" aria-label="Favorit">'+(fav?"★":"☆")+'</button></div></div>';
  }
  function meldung(html){ $("list").innerHTML='<div class="msg">'+html+'</div>'; return $("list"); }
  function malen(){
    $("btnRefresh").classList.toggle("laedt",S.busy);
    const voll = S.pos && S.daten && (S.filter==="fav" || distKm(S.daten,S.pos)<KERN);
    malenStatus(voll); malenRing();
    if(!voll){
      $("summary").hidden=$("ansicht").hidden=$("karte").hidden=true; $("list").hidden=false;
      if(S.frage) return ortFragen();
      if(S.busy) return void meldung('<div class="spin"></div><br>'+(S.pos?"Preise werden geladen …":"Standort wird ermittelt …"));
      if(S.fehler){ const e=meldung('<b>'+esc(S.fehler.text)+'</b><div class="reihe"><button class="btn">'+(S.fehler.key?"Schlüssel prüfen":"Nochmal versuchen")+'</button></div>'); e.querySelector("button").onclick=S.fehler.key?einstellungen:()=>start(true); }
      return;
    }
    const x=auswahl(), pr=x.offen.map(s=>s[S.fuel]);
    $("summary").hidden=!pr.length;
    if(pr.length) $("summary").innerHTML=[["Günstigster",x.min,"g"],["Schnitt",pr.reduce((a,b)=>a+b,0)/pr.length,""],["Teuerster",Math.max(...pr),"b"]].map(k=>'<div class="sbox"><small>'+k[0]+'</small><b class="'+k[2]+'">'+eur(k[1])+'</b></div>').join("");
    $("ansicht").hidden=!x.sicht.length;
    document.querySelectorAll("#ansicht button").forEach(b=>b.setAttribute("aria-pressed",b.dataset.a===S.ansicht));
    const k=S.ansicht==="karte"&&x.sicht.length>0; $("karte").hidden=!k; $("list").hidden=k;
    if(k) return void karteMalen(x);
    if(!x.sicht.length){
      if(S.filter==="fav"){
        const fehlt=S.favs.length;
        return void meldung(fehlt?"<b>"+fehlt+(fehlt===1?" Favorit":" Favoriten")+" noch ohne Daten</b><br>Sie erscheinen, sobald du einmal in ihrer Nähe Preise lädst. Danach siehst du sie überall.":"<b>Noch keine Favoriten</b><br>Tippe bei einer Tankstelle auf den Stern ☆.");
      }
      const zu=x.umkreis.length, e=meldung(zu?"<b>Gerade ist keine geöffnet</b><br>Im Umkreis von "+S.radius+" km gibt es "+zu+(zu===1?" geschlossene Tankstelle.":" geschlossene Tankstellen.")+'<div class="reihe"><button class="btn">Alle zeigen</button></div>':"<b>Keine Tankstelle gefunden</b><br>Im Umkreis von "+S.radius+" km ist keine gemeldet. Wähle einen größeren Umkreis.");
      if(zu) e.querySelector("button").onclick=()=>{ $("filter").value="all"; $("filter").onchange(); };
      return;
    }
    $("list").innerHTML=x.sicht.map(s=>karteHtml(s,x)).join("");
  }
  function malenStatus(voll){
    const e=$("status"); e.hidden=!voll; if(!voll) return; e.className="status";
    const d=S.daten, alt=Date.now()-d.t>ALT, weg=distKm(d,S.pos)>2; let t,k="";
    if(S.busy) t="Preise werden aktualisiert …";
    else if(S.fehler){ t=S.fehler.text+" Du siehst die Preise von "+uhr(d.t)+" Uhr."; k=S.fehler.key?"Prüfen":"Nochmal"; e.classList.add("fehler"); }
    else if(weg&&S.filter!=="fav"){ t="Du bist jetzt woanders. Die Liste ist noch vom alten Ort."; k="Hier laden"; e.classList.add("alt"); }
    else if(alt&&S.filter!=="fav"){ t="Preise "+vor(d.t)+" geladen"; k="Aktualisieren"; e.classList.add("alt"); }
    else if(S.filter==="fav") t="Deine Favoriten, auch außerhalb des Umkreises";
    else { const x=auswahl(), o=x.umkreis.filter(s=>s.isOpen).length; t="Stand "+uhr(d.t)+" Uhr · "+o+" von "+x.umkreis.length+" geöffnet"; }
    e.innerHTML="<span>"+esc(t)+"</span>"+(k?"<button>"+k+"</button>":"");
    if(k) e.querySelector("button").onclick=S.fehler&&S.fehler.key?einstellungen:()=>start(true);
  }
  function ortFragen(){
    const e=meldung('<form><b>Wo möchtest du tanken?</b><br>'+esc(S.frage)+'<input aria-label="Ort oder Postleitzahl" placeholder="Ort oder Postleitzahl" value="'+esc(S.place)+'"><div class="reihe"><button class="btn">Suchen</button><button type="button" class="btn grau">📍 GPS nutzen</button></div></form>');
    e.querySelector("form").onsubmit=v=>{ v.preventDefault(); const q=e.querySelector("input").value.trim(); if(q) setzeOrt(q); };
    e.querySelector(".grau").onclick=()=>setzeOrt("");
  }
  function setzeOrt(q){ S.place=q; store.set("place",q); start(false); }
  function willkommen(){
    const e=meldung('<b>Willkommen!</b><br>Für die Live-Preise brauchst du einmalig einen kostenlosen Schlüssel von Tankerkönig. Er kommt per E-Mail.<div class="reihe"><a class="btn" href="https://onboarding.tankerkoenig.de/" target="_blank" rel="noopener">Schlüssel holen</a><button class="btn grau">Schlüssel eingeben</button></div>');
    e.querySelector("button").onclick=einstellungen;
  }

  // ---------- Karte ----------
  let karte, ebene, sicht0="";
  const lade = (tag,attr)=>new Promise((ok,nein)=>{ const e=document.createElement(tag); Object.assign(e,attr); e.onload=ok; e.onerror=nein; document.head.appendChild(e); });
  async function karteMalen(x){
    if(!window.L){
      try{ await Promise.all([lade("link",{rel:"stylesheet",href:"leaflet/leaflet.css"}),lade("script",{src:"leaflet/leaflet.js"})]); }
      catch(e){ toast("Die Karte konnte nicht geladen werden."); S.ansicht="liste"; return malen(); }
      if($("karte").hidden) return;
    }
    if(!karte){
      karte=L.map("karte",{zoomControl:true});
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(karte);
      karte.attributionControl.setPrefix(false); ebene=L.layerGroup().addTo(karte);
    }
    karte.invalidateSize(); ebene.clearLayers();
    L.circleMarker([S.pos.lat,S.pos.lng],{radius:8,color:"#fff",weight:3,fillColor:"#1a73e8",fillOpacity:1}).addTo(ebene);
    x.sicht.forEach(s=>{
      const p=hasP(s,S.fuel), zu=!s.isOpen||!p;
      L.marker([s.lat,s.lng],{icon:L.divIcon({className:"",iconSize:[0,0],html:'<div class="schild k-'+(zu?"zu":s.klasse)+'">'+(p?komma(s[S.fuel],3).slice(0,-1):"–")+'</div>'}),
        zIndexOffset:zu?-2000:Math.round(1000-(s.mehr||0)*50),title:marke(s),alt:marke(s)}).on("click",()=>detail(s.id)).addTo(ebene);
    });
    const k=[S.pos.lat,S.pos.lng,S.filter==="fav"?"f"+x.sicht.length:S.radius].join();
    if(k!==sicht0){ sicht0=k; const pk=x.sicht.map(s=>[s.lat,s.lng]).concat([[S.pos.lat,S.pos.lng]]); karte.fitBounds(pk,{padding:[34,34],maxZoom:14}); }
  }

  // ---------- Fenster (Zurück-Taste schließt) ----------
  let offen=null, vorher=null;
  function auf(id){ if(offen) return; offen=id; vorher=document.activeElement; $(id).hidden=false; document.body.style.overflow="hidden"; history.pushState({fenster:id},""); const z=$(id).querySelector(".zu"); if(z) z.focus({preventScroll:true}); }
  function zuMachen(){ if(!offen) return; $(offen).hidden=true; offen=null; document.body.style.overflow=""; if(vorher&&vorher.isConnected) vorher.focus({preventScroll:true}); }
  function zu(){ if(offen){ zuMachen(); history.back(); } }
  window.addEventListener("popstate",zuMachen);
  document.addEventListener("keydown",e=>{ if(e.key==="Escape") zu(); });
  document.addEventListener("click",e=>{ if(e.target.classList.contains("overlay")||e.target.closest(".zu")) zu(); });

  function einstellungen(){ $("keyIn").value=S.key; $("placeIn").value=S.place; $("litIn").value=String(S.liter).replace(".",","); $("verIn").value=String(S.verbrauch).replace(".",","); auf("ov"); }
  function speichern(){
    const k=$("keyIn").value.trim(), p=$("placeIn").value.trim(), neu=k!==S.key||p!==S.place;
    S.key=k; S.place=p; S.liter=zahl($("litIn").value,S.liter,1,200); S.verbrauch=zahl($("verIn").value,S.verbrauch,1,40);
    ["key","place","liter","verbrauch"].forEach(n=>store.set(n,S[n])); zu();
    if(neu||!S.pos) start(false); else malen();
  }

  // ---------- Einzelheiten ----------
  function detail(id){
    const x=auswahl(), s=x.umkreis.find(y=>y.id===id); if(!s) return;
    const f=S.fuel, fav=S.favs.includes(id); let um="";
    if(x.ref&&s.isOpen&&hasP(s,f)){
      if(s.id===x.ref.id) um="Das ist die nächste geöffnete Tankstelle. Mit ihr werden die anderen verglichen.";
      else um=(s.spart>=.005?'<b class="g">Du sparst rund '+komma(s.spart,2)+' €</b>':'<b class="b">Der Umweg kostet rund '+komma(Math.max(.01,-s.spart),2)+' € mehr</b>')+" gegenüber "+esc(marke(x.ref))+" ("+komma(x.ref.dist,1)+" km, "+eur(x.ref[f])+"). Gerechnet mit "+String(S.liter).replace(".",",")+" Litern, "+String(S.verbrauch).replace(".",",")+" l/100 km, hin und zurück. Die Fahrstrecke ist aus der Luftlinie geschätzt.";
    }
    $("detIn").innerHTML='<div class="kopfz"><div><h2>'+esc(marke(s))+'</h2><p>'+esc(adresse(s))+'<br>'+komma(s.dist,1)+' km Luftlinie · '+(s.isOpen?'<span class="g">geöffnet</span>':'<span class="b">geschlossen</span>')+' · Preis '+vor(s.t)+'</p></div><button class="iconbtn zu" aria-label="Schließen">✕</button></div>'+
      '<div class="sorten">'+FUELS.map(q=>'<div class="'+(q===f?"an":"")+'"><small>'+FUEL_NAME[q]+'</small>'+preis(s[q])+'</div>').join("")+'</div>'+
      '<div class="reihe"><a class="btn" href="'+navi(s)+'" target="_blank" rel="noopener">Route starten</a><button class="btn grau" data-fav="'+esc(id)+'">'+(fav?"★ Favorit":"☆ Als Favorit merken")+'</button></div>'+
      (um?'<h3>Lohnt sich der Umweg?</h3><p>'+um+'</p>':"")+
      '<h3>Öffnungszeiten</h3><div id="zeiten"></div><h3>Preisverlauf '+FUEL_NAME[f]+'</h3>'+verlauf(id,fav);
    auf("det"); zeiten(id,false);
  }
  async function zeiten(id,klick){
    const e=$("zeiten"), c=S.details[id];
    if(c&&Date.now()-c.t<7*1440*MIN) return void(e.innerHTML=zeitenHtml(c));
    if(!klick&&Date.now()-letzteDetails<20000){ e.innerHTML='<button class="btn grau">Öffnungszeiten laden</button>'; e.firstChild.onclick=()=>zeiten(id,true); return; }
    letzteDetails=Date.now(); e.innerHTML="<p>Werden geladen …</p>";
    try{
      const j=await tk("detail","id="+encodeURIComponent(id)), s=j.station||{};
      S.details[id]={t:Date.now(),g:!!s.wholeDay,z:(s.openingTimes||[]).map(o=>[o.text,o.start,o.end]),o:s.overrides||[]};
      const k=Object.keys(S.details); if(k.length>60) delete S.details[k.sort((a,b)=>S.details[a].t-S.details[b].t)[0]];
      store.set("details",S.details); if(e.isConnected) e.innerHTML=zeitenHtml(S.details[id]);
    }catch(f){ if(e.isConnected) e.innerHTML="<p>"+esc(f.text)+"</p>"; }
  }
  function zeitenHtml(c){
    const h=t=>String(t||"").slice(0,5);
    const sonder=(c.o||[]).map(o=>typeof o==="string"?o:"").filter(Boolean).map(o=>"<p>Ausnahme: "+esc(o)+"</p>").join("");
    if(c.g) return "<p>Rund um die Uhr geöffnet</p>"+sonder;
    if(!c.z.length) return "<p>Keine Öffnungszeiten gemeldet.</p>"+sonder;
    return '<table class="zeiten">'+c.z.map(z=>"<tr><td>"+esc(z[0])+"</td><td>"+esc(h(z[1])+"–"+h(z[2]))+"</td></tr>").join("")+"</table>"+sonder;
  }
  function verlauf(id,fav){
    const i=FUELS.indexOf(S.fuel)+1, h=(S.hist[id]||[]).filter(z=>z[i]>0);
    if(!fav) return "<p>Merke diese Tankstelle als Favorit. Dann speichert die App ihren Preis bei jedem Laden.</p>";
    if(h.length<2) return "<p>Bisher "+(h.length?"ein Preis":"kein Preis")+" gespeichert. Der Verlauf wächst mit jedem Laden.</p>";
    const B=340,H=150,l=50,r=10,o=14,u=26,t0=h[0][0],t1=h[h.length-1][0], p=h.map(z=>z[i]), mi=Math.min(...p), ma=Math.max(...p), sp=Math.max(ma-mi,.01);
    const X=t=>l+(t-t0)/Math.max(t1-t0,1)*(B-l-r), Y=v=>o+(ma-v)/sp*(H-o-u);
    let d="M"+X(t0)+" "+Y(p[0]); h.slice(1).forEach(z=>d+="H"+X(z[0]).toFixed(1)+"V"+Y(z[i]).toFixed(1));
    const dat=t=>new Date(t).toLocaleDateString("de-DE",{day:"2-digit",month:"2-digit"})+" "+uhr(t), tief=h[p.indexOf(mi)];
    const lin=v=>'<line x1="'+l+'" x2="'+(B-r)+'" y1="'+Y(v)+'" y2="'+Y(v)+'" stroke="var(--line)"/><text x="'+(l-8)+'" y="'+(Y(v)+4)+'" text-anchor="end">'+komma(v,3)+'</text>';
    return '<svg class="verlauf" viewBox="0 0 '+B+' '+H+'" role="img" aria-label="Preisverlauf">'+lin(ma)+(mi<ma?lin(mi):"")+'<path d="'+d+'" fill="none" stroke="var(--acc)" stroke-width="2.5"/>'+
      '<circle cx="'+X(t1)+'" cy="'+Y(p[p.length-1])+'" r="4" fill="var(--acc)"/><text x="'+l+'" y="'+(H-6)+'">'+dat(t0)+'</text><text x="'+(B-r)+'" y="'+(H-6)+'" text-anchor="end">'+dat(t1)+'</text></svg>'+
      "<p>Tiefster gespeicherter Preis: "+eur(mi)+" am "+dat(tief[0])+" Uhr. Es zählen nur die Momente, in denen du geladen hast.</p>";
  }

  // ---------- Hinweis zu den Tankregeln ----------
  function hinweis(){
    const n=new Date(), z=(m,d,h)=>new Date(2027,m,d,h||0); let id,t,x;
    if(n<z(0,1)){ id="rabatt"; t="Tankrabatt endet am 31. Dezember"; x="Danach fallen rund 17 Cent Entlastung pro Liter weg. Bis dahin dürfen Preise nur um 12 Uhr steigen. Kurz davor ist es oft am günstigsten."; }
    else if(n<z(0,6,12)){ id="luecke"; t="Tankrabatt und 12-Uhr-Regel sind vorbei"; x="Preise dürfen wieder mehrmals am Tag steigen. Staatliche Höchstpreise sind ab 6. Januar, 12 Uhr geplant."; }
    else if(n<z(4,6)){ id="deckel"; t="Staatlicher Höchstpreis"; x='Für Diesel, Super E5 und E10 ist seit 6. Januar ein Höchstpreis vorgesehen. Den aktuellen Wert veröffentlicht das <a href="https://www.bundeskartellamt.de" target="_blank" rel="noopener">Bundeskartellamt</a>.'; }
    if(!id||store.get("hinweis","")===id) return;
    $("hinweis").innerHTML='<div class="hinweis"><div><b>'+t+'</b>'+x+'</div><button aria-label="Hinweis ausblenden">✕</button></div>';
    $("hinweis").querySelector("button").onclick=()=>{ store.set("hinweis",id); $("hinweis").innerHTML=""; };
  }

  // ---------- Bedienung ----------
  function favorit(id){
    const i=S.favs.indexOf(id), s=(S.daten&&S.daten.st[id])||S.favData[id];
    if(i>=0){ S.favs.splice(i,1); delete S.favData[id]; delete S.hist[id]; } else { S.favs.push(id); if(s){ S.favData[id]=s; merke(s); } }
    store.set("favs",S.favs); store.set("favData",S.favData); store.set("hist",S.hist); toast(i>=0?"Favorit entfernt":"Als Favorit gemerkt"); malen();
  }
  document.addEventListener("click",e=>{
    const f=e.target.closest("[data-fav]"), i=e.target.closest(".info");
    if(f){ const id=f.dataset.fav; favorit(id); if(offen==="det"){ const an=S.favs.includes(id); f.textContent=an?"★ Favorit":"☆ Als Favorit merken"; } }
    else if(i) detail(i.dataset.id);
  });
  const fuelZeigen=()=>document.querySelectorAll("#fuelSeg button").forEach(b=>b.setAttribute("aria-pressed",b.dataset.f===S.fuel));
  document.querySelectorAll("#fuelSeg button").forEach(b=>b.onclick=()=>{ S.fuel=b.dataset.f; store.set("fuel",S.fuel); fuelZeigen(); if(S.key) malen(); });
  document.querySelectorAll("#ansicht button").forEach(b=>b.onclick=()=>{ S.ansicht=b.dataset.a; malen(); if(S.ansicht==="karte") window.scrollTo({top:$("ansicht").getBoundingClientRect().top+scrollY-document.querySelector("header").offsetHeight-8}); });
  [["radius","10"],["sort","price"],["filter","open"]].forEach(([n,std])=>{
    const e=$(n); if(![...e.options].some(o=>o.value===S[n])) S[n]=std; e.value=S[n];
    e.onchange=()=>{ S[n]=e.value; store.set(n,S[n]); if(n==="radius"&&ringLauf) ringStop(); if(!S.key) return; malen(); if(n==="filter") favPreise(); };
  });
  $("btnRefresh").onclick=()=>{ if(!S.busy) start(true); };
  $("btnSettings").onclick=$("locText").onclick=einstellungen;
  $("setForm").onsubmit=e=>{ e.preventDefault(); speichern(); };
  $("gpsBtn").onclick=()=>{ $("placeIn").value=""; speichern(); };

  /* Zurück in der App: Standort prüfen, aber nichts von selbst laden */
  document.addEventListener("visibilitychange",async()=>{
    if(document.visibilityState!=="visible"||!S.pos||S.busy) return;
    if(!S.place){ try{ const p=await gps(); if(!S.busy&&!S.place){ S.pos=p; store.set("zuletzt",p); zeigeOrt(); } }catch(e){} }
    malen();
  });
  setInterval(()=>{ if(document.visibilityState==="visible"&&S.pos&&S.daten&&!S.busy) malenStatus(S.filter==="fav"||distKm(S.daten,S.pos)<KERN); },30000);

  // Farbe der Handy-Leiste an das gewählte Schema anpassen
  const leiste=()=>{ const m=document.querySelector('meta[name="theme-color"]'), c=getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(); if(m&&c&&m.content!==c) m.content=c; };
  new MutationObserver(leiste).observe(document.documentElement,{attributes:true,attributeFilter:["class","style"]}); leiste();

  if("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(()=>{});
  fuelZeigen(); hinweis(); start(false);
})();
