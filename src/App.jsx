import { useEffect, useRef, useState } from 'react';
import Papa from 'papaparse';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;
import { supabase } from './supabase';
import AIAnalysis from './AIAnalysis';
import Inventaire from './Inventaire';
import InventaireSettings from './InventaireSettings';

const APP_SESSION_STARTED_AT_KEY = 'africha_app_session_started_at';
const APP_ACTIVE_PAGE_KEY = 'africha_active_page';
const APP_SESSION_MAX_AGE_MS = 9 * 60 * 60 * 1000;

// Short in-memory catalogue cache: never persisted between app launches.
let productCatalogCache = null;
const PRODUCT_CATALOG_CACHE_TTL_MS = 15 * 1000;

// Reuse one OCR worker across ticket photos to avoid reloading the language model each time.
let tapisTicketOcrWorkerPromise = null;

function normalizeProductSearch(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

async function sha256File(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function productMatchesSearch(product, query) {
  const normalizedQuery = normalizeProductSearch(query);
  if (!normalizedQuery) return true;
  const searchableText = normalizeProductSearch(String(product?.name || '') + ' ' + String(product?.product_ref || '') + ' ' + String(product?.reference_1 || ''));
  const words = searchableText.split(/\s+/).filter(Boolean);
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  // Match the same way as Tous les produits: each token may occur anywhere in a word.
  return tokens.every((token) => words.some((word) => word.startsWith(token) || word.includes(token)));
}


function ClearableSearchInput({ value, onChange, style, className, placeholder, 'aria-label': ariaLabel, onKeyDown, type = 'text' }) {
  return (
    <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', width: style?.width || '100%', minWidth: 0 }}>
      <input
        type={type}
        className={className}
        style={{ ...style, width: '100%', paddingRight: 38, boxSizing: 'border-box' }}
        value={value}
        onChange={onChange}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={ariaLabel}
      />
      {String(value || '').length > 0 && (
        <button
          type="button"
          aria-label="Effacer la recherche"
          title="Effacer"
          onClick={() => onChange({ target: { value: '' } })}
          style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', width: 26, height: 26, padding: 0, border: 0, borderRadius: '50%', background: 'transparent', color: '#64748b', fontSize: 20, lineHeight: '24px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >×</button>
      )}
    </div>
  );
}


function makeReferenceQrDataUrl(value) {
  const text = String(value || '').trim();
  if (!/^\d{1,41}$/.test(text)) throw new Error('REFERENCE 1 doit contenir uniquement des chiffres (1 à 41).');
  const bits = [], pushBits = (number,length) => { for(let i=length-1;i>=0;i--) bits.push((number>>>i)&1); };
  pushBits(1,4); pushBits(text.length,10); let pos=0;
  while(pos+3<=text.length){pushBits(Number(text.slice(pos,pos+3)),10);pos+=3;}
  if(text.length-pos===2)pushBits(Number(text.slice(pos)),7); else if(text.length-pos===1)pushBits(Number(text.slice(pos)),4);
  for(let i=0;i<Math.min(4,152-bits.length);i++)bits.push(0); while(bits.length%8)bits.push(0);
  const data=[];for(let i=0;i<bits.length;i+=8)data.push(bits.slice(i,i+8).reduce((n,b)=>(n<<1)|b,0));
  for(let pad=0;data.length<19;pad++)data.push(pad%2===0?0xEC:0x11);
  const mul=(x,y)=>{let z=0;for(let i=7;i>=0;i--){z=(z<<1)^((z>>>7)*0x11D);if((y>>>i)&1)z^=x;}return z;};
  const pow=n=>{let v=1;for(let i=0;i<n;i++)v=mul(v,2);return v;};
  let gen=[1];for(let i=0;i<7;i++){const next=Array(gen.length+1).fill(0);gen.forEach((c,j)=>{next[j]^=c;next[j+1]^=mul(c,pow(i));});gen=next;}
  const rem=data.concat(Array(7).fill(0));for(let i=0;i<19;i++){const factor=rem[i];if(factor)for(let j=0;j<gen.length;j++)rem[i+j]^=mul(gen[j],factor);}
  const stream=data.concat(rem.slice(19)).flatMap(byte=>Array.from({length:8},(_,i)=>(byte>>>(7-i))&1));
  const size=21,matrix=Array.from({length:size},()=>Array(size).fill(null)),reserved=Array.from({length:size},()=>Array(size).fill(false));
  const set=(r,c,v)=>{if(r>=0&&r<size&&c>=0&&c<size){matrix[r][c]=v?1:0;reserved[r][c]=true;}};
  const finder=(top,left)=>{for(let dy=-1;dy<=7;dy++)for(let dx=-1;dx<=7;dx++){const r=top+dy,c=left+dx,inside=dy>=0&&dy<=6&&dx>=0&&dx<=6;set(r,c,inside&&(dy===0||dy===6||dx===0||dx===6||(dy>=2&&dy<=4&&dx>=2&&dx<=4)));}};
  finder(0,0);finder(0,14);finder(14,0);for(let i=8;i<=12;i++){set(6,i,i%2===0);set(i,6,i%2===0);}
  const fd=8;let fr=fd<<10;for(let b=14;b>=10;b--)if((fr>>>b)&1)fr^=0x537<<(b-10);
  const format=((fd<<10)|fr)^0x5412,fb=i=>((format>>>i)&1)!==0;
  for(let i=0;i<=5;i++)set(i,8,fb(i));set(7,8,fb(6));set(8,8,fb(7));set(8,7,fb(8));for(let i=9;i<15;i++)set(8,14-i,fb(i));
  for(let i=0;i<8;i++)set(8,size-1-i,fb(i));for(let i=8;i<15;i++)set(size-15+i,8,fb(i));set(size-8,8,true);
  let bit=0,up=true;for(let right=size-1;right>=1;right-=2){if(right===6)right--;for(let step=0;step<size;step++){const row=up?size-1-step:step;for(let off=0;off<2;off++){const col=right-off;if(!reserved[row][col]){const raw=bit<stream.length?stream[bit++]:0;matrix[row][col]=raw^(((row+col)%2===0)?1:0);}}}up=!up;}
  const quiet=4,scale=6,canvas=document.createElement('canvas');canvas.width=canvas.height=(size+quiet*2)*scale;
  const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#000';
  for(let r=0;r<size;r++)for(let c=0;c<size;c++)if(matrix[r][c])ctx.fillRect((c+quiet)*scale,(r+quiet)*scale,scale,scale);
  return canvas.toDataURL('image/png');
}

function DashboardIcon({ name, className = '' }) {
  const paths = {
    products: <><path d="M4 7.5 12 3l8 4.5-8 4.5-8-4.5Z"/><path d="M4 12l8 4.5 8-4.5M4 16.5 12 21l8-4.5"/></>,
    analysis: <><path d="M4 19V5M4 19h17"/><path d="m7 15 4-4 3 2 5-6"/><path d="M16 7h3v3"/></>,
    requests: <><path d="M7 4h10l3 3v13H4V4h3Z"/><path d="M8 10h8M8 14h8M8 18h5"/></>,
    photos: <><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m4 17 5-4 3 3 3-3 5 4"/></>,
    arina: <><path d="M4 7h16M4 17h16"/><path d="M6 7v10M18 7v10M4 12h16"/></>,
    textiles: <><path d="M4 4h16M6 4v16M18 4v16M6 8c3 2 3 2 6 0s3-2 6 0M6 13c3 2 3 2 6 0s3-2 6 0"/></>,
    sales: <><path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h7"/></>,
    labels: <><path d="m4 11 7-7h8v8l-7 7-8-8Z"/><circle cx="15" cy="8" r="1"/></>
  };
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.products}</svg>;
}


function MosqueSimulation({ tapisProducts = [] }) {
  const [roomLength, setRoomLength] = useState('20');
  const [roomWidth, setRoomWidth] = useState('12');
  const [roomMode,setRoomMode]=useState(null);
  const [irregularStage,setIrregularStage]=useState('draw');
  const [irregularPoints,setIrregularPoints]=useState([]);
  const [irregularClosed,setIrregularClosed]=useState(false);
  const [irregularLengths,setIrregularLengths]=useState([]);
  const [irregularSolved,setIrregularSolved]=useState(null);
  const [irregularSolveError,setIrregularSolveError]=useState('');
  const [irregularAngle,setIrregularAngle]=useState(0);
  const [irregularDragging,setIrregularDragging]=useState(false);
  const [irregularVertexDragging,setIrregularVertexDragging]=useState(null);
  const [costCarpetId,setCostCarpetId]=useState('');
  const [manualPurchaseArea,setManualPurchaseArea]=useState('');
  const [includeFeutre,setIncludeFeutre]=useState(false);
  const [feutreUnitPrice,setFeutreUnitPrice]=useState('');
  const [includePose,setIncludePose]=useState(false);
  const [poseUnitPrice,setPoseUnitPrice]=useState('');
  const irregularAngleSnapRef=useRef({});
  const irregularDrawRef=useRef(null);
  const irregularPlanRef=useRef(null);
  const [angle, setAngle] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [rowChoice, setRowChoice] = useState(null);
  const [dragging, setDragging] = useState(false);
  const planRef = useRef(null);
  const lastSnapRef = useRef(null);
  const rollWidth = 1.33;
  const styles = {
    field:{width:'100%',padding:'11px 12px',border:'1px solid var(--ls-border,#cbd5e1)',borderRadius:9,background:'var(--ls-card,#fff)',color:'var(--ls-text,inherit)',fontSize:16,boxSizing:'border-box'},
    button:{border:0,borderRadius:9,padding:'11px 16px',background:'var(--ls-accent, #607A9B)',color:'#fff',fontWeight:700,cursor:'pointer'},
    secondary:{border:'1px solid var(--ls-border,#cbd5e1)',borderRadius:9,padding:'10px 14px',background:'var(--ls-card,#fff)',color:'var(--ls-text,inherit)',cursor:'pointer'}
  };
  const L=Number(roomLength), W=Number(roomWidth);
  const valid=Number.isFinite(L)&&Number.isFinite(W)&&L>0&&W>0&&L<=500&&W<=500;
  const rad=angle*Math.PI/180;
  // Room coordinates remain fixed. Only the Qibla arrow and carpet rows rotate.
  const roomCorners=valid?[[-L/2,-W/2],[L/2,-W/2],[L/2,W/2],[-L/2,W/2]]:[];
  // u is perpendicular to Qibla (along each carpet row); v is along Qibla (row-to-row direction).
  const toLocal=([x,y])=>[-x*Math.sin(rad)+y*Math.cos(rad),x*Math.cos(rad)+y*Math.sin(rad)];
  const toRoom=([u,v])=>[v*Math.cos(rad)-u*Math.sin(rad),v*Math.sin(rad)+u*Math.cos(rad)];
  const localCorners=roomCorners.map(toLocal);
  const minV=localCorners.length?Math.min(...localCorners.map(p=>p[1])):0;
  const maxV=localCorners.length?Math.max(...localCorners.map(p=>p[1])):0;
  const minU=localCorners.length?Math.min(...localCorners.map(p=>p[0])):0;
  const maxU=localCorners.length?Math.max(...localCorners.map(p=>p[0])):0;
  const across=maxV-minV;
  const fullRows=Math.floor((across+1e-8)/rollWidth);
  const remainder=Math.max(0,across-fullRows*rollWidth);
  const ceilRows=Math.ceil((across-1e-8)/rollWidth);
  const clipAt=(poly,boundary,keepGreater)=>{
    const out=[];
    for(let i=0;i<poly.length;i++){
      const a=poly[i],b=poly[(i+1)%poly.length];
      const ina=keepGreater?a[1]>=boundary-1e-9:a[1]<=boundary+1e-9;
      const inb=keepGreater?b[1]>=boundary-1e-9:b[1]<=boundary+1e-9;
      if(ina)out.push(a);
      if(ina!==inb){const t=(boundary-a[1])/(b[1]-a[1]);out.push([a[0]+t*(b[0]-a[0]),boundary]);}
    }
    return out;
  };
  const bandLength=(lo,hi)=>{
    let p=clipAt(localCorners,lo,true);if(p.length)p=clipAt(p,hi,false);
    if(p.length<2)return 0;
    return Math.max(...p.map(x=>x[0]))-Math.min(...p.map(x=>x[0]));
  };
  const calculate=(rows)=>{
    // Start at the Qibla-facing wall (maximum projection along the Qibla arrow).
    const bands=Array.from({length:rows},(_,i)=>{
      const hi=maxV-i*rollWidth;
      const lo=Math.max(minV,hi-rollWidth);
      return {lo,hi,width:Math.max(0,hi-lo)};
    });
    const widths=bands.map(band=>band.width);
    const lengths=bands.map(band=>bandLength(band.lo,band.hi));
    const total=lengths.reduce((a,b)=>a+b,0);
    const coveredArea=lengths.reduce((sum,length,i)=>sum+length*widths[i],0);
    return {lengths,widths,total,purchasedArea:total*rollWidth,coveredArea,bands};
  };
  const lower=calculate(fullRows),upper=calculate(ceilRows);
  const setAngleFromPointer=(event)=>{
    const rect=planRef.current?.getBoundingClientRect();if(!rect)return;
    const x=(event.clientX-rect.left)/rect.width*320-160;
    const y=95-(event.clientY-rect.top)/rect.height*190;
    if(Math.hypot(x,y)<12)return;
    let deg=Math.atan2(y,x)*180/Math.PI;if(deg<0)deg+=360;
    const snapAngles=[0,90,180,270,360];
    let nearest=0,nearestDiff=Infinity;
    for(const target of snapAngles){const diff=Math.min(Math.abs(deg-target),360-Math.abs(deg-target));if(diff<nearestDiff){nearestDiff=diff;nearest=target;}}
    const snapped=nearestDiff<=5;
    const next=snapped?nearest:Math.round(deg*10)/10;
    if(snapped){const key=nearest===360?0:nearest;if(lastSnapRef.current!==key){lastSnapRef.current=key;if(typeof navigator!=='undefined'&&typeof navigator.vibrate==='function')navigator.vibrate(35);}}
    else lastSnapRef.current=null;
    setAngle(next);setConfirmed(false);setRowChoice(null);
  };
  const fmt=n=>Number(n||0).toLocaleString('fr-FR',{maximumFractionDigits:2});
  const onConfirm=()=>{setConfirmed(true);setRowChoice(null);};
  const selected=rowChoice==='lower'?lower:rowChoice==='upper'?upper:null;
  const selectedRows=rowChoice==='lower'?fullRows:ceilRows;
  const displayRows=selectedRows||ceilRows;
  const displayCalculation=calculate(displayRows);
  const displayStrips=displayCalculation.bands.map((band,i)=>{
    let polygon=clipAt(localCorners,band.lo,true);if(polygon.length)polygon=clipAt(polygon,band.hi,false);
    const points=polygon.map(toRoom);
    // Center the label between the strip's two boundaries, then move it
    // along the row away from u=0 (the Qibla-arrow axis) to keep it readable.
    let twiceArea=0,cx=0,cy=0;
    for(let k=0;k<polygon.length;k++){
      const a=polygon[k],b=polygon[(k+1)%polygon.length];
      const cross=a[0]*b[1]-b[0]*a[1];
      twiceArea+=cross;cx+=(a[0]+b[0])*cross;cy+=(a[1]+b[1])*cross;
    }
    const centerV=Math.abs(twiceArea)>1e-8?cy/(3*twiceArea):(band.lo+band.hi)/2;
    const rowIntersections=[];
    for(let k=0;k<polygon.length;k++){
      const a=polygon[k],b=polygon[(k+1)%polygon.length];
      if((a[1]<=centerV&&b[1]>=centerV)||(b[1]<=centerV&&a[1]>=centerV)){
        if(Math.abs(b[1]-a[1])<1e-9)rowIntersections.push(a[0],b[0]);
        else rowIntersections.push(a[0]+(centerV-a[1])*(b[0]-a[0])/(b[1]-a[1]));
      }
    }
    const rowMin=rowIntersections.length?Math.min(...rowIntersections):Math.min(...polygon.map(p=>p[0]));
    const rowMax=rowIntersections.length?Math.max(...rowIntersections):Math.max(...polygon.map(p=>p[0]));
    const labelMargin=Math.min(0.22,Math.max(0.08,(rowMax-rowMin)*0.12));
    const labelU=Math.abs(rowMax-labelMargin)>=Math.abs(rowMin+labelMargin)?rowMax-labelMargin:rowMin+labelMargin;
    const labelPoint=toRoom([labelU,centerV]);
    return {points,labelPoint,partial:band.width<rollWidth-1e-7,length:displayCalculation.lengths[i]};
  });
  // Keep text parallel to the rows but never upside down as the Qibla arrow rotates.
  // Screen Y is inverted, so the row direction is (-sin(angle), -cos(angle)).
  // Use its true screen-space angle; the previous sign caused text to tilt across rows.
  const labelRotationRaw=((-angle-90)%180+180)%180-90;
  const labelRotation=labelRotationRaw<=-89.9?90:labelRotationRaw;
  const planScale=valid?Math.min(270/Math.max(L,0.01),150/Math.max(W,0.01)):1;
  const screenPoint=([x,y])=>[160+x*planScale,95-y*planScale];
  const roomScreenPoints=roomCorners.map(screenPoint);
  const arrowLength=Math.min(78,Math.max(24,Math.max(L,W)*planScale*.38));
  const finalStripWidth=rowChoice==='upper'&&remainder>0?remainder:rollWidth;
  const normalizedMosqueName=(value)=>String(value||'').toUpperCase();
  // Recherche directe dans les champs désignation et références.
  const mosqueMatches=(tapisProducts||[]).filter(p=>[p.name,p.product_ref,p.reference_1].some(value=>normalizedMosqueName(value).includes('MOSQ')));
  // Afficher les modèles du moins cher au plus cher (prix de gros au m²).
  const mosqueCarpetOptions=[...mosqueMatches].sort((a,b)=>{
    const priceA=Number(a.wholesale_price);
    const priceB=Number(b.wholesale_price);
    const validA=Number.isFinite(priceA)?priceA:Number.POSITIVE_INFINITY;
    const validB=Number.isFinite(priceB)?priceB:Number.POSITIVE_INFINITY;
    return validA-validB || String(a.name||'').localeCompare(String(b.name||''),'fr');
  });
  const chosenCostCarpet=mosqueCarpetOptions.find(p=>String(p.id)===String(costCarpetId));
  const exportMosquePdf=({kind,rows,purchaseArea,coveredArea,roomDetails})=>{
    const area=manualPurchaseArea!==''?Math.max(0,Number(manualPurchaseArea)||0):Math.max(0,Number(purchaseArea)||0);
    const carpet=chosenCostCarpet; const carpetUnit=carpet?Number(carpet.wholesale_price)||0:null;
    const feltUnit=Number(feutreUnitPrice)||0, poseUnit=Number(poseUnitPrice)||0;
    const money=n=>Number(n||0).toLocaleString('fr-FR',{maximumFractionDigits:2});
    const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const svg=document.querySelector(kind==='irregular'?'.mosque-final-plan-irregular':'.mosque-final-plan-regular');
    const regularLength=roomDetails.match(/Longueur:\\s*([0-9,.]+)/)?.[1]||'';
    const regularWidth=roomDetails.match(/Largeur:\\s*([0-9,.]+)/)?.[1]||'';
    const irregularSides=roomDetails.match(/Côtés:\\s*(.*)$/)?.[1]||'';
    const dimensionSvg=kind==='regular'
      ? '<text x="160" y="182" text-anchor="middle" font-size="9" font-weight="700" fill="#172033">Longueur : '+esc(regularLength)+' m</text><text x="12" y="95" text-anchor="start" font-size="9" font-weight="700" fill="#172033">Largeur : '+esc(regularWidth)+' m</text>'
      : '<text x="160" y="198" text-anchor="middle" font-size="8" font-weight="700" fill="#172033">Côtés : '+esc(irregularSides)+'</text>';
    const svgHtml=svg?svg.outerHTML.replace(/max-height\s*:\s*280px\s*;?/gi,'').replace(/max-height\s*:\s*[^;]+;?/gi,'').replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" ').replace('</svg>',dimensionSvg+'</svg>'):'<p>Plan indisponible</p>';
    const rowHtml=rows.map((r,i)=>'<tr><td>'+(i+1)+'</td><td>'+money(r.length)+' m</td><td>'+(r.width==null?'—':money(r.width)+' m')+'</td></tr>').join('');
    const costRows='<tr><td>Moquette — '+esc(carpet?.name||'Non défini')+'</td><td>'+money(area)+' m²</td><td>'+(carpetUnit==null?'Non défini':money(carpetUnit)+' DA/m²')+'</td><td>'+(carpetUnit==null?'Non défini':money(area*carpetUnit)+' DA')+'</td></tr>'+(includeFeutre?'<tr><td>Feutre</td><td>'+money(area)+' m²</td><td>'+money(feltUnit)+' DA/m²</td><td>'+money(area*feltUnit)+' DA</td></tr>':'')+(includePose?'<tr><td>Pose</td><td>'+money(area)+' m²</td><td>'+money(poseUnit)+' DA/m²</td><td>'+money(area*poseUnit)+' DA</td></tr>':'');
    const hasAnyCost=Boolean(carpet||includeFeutre||includePose);
    const total=(carpet?area*carpetUnit:0)+(includeFeutre?area*feltUnit:0)+(includePose?area*poseUnit:0);
    const totalText=hasAnyCost?money(total)+' DA':'Non défini — Aucun coût saisi';
    const win=window.open('','_blank'); if(!win){alert('Autorisez les fenêtres contextuelles pour enregistrer le PDF.');return;}
    const html='<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Plan moquette mosquée</title><style>@page{size:A4 portrait;margin:10mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#172033;font-size:10px;margin:0}h1{font-size:18px;margin:0 0 4px;color:#243b53}h2{font-size:12px;margin:11px 0 6px;color:#334e68}.head{display:flex;justify-content:space-between;border-bottom:2px solid var(--ls-accent, #607A9B);padding-bottom:8px}.muted{color:#64748b}.meta{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:8px 0}.meta div{border:1px solid #dbe2ea;border-radius:5px;padding:6px}.plan{height:166mm;border:1px solid #e2e8f0;padding:2mm;display:flex;align-items:center;justify-content:center;overflow:hidden}.plan svg{display:block;width:100%;height:100%;max-height:none;flex:1 1 auto}.two{display:grid;grid-template-columns:1fr 1.3fr;gap:8px;margin-top:6px;break-inside:avoid}.tbl{width:100%;border-collapse:collapse;font-size:9px}.tbl th,.tbl td{border:1px solid #cbd5e1;padding:5px;text-align:left}.tbl th{background:#edf2f7}.total{border:2px solid var(--ls-accent, #607A9B);border-radius:5px;padding:9px;margin-top:8px;display:flex;justify-content:space-between;font-size:14px;font-weight:800}.note{font-size:8px;color:#64748b;margin-top:7px}@media print{button{display:none}}</style></head><body>'+
      '<div class="head"><div><h1>Africha Hamiz Assistant</h1><strong>Plan de pose — Moquette mosquée</strong><div class="muted">Document de préparation et estimation</div></div><div style="text-align:right"><b>DATE</b><br>'+new Date().toLocaleDateString('fr-FR')+'</div></div>'+
      '<div class="meta"><div><span class="muted">Configuration</span><br><b>'+esc(roomDetails)+'</b></div><div><span class="muted">Direction Qibla</span><br><b>'+money(kind==='regular'?angle:irregularAngle)+'°</b></div><div><span class="muted">Largeur du rouleau</span><br><b>1,33 m</b></div></div>'+
      '<h2>Schéma final des rangées</h2><div class="plan">'+svgHtml+'</div>'+
      '<div class="two"><section><h2>Dimensions et surfaces</h2><table class="tbl"><tbody><tr><td>'+esc(roomDetails)+'</td></tr><tr><td>Surface achetée après ajustement</td><td><b>'+money(area)+' m²</b></td></tr><tr><td>Surface couverte estimée</td><td>'+money(coveredArea)+' m²</td></tr><tr><td>Nombre de rangées</td><td>'+rows.length+'</td></tr></tbody></table></section><section><h2>Longueur de chaque rangée</h2><table class="tbl"><thead><tr><th>Rangée</th><th>Longueur</th><th>Largeur</th></tr></thead><tbody>'+rowHtml+'</tbody></table></section></div>'+
      '<div style="page-break-before:always"></div><h2>Détail des coûts</h2><table class="tbl"><thead><tr><th>Désignation</th><th>Surface</th><th>Prix unitaire</th><th>Montant</th></tr></thead><tbody>'+costRows+'</tbody></table><div class="total"><span>COÛT TOTAL ESTIMÉ</span><span>'+totalText+'</span></div>'+
      '<p class="note">La surface achetée tient compte de la modification manuelle éventuelle. Les dimensions et découpes doivent être vérifiées sur place avant achat et pose.</p></body></html>';
    win.document.open();win.document.write(html);win.document.close();setTimeout(()=>{win.focus();win.print();},500);
  };
  const renderCostSection=(calculatedArea)=>{
    const suggestedArea=Math.max(0,Number(calculatedArea)||0);
    const purchaseArea=manualPurchaseArea!==''?Math.max(0,Number(manualPurchaseArea)||0):suggestedArea;
    const carpetUnit=Number(chosenCostCarpet?.wholesale_price)||0;
    const carpetCost=purchaseArea*carpetUnit;
    const feutreCost=includeFeutre?purchaseArea*(Number(feutreUnitPrice)||0):0;
    const poseCost=includePose?purchaseArea*(Number(poseUnitPrice)||0):0;
    const totalCost=carpetCost+feutreCost+poseCost;
    const stock=Number(chosenCostCarpet?.current_quantity);
    const overStock=chosenCostCarpet&&Number.isFinite(stock)&&purchaseArea>stock+1e-8;
    return <div style={{marginTop:18,padding:14,border:'1px solid var(--ls-border,#cbd5e1)',borderRadius:12}}>
      <h3 style={{marginTop:0}}>Devis estimatif — Estimation de pose</h3>
      <label style={{display:'grid',gap:6,fontWeight:700}}>Choisir le modèle de moquette
        <select value={costCarpetId} onChange={e=>setCostCarpetId(e.target.value)} style={styles.field}>
          <option value="">Choisir un modèle de tapis mosquée</option>
          {mosqueCarpetOptions.map(p=><option key={p.id} value={p.id}>{p.name} — {fmt(p.wholesale_price)} DA/m²</option>)}
        </select>
      </label>
      {chosenCostCarpet&&<p className="ls-muted" style={{margin:'7px 0'}}>Prix de gros : <strong>{fmt(carpetUnit)} DA/m²</strong> — Quantité en stock : <strong>{fmt(stock)}</strong></p>}
      <label style={{display:'grid',gap:6,fontWeight:700,marginTop:12}}>Surface à acheter (m²) — modifiable selon le stock
        <input type="number" min="0" step="0.01" value={manualPurchaseArea!==''?manualPurchaseArea:suggestedArea.toFixed(2)} onChange={e=>setManualPurchaseArea(e.target.value)} style={styles.field}/>
      </label>
      <p className="ls-muted" style={{margin:'5px 0 10px'}}>Surface calculée proposée : {fmt(suggestedArea)} m². Cette modification concerne uniquement le devis et ne change pas le stock.</p>
      {overStock&&<p className="ls-message">Attention : la surface saisie dépasse la quantité enregistrée en stock ({fmt(stock)}).</p>}
      <div style={{display:'grid',gap:10,marginTop:12}}>
        <label style={{display:'flex',alignItems:'center',gap:8,fontWeight:700}}><input type="checkbox" checked={includeFeutre} onChange={e=>setIncludeFeutre(e.target.checked)}/> Avec feutre</label>
        {includeFeutre&&<label style={{display:'grid',gap:6}}>Prix du feutre (DA/m²)<input type="number" min="0" step="0.01" value={feutreUnitPrice} onChange={e=>setFeutreUnitPrice(e.target.value)} style={styles.field}/></label>}
        <label style={{display:'flex',alignItems:'center',gap:8,fontWeight:700}}><input type="checkbox" checked={includePose} onChange={e=>setIncludePose(e.target.checked)}/> Avec pose</label>
        {includePose&&<label style={{display:'grid',gap:6}}>Prix de pose (DA/m²)<input type="number" min="0" step="0.01" value={poseUnitPrice} onChange={e=>setPoseUnitPrice(e.target.value)} style={styles.field}/></label>}
      </div>
      <div style={{marginTop:14,borderTop:'1px solid var(--ls-border,#e2e8f0)',paddingTop:12}}><strong>Détail des coûts</strong>
        <div style={{display:'grid',gridTemplateColumns:'1fr auto',gap:8,marginTop:9}}>
          <span>Moquette ({fmt(purchaseArea)} × {fmt(carpetUnit)} DA)</span><strong>{fmt(carpetCost)} DA</strong>
          {includeFeutre&&<><span>Feutre ({fmt(purchaseArea)} × {fmt(Number(feutreUnitPrice)||0)} DA)</span><strong>{fmt(feutreCost)} DA</strong></>}
          {includePose&&<><span>Pose ({fmt(purchaseArea)} × {fmt(Number(poseUnitPrice)||0)} DA)</span><strong>{fmt(poseCost)} DA</strong></>}
        </div>
        <div style={{display:'flex',justifyContent:'space-between',gap:10,marginTop:14,paddingTop:10,borderTop:'2px solid var(--ls-accent, #607A9B)',fontSize:18,fontWeight:800}}><span>Coût total</span><span>{fmt(totalCost)} DA</span></div>
        {!chosenCostCarpet&&<p className="ls-muted" style={{marginBottom:0}}>Choisissez un modèle pour calculer le prix de la moquette. Le feutre et la pose sont facultatifs.</p>}
      </div>
    </div>;
  };
  if(roomMode==='irregular'){
    const centroid=irregularPoints.length?irregularPoints.reduce((a,p)=>[a[0]+p[0]/irregularPoints.length,a[1]+p[1]/irregularPoints.length],[0,0]):[160,110];
    const positions=irregularClosed?(()=>{
      const placed=[];
      const boxW=56,boxH=36,gap=5,margin=4;
      const overlaps=(a,b)=>a.x<b.x+b.w+gap&&a.x+a.w+gap>b.x&&a.y<b.y+b.h+gap&&a.y+a.h+gap>b.y;
      for(let i=0;i<irregularPoints.length;i++){
        const p=irregularPoints[i],q=irregularPoints[(i+1)%irregularPoints.length];
        const dx=q[0]-p[0],dy=q[1]-p[1],len=Math.hypot(dx,dy)||1;
        let nx=dy/len,ny=-dx/len;
        const mx=(p[0]+q[0])/2,my=(p[1]+q[1])/2;
        if(nx*(mx-centroid[0])+ny*(my-centroid[1])<0){nx=-nx;ny=-ny;}
        const tx=dx/len,ty=dy/len;
        const candidates=[];
        for(const distance of [25,43,61,79])for(const offset of [0,-22,22,-44,44,-66,66,-88,88]){
          const cx=mx+nx*distance+tx*offset,cy=my+ny*distance+ty*offset;
          const x=cx-boxW/2,y=cy-boxH/2;
          if(x<margin||y<margin||x+boxW>316-margin||y+boxH>216-margin)continue;
          const candidate={x,y,w:boxW,h:boxH};
          const collisionCount=placed.filter(other=>overlaps(candidate,other)).length;
          const score=distance+Math.abs(offset)*0.72+collisionCount*10000;
          candidates.push({candidate,score,collisionCount});
        }
        candidates.sort((a,b)=>a.score-b.score);
        let chosen=candidates.find(item=>item.collisionCount===0)?.candidate;
        if(!chosen&&candidates.length)chosen=candidates[0].candidate;
        if(!chosen){
          const x=Math.max(margin,Math.min(316-margin-boxW,mx-boxW/2));
          const y=Math.max(margin,Math.min(216-margin-boxH,my-boxH/2));
          chosen={x,y,w:boxW,h:boxH};
        }
        placed.push(chosen);
      }
      return placed.map(({x,y})=>({x,y}));
    })():[];
    const closeIrregularPolygon=()=>{const pts=irregularPoints.slice();if(pts.length>3&&Math.hypot(pts[pts.length-1][0]-pts[0][0],pts[pts.length-1][1]-pts[0][1])<=24)pts.pop();setIrregularPoints(pts);setIrregularClosed(true);setIrregularLengths(Array(pts.length).fill(''));setIrregularSolved(null);};
    const addPoint=e=>{if(irregularClosed)return;const r=e.currentTarget.getBoundingClientRect(),point=[Math.max(8,Math.min(312,(e.clientX-r.left)/r.width*320)),Math.max(8,Math.min(212,(e.clientY-r.top)/r.height*220))];if(irregularPoints.length>=3&&Math.hypot(point[0]-irregularPoints[0][0],point[1]-irregularPoints[0][1])<=24){closeIrregularPolygon();return;}if(irregularPoints.length&&Math.hypot(point[0]-irregularPoints[irregularPoints.length-1][0],point[1]-irregularPoints[irregularPoints.length-1][1])<8)return;setIrregularPoints([...irregularPoints,point]);};
    const validLengths=irregularClosed&&irregularLengths.length===irregularPoints.length&&irregularLengths.every(v=>Number(v)>0&&Number(v)<=500);
    const pointFromEvent=e=>{const r=irregularDrawRef.current?.getBoundingClientRect();if(!r)return null;return [Math.max(8,Math.min(312,(e.clientX-r.left)/r.width*320)),Math.max(8,Math.min(212,(e.clientY-r.top)/r.height*220))];};
    const vertexAngle=(pts,index)=>{const n=pts.length;if(n<3)return 0;const p=pts[index],a=pts[(index-1+n)%n],b=pts[(index+1)%n];const ax=a[0]-p[0],ay=a[1]-p[1],bx=b[0]-p[0],by=b[1]-p[1];const den=Math.hypot(ax,ay)*Math.hypot(bx,by);if(!den)return 0;return Math.acos(Math.max(-1,Math.min(1,(ax*bx+ay*by)/den)))*180/Math.PI;};
    const calculateIrregularCarpet=()=>{
      if(!irregularSolved)return null;const a=irregularAngle*Math.PI/180;
      const poly=irregularSolved.points.map(([x,y])=>[-x*Math.sin(a)+y*Math.cos(a),x*Math.cos(a)+y*Math.sin(a)]);
      const minV=Math.min(...poly.map(p=>p[1])),maxV=Math.max(...poly.map(p=>p[1]));
      const clip=(points,bound,greater)=>{const out=[];for(let i=0;i<points.length;i++){const p=points[i],q=points[(i+1)%points.length],ip=greater?p[1]>=bound-1e-9:p[1]<=bound+1e-9,iq=greater?q[1]>=bound-1e-9:q[1]<=bound+1e-9;if(ip)out.push(p);if(ip!==iq){const t=(bound-p[1])/(q[1]-p[1]);out.push([p[0]+t*(q[0]-p[0]),bound]);}}return out;};
      const count=Math.ceil((maxV-minV)/1.33),rows=Array.from({length:count},(_,i)=>{const hi=maxV-i*1.33,lo=Math.max(minV,hi-1.33);let band=clip(poly,lo,true);if(band.length)band=clip(band,hi,false);const width=hi-lo,length=band.length>1?Math.max(...band.map(p=>p[0]))-Math.min(...band.map(p=>p[0])):0;const roomPoints=band.map(([u,v])=>[-u*Math.sin(a)+v*Math.cos(a),u*Math.cos(a)+v*Math.sin(a)]);return {number:i+1,width,length,points:roomPoints};});
      return {rows,total:rows.reduce((s,r)=>s+r.length,0),purchasedArea:rows.reduce((s,r)=>s+r.length*1.33,0),coveredArea:rows.reduce((s,r)=>s+r.length*r.width,0)};
    };
    const solveRealGeometry=()=>{
      const cleanPoints=irregularPoints.slice();
      if(cleanPoints.length>3&&Math.hypot(cleanPoints[cleanPoints.length-1][0]-cleanPoints[0][0],cleanPoints[cleanPoints.length-1][1]-cleanPoints[0][1])<=24)cleanPoints.pop();
      const target=irregularLengths.slice(0,cleanPoints.length).map(Number),n=cleanPoints.length;
      if(cleanPoints.length!==irregularPoints.length){setIrregularPoints(cleanPoints);setIrregularLengths(target.map((v)=>String(v)));}
      if(n<3||target.length!==n||target.some(v=>!Number.isFinite(v)||v<=0)){setIrregularSolveError('Saisissez une longueur valide pour chaque côté.');return;}
      const perimeter=target.reduce((a,b)=>a+b,0),drawn=cleanPoints.reduce((sum,p,i)=>sum+Math.hypot(cleanPoints[(i+1)%n][0]-p[0],cleanPoints[(i+1)%n][1]-p[1]),0);
      if(Math.max(...target)>perimeter-Math.max(...target)+1e-7){setIrregularSolveError('Ces longueurs ne permettent pas de former un polygone fermé : le côté le plus long doit être inférieur à la somme des autres côtés.');return;}
      if(!drawn){setIrregularSolveError('Le dessin est invalide. Redessinez le contour de la salle.');return;}
      const scale=perimeter/drawn,original=cleanPoints.map(p=>[p[0]*scale,p[1]*scale]),pts=original.map(p=>[...p]);
      for(let iteration=0;iteration<3000;iteration++){
        for(let i=0;i<n;i++){const j=(i+1)%n,dx=pts[j][0]-pts[i][0],dy=pts[j][1]-pts[i][1],len=Math.hypot(dx,dy)||1e-9,correction=(len-target[i])/len,cx=dx*correction*.5,cy=dy*correction*.5;pts[i][0]+=cx;pts[i][1]+=cy;pts[j][0]-=cx;pts[j][1]-=cy;}
        const k=iteration<2500?0.0005:0.00003;for(let i=0;i<n;i++){pts[i][0]+=(original[i][0]-pts[i][0])*k;pts[i][1]+=(original[i][1]-pts[i][1])*k;}
      }
      const errors=pts.map((p,i)=>Math.abs(Math.hypot(pts[(i+1)%n][0]-p[0],pts[(i+1)%n][1]-p[1])-target[i])),maxError=Math.max(...errors);
      const area=Math.abs(pts.reduce((s,p,i)=>s+p[0]*pts[(i+1)%n][1]-pts[(i+1)%n][0]*p[1],0))/2;
      if(maxError>0.025||area<0.01){setIrregularSolveError('Les longueurs ne correspondent pas au dessin. Déplacez les sommets ou redessinez le contour. Écart maximal : '+maxError.toFixed(3)+' m.');return;}
      setIrregularSolved({points:pts,maxError,area});setIrregularSolveError('');setIrregularStage('review');
    };
    const dragVertex=(e,index)=>{if(!irregularVertexDragging&&e.type!=='pointerdown')return;const candidate=pointFromEvent(e);if(!candidate)return;setIrregularPoints(old=>{if(old.length<3)return old;const next=old.map(p=>[...p]);const n=next.length,prev=next[(index-1+n)%n],after=next[(index+1)%n];let target=candidate;const v1=[prev[0]-candidate[0],prev[1]-candidate[1]],v2=[after[0]-candidate[0],after[1]-candidate[1]],den=Math.hypot(...v1)*Math.hypot(...v2);let measured=den?Math.acos(Math.max(-1,Math.min(1,(v1[0]*v2[0]+v1[1]*v2[1])/den)))*180/Math.PI:0;const mid=[(prev[0]+after[0])/2,(prev[1]+after[1])/2],radius=Math.hypot(after[0]-prev[0],after[1]-prev[1])/2;const dist=Math.hypot(candidate[0]-mid[0],candidate[1]-mid[1]);if(Math.abs(measured-90)<=6&&radius>0&&dist>0){target=[mid[0]+(candidate[0]-mid[0])*radius/dist,mid[1]+(candidate[1]-mid[1])*radius/dist];const snapKey=String(index);if(!irregularAngleSnapRef.current[snapKey]&&typeof navigator!=='undefined'&&navigator.vibrate)navigator.vibrate(35);irregularAngleSnapRef.current[snapKey]=true;}else{irregularAngleSnapRef.current[String(index)]=false;}next[index]=target;return next;});};
    const moveArrow=e=>{const r=irregularPlanRef.current?.getBoundingClientRect();if(!r)return;const x=(e.clientX-r.left)/r.width*320-160,y=110-(e.clientY-r.top)/r.height*220;if(Math.hypot(x,y)<10)return;let d=Math.atan2(y,x)*180/Math.PI;if(d<0)d+=360;const snaps=[0,90,180,270,360];let best=0,diff=999;snaps.forEach(v=>{const z=Math.min(Math.abs(d-v),360-Math.abs(d-v));if(z<diff){diff=z;best=v;}});setIrregularAngle(diff<=5?best:Math.round(d*10)/10);if(diff<=5&&typeof navigator!=='undefined'&&navigator.vibrate)navigator.vibrate(35);};
    const rad2=irregularAngle*Math.PI/180,arrow=65;
    return <section className="ls-panel">
      <h2 style={{marginTop:0}}>Simulation mosquée</h2>
      <p className="ls-muted">Salle irrégulière — dessinez le contour, puis saisissez la longueur de chaque côté dans le champ correspondant.</p>
      <button type="button" style={{...styles.secondary,marginBottom:12}} onClick={()=>setRoomMode(null)}>Retour au choix du type de salle</button>
      {irregularStage==='draw'?<>
        <strong>1. Dessiner le contour de la salle</strong>
        <p className="ls-muted">Touchez le plan pour ajouter les sommets dans l’ordre. Après fermeture du polygone, faites glisser les poignées pour ajuster les sommets. À proximité de 90°, l’angle s’aimante à l’angle droit avec une vibration.</p>
        <div style={{border:'1px solid var(--ls-border,#cbd5e1)',borderRadius:12,overflow:'hidden',background:'var(--ls-card,#fff)'}}>
          <svg ref={irregularDrawRef} viewBox="0 0 320 220" width="100%" style={{display:'block',touchAction:irregularClosed?'none':'manipulation',cursor:irregularClosed?'grab':'crosshair'}} onClick={addPoint}>
            {irregularPoints.length>=2&&<polyline points={irregularPoints.map(p=>p.join(',')).join(' ')+(irregularClosed?' '+irregularPoints[0].join(','):'')} fill={irregularClosed?'var(--ls-accent, #607A9B)22':'none'} stroke="var(--ls-accent, #607A9B)" strokeWidth="2.5"/>}
            {irregularPoints.map((p,i)=><g key={i}>
              {irregularClosed&&<circle cx={p[0]} cy={p[1]} r="13" fill="var(--ls-accent, #607A9B)" fillOpacity=".12" stroke="var(--ls-accent, #607A9B)" strokeWidth="1.5" style={{cursor:'grab',touchAction:'none'}} onPointerDown={e=>{e.stopPropagation();setIrregularVertexDragging(i);e.currentTarget.setPointerCapture?.(e.pointerId);dragVertex(e,i);}} onPointerMove={e=>{if(irregularVertexDragging===i)dragVertex(e,i);}} onPointerUp={e=>{e.stopPropagation();setIrregularVertexDragging(null);irregularAngleSnapRef.current[String(i)]=false;}} onPointerCancel={()=>setIrregularVertexDragging(null)}/>}
              <circle cx={p[0]} cy={p[1]} r={irregularClosed?5:5} fill="var(--ls-accent, #607A9B)" pointerEvents="none"/>
              <text x={p[0]} y={p[1]-9} fontSize="10" textAnchor="middle" fill="currentColor" pointerEvents="none">{i+1}</text>
              {irregularClosed&&<text x={p[0]+12} y={p[1]-12} fontSize="9" fontWeight="700" fill="#D69E36" stroke="#fff" strokeWidth="2" paintOrder="stroke" pointerEvents="none">{Math.round(vertexAngle(irregularPoints,i)*10)/10}°</text>}
            </g>)}
            {irregularClosed&&positions.map((p,i)=><foreignObject key={i} x={p.x} y={p.y} width="56" height="36"><input xmlns="http://www.w3.org/1999/xhtml" type="number" min="0.01" step="0.01" inputMode="decimal" placeholder="m" value={irregularLengths[i]||''} onChange={e=>setIrregularLengths(old=>old.map((v,j)=>j===i?e.target.value:v))} style={{width:54,height:32,boxSizing:'border-box',padding:3,border:'1.5px solid var(--ls-accent, #607A9B)',borderRadius:7,background:'#fff',color:'#172033',fontSize:12,textAlign:'center'}}/></foreignObject>)}
          </svg>
        </div>
        <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:10}}>
          {!irregularClosed&&<button type="button" style={styles.button} disabled={irregularPoints.length<3} onClick={closeIrregularPolygon}>Fermer la forme et afficher les longueurs</button>}
          <button type="button" style={styles.secondary} onClick={()=>{setIrregularPoints([]);setIrregularClosed(false);setIrregularLengths([]);}}>Effacer le dessin</button>
        </div>
        {irregularClosed&&<><p className="ls-muted">Chaque champ correspond à un côté. Saisissez les longueurs en mètres. Les valeurs près des sommets indiquent les angles et les poignées permettent de déplacer les sommets.</p><button type="button" style={{...styles.button,width:'100%'}} disabled={!validLengths} onClick={()=>setIrregularStage('qibla')}>Continuer — choisir la direction de la Qibla</button></>}
      </>:<>
        <strong>2. Choisir la direction de la Qibla</strong>
        <p className="ls-muted">Faites glisser la flèche pour définir la direction de la Qibla.</p>
        <div ref={irregularPlanRef} onPointerDown={e=>{setIrregularDragging(true);e.currentTarget.setPointerCapture?.(e.pointerId);moveArrow(e);}} onPointerMove={e=>{if(irregularDragging)moveArrow(e);}} onPointerUp={()=>setIrregularDragging(false)} onPointerCancel={()=>setIrregularDragging(false)} style={{border:'1px solid var(--ls-border,#cbd5e1)',borderRadius:12,touchAction:'none'}}>
          <svg viewBox="0 0 320 220" width="100%">
            <polygon points={irregularPoints.map(p=>p.join(',')).join(' ')} fill="var(--ls-accent, #607A9B)22" stroke="var(--ls-accent, #607A9B)" strokeWidth="2.5"/>
            <path d={"M160 110 L"+(160+Math.cos(rad2)*arrow)+" "+(110-Math.sin(rad2)*arrow)} stroke="#D69E36" strokeWidth="4"/>
          </svg>
        </div>
        <p className="ls-muted">Direction de la Qibla : {irregularAngle}°</p>
        <input type="range" min="0" max="359" value={irregularAngle%360} onChange={e=>setIrregularAngle(Number(e.target.value))} style={{width:'100%'}}/>
        <button type="button" style={styles.secondary} onClick={()=>setIrregularStage('draw')}>Retour à la modification des longueurs</button>
        <button type="button" style={styles.button} onClick={solveRealGeometry}>Valider — ajuster les longueurs réelles</button>
      </>}
      {irregularStage==='review'&&<div style={{marginTop:14,padding:12,border:'1px solid var(--ls-border,#cbd5e1)',borderRadius:10}}><strong>Forme de la salle et direction de la Qibla définies</strong><p className="ls-muted">Longueurs : {irregularLengths.map((v,i)=>'Côté '+(i+1)+': '+v+' m').join(' — ')}.</p><p className="ls-muted">Direction de la Qibla : {irregularAngle}°.</p>{irregularSolveError&&<p className="ls-message">{irregularSolveError}</p>}{irregularSolved&&(()=>{const result=calculateIrregularCarpet();return <><p><strong>Le polygone a été ajusté aux longueurs réelles.</strong></p><p>Surface de la salle : {irregularSolved.area.toFixed(2)} m² — Écart maximal des longueurs : {irregularSolved.maxError.toFixed(3)} m.</p><svg className="mosque-final-plan-irregular" viewBox="20 10 280 192" width="100%" style={{maxHeight:280,background:'var(--ls-card,#fff)',borderRadius:8}}>{result.rows.map(r=>{const minX=Math.min(...irregularSolved.points.map(p=>p[0])),maxX=Math.max(...irregularSolved.points.map(p=>p[0])),minY=Math.min(...irregularSolved.points.map(p=>p[1])),maxY=Math.max(...irregularSolved.points.map(p=>p[1])),scale=Math.min(280/Math.max(maxX-minX,.01),180/Math.max(maxY-minY,.01)),map=p=>[160+(p[0]-(minX+maxX)/2)*scale,110-(p[1]-(minY+maxY)/2)*scale],rp=r.points.map(map),label=rp.reduce((s,p)=>[s[0]+p[0]/rp.length,s[1]+p[1]/rp.length],[0,0]);return <g key={r.number}><polygon points={rp.map(p=>p.join(',')).join(' ')} fill="var(--ls-accent, #607A9B)" fillOpacity=".28" stroke="var(--ls-accent, #607A9B)" strokeWidth="1.2"/>{rp.length>0&&<text x={label[0]} y={label[1]} textAnchor="middle" dominantBaseline="middle" fontSize="9" fontWeight="700" fill="#1e293b" stroke="#fff" strokeWidth="2.5" paintOrder="stroke">{r.length.toFixed(2)} m</text>}</g>;})}<polygon points={irregularSolved.points.map(p=>{const minX=Math.min(...irregularSolved.points.map(q=>q[0])),maxX=Math.max(...irregularSolved.points.map(q=>q[0])),minY=Math.min(...irregularSolved.points.map(q=>q[1])),maxY=Math.max(...irregularSolved.points.map(q=>q[1])),scale=Math.min(280/Math.max(maxX-minX,.01),180/Math.max(maxY-minY,.01));return [160+(p[0]-(minX+maxX)/2)*scale,110-(p[1]-(minY+maxY)/2)*scale].join(',');}).join(' ')} fill="none" stroke="#334155" strokeWidth="2.5"/><text x="160" y="16" textAnchor="middle" fontSize="10" fill="currentColor">Rangées de moquette dans la salle</text></svg><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(130px,1fr))',gap:8}}><div><span className="ls-muted">Nombre de rangées</span><br/><strong>{result.rows.length}</strong></div><div><span className="ls-muted">Longueur totale</span><br/><strong>{result.total.toFixed(2)} m</strong></div><div><span className="ls-muted">Surface des rouleaux achetés</span><br/><strong>{result.purchasedArea.toFixed(2)} m²</strong></div><div><span className="ls-muted">Surface couverte estimée</span><br/><strong>{result.coveredArea.toFixed(2)} m²</strong></div></div><p style={{fontWeight:700}}>Longueur de chaque rangée depuis la Qibla :</p><ol>{result.rows.map(r=><li key={r.number}>Rangée {r.number}: {r.length.toFixed(2)} m {r.width<1.325?' — Largeur de rangée '+r.width.toFixed(2)+' m (découpe)':''}</li>)}</ol><p className="ls-muted">Largeur du rouleau : 1,33 m. Les longueurs sont calculées par intersection des bandes avec le polygone ; vérifiez les découpes sur place.</p>
{renderCostSection(result.purchasedArea)}<button type="button" style={{...styles.button,marginTop:12}} onClick={()=>exportMosquePdf({kind:"irregular",rows:result.rows.map(r=>({length:r.length,width:r.width})),purchaseArea:result.purchasedArea,coveredArea:result.coveredArea,roomDetails:"Salle irrégulière — Surface géométrique : "+fmt(irregularSolved.area)+" m² — Côtés: "+irregularLengths.map((v,i)=>(i+1)+": "+fmt(v)+" m").join(", ")})}>Exporter PDF A4</button></>;})()}</div>}
    </section>;
  }

  return (
    <section className="ls-panel">
      <h2 style={{marginTop:0}}>Simulation mosquée</h2>
      <p className="ls-muted">Choisissez la forme de la salle.</p>
      {roomMode===null?<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12}}>
        <button type="button" onClick={()=>setRoomMode('regular')} style={{...styles.secondary,padding:16,textAlign:'left',minHeight:96}}><strong style={{display:'block',fontSize:16,marginBottom:6}}>Salle régulière</strong><span className="ls-muted">Rectangle ou carré — longueur et largeur uniquement.</span></button>
        <button type="button" onClick={()=>{setRoomMode('irregular');setIrregularStage('draw');}} style={{...styles.secondary,padding:16,textAlign:'left',minHeight:96}}><strong style={{display:'block',fontSize:16,marginBottom:6}}>Salle irrégulière</strong><span className="ls-muted">Dessinez le contour et saisissez la longueur de chaque côté.</span></button>
      </div>:<><button type="button" style={{...styles.secondary,marginBottom:12}} onClick={()=>setRoomMode(null)}>Retour au choix du type de salle</button><p className="ls-muted">Salle régulière — saisissez la longueur et la largeur.</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
        <label style={{display:'grid',gap:6,fontWeight:700}}>Longueur de la salle (m)
          <input type="number" min="0.1" step="0.01" style={styles.field} value={roomLength} onChange={e=>{setRoomLength(e.target.value);setConfirmed(false);setRowChoice(null);}}/>
        </label>
        <label style={{display:'grid',gap:6,fontWeight:700}}>Largeur de la salle (m)
          <input type="number" min="0.1" step="0.01" style={styles.field} value={roomWidth} onChange={e=>{setRoomWidth(e.target.value);setConfirmed(false);setRowChoice(null);}}/>
        </label>
      </div>
      <div style={{marginTop:18}}>
        <strong>Choisir la direction de la Qibla</strong>
        <p className="ls-muted" style={{margin:'5px 0 10px'}}>Faites glisser la flèche pour définir la direction de la Qibla. La salle reste fixe ; les rangées de moquette sont perpendiculaires à la flèche et commencent depuis le mur côté Qibla.</p>
        <div ref={planRef} onPointerDown={e=>{setDragging(true);e.currentTarget.setPointerCapture?.(e.pointerId);setAngleFromPointer(e);}} onPointerMove={e=>{if(dragging)setAngleFromPointer(e);}} onPointerUp={()=>{setDragging(false);lastSnapRef.current=null;}} onPointerCancel={()=>{setDragging(false);lastSnapRef.current=null;}} style={{width:'100%',maxWidth:520,touchAction:'none',border:'1px solid var(--ls-border,#cbd5e1)',borderRadius:12,overflow:'hidden',background:'var(--ls-card,#fff)',cursor:'crosshair'}}>
          <svg className="mosque-final-plan-regular" viewBox="0 0 320 190" width="100%" role="img" aria-label="Plan fixe, rangées perpendiculaires à la Qibla avec longueur de chaque rangée">
            <polygon points={roomScreenPoints.map(p=>p.join(',')).join(' ')} fill="#94a3b8" fillOpacity=".08" stroke="currentColor" strokeWidth="1.5"/>
            {confirmed&&displayStrips.map((strip,i)=>strip.points.length>=3&&(
              <g key={i}>
                <polygon points={strip.points.map(p=>screenPoint(p).join(',')).join(' ')} fill="var(--ls-accent, #607A9B)" fillOpacity=".25" stroke="var(--ls-accent, #607A9B)" strokeWidth="1.5" strokeDasharray={strip.partial&&!selected?"5 4":undefined}/>
                <text x={screenPoint(strip.labelPoint)[0]} y={screenPoint(strip.labelPoint)[1]} transform={"rotate("+labelRotation+" "+screenPoint(strip.labelPoint)[0]+" "+screenPoint(strip.labelPoint)[1]+")"} textAnchor="middle" dominantBaseline="middle" fontSize="8" fontWeight="700" fill="#1e293b" stroke="#fff" strokeWidth="2.5" paintOrder="stroke">{fmt(strip.length)}</text>
              </g>
            ))}
            <path d={`M160 95 L${160+Math.cos(rad)*arrowLength} ${95-Math.sin(rad)*arrowLength}`} stroke="#D69E36" strokeWidth="4" strokeLinecap="round"/>
            <path d={`M${160+Math.cos(rad)*arrowLength} ${95-Math.sin(rad)*arrowLength} l-13 -3 l5 12`} fill="none" stroke="#D69E36" strokeWidth="3" strokeLinecap="round"/>
            <circle cx="160" cy="95" r="5" fill="#D69E36"/>
            <text x="160" y="12" textAnchor="middle" fontSize="10" fill="currentColor">Salle de prière</text>
            <text x="244" y="30" fontSize="10" fill="#D69E36">Qibla</text>
          </svg>
        </div>
        <div style={{display:'flex',justifyContent:'space-between',gap:10,alignItems:'center',marginTop:8,flexWrap:'wrap'}}>
          <span className="ls-muted">Angle sélectionné : <strong>{fmt(angle===360?0:angle)}°</strong></span>
          <button type="button" style={styles.secondary} onClick={()=>{setAngle(0);setConfirmed(false);setRowChoice(null);}}>Réinitialiser l’angle</button>
        </div>
      </div>
      <button type="button" style={{...styles.button,marginTop:16}} disabled={!valid} onClick={onConfirm}>Valider — calculer les quantités</button>
      {!valid&&<p className="ls-message">Saisissez une longueur et une largeur supérieures à zéro.</p>}
      {confirmed&&valid&&(
        <div style={{marginTop:20,borderTop:'1px solid var(--ls-border,#e2e8f0)',paddingTop:16}}>
          <h3 style={{marginTop:0}}>Résultat du calcul</h3>
          <p className="ls-muted">Distance perpendiculaire à la Qibla dans la salle : <strong>{fmt(across)} m</strong>. Nombre théorique de rangées: <strong>{fmt(across/rollWidth)}</strong>.</p>
          {remainder<0.01?(
            <div style={{padding:14,border:'1px solid #16a34a',borderRadius:10}}>
              <strong>{fullRows} rangées complètes</strong>
              <p style={{margin:'6px 0 0'}}>Longueur totale : {fmt(lower.total)} m — Surface des rouleaux achetés: {fmt(lower.purchasedArea)} m² — Surface couverte : {fmt(lower.coveredArea)} m².</p>
            </div>
          ):(
            <>
              <p>Il reste une largeur de <strong>{fmt(remainder)} m</strong>. Choisissez la méthode de couverture :</p>
              <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12}}>
                <button type="button" onClick={()=>setRowChoice('lower')} style={{...styles.secondary,textAlign:'left',padding:14,border:rowChoice==='lower'?'2px solid var(--ls-accent, #607A9B)':undefined}}>
                  <strong>{fullRows} rangées complètes</strong><br/>
                  <span>Il reste un espace de {fmt(remainder)} m</span>
                </button>
                <button type="button" onClick={()=>setRowChoice('upper')} style={{...styles.secondary,textAlign:'left',padding:14,border:rowChoice==='upper'?'2px solid var(--ls-accent, #607A9B)':undefined}}>
                  <strong>{ceilRows} rangées avec découpe de la dernière rangée</strong><br/>
                  <span>Largeur de la dernière rangée {fmt(remainder)} m après découpe</span>
                </button>
              </div>
            </>
          )}
          {selected&&(
            <div style={{marginTop:14,padding:14,border:'1px solid var(--ls-border,#cbd5e1)',borderRadius:12}}>
              <strong>Résultat selon votre choix : {selectedRows} rangées</strong>
              <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:10,marginTop:12}}>
                <div><div className="ls-muted">Longueur totale à acheter</div><strong style={{fontSize:22}}>{fmt(selected.total)} m</strong></div>
                <div><div className="ls-muted">Surface achetée (rouleau entier)</div><strong style={{fontSize:22}}>{fmt(selected.purchasedArea)} m²</strong></div>
                <div><div className="ls-muted">Surface couverte estimée</div><strong style={{fontSize:22}}>{fmt(selected.coveredArea)} m²</strong></div>
                <div><div className="ls-muted">Largeur de la dernière bande</div><strong style={{fontSize:22}}>{fmt(finalStripWidth)} m</strong></div>
              </div>
              <p className="ls-muted" style={{marginBottom:0}}>Longueurs estimées des bandes : {selected.lengths.map(fmt).join(' + ')} m.</p>{renderCostSection(selected.purchasedArea)}<button type="button" style={{...styles.button,marginTop:12}} onClick={()=>exportMosquePdf({kind:"regular",rows:selected.lengths.map((length,i)=>({length,width:selected.widths[i]})),purchaseArea:selected.purchasedArea,coveredArea:selected.coveredArea,roomDetails:"Salle régulière — Longueur: "+fmt(L)+" m — Largeur: "+fmt(W)+" m"})}>Exporter PDF A4</button>
            </div>
          )}
          {remainder<0.01&&<>{renderCostSection(lower.purchasedArea)}<button type="button" style={{...styles.button,marginTop:12}} onClick={()=>exportMosquePdf({kind:"regular",rows:lower.lengths.map((length,i)=>({length,width:lower.widths[i]})),purchaseArea:lower.purchasedArea,coveredArea:lower.coveredArea,roomDetails:"Salle régulière — Longueur: "+fmt(L)+" m — Largeur: "+fmt(W)+" m"})}>Exporter PDF A4</button></>}
        </div>
      )}
      <p className="ls-muted" style={{marginTop:18,fontSize:12}}>Remarque : cette simulation est indicative. Le calcul repose sur des rangées de 1,33 m intersectant le contour de la salle ; vérifiez les découpes sur place avant achat, notamment dans les angles.</p>
      </>}
    </section>
  );
}


function FloatingToast({ toast, onDismiss }) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const pointerStart = useRef(null);
  if (!toast) return null;

  const palettes = {
    success: { icon: '✓', background: '#F0FDF4', border: '#BBF7D0', color: '#166534', iconBackground: '#DCFCE7' },
    error: { icon: '!', background: '#FEF2F2', border: '#FECACA', color: '#991B1B', iconBackground: '#FEE2E2' },
    warning: { icon: '!', background: '#FFFBEB', border: '#FDE68A', color: '#92400E', iconBackground: '#FEF3C7' },
    info: { icon: 'i', background: '#EFF6FF', border: '#BFDBFE', color: '#1E40AF', iconBackground: '#DBEAFE' },
  };
  const palette = palettes[toast.type] || palettes.info;
  const opacity = Math.max(0.35, 1 - Math.max(Math.abs(offset.x) / 220, Math.abs(offset.y) / 150) * 0.65);

  const handlePointerDown = (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    pointerStart.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
  };
  const handlePointerMove = (event) => {
    if (!pointerStart.current || pointerStart.current.pointerId !== event.pointerId) return;
    setOffset({ x: event.clientX - pointerStart.current.x, y: event.clientY - pointerStart.current.y });
  };
  const handlePointerEnd = (event) => {
    if (!pointerStart.current || pointerStart.current.pointerId !== event.pointerId) return;
    const dx = event.clientX - pointerStart.current.x;
    const dy = event.clientY - pointerStart.current.y;
    pointerStart.current = null;
    if (dy < -48 || dx > 58 || dx < -58) {
      onDismiss();
      return;
    }
    setOffset({ x: 0, y: 0 });
  };

  return (
    <div className="ah-toast-positioner" aria-live={toast.type === 'error' ? 'assertive' : 'polite'}>
      <div
        className="ah-floating-toast"
        role={toast.type === 'error' ? 'alert' : 'status'}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        style={{
          background: palette.background,
          borderColor: palette.border,
          color: palette.color,
          opacity,
          transform: `translate3d(${offset.x}px, ${offset.y}px, 0)`,
          transition: pointerStart.current ? 'none' : 'transform .2s ease, opacity .2s ease',
        }}
      >
        <span className="ah-toast-icon" style={{ background: palette.iconBackground, color: palette.color }}>{palette.icon}</span>
        <span className="ah-toast-text">{toast.text}</span>
        <button type="button" className="ah-toast-close" aria-label="إغلاق الإشعار" onClick={onDismiss}>×</button>
      </div>
    </div>
  );
}

function classifyToastMessage(message) {
  const value = String(message || '');
  if (/(erreur|error|échec|echec|تعذر|فشل|خطأ|لم نحفظ|لم يتم|introuvable|failed)/i.test(value)) return 'error';
  if (/(تنبيه|attention|warning|مختلف|غير متطابق|لم نحذف|بقي السجل|أكبر من)/i.test(value)) return 'warning';
  if (/(succès|success|mise à jour csv effectuée|تم حفظ|تمت|تم .*بنجاح|enregistré|enregistrée|prêt au|جاهز)/i.test(value)) return 'success';
  return 'info';
}

export default function App() {
  // Keep browser-saved passwords, addresses and form values from appearing
  // as Autofill suggestions over the on-screen keyboard. Leave spellcheck and
  // normal keyboard word suggestions untouched.
  useEffect(() => {
    const disableFormAutofill = (root = document) => {
      root.querySelectorAll?.('form').forEach((form) => {
        form.setAttribute('autocomplete', 'off');
      });
      root.querySelectorAll?.('input, textarea').forEach((field) => {
        field.setAttribute('autocomplete', 'off');
        field.setAttribute('data-1p-ignore', 'true');
        field.setAttribute('data-lpignore', 'true');
        field.setAttribute('data-bwignore', 'true');
      });
    };

    disableFormAutofill();
    const observer = new MutationObserver((records) => {
      records.forEach((record) => {
        record.addedNodes.forEach((node) => {
          if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.matches?.('form, input, textarea')) {
              if (node.matches('form')) node.setAttribute('autocomplete', 'off');
              else {
                node.setAttribute('autocomplete', 'off');
                node.setAttribute('data-1p-ignore', 'true');
                node.setAttribute('data-lpignore', 'true');
                node.setAttribute('data-bwignore', 'true');
              }
            }
            disableFormAutofill(node);
          }
        });
      });
    });

    observer.observe(document.documentElement, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [products, setProducts] = useState([]);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const [hiddenProducts, setHiddenProducts] = useState([]);
  const [deletedProductPhotos, setDeletedProductPhotos] = useState([]);
  const [suggestedProducts, setSuggestedProducts] = useState([]);
  const [stockDecreaseProducts, setStockDecreaseProducts] = useState([]);
  const [stockDecreaseLoading, setStockDecreaseLoading] = useState(false);
  const [decreaseSearch, setDecreaseSearch] = useState('');
  const [decreasePage, setDecreasePage] = useState(1);
  const [decreasePageSize, setDecreasePageSize] = useState(20);
  const [decreaseDays, setDecreaseDays] = useState(1);
  const [decreaseSortKey, setDecreaseSortKey] = useState('quantity_decreased');
  const [decreaseSortDirection, setDecreaseSortDirection] = useState('desc');
  const [selectedSuggestions, setSelectedSuggestions] = useState([]);
  const [selectedStockDecrease, setSelectedStockDecrease] = useState([]);
  const [stockHistory, setStockHistory] = useState([]);
  const [replenishmentRequests, setReplenishmentRequests] = useState([]);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [csvPreview, setCsvPreview] = useState([]);
  const [csvFileName, setCsvFileName] = useState('');
  const [csvFileHash, setCsvFileHash] = useState('');
  const [tapisCsvPreview, setTapisCsvPreview] = useState([]);
  const [tapisCsvFileName, setTapisCsvFileName] = useState('');
  const [tapisCsvFileHash, setTapisCsvFileHash] = useState('');
  const [pdfPreview, setPdfPreview] = useState([]);
  const [pdfSearch, setPdfSearch] = useState('');
  const [pdfFileName, setPdfFileName] = useState('');
  const [pdfFileHash, setPdfFileHash] = useState('');
  const [tapisPdfPreview, setTapisPdfPreview] = useState([]);
  const [tapisPdfSearch, setTapisPdfSearch] = useState('');
  const [tapisPdfFileName, setTapisPdfFileName] = useState('');
  const [tapisPdfFileHash, setTapisPdfFileHash] = useState('');
  const [, setMessageState] = useState('');
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const showToast = (value) => {
    const text = String(value || '').trim();
    if (!text) return;
    const type = classifyToastMessage(text);
    const duration = /Mise à jour CSV/.test(text) ? 12000 : type === 'success' ? 4500 : type === 'error' ? 6500 : type === 'warning' ? 5000 : 4000;
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ text, type });
    toastTimerRef.current = setTimeout(() => setToast(null), duration);
  };
  const setMessage = (value) => {
    setMessageState(value);
    if (typeof value === 'string' && value.trim()) showToast(value);
  };
  useEffect(() => () => { if (toastTimerRef.current) clearTimeout(toastTimerRef.current); }, []);
  const [loading, setLoading] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [showProductReference, setShowProductReference] = useState(false);
  const [sortKey, setSortKey] = useState('product_ref');
  const [sortDirection, setSortDirection] = useState('asc');
  const [pageOrder, setPageOrder] = useState([]);
  const [hiddenPages, setHiddenPages] = useState([]);
  const [accentColor, setAccentColor] = useState('#607A9B');
  const [dashboardPages, setDashboardPages] = useState([]);
  const defaultDashboardLayout = { cards: [{id:'products',visible:true,size:'medium'},{id:'negative',visible:true,size:'medium'},{id:'requests',visible:true,size:'medium'},{id:'photos',visible:true,size:'medium'},{id:'linge-products',visible:false,size:'medium'},{id:'tapis-products',visible:false,size:'medium'},{id:'linge-negative',visible:false,size:'medium'},{id:'tapis-negative',visible:false,size:'medium'}], order:['products','negative','requests','photos','linge-products','tapis-products','linge-negative','tapis-negative'] };
  const [dashboardLayout, setDashboardLayout] = useState(defaultDashboardLayout);
  const [dashboardNewCard, setDashboardNewCard] = useState('linge-products');
  const [dashboardDragId, setDashboardDragId] = useState(null);
  const [dashboardEditMode, setDashboardEditMode] = useState(false);
  const [pageDragId, setPageDragId] = useState(null);
  const [pageDragOrder, setPageDragOrder] = useState([]);
  const pageDragTimer = useRef(null);
  const pageDragMoved = useRef(false);
  const [pagePermissions, setPagePermissions] = useState({});
  const [photoPreview, setPhotoPreview] = useState(null);
  const [tableSearch, setTableSearch] = useState('');
  const [hiddenSearch, setHiddenSearch] = useState('');
  const [hiddenPage, setHiddenPage] = useState(1);
  const [hiddenPageSize, setHiddenPageSize] = useState(20);
  const [hiddenSortKey, setHiddenSortKey] = useState('name');
  const [hiddenSortDirection, setHiddenSortDirection] = useState('asc');
  const [analysisTab, setAnalysisTab] = useState('linge');
  const [analysisSearch, setAnalysisSearch] = useState('');
  const [analysisPage, setAnalysisPage] = useState(1);
  const [analysisPageSize, setAnalysisPageSize] = useState(20);
  const [analysisSortKey, setAnalysisSortKey] = useState('days_remaining');
  const [analysisSortDirection, setAnalysisSortDirection] = useState('asc');
  const [activePage, setActivePage] = useState('dashboard');
  const [rfidDemoOrders, setRfidDemoOrders] = useState([]);
  const [rfidAdminTab, setRfidAdminTab] = useState('legacy');
  const [shopOrders, setShopOrders] = useState([]);
  const [shopTagReservations, setShopTagReservations] = useState([]);
  const [shopOrdersSearch, setShopOrdersSearch] = useState('');
  const [shopOrdersStatusFilter, setShopOrdersStatusFilter] = useState('all');
  const [shopOrdersMessage, setShopOrdersMessage] = useState('');
  const [rfidDemoStage, setRfidDemoStage] = useState(1);
  const [rfidDemoDraft, setRfidDemoDraft] = useState({client:'',phone:'',phone2:'',rug:'',notes:''});
  const [rfidDemoDraftTags, setRfidDemoDraftTags] = useState([]);
  const [rfidTagRegistry, setRfidTagRegistry] = useState([]);
  const [rfidTagManagementSearch, setRfidTagManagementSearch] = useState('');
  const [rfidTagManagementFilter, setRfidTagManagementFilter] = useState('all');
  const [rfidShowTagUid, setRfidShowTagUid] = useState(false);
  const [rfidDraftTagNumber, setRfidDraftTagNumber] = useState('');
  const [rfidRegistryTagNumber, setRfidRegistryTagNumber] = useState('');
  const [rfidDraftModel, setRfidDraftModel] = useState('');
  const [rfidStageChoice, setRfidStageChoice] = useState('');
  const [rfidDemoUid, setRfidDemoUid] = useState('');
  const [rfidDemoBatch, setRfidDemoBatch] = useState([]);
  const [rfidDemoMessage, setRfidDemoMessage] = useState('');
  const [rfidDemoLoading, setRfidDemoLoading] = useState(false);
  const [rfidNfcScanning, setRfidNfcScanning] = useState(false);
  const rfidNfcAbortRef = useRef(null);
  const [rfidDemoHistory, setRfidDemoHistory] = useState([]);
  const [rfidStatsOpen, setRfidStatsOpen] = useState(true);
  const [rfidTagStatsOpen, setRfidTagStatsOpen] = useState(true);
  const [rfidOrderStatsDetail, setRfidOrderStatsDetail] = useState('');
  const [rfidTagStatsDetail, setRfidTagStatsDetail] = useState('');
  const [rfidEditingOrder, setRfidEditingOrder] = useState(null);
  const [rfidCustomerTrackingLink, setRfidCustomerTrackingLink] = useState('');
  const [rfidCustomerTrackingOrderId, setRfidCustomerTrackingOrderId] = useState('');
  const [rfidOrdersSearch, setRfidOrdersSearch] = useState('');
  const [rfidSelectedOrderId, setRfidSelectedOrderId] = useState('');
  const [rfidQrOrderLabel, setRfidQrOrderLabel] = useState('');


  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [alertScope, setAlertScope] = useState('linge');
  const [statsScope, setStatsScope] = useState('all');
  const [alertTablePages, setAlertTablePages] = useState({});
  const [alertTablePageSizes, setAlertTablePageSizes] = useState({});
  const [alertTableSelections, setAlertTableSelections] = useState({});
  const [statsPage, setStatsPage] = useState(1);
  const [statsMetric, setStatsMetric] = useState('decreases');
  const [statsPageSize, setStatsPageSize] = useState(10);
  const [statsSelection, setStatsSelection] = useState([]);

  const [searchTerm, setSearchTerm] = useState('');
  const [productPhotos, setProductPhotos] = useState([]);
  const [photoProductId, setPhotoProductId] = useState('');
  const [photoSearch, setPhotoSearch] = useState('');
  const [photoProductSearch, setPhotoProductSearch] = useState('');
  const [photoFile, setPhotoFile] = useState(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [salesAddQuantities, setSalesAddQuantities] = useState({});
  const [labelAddQuantities, setLabelAddQuantities] = useState({});
  const [showTraderQuantities, setShowTraderQuantities] = useState(true);
  const [showArinaZeroStock, setShowArinaZeroStock] = useState(true);
  const [lastImportBatch, setLastImportBatch] = useState(null);
  const [lastLingePdfImport, setLastLingePdfImport] = useState(null);
  const [lastTapisImportBatch, setLastTapisImportBatch] = useState(null);
  const [lastTapisPdfImport, setLastTapisPdfImport] = useState(null);
  const [productNotes, setProductNotes] = useState([]);
  const [noteProductId, setNoteProductId] = useState('');
  const [noteText, setNoteText] = useState('');
  const [notesLoading, setNotesLoading] = useState(false);
  const [language, setLanguage] = useState('fr');
  const [arinaQuantities, setArinaQuantities] = useState({});
  const [theme, setTheme] = useState('light');
  const [suggestions, setSuggestions] = useState([]);
  const [tapisSuggestedProducts, setTapisSuggestedProducts] = useState([]);
  const [tapisSuggestionsLoading, setTapisSuggestionsLoading] = useState(false);
  const [tapisAnalysisSearch, setTapisAnalysisSearch] = useState('');
  const [tapisAnalysisPage, setTapisAnalysisPage] = useState(1);
  const [tapisAnalysisPageSize, setTapisAnalysisPageSize] = useState(20);
  const [tapisAnalysisSortKey, setTapisAnalysisSortKey] = useState('days_remaining');
  const [tapisAnalysisSortDirection, setTapisAnalysisSortDirection] = useState('asc');
  const [selectedTapisSuggestions, setSelectedTapisSuggestions] = useState([]);
  const [tapisStockDecreaseProducts, setTapisStockDecreaseProducts] = useState([]);
  const [tapisStockDecreaseLoading, setTapisStockDecreaseLoading] = useState(false);
  const [tapisDecreaseSearch, setTapisDecreaseSearch] = useState('');
  const [tapisDecreasePage, setTapisDecreasePage] = useState(1);
  const [tapisDecreasePageSize, setTapisDecreasePageSize] = useState(20);
  const [tapisDecreaseDays, setTapisDecreaseDays] = useState(1);
  const [tapisDecreaseSortKey, setTapisDecreaseSortKey] = useState('quantity_decreased');
  const [tapisDecreaseSortDirection, setTapisDecreaseSortDirection] = useState('desc');
  const [selectedTapisStockDecrease, setSelectedTapisStockDecrease] = useState([]);
  const [suggestionTitle, setSuggestionTitle] = useState('');
  const [suggestionBody, setSuggestionBody] = useState('');
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [accountPermissions, setAccountPermissions] = useState([]);
  const [permissionsLoading, setPermissionsLoading] = useState(false);
  const [, setPermissionsMessageState] = useState('');
  const setPermissionsMessage = (value) => { setPermissionsMessageState(value); if (typeof value === 'string' && value.trim()) showToast(value); };
  const [permissionSavingId, setPermissionSavingId] = useState('');
  const [salesCustomer, setSalesCustomer] = useState('');
  const [salesProductId, setSalesProductId] = useState('');
  const [salesSearch, setSalesSearch] = useState('');
  const [salesLines, setSalesLines] = useState([]);
  const [labelTab, setLabelTab] = useState('etiquette');
  const [labelSearch, setLabelSearch] = useState('');
  const [labelLines, setLabelLines] = useState([]);
  const [couloirSearch, setCouloirSearch] = useState('');
  const [couloirLines, setCouloirLines] = useState([]);
  const [couloirAddQuantities, setCouloirAddQuantities] = useState({});
  const [couloirPaperWidth, setCouloirPaperWidth] = useState('100');
  const [couloirPaperHeight, setCouloirPaperHeight] = useState('60');
  const [couloirPrinterConnected, setCouloirPrinterConnected] = useState(false);
  const [couloirPrinterBusy, setCouloirPrinterBusy] = useState(false);
  const [couloirPrintBusyKey, setCouloirPrintBusyKey] = useState('');
  const couloirPrinterDeviceRef = useRef(null);
  const couloirPrinterCharacteristicRef = useRef(null);
  // Serialize every BLE print job: the printer accepts only one GATT operation at a time.
  const couloirPrintQueueRef = useRef(Promise.resolve());

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('africha_couloir_printer_settings') || '{}');
      if (saved.width != null) setCouloirPaperWidth(String(saved.width));
      if (saved.height != null) setCouloirPaperHeight(String(saved.height));
    } catch {}
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('africha_couloir_printer_settings', JSON.stringify({
        width: couloirPaperWidth,
        height: couloirPaperHeight,
      }));
    } catch {}
  }, [couloirPaperWidth, couloirPaperHeight]);

  useEffect(() => () => {
    try {
      if (couloirPrinterDeviceRef.current?.gatt?.connected) couloirPrinterDeviceRef.current.gatt.disconnect();
    } catch {}
  }, []);

  const [moquetteSearch, setMoquetteSearch] = useState('');
  const [moquetteLines, setMoquetteLines] = useState([]);
  const [moquetteAddQuantities, setMoquetteAddQuantities] = useState({});
  const [soldeSearch, setSoldeSearch] = useState('');
  const [soldeLines, setSoldeLines] = useState([]);
  const [soldeWidth, setSoldeWidth] = useState('100');
  const [soldeHeight, setSoldeHeight] = useState('100');
  const [soldeTapisSearch, setSoldeTapisSearch] = useState('');
  const [soldeTapisLines, setSoldeTapisLines] = useState([]);
  const [soldeTapisWidth, setSoldeTapisWidth] = useState('100');
  const [soldeTapisHeight, setSoldeTapisHeight] = useState('100');
  const [hideLabelPrice, setHideLabelPrice] = useState(false);
  const [barcodeSearch, setBarcodeSearch] = useState('');
  const [barcodeLines, setBarcodeLines] = useState([]);
  const [barcodeAddQuantities, setBarcodeAddQuantities] = useState({});
  const [scannerTarget, setScannerTarget] = useState(null);
  const [scannerStatus, setScannerStatus] = useState('');
  const scannerVideoRef = useRef(null);
  const [mosqueTapisProducts, setMosqueTapisProducts] = useState([]);
  const [tapisTickets, setTapisTickets] = useState([]);
  const [ticketModel, setTicketModel] = useState('');
  const [ticketDraft, setTicketDraft] = useState({type:'',denomination:'',dimension:'',dessin:'',couleur:'',reference:'',code_barres:''});
  const [ticketPhoto, setTicketPhoto] = useState('');
  const [, setTicketMessageState] = useState('');
  const setTicketMessage = (value) => { setTicketMessageState(value); if (typeof value === 'string' && value.trim()) showToast(value); };
  const [ticketBusy, setTicketBusy] = useState(false);
  const [ticketQueue, setTicketQueue] = useState([]);
  const [ticketQueueBusy, setTicketQueueBusy] = useState(false);
  const [ticketQueueUploading, setTicketQueueUploading] = useState(false);
  const [ticketQueueDrafts, setTicketQueueDrafts] = useState({});
  const [ticketQueueDeleting, setTicketQueueDeleting] = useState({});
  const ticketBatchRef = useRef(null);
  const ticketFileRef = useRef(null);
  const ticketCameraFileRef = useRef(null);
  const [printSettings, setPrintSettings] = useState({ invoice_width_cm: 10, invoice_height_cm: 15, label_width_cm: 5, label_height_cm: 3 });
  const [, setPrintSettingsMessageState] = useState('');
  const setPrintSettingsMessage = (value) => { setPrintSettingsMessageState(value); if (typeof value === 'string' && value.trim()) showToast(value); };
  const [pdfBusy, setPdfBusy] = useState(false);
  const [savedPdfDocuments, setSavedPdfDocuments] = useState([]);
  const [selectedInvoiceDocuments, setSelectedInvoiceDocuments] = useState([]);
  const [selectedLabelDocuments, setSelectedLabelDocuments] = useState([]);
  const [documentsLoading, setDocumentsLoading] = useState(false);
  const [labelDocumentTitle, setLabelDocumentTitle] = useState('');

  async function checkAppRateLimit(action, limit, windowSeconds) {
    const { data, error } = await supabase.rpc('check_app_rate_limit', {
      p_action: action,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    });
    if (error) {
      console.error('Rate limit check failed:', error);
      setMessage('تعذر التحقق من حماية الطلبات. أعد المحاولة بعد لحظات.');
      return false;
    }
    if (data !== true) {
      setMessage('تم تجاوز عدد الطلبات المسموح به مؤقتاً. انتظر قليلاً ثم أعد المحاولة.');
      return false;
    }
    return true;
  }

  async function loadProducts({ force = false } = {}) {
    if (
      !force &&
      productCatalogCache &&
      productCatalogCache.userId === user?.id &&
      Date.now() - productCatalogCache.timestamp < PRODUCT_CATALOG_CACHE_TTL_MS
    ) {
      setProducts(productCatalogCache.products);
      setCatalogProducts(productCatalogCache.catalogProducts);
      setMosqueTapisProducts(productCatalogCache.mosqueTapisProducts);
      setCurrentPage(1);
      setMessage('');
      return;
    }

    if (!(await checkAppRateLimit('catalogue_read', 90, 60))) return;
    const { data: personalHiddenRows, error: personalHiddenError } = await supabase.from('user_hidden_products').select('product_id, catalog_source');
    if (personalHiddenError) { setMessage('Erreur produits masqués personnels : ' + personalHiddenError.message); return; }
    const personalHiddenKeys = new Set((personalHiddenRows || []).map(row => `${row.catalog_source}:${row.product_id}`));

    let allProducts = [];
    const pageSize = 500;
    let start = 0;

    while (true) {
      const { data, error } = await supabase
        .from('products')
        .select(
          'id, product_ref, reference_1, name, current_quantity, wholesale_price, retail_price, min_stock_level, is_hidden, is_active, is_in_latest_pdf'
        )
        .eq('is_active', true)
        .order('name')
        .range(start, start + pageSize - 1);

      if (error) {
        setMessage('Erreur produits : ' + error.message);
        return;
      }

      allProducts = allProducts.concat(data || []);

      if (!data || data.length < pageSize) {
        break;
      }

      start += pageSize;
    }

    // Include inactive Europ Arina items with zero stock so the dedicated
    // Arina toggle can show them without activating them across the app.
    const { data: inactiveArinaProducts, error: inactiveArinaError } = await supabase
      .from('products')
      .select(
        'id, product_ref, reference_1, name, current_quantity, wholesale_price, retail_price, min_stock_level, is_hidden, is_active, is_in_latest_pdf'
      )
      .eq('is_active', false)
      .eq('current_quantity', 0)
      .ilike('name', '%EUROP%ARINA%');

    if (inactiveArinaError) {
      setMessage('Erreur produits Europ Arina : ' + inactiveArinaError.message);
      return;
    }

    const existingIds = new Set(allProducts.map((product) => product.id));
    allProducts = allProducts.concat(
      (inactiveArinaProducts || []).filter((product) => !existingIds.has(product.id))
    );

    // Charger le catalogue Tapis séparément, sans mélanger ses opérations avec Linge.
    let tapisProducts = [];
    let tapisStart = 0;
    while (true) {
      const { data: tapisPage, error: tapisError } = await supabase
        .from('tapis_products')
        .select('id, product_ref, reference_1, name, current_quantity, wholesale_price, retail_price, min_stock_level, is_hidden, is_active, is_in_latest_pdf')
        .eq('is_active', true)
        .order('name')
        .range(tapisStart, tapisStart + pageSize - 1);
      if (tapisError) {
        setMessage('Erreur produits Tapis : ' + tapisError.message + '. Vérifiez la migration des droits de lecture Tapis.');
        return;
      }
      tapisProducts = tapisProducts.concat(tapisPage || []);
      if (!tapisPage || tapisPage.length < pageSize) break;
      tapisStart += pageSize;
    }

    // Modèles de moquette de mosquée : recherche dans le catalogue général products.
    // On conserve les champs/prix/stock de la ligne générale, sans copier ni déplacer de données.
    const normalizeMosqueName = (value) => String(value || '').toUpperCase();
    const mosqueMap = new Map();
    let mosqueStart = 0;
    while (true) {
      const { data: mosquePage, error: mosqueError } = await supabase
        .from('products')
        .select('id, product_ref, reference_1, name, current_quantity, wholesale_price, retail_price, min_stock_level, is_hidden, is_active, is_in_latest_pdf')
        .or('name.ilike.%MOSQ%,product_ref.ilike.%MOSQ%,reference_1.ilike.%MOSQ%')
        .order('name')
        .range(mosqueStart, mosqueStart + pageSize - 1);
      if (mosqueError) {
        console.warn('Chargement des modèles MOSQUE depuis products indisponible :', mosqueError.message);
        break;
      }
      for (const product of mosquePage || []) {
        if (!personalHiddenKeys.has(`products:${product.id}`) && [product.name, product.product_ref, product.reference_1].some(value => normalizeMosqueName(value).includes('MOSQ'))) {
          mosqueMap.set(String(product.id), { ...product, catalog_source: 'products' });
        }
      }
      if (!mosquePage || mosquePage.length < pageSize) break;
      mosqueStart += pageSize;
    }
    setMosqueTapisProducts(Array.from(mosqueMap.values()).sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), 'fr')
    ));
    // Sécurité temporaire : ne pas remplacer une quantité correcte par 0
    // tant que la détection des références présentes dans le PDF n'est pas fiabilisée.
    // La quantité enregistrée en base reste affichée sans modification.

    allProducts = allProducts.filter(product => !personalHiddenKeys.has(`products:${product.id}`));
    tapisProducts = tapisProducts.filter(product => !personalHiddenKeys.has(`tapis_products:${product.id}`));
    const mappedProducts = allProducts.map((product) => ({ ...product, catalog_source: 'products' }));
    const mappedCatalogProducts = [
      ...mappedProducts,
      ...tapisProducts.map((product) => ({ ...product, catalog_source: 'tapis_products' })),
    ];
    const mappedMosqueTapisProducts = Array.from(mosqueMap.values()).sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), 'fr')
    );

    productCatalogCache = {
      userId: user?.id || null,
      timestamp: Date.now(),
      products: mappedProducts,
      catalogProducts: mappedCatalogProducts,
      mosqueTapisProducts: mappedMosqueTapisProducts,
    };
    setProducts(mappedProducts);
    setCatalogProducts(mappedCatalogProducts);
    setMosqueTapisProducts(mappedMosqueTapisProducts);
    setCurrentPage(1);
    setMessage('');
  }
  async function hideProduct(product) {
    if (!user?.id || !product?.id) return;
    if (!window.confirm(`Masquer "${product.name}" uniquement dans votre compte ?`)) return;
    const catalogSource = product.catalog_source === 'tapis_products' ? 'tapis_products' : 'products';
    const { error } = await supabase.from('user_hidden_products').upsert({ user_id: user.id, product_id: product.id, catalog_source: catalogSource }, { onConflict: 'user_id,catalog_source,product_id' });
    if (error) { window.alert('Erreur : ' + error.message); return; }
    setProducts(current => current.filter(item => !(String(item.id) === String(product.id) && item.catalog_source === catalogSource)));
    setCatalogProducts(current => current.filter(item => !(String(item.id) === String(product.id) && item.catalog_source === catalogSource)));
    productCatalogCache = null;
    await loadHiddenProducts();
    setMessage('Produit masqué uniquement pour votre compte.');
  }


  async function hideCatalogItems(items, onDone) {
    const normalized = (items || []).map(item => ({ ...item, id: item.id || item.product_id, catalog_source: item.catalog_source === 'tapis_products' ? 'tapis_products' : 'products' })).filter(item => item.id);
    if (!normalized.length || !user?.id) { window.alert('Sélectionnez au moins un produit.'); return; }
    if (!window.confirm(`Masquer les ${normalized.length} produit(s) uniquement dans votre compte ?`)) return;
    const rows = normalized.map(item => ({ user_id: user.id, product_id: item.id, catalog_source: item.catalog_source }));
    const { error } = await supabase.from('user_hidden_products').upsert(rows, { onConflict: 'user_id,catalog_source,product_id' });
    if (error) { window.alert('Erreur : ' + error.message); return; }
    const keys = new Set(normalized.map(item => `${item.catalog_source}:${item.id}`));
    setProducts(current => current.filter(item => !keys.has(`products:${item.id}`)));
    setCatalogProducts(current => current.filter(item => !keys.has(`${item.catalog_source}:${item.id}`)));
    setSuggestedProducts(current => current.filter(item => !keys.has(`products:${item.id}`)));
    setTapisSuggestedProducts(current => current.filter(item => !keys.has(`tapis_products:${item.id}`)));
    setStockDecreaseProducts(current => current.filter(item => !keys.has(`products:${item.product_id}`)));
    setTapisStockDecreaseProducts(current => current.filter(item => !keys.has(`tapis_products:${item.product_id}`)));
    productCatalogCache = null;
    if (onDone) onDone();
    await loadHiddenProducts();
    setMessage('Produits masqués uniquement pour votre compte.');
  }

  async function copyCatalogItems(items) {
    const names = (items || []).map((item) => item.name || item.product_name).filter(Boolean);
    if (!names.length) {
      window.alert('Sélectionnez au moins un produit.');
      return;
    }
    const textToCopy = names.join('\n');
    try {
      await navigator.clipboard.writeText(textToCopy);
      window.alert(`${names.length} désignation(s) copiée(s).`);
    } catch (error) {
      window.prompt('Copiez les désignations :', textToCopy);
    }
  }

  async function hideSelectedSuggestions() {
    if (selectedSuggestions.length === 0) {
      window.alert('Veuillez sélectionner au moins un produit.');
      return;
    }

    const confirmed = window.confirm(
      `Voulez-vous masquer les ${selectedSuggestions.length} produit(s) sélectionné(s) ?`
    );

    if (!confirmed) return;

    const { error } = await supabase.from('user_hidden_products').upsert(
      selectedSuggestions.map(product_id => ({ user_id: user.id, product_id, catalog_source: 'products' })),
      { onConflict: 'user_id,catalog_source,product_id' }
    );

    if (error) {
      window.alert('Erreur : ' + error.message);
      return;
    }

    setProducts((current) =>
      current.filter((p) => !selectedSuggestions.includes(p.id))
    );

    setSuggestedProducts((current) =>
      current.filter((p) => !selectedSuggestions.includes(p.id))
    );

    setSelectedSuggestions([]);
    productCatalogCache = null;
    await loadProducts({ force: true });
    await loadHiddenProducts();

    window.alert('Produits sélectionnés masqués avec succès.');
  }

  async function hideSelectedStockDecrease() {
    if (selectedStockDecrease.length === 0) {
      window.alert('Veuillez sélectionner au moins un produit.');
      return;
    }
    const confirmed = window.confirm(
      `Voulez-vous masquer les ${selectedStockDecrease.length} produit(s) sélectionné(s) ?`
    );
    if (!confirmed) return;
    const { error } = await supabase.from('user_hidden_products').upsert(
      selectedStockDecrease.map(product_id => ({ user_id: user.id, product_id, catalog_source: 'products' })),
      { onConflict: 'user_id,catalog_source,product_id' }
    );
    if (error) {
      window.alert('Erreur : ' + error.message);
      return;
    }
    setStockDecreaseProducts((current) =>
      current.filter((product) => !selectedStockDecrease.includes(product.product_id))
    );
    setSelectedStockDecrease([]);
    productCatalogCache = null;
    await loadProducts({ force: true });
    await loadHiddenProducts();
    window.alert('Produits sélectionnés masqués avec succès.');
  }

  async function loadHiddenProducts() {
    const { data: rows, error } = await supabase.from('user_hidden_products').select('product_id, catalog_source');
    if (error) { setMessage('Erreur produits masqués : ' + error.message); return; }
    const ids = {
      products: (rows || []).filter(row => row.catalog_source === 'products').map(row => row.product_id),
      tapis_products: (rows || []).filter(row => row.catalog_source === 'tapis_products').map(row => row.product_id),
    };
    const fields = 'id, product_ref, name, current_quantity, wholesale_price, retail_price, is_active, is_in_latest_pdf';
    const [linge, tapis] = await Promise.all([
      ids.products.length ? supabase.from('products').select(fields).in('id', ids.products) : Promise.resolve({data:[],error:null}),
      ids.tapis_products.length ? supabase.from('tapis_products').select(fields).in('id', ids.tapis_products) : Promise.resolve({data:[],error:null}),
    ]);
    if (linge.error || tapis.error) { setMessage('Erreur chargement produits masqués : ' + (linge.error || tapis.error).message); return; }
    setHiddenProducts([...(linge.data || []).map(p=>({...p,catalog_source:'products'})),...(tapis.data || []).map(p=>({...p,catalog_source:'tapis_products'}))].sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''),'fr')));
  }

  async function loadSuggestedProducts() {
    const { data, error } = await supabase.rpc('get_reorder_suggestions');

    if (error) {
      console.error('[Reorder suggestions]', error);
      window.alert('Erreur suggestions : ' + error.message);
      return;
    }

    console.log(
      '[Suggestions reçues]',
      (data || []).map((p) => ({
        ref: p.product_ref,
        nom: p.name,
        quantite: p.current_quantity,
        jours: p.days_remaining,
      }))
    );

    setSuggestedProducts(data || []);
    setSelectedSuggestions([]);
    setSelectedSuggestions([]);
  }

  async function loadTapisSuggestedProducts() {
    setTapisSuggestionsLoading(true);
    try {
      const { data, error } = await supabase.rpc('get_tapis_reorder_suggestions');
      if (error) throw error;
      setTapisSuggestedProducts(data || []);
      setSelectedTapisSuggestions([]);
    } catch (error) {
      console.error('[Tapis reorder suggestions]', error);
      setMessage('Erreur suggestions Tapis : ' + error.message);
    } finally {
      setTapisSuggestionsLoading(false);
    }
  }

  async function loadTapisStockDecreaseAnalysis() {
    setTapisStockDecreaseLoading(true);
    try {
      const { data, error } = await supabase.rpc(
        'get_tapis_pdf_stock_decrease_analysis',
        { p_days: Math.max(1, Math.min(3650, Number(tapisDecreaseDays) || 1)) }
      );
      if (error) throw error;
      setTapisStockDecreaseProducts(data || []);
      setSelectedTapisStockDecrease([]);
    } catch (error) {
      console.error('[Tapis stock decrease analysis]', error);
      setMessage('Erreur analyse des baisses Tapis : ' + error.message);
    } finally {
      setTapisStockDecreaseLoading(false);
    }
  }

  async function hideSelectedTapisSuggestions() {
    if (!selectedTapisSuggestions.length) { window.alert('Veuillez sélectionner au moins un produit.'); return; }
    if (!window.confirm('Voulez-vous masquer les ' + selectedTapisSuggestions.length + ' produit(s) Tapis sélectionné(s) ?')) return;
    const { error } = await supabase.from('user_hidden_products').upsert(selectedTapisSuggestions.map(product_id => ({ user_id: user.id, product_id, catalog_source: 'tapis_products' })), { onConflict: 'user_id,catalog_source,product_id' });
    if (error) { window.alert('Erreur : ' + error.message); return; }
    setTapisSuggestedProducts(current => current.filter(p => !selectedTapisSuggestions.includes(p.id)));
    setSelectedTapisSuggestions([]);
    productCatalogCache = null;
    await loadProducts({ force: true });
    await loadHiddenProducts();
    window.alert('Produits Tapis sélectionnés masqués avec succès.');
  }

  async function hideSelectedTapisStockDecrease() {
    if (!selectedTapisStockDecrease.length) { window.alert('Veuillez sélectionner au moins un produit.'); return; }
    if (!window.confirm('Voulez-vous masquer les ' + selectedTapisStockDecrease.length + ' produit(s) Tapis sélectionné(s) ?')) return;
    const { error } = await supabase.from('user_hidden_products').upsert(selectedTapisStockDecrease.map(product_id => ({ user_id: user.id, product_id, catalog_source: 'tapis_products' })), { onConflict: 'user_id,catalog_source,product_id' });
    if (error) { window.alert('Erreur : ' + error.message); return; }
    setTapisStockDecreaseProducts(current => current.filter(p => !selectedTapisStockDecrease.includes(p.product_id)));
    setSelectedTapisStockDecrease([]);
    productCatalogCache = null;
    await loadProducts({ force: true });
    await loadHiddenProducts();
    window.alert('Produits Tapis sélectionnés masqués avec succès.');
  }
  async function loadStockDecreaseAnalysis() {
    setStockDecreaseLoading(true);

    try {
      const { data, error } = await supabase.rpc(
        'get_pdf_stock_decrease_analysis',
        { p_days: Math.max(1, Math.min(3650, Number(decreaseDays) || 1)) }
      );

      if (error) throw error;

      setStockDecreaseProducts(data || []);
    } catch (error) {
      console.error('[Stock decrease analysis]', error);
      setMessage('Erreur analyse des baisses : ' + error.message);
    } finally {
      setStockDecreaseLoading(false);
    }
  }

  async function unhideProduct(product) {
    const catalogSource = product.catalog_source === 'tapis_products' ? 'tapis_products' : 'products';
    const { error } = await supabase.from('user_hidden_products').delete().eq('product_id', product.id).eq('catalog_source', catalogSource);
    if (error) { window.alert('Erreur : ' + error.message); return; }
    setHiddenProducts(current => current.filter(item => !(String(item.id) === String(product.id) && item.catalog_source === catalogSource)));
    productCatalogCache = null;
    await loadProducts({ force: true });
    setMessage('Produit réaffiché dans votre compte uniquement.');
  }

  async function loadStockHistory() {
    const { data: userData, error: userError } = await supabase.auth.getUser();

    if (userError || !userData.user) {
      setMessage('Erreur historique : session utilisateur introuvable.');
      return;
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role, is_active')
      .eq('id', userData.user.id)
      .single();

    if (
      profileError ||
      !profile ||
      profile.role !== 'admin' ||
      !profile.is_active
    ) {
      setMessage('Erreur historique : accès réservé à l’administrateur actif.');
      return;
    }

    const { data, error } = await supabase
      .from('audit_log')
      .select(
        'id, action, entity_type, entity_id, details, created_at, actor_id'
      )
      .eq('action', 'stock_adjustment')
      .order('created_at', { ascending: false });

    if (error) {
      setMessage('Erreur historique : ' + error.message);
      return;
    }

    setStockHistory(data || []);
  }

  async function loadReplenishmentRequests() {
    setRequestsLoading(true);

    try {
      const { data, error } = await supabase
        .from('replenishment_requests')
        .select(
          `
          id,
          trader_id,
          product_id,
          requested_quantity,
          request_type,
          status,
          created_at,
          is_urgent,
          archived_at,
          products (
            name,
            product_ref
          )
        `
        )
        .order('created_at', { ascending: false });

      if (error) throw error;

      let requests = data || [];

      if (user?.profile?.role === 'admin' || user === null) {
        const { data: profiles, error: profilesError } = await supabase
          .from('profiles')
          .select('id, full_name');

        if (profilesError) throw profilesError;

        const names = Object.fromEntries(
          (profiles || []).map((profile) => [
            profile.id,
            profile.full_name || 'Sans nom',
          ])
        );

        requests = requests.map((request) => ({
          ...request,
          trader_name: names[request.trader_id] || 'Trader',
        }));
      }

      setReplenishmentRequests(requests);
    } catch (error) {
      setMessage('Erreur demandes : ' + error.message);
    } finally {
      setRequestsLoading(false);
    }
  }

  async function requestReplenishment(product, requestType) {
    let quantity = null;

    if (requestType === 'quantity') {
      const answer = window.prompt(
        `Quelle quantité souhaitez-vous pour ${product.name} ?`
      );

      if (answer === null) return;

      quantity = Number(answer.replace(',', '.'));

      if (!Number.isFinite(quantity) || quantity <= 0) {
        window.alert('Veuillez saisir une quantité supérieure à zéro.');
        return;
      }
    }

    try {
      setMessage('Envoi de la demande en cours...');

      const { error } = await supabase.from('replenishment_requests').insert({
        trader_id: user.id,
        product_id: product.id,
        requested_quantity: quantity,
        request_type: requestType,
        is_urgent: false,
      });

      if (error) throw error;

      window.alert('Demande envoyée avec succès.');
      setMessage('Demande envoyée avec succès.');

      await loadReplenishmentRequests();
    } catch (error) {
      window.alert('Erreur demande : ' + error.message);
      setMessage('Erreur demande : ' + error.message);
    }
  }

  async function requestUrgentArina(product) {
    const quantity = Number(arinaQuantities[product.id] || 0);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      window.alert('Choisissez une quantité entière supérieure à zéro.');
      return;
    }
    try {
      setMessage('Envoi de la demande urgente en cours…');
      const { error } = await supabase.from('replenishment_requests').insert({
        trader_id: user.id,
        product_id: product.id,
        requested_quantity: quantity,
        request_type: 'quantity',
        is_urgent: true,
      });
      if (error) throw error;
      setMessage('Demande urgente de matelas envoyée avec succès.');
      setArinaQuantities((current) => ({ ...current, [product.id]: '' }));
      await loadReplenishmentRequests();
    } catch (error) {
      setMessage('Erreur demande urgente : ' + error.message);
    }
  }

  async function archiveRequest(requestId) {
    const confirmed = window.confirm(
      'Archiver cette demande ? Elle restera consultable dans les archives.'
    );
    if (!confirmed) return;
    const { error } = await supabase
      .from('replenishment_requests')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', requestId);
    if (error) {
      setMessage('Erreur archivage : ' + error.message);
      return;
    }
    setMessage('Demande archivée.');
    await loadReplenishmentRequests();
  }

  async function unarchiveRequest(requestId) {
    const { error } = await supabase
      .from('replenishment_requests')
      .update({ archived_at: null })
      .eq('id', requestId);
    if (error) {
      setMessage('Erreur restauration : ' + error.message);
      return;
    }
    setMessage('Demande restaurée dans la liste active.');
    await loadReplenishmentRequests();
  }

  async function saveLanguageSetting(nextLanguage) {
    const previousLanguage = language;
    setLanguage(nextLanguage);
    const { data: authData } = await supabase.auth.getUser();
    const currentUser = authData?.user;
    if (!currentUser) {
      setLanguage(previousLanguage);
      setMessage('Session utilisateur introuvable.');
      return;
    }
    const { error } = await supabase.rpc('set_my_preferred_language', {
      p_language: nextLanguage,
    });
    if (error) {
      setLanguage(previousLanguage);
      setMessage('Erreur sauvegarde de la langue : ' + error.message);
      return;
    }
    setUser((current) =>
      current
        ? {
            ...current,
            profile: { ...current.profile, preferred_language: nextLanguage },
          }
        : current
    );
    setMessage(
      nextLanguage === 'ar'
        ? 'تم حفظ اللغة المفضلة. بعض الأقسام ما زالت بالفرنسية.'
        : 'Langue préférée enregistrée.'
    );
  }

  async function copyNewRequests() {
    const newRequests = replenishmentRequests.filter(
      (request) => request.status === 'new' && !request.archived_at
    );

    if (newRequests.length === 0) {
      window.alert('Aucune nouvelle demande à copier.');
      return;
    }

    const grouped = new Map();

    newRequests.forEach((request) => {
      const key =
        request.product_id || request.products?.id || request.products?.name;

      if (!grouped.has(key)) {
        grouped.set(key, {
          name: request.products?.name || 'Produit inconnu',
          total: 0,
          hasQuantity: false,
          needsConfirmation: false,
        });
      }

      const item = grouped.get(key);

      if (
        request.request_type === 'need_item' ||
        request.requested_quantity == null
      ) {
        item.needsConfirmation = true;
      } else {
        item.total += Number(request.requested_quantity);
        item.hasQuantity = true;
      }
    });

    const items = Array.from(grouped.values()).map((item, index) => {
      let quantity = item.hasQuantity ? `${item.total}` : '';

      if (item.needsConfirmation) {
        quantity = quantity
          ? `${quantity} + quantité supplémentaire à confirmer`
          : 'Quantité à confirmer';
      }

      return `${index + 1}. ${item.name} — Quantité : ${quantity}`;
    });

    const message = [
      'Bonjour,',
      '',
      'Veuillez préparer les articles suivants :',
      '',
      ...items,
      '',
      'Merci de confirmer la disponibilité et le délai de livraison.',
    ].join('\n');

    try {
      await navigator.clipboard.writeText(message);
      window.alert(`${grouped.size} article(s) unique(s) copié(s).`);
    } catch (error) {
      window.prompt('Copiez le texte ci-dessous :', message);
    }
  }

  async function updateRequestStatus(requestId, status) {
    const { error } = await supabase
      .from('replenishment_requests')
      .update({
        status,
        updated_at: new Date().toISOString(),
      })
      .eq('id', requestId);

    if (error) {
      setMessage('Erreur statut demande : ' + error.message);
      return;
    }

    setMessage('Statut de la demande mis à jour.');
    await loadReplenishmentRequests();
  }

  async function handleCsvFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    setCsvFileName(file.name);
    try { setCsvFileHash(await sha256File(file)); } catch (error) { setMessage('تعذر فحص الملف: ' + error.message); return; }
    setCsvPreview([]);

    Papa.parse(file, {
      delimiter: ';',
      header: true,

      skipEmptyLines: true,
      transformHeader: (header) => header.trim().replace(/�/g, 'é'),
      complete: (results) => {
        if (results.errors.length > 0) {
          setMessage('Erreur CSV : ' + results.errors[0].message);
          return;
        }

        if (!results.data || results.data.length === 0) {
          setMessage('Le fichier CSV est vide.');
          return;
        }

        setMessage(
          'Colonnes CSV : ' + Object.keys(results.data[0]).join(' | ')
        );
        setCsvPreview(results.data);
        const negativeStock = results.data.filter((row) => {
          const quantity = Number(
            String(row['Quantité'] ?? '')
              .trim()
              .replace(',', '.')
          );

          return String(row['Quantité'] ?? '').trim() !== '' && quantity < 0;
        });

        if (negativeStock.length > 0) {
          setMessage(
            `Attention : ${negativeStock.length} produits ont une quantité négative. Ils seront importés avec leur quantité réelle.`
          );
        } else {
          setMessage(
            `Fichier lu : ${results.data.length} lignes. Aucune quantité négative détectée.`
          );
        }
      },
      error: (error) => {
        setMessage('Erreur lecture CSV : ' + error.message);
      },
    });
  }

  async function handleTapisCsvFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    setTapisCsvFileName(file.name);
    try { setTapisCsvFileHash(await sha256File(file)); } catch (error) { setMessage('تعذر فحص ملف Tapis: ' + error.message); return; }
    setTapisCsvPreview([]);
    Papa.parse(file, {
      delimiter: ';',
      header: true,
      skipEmptyLines: true,
      transformHeader: (header) => header.trim().replace(/�/g, 'é'),
      complete: (results) => {
        if (results.errors.length > 0) {
          setMessage('Erreur lecture CSV Tapis : ' + results.errors[0].message);
          return;
        }
        if (!results.data || results.data.length === 0) {
          setMessage('Le fichier CSV Tapis est vide.');
          return;
        }
        setTapisCsvPreview(results.data);
        setMessage(`Fichier CSV Tapis lu : ${results.data.length} lignes. Vérifiez les colonnes avant import.`);
      },
      error: (error) => setMessage('Erreur lecture CSV Tapis : ' + error.message),
    });
  }

  async function syncProductDesignations(rpcName, rows) {
    const designationRows = (rows || [])
      .filter((row) => row.product_ref && row.name)
      .map((row) => ({
        product_ref: String(row.product_ref).trim(),
        name: String(row.name).trim(),
      }));
    if (!designationRows.length) return null;
    const { error } = await supabase.rpc(rpcName, { p_rows: designationRows });
    return error || null;
  }

  async function validateImportDataset(dataset, rows) {
    const refs = [...new Set((rows || []).map(r => String(r.product_ref || '').trim()).filter(Boolean))];
    if (!refs.length) { window.alert('تعذر التحقق من نوع الملف: لا توجد مراجع منتجات.'); return false; }
    const target = dataset === 'tapis' ? 'tapis_products' : 'products';
    const other = dataset === 'tapis' ? 'products' : 'tapis_products';
    const matches = async table => {
      const found = new Set();
      for (let i=0;i<refs.length;i+=150) {
        const {data,error}=await supabase.from(table).select('product_ref').in('product_ref',refs.slice(i,i+150));
        if(error) throw error;
        (data||[]).forEach(r=>found.add(r.product_ref));
      }
      return found.size;
    };
    try {
      const [good,bad]=await Promise.all([matches(target),matches(other)]);
      if (bad>=3 && bad>good*1.5) {
        window.alert(dataset==='tapis'?'هذا الملف يبدو خاصاً بـ Linge وليس Tapis. أوقفنا الاستيراد ولم تتغير البيانات.':'هذا الملف يبدو خاصاً بـ Tapis وليس Linge. أوقفنا الاستيراد ولم تتغير البيانات.');
        return false;
      }
      if (!good && !bad) return window.confirm('لم نتمكن من مطابقة مراجع الملف مع المنتجات الحالية. تأكد يدوياً من نوع الملف. هل تريد المتابعة؟');
      return true;
    } catch(e) { window.alert('تعذر التحقق من نوع الملف: '+e.message+'\nلم يتم الاستيراد.'); return false; }
  }

  async function confirmImportFingerprint(dataset, format, hash, fileName) {
    if(!hash){window.alert('بصمة الملف غير متوفرة. أعد اختيار الملف.');return false;}
    const {data,error}=await supabase.from('import_file_fingerprints').select('file_name,last_imported_at,import_count')
      .eq('dataset',dataset).eq('file_format',format).eq('sha256',hash).maybeSingle();
    if(error){window.alert('تعذر فحص سجل الاستيراد: '+error.message);return false;}
    let previous = data;
    let legacyMatch = false;
    if (!previous) {
      const legacyTable = dataset === 'tapis'
        ? (format === 'csv' ? 'tapis_import_batches' : 'tapis_pdf_stock_imports')
        : (format === 'csv' ? 'import_batches' : 'pdf_stock_imports');
      const dateColumn = format === 'csv' ? 'created_at' : 'imported_at';
      const {data:legacy} = await supabase.from(legacyTable).select('file_name,'+dateColumn)
        .eq('file_name',fileName).order(dateColumn,{ascending:false}).limit(1).maybeSingle();
      if (legacy) { previous = {file_name:legacy.file_name,last_imported_at:legacy[dateColumn],import_count:'غير معروف'}; legacyMatch = true; }
    }
    if(!previous)return true;
    return window.confirm('تنبيه: '+(legacyMatch?'يوجد سجل قديم بنفس اسم الملف (لم تكن البصمة الرقمية محفوظة سابقاً).':'هذا الملف سبق استيراده إلى ' +(dataset==='tapis'?'Tapis':'Linge'))+
      '.\\nالملف: '+previous.file_name+'\\nآخر استيراد: '+new Date(previous.last_imported_at).toLocaleString('fr-FR')+
      (legacyMatch?'':'\\nمرات الاستيراد السابقة: '+previous.import_count)+
      '\\n\\nهل تريد إعادة الاستيراد رغم ذلك؟');
  }

  async function recordImportFingerprint(dataset, format, hash, fileName) {
    const {data:old}=await supabase.from('import_file_fingerprints').select('import_count')
      .eq('dataset',dataset).eq('file_format',format).eq('sha256',hash).maybeSingle();
    const {error}=await supabase.from('import_file_fingerprints').upsert({
      dataset,file_format:format,sha256:hash,file_name:fileName,last_imported_at:new Date().toISOString(),
      import_count:Number(old?.import_count||0)+1,last_imported_by:user?.id||null
    },{onConflict:'dataset,file_format,sha256'});
    if(error)console.error('Fingerprint save failed',error);
  }

  function csvField(row, names) {
    for (const name of names) {
      if (row && row[name] !== undefined && String(row[name]).trim() !== '') return String(row[name]).trim();
    }
    return '';
  }

  async function previewCsvProductChanges(dataset, rows) {
    const table = dataset === 'tapis' ? 'tapis_products' : 'products';
    const refs = [...new Set(rows.map(r => String(r.product_ref || '').trim()).filter(Boolean))];
    const existing = [];
    for (let i = 0; i < refs.length; i += 150) {
      const { data, error } = await supabase.from(table)
        .select('product_ref,name,wholesale_price,retail_price,pmp,reference_1')
        .in('product_ref', refs.slice(i, i + 150));
      if (error) throw error;
      existing.push(...(data || []));
    }
    const byRef = new Map(existing.map(p => [String(p.product_ref).trim().toUpperCase(), p]));
    const fields = [
      ['Désignation', 'name'], ['Prix Gros', 'wholesale_price'],
      ['Prix Détail', 'retail_price'], ['PMP', 'pmp'], ['REFERENCE 1', 'reference_1']
    ];
    const changes = [];
    let newProducts = 0;
    for (const row of rows) {
      const old = byRef.get(String(row.product_ref).trim().toUpperCase());
      if (!old) { newProducts++; continue; }
      for (const [label, key] of fields) {
        const incoming = row[key];
        if (incoming === null || incoming === undefined || String(incoming).trim() === '') continue;
        const before = old[key] === null || old[key] === undefined ? '' : String(old[key]).trim();
        const after = String(incoming).trim();
        const numeric = key === 'wholesale_price' || key === 'retail_price' || key === 'pmp';
        const same = numeric
          ? (before === '' && after === '') || (before !== '' && Number(before) === Number(after))
          : before === after;
        if (!same) changes.push({ ref: row.product_ref, label, before: before || '(vide)', after });
      }
    }
    return { changes, newProducts, unchangedProducts: Math.max(0, rows.length - newProducts - new Set(changes.map(x => x.ref)).size) };
  }

  async function confirmCsvChanges(dataset, rows, fileName) {
    let summary;
    try { summary = await previewCsvProductChanges(dataset, rows); }
    catch (error) { window.alert('Impossible de comparer les données actuelles : ' + error.message + '\\nImport annulé.'); return false; }
    const title = dataset === 'tapis' ? 'Tapis' : 'Linge';
    const details = summary.changes.slice(0, 70).map(x =>
      x.ref + ' | ' + x.label + ' : ' + x.before + ' → ' + x.after
    ).join('\\n');
    const more = summary.changes.length > 70 ? '\\n... et ' + (summary.changes.length - 70) + ' autres modifications.' : '';
    return window.confirm(
      'Vérification des modifications — ' + title + '\\nFichier : ' + fileName +
      '\\n\\nNouvelles références : ' + summary.newProducts +
      '\\nProduits avec modifications : ' + new Set(summary.changes.map(x => x.ref)).size +
      '\\nChamps modifiés : ' + summary.changes.length +
      '\\nProduits sans changement détecté : ' + summary.unchangedProducts +
      '\\n\\n' + (details || 'Aucune modification de données produit détectée.') + more +
      '\\n\\nConfirmer l’import ? Les quantités actuelles ne seront pas modifiées.'
    );
  }

  async function importTapisCsvToSupabase() {
    if (!tapisCsvPreview.length) {
      window.alert('Veuillez sélectionner un fichier CSV Tapis.');
      return;
    }

    const today = new Date();
    const defaultDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const snapshotDate = window.prompt('Date historique CSV Tapis (AAAA-MM-JJ) :', defaultDate);
    if (snapshotDate === null) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate.trim())) {
      window.alert('Date invalide. Utilisez le format AAAA-MM-JJ.');
      return;
    }

    const rows = tapisCsvPreview.map((row) => ({
      product_ref: String(row['Code'] ?? '').trim(),
      name: String(row['Désignation'] ?? '').trim(),
      quantity: String(row['Quantité'] ?? '').trim().replace(',', '.'),
      wholesale_price: String(row['Gros'] ?? '').trim().replace(',', '.'),
      retail_price: String(row['Détail'] ?? '').trim().replace(',', '.'),
      pmp: csvField(row, ['PMP', 'Pmp', 'pmp']).replace(',', '.'),
      reference_1: csvField(row, ['REFERENCE 1', 'Reference 1', 'Référence 1', 'reference_1']),
    }));
    const invalidRows = rows.map((row, index) => ({ ...row, line: index + 2 }))
      .filter((row) => !row.product_ref || !row.name || row.quantity === '' ||
        !/^-?\d+(?:\.\d+)?$/.test(row.quantity) ||
        (row.wholesale_price !== '' && !/^-?\d+(?:\.\d+)?$/.test(row.wholesale_price)) ||
        (row.retail_price !== '' && !/^-?\d+(?:\.\d+)?$/.test(row.retail_price)) ||
        (row.pmp !== '' && !/^-?\d+(?:\.\d+)?$/.test(row.pmp)));
    if (invalidRows.length) {
      window.alert(`Lignes CSV Tapis invalides : ${invalidRows.length}\n` + invalidRows.slice(0, 5).map(r => `Ligne ${r.line}: ${r.product_ref} — quantité ${r.quantity}`).join('\n'));
      return;
    }

    if (!(await validateImportDataset('tapis', rows))) return;
    if (!(await confirmImportFingerprint('tapis','csv',tapisCsvFileHash,tapisCsvFileName))) return;
    if (!(await confirmCsvChanges('tapis', rows, tapisCsvFileName))) return;

    if (!window.confirm(`Importer ${rows.length} lignes CSV Tapis pour les prix et l’historique ?\n\nLe stock actuel Tapis ne sera PAS modifié.\nFichier : ${tapisCsvFileName}\nDate : ${snapshotDate}`)) return;

    if (!(await checkAppRateLimit('tapis_csv_import', 3, 600))) return;
    setMessage('Enregistrement des prix et de l’historique Tapis en cours...');
    const { data, error } = await supabase.rpc('admin_import_tapis_csv_history_prices', {
      p_file_name: tapisCsvFileName,
      p_snapshot_date: snapshotDate.trim(),
      p_rows: rows,
    });
    let updateOnlyMessage = '';
    if (error) {
      const alreadyImported = /déjà été importé|deja ete importe/i.test(error.message || '');
      if (!alreadyImported || !window.confirm(
        'Ce CSV Tapis est déjà enregistré dans l’historique pour cette date.\\n\\nVoulez-vous mettre à jour uniquement les prix, PMP et REFERENCE 1 depuis ce fichier ?\\nL’historique et les quantités actuelles resteront inchangés.'
      )) {
        setMessage('Erreur import CSV Tapis : ' + error.message);
        return;
      }
      const { data: updateData, error: updateError } = await supabase.rpc('admin_update_tapis_csv_product_data', { p_rows: rows });
      if (updateError) {
        setMessage('Erreur mise à jour CSV Tapis : ' + updateError.message);
        return;
      }
      const unmatchedRefs = Array.isArray(updateData?.unmatched_product_refs) ? updateData.unmatched_product_refs : [];
      updateOnlyMessage = [
        'Mise à jour CSV Tapis effectuée — diagnostic détaillé :',
        `Lignes CSV reçues : ${updateData?.rows_received ?? rows.length}`,
        `Produits distincts avec REFERENCE 1 dans le CSV : ${updateData?.rows_with_reference_1 ?? 'non disponible'}`,
        `Produits distincts avec PMP dans le CSV : ${updateData?.rows_with_pmp ?? 'non disponible'}`,
        `Produits trouvés (Code ou Désignation unique) : ${updateData?.matched_products ?? updateData?.products_updated ?? 0}`,
        `REFERENCE 1 réellement modifiées : ${updateData?.reference_1_updated ?? 'non disponible'}`,
        `PMP réellement modifiés : ${updateData?.pmp_updated ?? 'non disponible'}`,
        `Désignations ambiguës ignorées : ${updateData?.ambiguous_designations_count ?? 0}`,
        `Produits introuvables : ${updateData?.unmatched_product_refs_count ?? 0}`,
        unmatchedRefs.length ? `Codes introuvables (max. 50) : ${unmatchedRefs.join(', ')}${updateData?.unmatched_product_refs_truncated ? ' …' : ''}` : '',
        'Historique et quantités actuelles inchangés.'
      ].filter(Boolean).join('\n');
    }
    // Always run the product-data synchronizer after the history import too.
    // The history RPC may succeed while its direct product_ref-only update misses
    // rows; this second pass also applies the safe unique-designation fallback.
    if (!updateOnlyMessage) {
      const { data: syncData, error: syncError } = await supabase.rpc('admin_update_tapis_csv_product_data', { p_rows: rows });
      if (syncError) { setMessage('Historique Tapis enregistré, mais échec de synchronisation REFERENCE 1/PMP/prix : ' + syncError.message); return; }
      updateOnlyMessage = [
        'Synchronisation des données produits Tapis effectuée :',
        `Produits avec REFERENCE 1 dans le CSV : ${syncData?.rows_with_reference_1 ?? '—'}`,
        `Produits correspondants : ${syncData?.matched_products ?? syncData?.products_updated ?? 0}`,
        `REFERENCE 1 modifiées/remplies : ${syncData?.reference_1_updated ?? '—'}`,
        `PMP modifiés : ${syncData?.pmp_updated ?? '—'}`,
        `Désignations ambiguës ignorées : ${syncData?.ambiguous_designations_count ?? 0}`,
        `Produits introuvables : ${syncData?.unmatched_product_refs_count ?? 0}`,
        'Quantités actuelles et historique conservés.'
      ].join('\\n');
    }
    await recordImportFingerprint('tapis','csv',tapisCsvFileHash,tapisCsvFileName);
    const designationError = await syncProductDesignations('admin_sync_tapis_product_designations', rows);
    await loadProducts({ force: true });
    setMessage(designationError
      ? `CSV Tapis traité, mais échec de mise à jour des désignations : ${designationError.message}`
      : (updateOnlyMessage || `CSV Tapis enregistré : ${data?.rows_saved ?? 0} lignes historiques. Prix et désignations Tapis actualisés. Le stock actuel n’a pas été modifié.`));
    setTapisCsvPreview([]);
    setTapisCsvFileName('');
  }

  async function importCsvToSupabase() {
    if (!csvPreview.length) {
      window.alert('Veuillez sélectionner un fichier CSV.');
      return;
    }

    const today = new Date();
    const defaultDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const snapshotDate = window.prompt('Date historique CSV (AAAA-MM-JJ) :', defaultDate);
    if (snapshotDate === null) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate.trim())) {
      window.alert('Date invalide. Utilisez le format AAAA-MM-JJ.');
      return;
    }
    if (!window.confirm(`Importer ${csvPreview.length} lignes du CSV pour l’historique et les prix ?\\n\\nLa quantité actuelle ne sera PAS modifiée.\\nFichier : ${csvFileName}\\nDate : ${snapshotDate}`)) return;

    const rows = csvPreview.map((row) => ({
      product_ref: String(row['Code'] ?? '').trim(),
      name: String(row['Désignation'] ?? '').trim(),
      quantity: String(row['Quantité'] ?? '').trim().replace(',', '.'),
      wholesale_price: String(row['Gros'] ?? '').trim().replace(',', '.'),
      retail_price: String(row['Détail'] ?? '').trim().replace(',', '.'),
      pmp: csvField(row, ['PMP', 'Pmp', 'pmp']).replace(',', '.'),
      reference_1: csvField(row, ['REFERENCE 1', 'Reference 1', 'Référence 1', 'reference_1']),
    }));
    const invalidRows = rows.map((row, index) => ({ ...row, line: index + 2 }))
      .filter((row) => !row.product_ref || !row.name || row.quantity === '' ||
        !/^-?\d+(?:\.\d+)?$/.test(row.quantity) ||
        (row.wholesale_price !== '' && !/^-?\d+(?:\.\d+)?$/.test(row.wholesale_price)) ||
        (row.retail_price !== '' && !/^-?\d+(?:\.\d+)?$/.test(row.retail_price)) ||
        (row.pmp !== '' && !/^-?\d+(?:\.\d+)?$/.test(row.pmp)));
    if (invalidRows.length) {
      window.alert(`Lignes CSV invalides : ${invalidRows.length}\\n` + invalidRows.slice(0, 5).map(r => `Ligne ${r.line}: ${r.product_ref} — quantité ${r.quantity}`).join('\\n'));
      return;
    }

    if (!(await validateImportDataset('linge', rows))) return;
    if (!(await confirmImportFingerprint('linge','csv',csvFileHash,csvFileName))) return;
    if (!(await confirmCsvChanges('linge', rows, csvFileName))) return;

    if (!(await checkAppRateLimit('linge_csv_import', 3, 600))) return;
    setMessage('Enregistrement de l’historique et des prix en cours...');
    const { data, error } = await supabase.rpc('admin_import_csv_history_prices', {
      p_file_name: csvFileName,
      p_snapshot_date: snapshotDate.trim(),
      p_rows: rows,
    });
    let updateOnlyMessage = '';
    if (error) {
      const alreadyImported = /déjà été importé|deja ete importe/i.test(error.message || '');
      if (!alreadyImported || !window.confirm(
        'Ce CSV est déjà enregistré dans l’historique pour cette date.\\n\\nVoulez-vous mettre à jour uniquement les prix, PMP et REFERENCE 1 depuis ce fichier ?\\nL’historique et les quantités actuelles resteront inchangés.'
      )) {
        setMessage('Erreur import CSV : ' + error.message);
        return;
      }
      const { data: updateData, error: updateError } = await supabase.rpc('admin_update_csv_product_data', { p_rows: rows });
      if (updateError) {
        setMessage('Erreur mise à jour CSV : ' + updateError.message);
        return;
      }
      const unmatchedRefs = Array.isArray(updateData?.unmatched_product_refs) ? updateData.unmatched_product_refs : [];
      updateOnlyMessage = [
        'Mise à jour CSV effectuée — diagnostic détaillé :',
        `Lignes CSV reçues : ${updateData?.rows_received ?? rows.length}`,
        `Produits distincts avec REFERENCE 1 dans le CSV : ${updateData?.rows_with_reference_1 ?? 'non disponible'}`,
        `Produits distincts avec PMP dans le CSV : ${updateData?.rows_with_pmp ?? 'non disponible'}`,
        `Produits trouvés dans la base : ${updateData?.matched_products ?? updateData?.products_updated ?? 0}`,
        `REFERENCE 1 réellement modifiées : ${updateData?.reference_1_updated ?? 'non disponible'}`,
        `PMP réellement modifiés : ${updateData?.pmp_updated ?? 'non disponible'}`,
        `Références produit introuvables : ${updateData?.unmatched_product_refs_count ?? 0}`,
        unmatchedRefs.length ? `Codes introuvables (max. 50) : ${unmatchedRefs.join(', ')}${updateData?.unmatched_product_refs_truncated ? ' …' : ''}` : '',
        'Historique et quantités actuelles inchangés.'
      ].filter(Boolean).join('\n');
    }
    // Always run the product-data synchronizer after the history import too.
    // This second pass applies the safe unique-designation fallback and ensures
    // missing REFERENCE 1 values are not skipped by the history RPC.
    if (!updateOnlyMessage) {
      const { data: syncData, error: syncError } = await supabase.rpc('admin_update_csv_product_data', { p_rows: rows });
      if (syncError) { setMessage('Historique Linge enregistré, mais échec de synchronisation REFERENCE 1/PMP/prix : ' + syncError.message); return; }
      updateOnlyMessage = [
        'Synchronisation des données produits Linge effectuée :',
        `Produits avec REFERENCE 1 dans le CSV : ${syncData?.rows_with_reference_1 ?? '—'}`,
        `Produits correspondants : ${syncData?.matched_products ?? syncData?.products_updated ?? 0}`,
        `REFERENCE 1 modifiées/remplies : ${syncData?.reference_1_updated ?? '—'}`,
        `PMP modifiés : ${syncData?.pmp_updated ?? '—'}`,
        `Produits introuvables : ${syncData?.unmatched_product_refs_count ?? 0}`,
        'Quantités actuelles et historique conservés.'
      ].join('\\n');
    }
    await recordImportFingerprint('linge','csv',csvFileHash,csvFileName);
    const designationError = await syncProductDesignations('admin_sync_product_designations', rows);
    await loadProducts({ force: true });
    await loadLastImport();
    setMessage(designationError
      ? `CSV traité, mais échec de mise à jour des désignations : ${designationError.message}`
      : (updateOnlyMessage || `CSV enregistré : ${data?.rows_saved ?? 0} lignes historiques. Prix et désignations actualisés. La quantité actuelle n’a pas été modifiée.`));
    setCsvPreview([]);
    setCsvFileName('');
  }

  async function handlePdfFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setPdfFileName(file.name);
    try { setPdfFileHash(await sha256File(file)); } catch (error) { setMessage('تعذر فحص ملف PDF: ' + error.message); return; }
    setPdfPreview([]);
    setPdfSearch('');
    setMessage('Lecture du PDF en cours...');
    try {
      const bytes = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
      const lines = [];
      for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
        const page = await pdf.getPage(pageNo);
        const content = await page.getTextContent();
        const items = content.items
          .filter(item => item.str && item.str.trim() && item.transform)
          .map(item => ({ x: item.transform[4], y: item.transform[5], text: item.str.trim() }))
          .sort((a, b) => b.y - a.y || a.x - b.x);

        // Group by baseline tolerance instead of rounding each item's Y separately.
        const rowGroups = [];
        for (const item of items) {
          let group = rowGroups.find(row => Math.abs(row.y - item.y) <= 3);
          if (!group) {
            group = { y: item.y, items: [] };
            rowGroups.push(group);
          }
          group.items.push(item);
          group.y = group.items.reduce((sum, part) => sum + part.y, 0) / group.items.length;
        }

        for (const group of rowGroups) {
          const sorted = group.items.sort((a, b) => a.x - b.x);
          const first = sorted[0]?.text || '';
          if (/^[A-Z0-9][A-Z0-9._/-]{2,}$/.test(first) && sorted.length >= 2) {
            lines.push({ items: sorted });
          }
        }
      }

      const numericPattern = /^-?\d[\d\s]*(?:[.,]\d+)?$/;
      const parsed = [];
      for (const line of lines) {
        const code = line.items[0]?.text?.trim() || '';
        if (!code) continue;
        const numericItems = [];
        for (let i = 1; i < line.items.length; i++) {
          const text = line.items[i].text.replace(/\u00a0/g, ' ').trim();
          if (numericPattern.test(text)) numericItems.push({ index: i, text });
        }
        if (!numericItems.length) continue;

        let quantityText = numericItems[0].text.replace(/\s+/g, '');
        if (
          numericItems.length > 1 &&
          /^-?\d+$/.test(quantityText) &&
          /[.,]\d{2}$/.test(numericItems[1].text.replace(/\s+/g, '')) &&
          numericItems[1].index === numericItems[0].index + 1
        ) {
          quantityText += numericItems[1].text.replace(/\s+/g, '');
        }
        const quantity = Number(quantityText.replace(',', '.'));
        if (!Number.isFinite(quantity)) continue;

        const numericIndexes = new Set(numericItems.map(item => item.index));
        const name = line.items.slice(1)
          .filter((item, index) => !numericIndexes.has(index + 1))
          .map(item => item.text).join(' ').replace(/\s+/g, ' ').trim();
        if (!name) continue;
        parsed.push({ product_ref: code, name, quantity: String(quantity) });
      }

      const unique = new Map();
      for (const row of parsed) unique.set(row.product_ref, row);
      const rows = [...unique.values()];
      if (!rows.length) {
        setMessage('Aucune ligne produit reconnue. Vérifiez que le PDF est un état de stock texte.');
        return;
      }
      setPdfPreview(rows);
      setPdfSearch('');
      const negatives = rows.filter(r => Number(r.quantity) < 0).length;
      const target = rows.find(r => r.product_ref.toUpperCase() === 'COUHAD01');
      setMessage(
        `PDF lu : ${rows.length} références. Quantités négatives : ${negatives}.` +
        (target ? ` COUHAD01 détecté : ${target.quantity}.` : ' COUHAD01 non détecté : vérifiez le PDF avant import.') +
        ' Vérifiez l’aperçu avant import.'
      );
    } catch (error) {
      console.error('PDF parse error', error);
      setMessage('Erreur lecture PDF : ' + error.message);
    }
  }

  async function importPdfCurrentStock() {
    if (!pdfPreview.length) {
      window.alert('Veuillez sélectionner un fichier PDF.');
      return;
    }
    const today = new Date();
    const defaultStockDate = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');
    const date = window.prompt('Date du stock magasin (AAAA-MM-JJ) :', defaultStockDate);
    if (date === null) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
      window.alert('Date invalide. Utilisez le format AAAA-MM-JJ.');
      return;
    }
    if (!(await validateImportDataset('linge', pdfPreview))) return;
    if (!(await confirmImportFingerprint('linge','pdf',pdfFileHash,pdfFileName))) return;
    if (!window.confirm(`Mettre à jour les quantités actuelles depuis le PDF ?\\n\\nSeules les quantités seront modifiées, jamais les prix ni l’historique CSV.\\nFichier : ${pdfFileName}\\nDate : ${date}\\nLignes : ${pdfPreview.length}`)) return;
    if (!(await checkAppRateLimit('linge_pdf_import', 2, 600))) return;
    setMessage('Mise à jour des quantités depuis le PDF...');
    const { data, error } = await supabase.rpc('admin_import_pdf_current_stock_with_history', {
      p_file_name: pdfFileName,
      p_snapshot_date: date.trim(),
      p_rows: pdfPreview,
    });
    if (error) {
      setMessage('Erreur import PDF : ' + error.message);
      return;
    }
    await recordImportFingerprint('linge','pdf',pdfFileHash,pdfFileName);
    const designationError = await syncProductDesignations('admin_sync_product_designations', pdfPreview);
    await loadProducts({ force: true });
    setMessage(designationError
      ? `PDF importé, mais échec de mise à jour des désignations : ${designationError.message}`
      : `PDF importé : ${data?.rows_updated ?? 0} quantités mises à jour et désignations synchronisées. Références introuvables : ${data?.products_not_found ?? 0}. Prix et historique CSV inchangés.`);
    setPdfPreview([]);
    setPdfSearch('');
    setPdfFileName('');
  }
  async function handleTapisPdfFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setTapisPdfFileName(file.name);
    try { setTapisPdfFileHash(await sha256File(file)); } catch (error) { setMessage('تعذر فحص ملف PDF Tapis: ' + error.message); return; }
    setTapisPdfPreview([]);
    setTapisPdfSearch('');
    setMessage('Lecture du PDF Tapis en cours...');
    try {
      const bytes = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
      const lines = [];
      for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
        const page = await pdf.getPage(pageNo);
        const content = await page.getTextContent();
        const items = content.items
          .filter(item => item.str && item.str.trim() && item.transform)
          .map(item => ({ x: item.transform[4], y: item.transform[5], text: item.str.trim() }))
          .sort((a, b) => b.y - a.y || a.x - b.x);
        const rowGroups = [];
        for (const item of items) {
          let group = rowGroups.find(row => Math.abs(row.y - item.y) <= 3);
          if (!group) {
            group = { y: item.y, items: [] };
            rowGroups.push(group);
          }
          group.items.push(item);
          group.y = group.items.reduce((sum, part) => sum + part.y, 0) / group.items.length;
        }
        for (const group of rowGroups) {
          const sorted = group.items.sort((a, b) => a.x - b.x);
          const first = sorted[0]?.text || '';
          if (/^[A-Z0-9][A-Z0-9._/-]{2,}$/i.test(first) && sorted.length >= 2) {
            lines.push({ items: sorted });
          }
        }
      }

      const numericPattern = /^-?\d[\d\s]*(?:[.,]\d+)?$/;
      const parsed = [];
      for (const line of lines) {
        const code = line.items[0]?.text?.trim() || '';
        if (!code) continue;
        const numericItems = [];
        for (let i = 1; i < line.items.length; i++) {
          const value = line.items[i].text.replace(/\u00a0/g, ' ').trim();
          if (numericPattern.test(value)) numericItems.push({ index: i, text: value });
        }
        if (!numericItems.length) continue;
        let quantityText = numericItems[0].text.replace(/\s+/g, '');
        if (
          numericItems.length > 1 &&
          /^-?\d+$/.test(quantityText) &&
          /[.,]\d{2}$/.test(numericItems[1].text.replace(/\s+/g, '')) &&
          numericItems[1].index === numericItems[0].index + 1
        ) {
          quantityText += numericItems[1].text.replace(/\s+/g, '');
        }
        const quantity = Number(quantityText.replace(',', '.'));
        if (!Number.isFinite(quantity)) continue;
        const numericIndexes = new Set(numericItems.map(item => item.index));
        const name = line.items.slice(1)
          .filter((item, index) => !numericIndexes.has(index + 1))
          .map(item => item.text).join(' ').replace(/\s+/g, ' ').trim();
        if (!name) continue;
        parsed.push({ product_ref: code, name, quantity: String(quantity) });
      }
      const unique = new Map();
      for (const row of parsed) unique.set(row.product_ref, row);
      const rows = [...unique.values()];
      if (!rows.length) {
        setMessage('Aucune ligne Tapis reconnue. Vérifiez que le PDF contient du texte sélectionnable avec code, désignation et quantité.');
        return;
      }
      setTapisPdfPreview(rows);
      const negatives = rows.filter(row => Number(row.quantity) < 0).length;
      setMessage(`PDF Tapis lu : ${rows.length} références reconnues. Quantités négatives : ${negatives}. Vérifiez l’aperçu avant import.`);
    } catch (error) {
      console.error('Tapis PDF parse error', error);
      setMessage('Erreur lecture PDF Tapis : ' + error.message);
    }
  }

  async function importTapisPdfCurrentStock() {
    if (!tapisPdfPreview.length) {
      window.alert('Veuillez sélectionner un PDF Tapis.');
      return;
    }
    const today = new Date();
    const defaultStockDate = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');
    const date = window.prompt('Date du stock Tapis (AAAA-MM-JJ) :', defaultStockDate);
    if (date === null) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
      window.alert('Date invalide. Utilisez le format AAAA-MM-JJ.');
      return;
    }
    if (!(await validateImportDataset('tapis', tapisPdfPreview))) return;
    if (!(await confirmImportFingerprint('tapis','pdf',tapisPdfFileHash,tapisPdfFileName))) return;
    if (!window.confirm(
      `Importer le stock actuel Tapis ?\n\nLes nouveaux produits seront créés dans la base Tapis. Les produits absents du PDF passeront à zéro. Aucune donnée Linge ne sera modifiée.\n\nFichier : ${tapisPdfFileName}\nDate : ${date}\nLignes : ${tapisPdfPreview.length}`
    )) return;
    if (!(await checkAppRateLimit('tapis_pdf_import', 2, 600))) return;
    setMessage('Import du stock Tapis et création des produits en cours...');
    const { data, error } = await supabase.rpc('admin_import_tapis_pdf_current_stock_with_history', {
      p_file_name: tapisPdfFileName,
      p_snapshot_date: date.trim(),
      p_rows: tapisPdfPreview,
    });
    if (error) {
      setMessage('Erreur import PDF Tapis : ' + error.message);
      return;
    }
    await recordImportFingerprint('tapis','pdf',tapisPdfFileHash,tapisPdfFileName);
    const designationError = await syncProductDesignations('admin_sync_tapis_product_designations', tapisPdfPreview);
    setMessage(
      designationError
        ? `PDF Tapis importé, mais échec de mise à jour des désignations : ${designationError.message}`
        : `PDF Tapis importé : ${data?.rows_updated ?? 0} quantités mises à jour et désignations synchronisées. Produits créés/actualisés : ${data?.products_created_or_refreshed ?? 0}. Références introuvables : ${data?.products_not_found ?? 0}.`
    );
    setTapisPdfPreview([]);
    setTapisPdfSearch('');
    setTapisPdfFileName('');
    await loadProducts({ force: true });
  }

  async function login(event) {
    event.preventDefault();
    setLoading(true);
    setMessage('');

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) throw error;

      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select(
          'full_name, role, is_active, preferred_language, can_view_negative_stock, can_view_zero_negative_products, can_view_requests, can_view_other_notes, preferred_theme, page_order, hidden_pages, page_permissions'
        )
        .eq('id', data.user.id)
        .single();

      if (profileError || !profile || !profile.is_active) {
        console.error('Profile diagnostic:', {
          code: profileError?.code,
          message: profileError?.message,
          details: profileError?.details,
          hint: profileError?.hint,
          profile,
        });

        setMessage(
          profileError
            ? `Erreur profil: ${profileError.message}`
            : !profile
            ? 'Profil introuvable.'
            : 'Compte inactif.'
        );

        await supabase.auth.signOut();
        return;
      }

      // Start the fixed 9-hour app session only after credentials and profile are validated.
      localStorage.setItem(APP_SESSION_STARTED_AT_KEY, String(Date.now()));
      setUser({ ...data.user, profile });
      await loadUserAppPreferences(data.user.id);
      setPageOrder(Array.isArray(profile.page_order) ? profile.page_order : []);
      setHiddenPages(Array.isArray(profile.hidden_pages) ? profile.hidden_pages : []);
      setPagePermissions(profile.page_permissions && typeof profile.page_permissions === 'object' ? profile.page_permissions : {});
      setLanguage(profile.preferred_language === 'ar' ? 'ar' : 'fr');
      setTheme(
        ['dark', 'system'].includes(profile.preferred_theme)
          ? profile.preferred_theme
          : 'light'
      );
      setActivePage(sessionStorage.getItem(APP_ACTIVE_PAGE_KEY) || (profile.role === 'admin' ? 'dashboard' : 'products'));
      await loadProducts({ force: true });
      await loadHiddenProducts();
      await loadProductPhotos();
      await loadQuantitySetting();
      await loadProductNotes();
      if (profile.role === 'admin') {
        await loadSuggestions();
        await loadAccountPermissions();
      }

      if (profile.role === 'admin') {
        await loadStockHistory();
        await loadLastImport();
      }

      if (profile.role === 'admin') await loadReplenishmentRequests();
    } catch (error) {
      setMessage('Erreur connexion : ' + error.message);
    } finally {
      setLoading(false);
    }
  }

  async function logout() {
    productCatalogCache = null;
    localStorage.removeItem(APP_SESSION_STARTED_AT_KEY);
    sessionStorage.removeItem(APP_ACTIVE_PAGE_KEY);
    await supabase.auth.signOut();
    setUser(null);
    setAuthReady(true);
    setProducts([]);
    setEmail('');
    setPassword('');
    setMessage('');
  }

  // Restore the persisted Supabase session before showing the login screen.
  useEffect(() => {
    let cancelled = false;

    async function restoreSession() {
      try {
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        const savedUser = sessionData?.session?.user;

        if (!savedUser) {
          localStorage.removeItem(APP_SESSION_STARTED_AT_KEY);
          return;
        }

        // Keep the original login time across refreshes; older sessions get a fresh start once.
        let sessionStartedAt = Number(localStorage.getItem(APP_SESSION_STARTED_AT_KEY));
        if (!Number.isFinite(sessionStartedAt) || sessionStartedAt <= 0) {
          sessionStartedAt = Date.now();
          localStorage.setItem(APP_SESSION_STARTED_AT_KEY, String(sessionStartedAt));
        }
        if (Date.now() - sessionStartedAt >= APP_SESSION_MAX_AGE_MS) {
          localStorage.removeItem(APP_SESSION_STARTED_AT_KEY);
          await supabase.auth.signOut();
          return;
        }

        const { data: profile, error: profileError } = await supabase
          .from('profiles')
          .select(
            'full_name, role, is_active, preferred_language, can_view_negative_stock, can_view_zero_negative_products, can_view_requests, can_view_other_notes, preferred_theme, page_order, hidden_pages, page_permissions'
          )
          .eq('id', savedUser.id)
          .single();

        if (profileError || !profile || !profile.is_active) {
          console.error('Session restore profile error:', profileError || 'Profile missing or inactive');
          await supabase.auth.signOut();
          return;
        }

        if (cancelled) return;
        setUser({ ...savedUser, profile });
        await loadUserAppPreferences(savedUser.id);
        setPageOrder(Array.isArray(profile.page_order) ? profile.page_order : []);
        setHiddenPages(Array.isArray(profile.hidden_pages) ? profile.hidden_pages : []);
        setPagePermissions(profile.page_permissions && typeof profile.page_permissions === 'object' ? profile.page_permissions : {});
        setLanguage(profile.preferred_language === 'ar' ? 'ar' : 'fr');
        setTheme(['dark', 'system'].includes(profile.preferred_theme) ? profile.preferred_theme : 'light');
        setActivePage(sessionStorage.getItem(APP_ACTIVE_PAGE_KEY) || (profile.role === 'admin' ? 'dashboard' : 'products'));

        await loadProducts({ force: true });
        await loadHiddenProducts();
        await loadProductPhotos();
        await loadQuantitySetting();
        await loadProductNotes();
        if (profile.role === 'admin') {
          await loadSuggestions();
          await loadAccountPermissions();
          await loadStockHistory();
          await loadLastImport();
          await loadReplenishmentRequests();
        }
      } catch (error) {
        console.error('Session restoration failed:', error);
        if (!cancelled) setMessage('تعذر استرجاع جلسة الدخول. حدّث الصفحة أو سجّل الدخول من جديد.');
      } finally {
        if (!cancelled) setAuthReady(true);
      }
    }

    restoreSession();
    return () => { cancelled = true; };
  }, []);

  // Enforce an absolute 9-hour lifetime, regardless of activity, including when the app
  // was suspended in the background and the timer fires late.
  useEffect(() => {
    if (!authReady || !user) return undefined;

    let expired = false;
    const checkSessionExpiry = async () => {
      if (expired) return;
      const startedAt = Number(localStorage.getItem(APP_SESSION_STARTED_AT_KEY));
      if (!Number.isFinite(startedAt) || startedAt <= 0) {
        localStorage.setItem(APP_SESSION_STARTED_AT_KEY, String(Date.now()));
        return;
      }
      const remaining = APP_SESSION_MAX_AGE_MS - (Date.now() - startedAt);
      if (remaining > 0) return;

      expired = true;
      localStorage.removeItem(APP_SESSION_STARTED_AT_KEY);
      await supabase.auth.signOut();
      setUser(null);
      setProducts([]);
      setEmail('');
      setPassword('');
      setMessage('انتهت جلسة الدخول بعد 9 ساعات. سجّل الدخول من جديد.');
    };

    const startedAt = Number(localStorage.getItem(APP_SESSION_STARTED_AT_KEY));
    const remaining = Number.isFinite(startedAt) && startedAt > 0
      ? Math.max(0, APP_SESSION_MAX_AGE_MS - (Date.now() - startedAt))
      : APP_SESSION_MAX_AGE_MS;
    const timeoutId = window.setTimeout(checkSessionExpiry, remaining);
    const handleResume = () => { void checkSessionExpiry(); };
    window.addEventListener('focus', handleResume);
    document.addEventListener('visibilitychange', handleResume);

    return () => {
      expired = true;
      window.clearTimeout(timeoutId);
      window.removeEventListener('focus', handleResume);
      document.removeEventListener('visibilitychange', handleResume);
    };
  }, [authReady, user?.id]);

  async function adjustStock(product) {
    if (product.catalog_source === 'tapis_products') {
      window.alert('La modification manuelle du stock Tapis sera ajoutée avec ses propres fonctions.');
      return;
    }
    const quantityInput = window.prompt(
      `الكمية الجديدة للمنتج ${product.name}:`,
      String(product.current_quantity)
    );

    if (quantityInput === null) return;

    const newQuantity = Number(quantityInput);

    if (
      quantityInput.trim() === '' ||
      !Number.isInteger(newQuantity) ||
      newQuantity < 0
    ) {
      window.alert('أدخل كمية صحيحة أكبر من أو تساوي صفر.');
      return;
    }

    const reason = window.prompt('سبب تعديل الكمية:');

    if (!reason || !reason.trim()) {
      window.alert('سبب التعديل إجباري.');
      return;
    }

    const { error } = await supabase.rpc('admin_adjust_stock', {
      p_product_ref: product.product_ref,
      p_new_quantity: newQuantity,
      p_reason: reason.trim(),
    });

    if (error) {
      setMessage('Erreur modification stock : ' + error.message);
      return;
    }

    setMessage('Quantité modifiée avec succès.');
    await loadProducts({ force: true });
  }

  async function loadProductNotes() {
    setNotesLoading(true);
    try {
      const { data, error } = await supabase
        .from('product_notes')
        .select(
          'id, author_id, product_id, note, status, created_at, products(name, product_ref)'
        )
        .order('created_at', { ascending: false });
      if (error) throw error;
      let notes = data || [];
      if (user?.profile?.role === 'admin') {
        const { data: profiles, error: profilesError } = await supabase
          .from('profiles')
          .select('id, full_name');
        if (profilesError) throw profilesError;
        const names = Object.fromEntries(
          (profiles || []).map((profile) => [
            profile.id,
            profile.full_name || 'Sans nom',
          ])
        );
        notes = notes.map((note) => ({
          ...note,
          author_name: names[note.author_id] || 'Utilisateur',
        }));
      }
      setProductNotes(notes);
    } catch (error) {
      setMessage('Erreur notes clients : ' + error.message);
    } finally {
      setNotesLoading(false);
    }
  }

  async function submitProductNote(event) {
    event.preventDefault();
    if (!noteProductId || !noteText.trim()) {
      setMessage('Choisissez un produit et saisissez une note.');
      return;
    }
    const { error } = await supabase.from('product_notes').insert({
      author_id: user.id,
      product_id: noteProductId,
      note: noteText.trim(),
      status: 'new',
    });
    if (error) {
      setMessage('Erreur envoi de la note : ' + error.message);
      return;
    }
    setNoteText('');
    setMessage('Note envoyée à l’administrateur.');
    await loadProductNotes();
  }

  async function updateProductNoteStatus(noteId, status) {
    const { error } = await supabase
      .from('product_notes')
      .update({ status })
      .eq('id', noteId);
    if (error) {
      setMessage('Erreur statut note : ' + error.message);
      return;
    }
    setMessage('Statut de la note mis à jour.');
    await loadProductNotes();
  }

  async function loadLastImport() {
    const [lingeCsv, lingePdf, tapisCsv, tapisPdf] = await Promise.all([
      supabase.from('import_batches').select('*').order('created_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('pdf_stock_imports').select('*').order('imported_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('tapis_import_batches').select('*').order('created_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('tapis_pdf_stock_imports').select('*').order('imported_at', { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (!lingeCsv.error) setLastImportBatch(lingeCsv.data || null);
    if (!lingePdf.error) setLastLingePdfImport(lingePdf.data || null);
    if (!tapisCsv.error) setLastTapisImportBatch(tapisCsv.data || null);
    if (!tapisPdf.error) setLastTapisPdfImport(tapisPdf.data || null);
  }

  function latestImportRecord(...records) {
    return records.filter(Boolean).sort((a, b) => {
      const dateA = new Date(a.imported_at || a.created_at || a.stock_date || a.snapshot_date || 0).getTime();
      const dateB = new Date(b.imported_at || b.created_at || b.stock_date || b.snapshot_date || 0).getTime();
      return dateB - dateA;
    })[0] || null;
  }

  function displayImportDate(record) {
    const value = record?.imported_at || record?.created_at || record?.stock_date || record?.snapshot_date;
    return value ? new Date(value).toLocaleString('fr-FR') : 'Aucun import trouvé';
  }

  async function loadQuantitySetting() {
    const { data, error } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', 'show_trader_quantities')
      .maybeSingle();
    if (error) {
      setMessage('Erreur paramètres : ' + error.message);
      return;
    }
    if (data?.value !== undefined && data?.value !== null)
      setShowTraderQuantities(Boolean(data.value));
  }

  async function saveQuantitySetting(value) {
    setShowTraderQuantities(value);
    const { error } = await supabase.from('app_settings').upsert(
      {
        key: 'show_trader_quantities',
        value,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'key' }
    );
    if (error) {
      setShowTraderQuantities(!value);
      setMessage('Erreur sauvegarde du paramètre : ' + error.message);
      return;
    }
    setMessage(
      value
        ? 'Les quantités exactes sont visibles pour les traders.'
        : 'Les quantités exactes sont masquées pour les traders.'
    );
  }

  async function loadAccountPermissions() {
    setPermissionsLoading(true);
    setPermissionsMessage('Chargement des comptes...');

    try {
      const { data: authData, error: authError } =
        await supabase.auth.getUser();
      if (authError) throw authError;
      if (!authData.user) throw new Error('Aucune session utilisateur active.');

      const { data, error } = await supabase
        .from('profiles')
        .select(
          'id, full_name, role, is_active, can_view_negative_stock, can_view_zero_negative_products, page_permissions'
        )
        .order('full_name', { ascending: true });

      if (error) throw error;

      const accounts = Array.isArray(data) ? data : [];
      setAccountPermissions(accounts);
      const traders = accounts.filter((account) => account.role !== 'admin');
      console.info('[Linge Stock] Permissions comptes chargées', {
        userId: authData.user.id,
        total: accounts.length,
        nonAdmin: traders.length,
        roles: accounts.map((account) => account.role),
      });

      setPermissionsMessage(
        `Résultat Supabase : ${accounts.length} profil(s), ${traders.length} compte(s) non administrateur.`
      );
      if (traders.length === 0) {
        setPermissionsMessage(
          `Supabase a renvoyé ${accounts.length} profil(s), mais aucun rôle différent de « admin ». Vérifiez le rôle exact du compte trader.`
        );
      }
    } catch (error) {
      console.error('[Linge Stock] Erreur chargement permissions', error);
      setAccountPermissions([]);
      setPermissionsMessage(
        `Erreur chargement des permissions : ${error?.message || String(error)}`
      );
    } finally {
      setPermissionsLoading(false);
    }
  }

  async function updateAccountRole(profileId, role) {
    if (!['trader', 'viewer', 'sous-admin'].includes(role)) return;
    const previous = accountPermissions.find((item) => item.id === profileId)?.role;
    setAccountPermissions((current) => current.map((item) => item.id === profileId ? { ...item, role } : item));
    setPermissionSavingId(profileId + ':role');
    try {
      const { error } = await supabase.from('profiles').update({ role }).eq('id', profileId);
      if (error) throw error;
      setPermissionsMessage('Rôle du compte mis à jour : ' + role);
    } catch (error) {
      setAccountPermissions((current) => current.map((item) => item.id === profileId ? { ...item, role: previous } : item));
      setPermissionsMessage('Erreur changement de rôle : ' + error.message);
    } finally {
      setPermissionSavingId('');
    }
  }

  async function updateAccountPermission(profileId, field, value) {
    const allowedFields = [
      'can_view_negative_stock',
      'can_view_zero_negative_products',
    ];
    if (!allowedFields.includes(field)) return;
    setPermissionSavingId(profileId + ':' + field);
    const previous = accountPermissions.find((item) => item.id === profileId)?.[
      field
    ];
    setAccountPermissions((current) =>
      current.map((item) =>
        item.id === profileId ? { ...item, [field]: value } : item
      )
    );
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ [field]: value })
        .eq('id', profileId);
      if (error) throw error;

      const { data: saved, error: verifyError } = await supabase
        .from('profiles')
        .select('id, can_view_negative_stock, can_view_zero_negative_products')
        .eq('id', profileId)
        .single();

      if (verifyError) throw verifyError;

      setAccountPermissions((current) =>
        current.map((item) =>
          item.id === profileId ? { ...item, ...saved } : item
        )
      );

      setPermissionsMessage(
        `Enregistré. Stocks négatifs : ${
          saved.can_view_negative_stock ? 'Oui' : 'Non'
        } | Europ Arina : ${
          saved.can_view_zero_negative_products ? 'Oui' : 'Non'
        }`
      );
    } catch (error) {
      setPermissionsMessage('Erreur sauvegarde : ' + error.message);
      setAccountPermissions((current) =>
        current.map((item) =>
          item.id === profileId ? { ...item, [field]: previous } : item
        )
      );
      setMessage('Erreur sauvegarde permission : ' + error.message);
    } finally {
      setPermissionSavingId('');
    }
  }

  async function loadSuggestions() {
    setSuggestionsLoading(true);
    const { data, error } = await supabase
      .from('user_suggestions')
      .select('id, author_id, title, body, created_at')
      .order('created_at', { ascending: false });
    if (error) setMessage('Erreur suggestions : ' + error.message);
    else {
      const { data: profiles } = await supabase
        .from('profiles')
        .select('id, full_name');
      const names = Object.fromEntries(
        (profiles || []).map((p) => [p.id, p.full_name || 'Utilisateur'])
      );
      setSuggestions(
        (data || []).map((item) => ({
          ...item,
          author_name: names[item.author_id] || 'Utilisateur',
        }))
      );
    }
    setSuggestionsLoading(false);
  }

  async function submitSuggestion(event) {
    event.preventDefault();
    if (!suggestionTitle.trim() || !suggestionBody.trim()) {
      setMessage('Saisissez un titre et le contenu de votre suggestion.');
      return;
    }
    const { error } = await supabase.from('user_suggestions').insert({
      author_id: user.id,
      title: suggestionTitle.trim(),
      body: suggestionBody.trim(),
    });
    if (error) {
      setMessage('Erreur suggestion : ' + error.message);
      return;
    }
    setSuggestionTitle('');
    setSuggestionBody('');
    setMessage('Suggestion envoyée à l’administrateur. Elle reste privée.');
  }

  async function deleteSuggestion(id) {
    if (!window.confirm('Supprimer définitivement cette suggestion ?')) return;
    const { error } = await supabase
      .from('user_suggestions')
      .delete()
      .eq('id', id);
    if (error) {
      setMessage('Erreur suppression : ' + error.message);
      return;
    }
    setSuggestions((current) => current.filter((item) => item.id !== id));
    setMessage('Suggestion supprimée.');
  }

  const defaultDashboardPages = ['products','analysis','sales','labels','photos','requests'];

  async function loadUserAppPreferences(userId) {
    if (!userId) return;
    const { data, error } = await supabase.from('user_app_preferences').select('accent_color, dashboard_pages, dashboard_layout').eq('user_id', userId).maybeSingle();
    if (error) { setMessage('Erreur chargement des préférences : ' + error.message); return; }
    setAccentColor(/^#[0-9A-Fa-f]{6}$/.test(data?.accent_color || '') ? data.accent_color : '#607A9B');
    setDashboardPages(Array.isArray(data?.dashboard_pages) ? data.dashboard_pages : [...defaultDashboardPages]);
    const savedLayout = data?.dashboard_layout;
    setDashboardLayout(savedLayout && Array.isArray(savedLayout.cards) && Array.isArray(savedLayout.order) ? savedLayout : defaultDashboardLayout);
  }

  async function saveAccentColor(nextColor) {
    if (!/^#[0-9A-Fa-f]{6}$/.test(nextColor || '') || !user?.id) return;
    const previous = accentColor;
    setAccentColor(nextColor);
    const { error } = await supabase.from('user_app_preferences').upsert({ user_id: user.id, accent_color: nextColor, dashboard_pages: dashboardPages, dashboard_layout: dashboardLayout, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    if (error) { setAccentColor(previous); setMessage('Erreur sauvegarde couleur : ' + error.message); return; }
    setMessage('Votre couleur est enregistrée dans votre compte.');
  }

  async function saveDashboardPages(nextPages) {
    if (!user?.id) return;
    const previous = dashboardPages;
    setDashboardPages(nextPages);
    const { error } = await supabase.from('user_app_preferences').upsert({ user_id: user.id, accent_color: accentColor, dashboard_pages: nextPages, dashboard_layout: dashboardLayout, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    if (error) { setDashboardPages(previous); setMessage('Erreur sauvegarde du tableau de bord : ' + error.message); return; }
    setMessage('Les raccourcis du tableau de bord sont enregistrés.');
  }

  async function saveDashboardLayout(nextLayout) {
    if (!user?.id) return;
    const previous = dashboardLayout;
    setDashboardLayout(nextLayout);
    const { error } = await supabase.from('user_app_preferences').upsert({
      user_id: user.id, accent_color: accentColor, dashboard_pages: dashboardPages,
      dashboard_layout: nextLayout, updated_at: new Date().toISOString()
    }, { onConflict: 'user_id' });
    if (error) { setDashboardLayout(previous); setMessage('Erreur sauvegarde du tableau de bord : ' + error.message); return; }
    setMessage('Votre tableau de bord personnalisé est enregistré.');
  }

  function moveDashboardCard(dragId, targetId) {
    if (!dragId || !targetId || dragId === targetId) return;
    const order = [...dashboardLayout.order];
    const from = order.indexOf(dragId);
    const to = order.indexOf(targetId);
    if (from < 0 || to < 0) return;
    order.splice(from, 1);
    order.splice(to, 0, dragId);
    saveDashboardLayout({ ...dashboardLayout, order });
  }

  async function saveThemeSetting(nextTheme) {
    const previous = theme;
    setTheme(nextTheme);
    const { error } = await supabase.rpc('set_my_preferred_theme', { p_theme: nextTheme });
    if (error) {
      setTheme(previous);
      setMessage('Erreur sauvegarde du thème : ' + error.message);
      return;
    }
    setUser((current) =>
      current
        ? {
            ...current,
            profile: { ...current.profile, preferred_theme: nextTheme },
          }
        : current
    );
    setMessage('Thème enregistré dans votre compte.');
  }

  async function loadProductPhotos() {
    const { data, error } = await supabase
      .from('product_photos')
      .select(
        'id, product_id, storage_path, photo_url, created_at, updated_at, deleted_at, deleted_by'
      )
      .is('deleted_at', null);
    if (error) {
      setMessage(
        'Erreur photos : ' +
          error.message +
          '. Vérifiez la configuration des photos.'
      );
      return;
    }
    setProductPhotos(data || []);
    if (isAdmin) await loadDeletedProductPhotos();
  }

  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Impossible de lire la photo.'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('Format image non reconnu.'));
        image.onload = async () => {
          try {
            let width = image.width;
            let height = image.height;
            const maxDimension = 1600;
            if (width > maxDimension || height > maxDimension) {
              const ratio = Math.min(
                maxDimension / width,
                maxDimension / height
              );
              width = Math.round(width * ratio);
              height = Math.round(height * ratio);
            }
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            if (!ctx)
              throw new Error(
                'Compression image non disponible dans ce navigateur.'
              );
            let quality = 0.84;
            let blob = null;
            for (let attempt = 0; attempt < 9; attempt += 1) {
              canvas.width = width;
              canvas.height = height;
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, width, height);
              ctx.drawImage(image, 0, 0, width, height);
              blob = await new Promise((res) =>
                canvas.toBlob(res, 'image/jpeg', quality)
              );
              if (blob && blob.size <= 1024 * 1024) break;
              if (quality > 0.55) quality -= 0.08;
              else {
                width = Math.max(500, Math.round(width * 0.85));
                height = Math.max(500, Math.round(height * 0.85));
                quality = 0.78;
              }
            }
            if (!blob) throw new Error('Échec de compression de la photo.');
            if (blob.size > 1024 * 1024)
              throw new Error(
                'La photo reste supérieure à 1 Mo après compression. Essayez une autre photo.'
              );
            resolve(blob);
          } catch (error) {
            reject(error);
          }
        };
        image.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function uploadProductPhoto(file, product) {
    if (user?.profile?.role !== 'admin') { window.alert('Seul l’administrateur peut gérer les photos.'); return; }
    if (!file || !product?.id) return;
    setPhotoUploading(true);
    try {
      const blob = await compressImage(file);
      const safeRef = String(product.product_ref || product.id).replace(/[^a-zA-Z0-9_-]/g, '_');
      const path = `${safeRef}.jpg`;
      const { error: uploadError } = await supabase.storage.from('product-photos').upload(path, blob, { contentType: 'image/jpeg', upsert: true });
      if (uploadError) throw uploadError;
      const { data: urlData } = supabase.storage.from('product-photos').getPublicUrl(path);
      const photoUrl = `${urlData.publicUrl}${urlData.publicUrl.includes('?') ? '&' : '?'}v=${Date.now()}`;
      const { error: saveError } = await supabase.from('product_photos').upsert({ product_id: product.id, storage_path: path, photo_url: photoUrl, deleted_at: null, deleted_by: null, updated_at: new Date().toISOString() }, { onConflict: 'product_id' });
      if (saveError) throw saveError;
      setMessage(`Photo enregistrée pour ${product.name} (${Math.round(blob.size / 1024)} Ko).`);
      await loadProductPhotos();
    } catch (error) { setMessage('Erreur photo : ' + (error?.message || String(error))); }
    finally { setPhotoUploading(false); }
  }

  async function deleteProductPhoto(photoOrProduct) {
    if (!isAdmin) return;
    const productId = photoOrProduct.product_id || photoOrProduct.id;
    const photo = productPhotos.find(item => item.product_id === productId);
    if (!photo) return;
    if (!window.confirm('Déplacer cette photo vers la corbeille ? Vous pourrez la restaurer ensuite.')) return;
    const { error } = await supabase.from('product_photos').update({ deleted_at: new Date().toISOString(), deleted_by: user.id, updated_at: new Date().toISOString() }).eq('product_id', productId);
    if (error) { setMessage('Erreur suppression photo : ' + error.message); return; }
    setMessage('Photo déplacée vers la corbeille. Elle reste récupérable.');
    await loadProductPhotos();
  }

  async function loadDeletedProductPhotos() {
    if (!isAdmin) return;
    const { data, error } = await supabase.from('product_photos').select('id, product_id, storage_path, photo_url, created_at, updated_at, deleted_at, deleted_by').not('deleted_at', 'is', null).order('deleted_at', { ascending: false });
    if (error) { setMessage('Erreur corbeille photos : ' + error.message); return; }
    setDeletedProductPhotos(data || []);
  }

  async function restoreProductPhoto(photo) {
    if (!isAdmin || !photo?.id) return;
    const { error } = await supabase.from('product_photos').update({ deleted_at: null, deleted_by: null, updated_at: new Date().toISOString() }).eq('id', photo.id);
    if (error) { setMessage('Erreur restauration photo : ' + error.message); return; }
    setMessage('Photo restaurée avec succès.');
    await loadProductPhotos();
    await loadDeletedProductPhotos();
  }

  async function permanentlyDeleteProductPhoto(photo) {
    if (!isAdmin || !photo?.id) return;
    if (!window.confirm('Suppression définitive : cette action ne peut pas être annulée. Continuer ?')) return;
    if (window.prompt('Pour confirmer, écrivez SUPPRIMER') !== 'SUPPRIMER') { setMessage('Suppression définitive annulée.'); return; }
    try {
      if (photo.storage_path) {
        const { error: storageError } = await supabase.storage.from('product-photos').remove([photo.storage_path]);
        if (storageError) throw storageError;
      }
      const { error } = await supabase.from('product_photos').delete().eq('id', photo.id);
      if (error) throw error;
      setMessage('Photo supprimée définitivement.');
      await loadDeletedProductPhotos();
    } catch (error) { setMessage('Erreur suppression définitive : ' + error.message); }
  }

  async function saveProductPhoto() {
    if (!photoProductId || !photoFile) {
      window.alert('Choisissez un produit et une photo.');
      return;
    }
    if (user?.profile?.role !== 'admin') {
      window.alert('Seul l’administrateur peut ajouter une photo.');
      return;
    }
    setPhotoUploading(true);
    setMessage('Compression et enregistrement de la photo…');
    try {
      const blob = await compressImage(photoFile);
      const product =
        products.find((item) => item.id === photoProductId) ||
        hiddenProducts.find((item) => item.id === photoProductId);
      const safeRef = String(product?.product_ref || photoProductId).replace(
        /[^a-zA-Z0-9_-]/g,
        '_'
      );
      const path = `${safeRef}.jpg`;
      const { error: uploadError } = await supabase.storage
        .from('product-photos')
        .upload(path, blob, { contentType: 'image/jpeg', upsert: true });
      if (uploadError) throw uploadError;
      const { data: urlData } = supabase.storage
        .from('product-photos')
        .getPublicUrl(path);
      const photoUrl = `${urlData.publicUrl}${
        urlData.publicUrl.includes('?') ? '&' : '?'
      }v=${Date.now()}`;
      const { error: saveError } = await supabase.from('product_photos').upsert(
        {
          product_id: photoProductId,
          storage_path: path,
          photo_url: photoUrl,
          deleted_at: null,
          deleted_by: null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'product_id' }
      );
      if (saveError) throw saveError;
      setMessage(`Photo enregistrée (${(blob.size / 1024).toFixed(0)} Ko).`);
      setPhotoFile(null);
      const input = document.getElementById('product-photo-input');
      if (input) input.value = '';
      await loadProductPhotos();
    } catch (error) {
      setMessage('Erreur photo : ' + (error?.message || String(error)));
    } finally {
      setPhotoUploading(false);
    }
  }

  function photoFor(productId) {
    return (
      productPhotos.find((photo) => photo.product_id === productId)
        ?.photo_url || ''
    );
  }

  async function savePagePreferences(nextOrder, nextHidden) {
    setPageOrder(nextOrder); setHiddenPages(nextHidden);
    const { error } = await supabase.rpc('set_my_page_preferences', { p_page_order: nextOrder, p_hidden_pages: nextHidden });
    if (error) { setMessage('Erreur sauvegarde des pages : ' + error.message); return; }
    setUser((current)=>current ? {...current,profile:{...current.profile,page_order:nextOrder,hidden_pages:nextHidden}} : current);
    setMessage('Ordre et visibilité des pages enregistrés.');
  }

  async function savePagePermission(profileId, pageId, allowed) {
    const account = accountPermissions.find((x)=>x.id===profileId);
    const next = {...(account?.page_permissions || {}), [pageId]: allowed};
    setAccountPermissions((cur)=>cur.map((x)=>x.id===profileId?{...x,page_permissions:next}:x));
    const {error}=await supabase.from('profiles').update({page_permissions:next}).eq('id',profileId);
    if(error){setPermissionsMessage('Erreur permission section : '+error.message);return;}
    setPermissionsMessage('Permission de section enregistrée.');
  }


  async function loadPrintSettings() {
    const { data, error } = await supabase.from('app_print_settings').select('invoice_width_cm, invoice_height_cm, label_width_cm, label_height_cm').eq('id', 1).maybeSingle();
    if (error) {
      setPrintSettingsMessage('Réglages PDF non chargés : exécutez d’abord le SQL fourni. Les valeurs par défaut restent utilisables.');
      return;
    }
    if (data) setPrintSettings({ invoice_width_cm: Number(data.invoice_width_cm) || 10, invoice_height_cm: Number(data.invoice_height_cm) || 15, label_width_cm: Number(data.label_width_cm) || 5, label_height_cm: Number(data.label_height_cm) || 3 });
    setPrintSettingsMessage('');
  }

  async function savePrintSettings() {
    if (!isAdmin) return;
    const values = Object.fromEntries(Object.entries(printSettings).map(([key, value]) => [key, Number(value)]));
    if (Object.values(values).some((value) => !Number.isFinite(value) || value <= 0 || value > 100)) {
      setPrintSettingsMessage('Les dimensions doivent être comprises entre 0,1 et 100 cm.');
      return;
    }
    const { error } = await supabase.from('app_print_settings').upsert({ id: 1, ...values, updated_by: user.id, updated_at: new Date().toISOString() });
    if (error) {
      setPrintSettingsMessage('Erreur sauvegarde : ' + error.message + '. Vérifiez que le SQL des réglages a été exécuté.');
      return;
    }
    setPrintSettingsMessage('Dimensions enregistrées pour tous les comptes autorisés.');
  }

  function addSalesLine(productOrId = salesProductId, requestedQuantity = 1) {
    const product = productOrId && typeof productOrId === 'object'
      ? productOrId
      : catalogProducts.find((item) => String(item.id) === String(productOrId));
    const quantity = Number(requestedQuantity);
    if (!product) { window.alert('Choisissez un produit dans les résultats de recherche.'); return; }
    if (!Number.isFinite(quantity) || quantity <= 0) { window.alert('Saisissez une quantité supérieure à zéro.'); return; }
    const key = `${product.catalog_source}:${product.id}`;
    setSalesLines((current) => {
      const existing = current.find((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source);
      return existing ? current.map((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source ? { ...line, quantity: Number(line.quantity) + quantity } : line) : [...current, { ...product, quantity }];
    });
    setSalesAddQuantities((current) => ({ ...current, [key]: '1' }));
    setSalesProductId('');
  }

  const salesTotal = salesLines.reduce((sum, line) => sum + Number(line.quantity || 0) * Number(line.wholesale_price || 0), 0);

  async function deleteSavedPdfDocument(documentId) {
    if (!documentId || !window.confirm('Supprimer définitivement ce document de l’historique ?')) return;
    const { error } = await supabase.from('app_pdf_documents').delete().eq('id', documentId);
    if (error) {
      setMessage('Erreur suppression du document : ' + error.message);
      return;
    }
    setSavedPdfDocuments((current) => current.filter((document) => document.id !== documentId));
    setMessage('Document supprimé de l’historique.');
  }

  async function deleteSelectedPdfDocuments(docType, selectedIds, setSelectedIds) {
    const ids = [...new Set(selectedIds || [])];
    if (!ids.length) { window.alert('Sélectionnez au moins un document.'); return; }
    if (!window.confirm(`Supprimer définitivement les ${ids.length} document(s) sélectionné(s) ?`)) return;
    const { error } = await supabase.from('app_pdf_documents').delete().in('id', ids).eq('doc_type', docType);
    if (error) {
      setMessage('Erreur suppression des documents : ' + error.message);
      return;
    }
    setSavedPdfDocuments((current) => current.filter((document) => !ids.includes(document.id)));
    setSelectedIds([]);
    setMessage(`${ids.length} document(s) supprimé(s) de l’historique.`);
  }

  async function loadSavedPdfDocuments() {
    setDocumentsLoading(true);
    const { data, error } = await supabase
      .from('app_pdf_documents')
      .select('id, doc_type, title, customer_name, document_date, items, total, created_by, created_at')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) {
      setMessage('Erreur historique PDF : ' + error.message + '. Vérifiez que la migration des documents PDF a été exécutée.');
      setDocumentsLoading(false);
      return;
    }
    setSavedPdfDocuments(data || []);
    setDocumentsLoading(false);
  }

  function addLabelLine(product, requestedQuantity = 1) {
    if (!product) return;
    const quantity = Math.floor(Number(requestedQuantity));
    if (!Number.isFinite(quantity) || quantity <= 0) { window.alert('Saisissez un nombre d’étiquettes supérieur à zéro.'); return; }
    const key = `${product.catalog_source}:${product.id}`;
    setLabelLines((current) => {
      const existing = current.find((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source);
      if (existing) {
        return current.map((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source
          ? { ...line, quantity: Math.min(500, Number(line.quantity || 0) + quantity) }
          : line);
      }
      return [...current, { ...product, quantity: Math.min(500, quantity) }];
    });
    setLabelAddQuantities((current) => ({ ...current, [key]: '1' }));
  }

  function addBarcodeLine(product, requestedQuantity = 1) {
    if (!product) return;
    if (!String(product.reference_1 || '').trim()) { window.alert('Ce produit ne possède pas de REFERENCE 1.'); return; }
    const quantity = Math.floor(Number(requestedQuantity));
    if (!Number.isFinite(quantity) || quantity <= 0) { window.alert('Saisissez un nombre d’étiquettes supérieur à zéro.'); return; }
    setBarcodeLines((current) => {
      const exists = current.some((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source);
      return exists ? current.map((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source ? { ...line, quantity: Math.min(500, Number(line.quantity || 0) + quantity) } : line) : [...current, { ...product, quantity: Math.min(500, quantity) }];
    });
    setBarcodeAddQuantities((current) => ({ ...current, [`${product.catalog_source}:${product.id}`]: '1' }));
  }
  function updateBarcodeLineQuantity(product, value) {
    const quantity = value === '' ? '' : Math.max(1, Math.min(500, Math.floor(Number(value) || 1)));
    setBarcodeLines((current) => current.map((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source ? { ...line, quantity } : line));
  }
  async function makeBarcodePdf() {
    if (pdfBusy) return;
    const chosen = barcodeLines.filter((line) => Number(line.quantity) > 0);
    const totalLabels = chosen.reduce((sum, line) => sum + Math.floor(Number(line.quantity)), 0);
    if (!totalLabels) { window.alert('Choisissez au moins un produit et un nombre d’étiquettes.'); return; }
    if (totalLabels > 500) { window.alert('Limite de sécurité : 500 étiquettes par PDF.'); return; }
    const missing = chosen.find((line) => !/^\d{1,41}$/.test(String(line.reference_1 || '').trim()));
    if (missing) { window.alert('REFERENCE 1 manquante ou invalide pour : ' + missing.name); return; }
    setPdfBusy(true);
    try {
      const { jsPDF } = await import('jspdf');
      const width = Number(printSettings.label_width_cm) * 10, height = Number(printSettings.label_height_cm) * 10;
      const doc = new jsPDF({ orientation: width > height ? 'landscape' : 'portrait', unit: 'mm', format: [width, height] });
      let pageIndex = 0;
      for (const product of chosen) {
        const qr = makeReferenceQrDataUrl(product.reference_1);
        for (let copy = 0; copy < Math.floor(Number(product.quantity)); copy++) {
          if (pageIndex++) doc.addPage([width, height], width > height ? 'landscape' : 'portrait');
          const margin = 1.5, qrSize = Math.max(8, Math.min(height - margin * 2, width * 0.48));
          doc.addImage(qr, 'PNG', margin, (height - qrSize) / 2, qrSize, qrSize);
          const textX = margin + qrSize + 2, textWidth = Math.max(5, width - textX - margin);
          const fontSize = Math.max(6, Math.min(10, textWidth / 4.5));
          doc.setFont('helvetica', 'bold'); doc.setFontSize(fontSize);
          const nameLines = doc.splitTextToSize(String(product.name || ''), textWidth).slice(0, 4);
          const lineHeight = fontSize * 0.42, textY = (height - nameLines.length * lineHeight) / 2 + lineHeight * 0.75;
          doc.text(nameLines, textX, textY, { lineHeightFactor: 1.05 });
        }
      }
      doc.save('codes-QR-' + new Date().toISOString().slice(0, 10) + '.pdf');
      setMessage(`PDF QR téléchargé : ${totalLabels} étiquette(s). Le QR contient REFERENCE 1.`);
    } catch (error) { window.alert('Erreur création PDF QR : ' + (error?.message || error)); }
    finally { setPdfBusy(false); }
  }

  function couloirTsplText(value) {
    return String(value || '').replace(/\\s+/g, ' ').trim();
  }

  function makeCouloirTspl(product, widthMm, heightMm, copies = 1) {
    // Render the same Helvetica styles and point sizes as the existing Prix couloir PDF.
    // Raster output preserves bold/italic, which the printer's built-in bitmap fonts cannot.
    const dpiScale = 203 / 25.4;
    const width = Math.round(widthMm * dpiScale);
    const height = Math.round(heightMm * dpiScale);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Impossible de préparer le texte pour l’imprimante.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    const mm = value => value * dpiScale;
    const data = getCouloirLabelData(product);
    const center = width / 2;

    // Boutique: Helvetica normal, 12 pt (same as the PDF).
    ctx.font = 'normal 12pt Helvetica, Arial, sans-serif';
    ctx.fillText('Africha Shop Hamiz', center, mm(5.2), width - mm(4));

    // Product designation: Helvetica bold, 25 pt, maximum two lines (same as the PDF).
    ctx.font = 'bold 25pt Helvetica, Arial, sans-serif';
    const nameLines = [];
    const words = couloirTsplText(product.name).split(' ').filter(Boolean);
    let line = '';
    for (const word of words) {
      const candidate = line ? line + ' ' + word : word;
      if (line && ctx.measureText(candidate).width > width - mm(12)) {
        nameLines.push(line);
        line = word;
      } else line = candidate;
    }
    if (line) nameLines.push(line);
    const visibleNameLines = nameLines.slice(0, 2);
    const nameStartY = visibleNameLines.length > 1 ? mm(15) : mm(19);
    visibleNameLines.forEach((value, index) => {
      ctx.fillText(value, center, nameStartY + index * mm(8.5), width - mm(10));
    });

    // Width: Helvetica normal, 14 pt (same as the PDF).
    ctx.font = 'normal 14pt Helvetica, Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('LARGEUR : ' + data.width + ' mm', mm(8), mm(34), width - mm(12));

    // Price: Helvetica bold italic, starts at 60 pt and shrinks only if needed,
    // using the same 92 mm maximum width as the original PDF.
    const priceText = 'PRIX : ' + data.price + ' DA / m';
    let priceFontSize = 60;
    ctx.textAlign = 'center';
    while (priceFontSize > 30) {
      ctx.font = 'italic bold ' + priceFontSize + 'pt Helvetica, Arial, sans-serif';
      if (ctx.measureText(priceText).width <= mm(92)) break;
      priceFontSize -= 1;
    }
    ctx.font = 'italic bold ' + priceFontSize + 'pt Helvetica, Arial, sans-serif';
    ctx.fillText(priceText, center, mm(49), width - mm(8));

    // Social footer: Helvetica normal, 12 pt (same as the PDF).
    ctx.font = 'normal 12pt Helvetica, Arial, sans-serif';
    ctx.fillText('FB/ INSTA : AFRICHA SHOP', center, mm(58), width - mm(4));

    const image = ctx.getImageData(0, 0, width, height).data;
    const rowBytes = Math.ceil(width / 8);
    const bitmap = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4;
        const luminance = image[offset] * 0.299 + image[offset + 1] * 0.587 + image[offset + 2] * 0.114;
        if (luminance < 160) bitmap[y * rowBytes + Math.floor(x / 8)] |= (0x80 >> (x % 8));
      }
    }

    const encoder = new TextEncoder();
    const header = encoder.encode(
      `SIZE ${widthMm} mm,${heightMm} mm\r\nGAP 2 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\nBITMAP 0,0,${rowBytes},${height},0,`
    );
    const footer = encoder.encode(`\r\nPRINT ${copies},1\r\n`);
    const output = new Uint8Array(header.length + bitmap.length + footer.length);
    output.set(header, 0);
    output.set(bitmap, header.length);
    output.set(footer, header.length + bitmap.length);
    return output;
  }

  async function sendCouloirToPrinter(characteristic, bytes) {
    // Match the proven Inventaire BLE protocol: ATT-safe 20-byte packets.
    // Acknowledged writes ensure the raster reaches the printer before PRINT.
    const canWriteWithResponse =
      characteristic.properties.write &&
      typeof characteristic.writeValueWithResponse === 'function';
    const canWriteWithoutResponse =
      characteristic.properties.writeWithoutResponse &&
      typeof characteristic.writeValueWithoutResponse === 'function';
    if (!canWriteWithResponse && !canWriteWithoutResponse) {
      throw new Error('Le canal Bluetooth ne permet pas l’écriture TSPL.');
    }

    const chunkSize = 20;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.slice(offset, offset + chunkSize);
      if (canWriteWithResponse) {
        let timeoutId;
        try {
          await Promise.race([
            characteristic.writeValueWithResponse(chunk),
            new Promise((_, reject) => {
              timeoutId = window.setTimeout(
                () => reject(new Error('Délai Bluetooth dépassé. Déconnectez puis reconnectez l’imprimante.')),
                12000
              );
            }),
          ]);
        } finally {
          if (timeoutId) window.clearTimeout(timeoutId);
        }
      } else {
        await characteristic.writeValueWithoutResponse(chunk);
        await new Promise(resolve => window.setTimeout(resolve, 8));
      }
    }
  }
  async function connectCouloirPrinter() {
    if (!navigator.bluetooth) {
      showToast('Web Bluetooth indisponible. Ouvrez le site HTTPS avec Chrome sur Android.');
      return;
    }
    setCouloirPrinterBusy(true);
    try {
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ namePrefix: '4B-2044PA' }],
        optionalServices: ['0000fff0-0000-1000-8000-00805f9b34fb'],
      });
      couloirPrinterDeviceRef.current = device;
      device.addEventListener('gattserverdisconnected', () => {
        couloirPrinterCharacteristicRef.current = null;
        setCouloirPrinterConnected(false);
        showToast('Imprimante Bluetooth déconnectée.');
      });
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService('0000fff0-0000-1000-8000-00805f9b34fb');
      const characteristic = await service.getCharacteristic('0000fff2-0000-1000-8000-00805f9b34fb');
      if (!characteristic.properties.write && !characteristic.properties.writeWithoutResponse) {
        throw new Error('La caractéristique FFF2 ne permet pas l’écriture.');
      }
      couloirPrinterCharacteristicRef.current = characteristic;
      setCouloirPrinterConnected(true);
      showToast('Imprimante connectée : ' + (device.name || '4B-2044PA'));
    } catch (error) {
      couloirPrinterCharacteristicRef.current = null;
      setCouloirPrinterConnected(false);
      showToast('Connexion imprimante impossible : ' + (error?.message || 'erreur inconnue'));
    } finally {
      setCouloirPrinterBusy(false);
    }
  }

  async function printCouloirProduct(product, requestedQuantity = 1) {
    const key = `${product.catalog_source || 'products'}:${product.id}`;
    const quantity = Math.floor(Number(requestedQuantity));
    const width = Number(couloirPaperWidth);
    const height = Number(couloirPaperHeight);
    if (!couloirPrinterCharacteristicRef.current) {
      showToast('Connectez d’abord l’imprimante Bluetooth.');
      return;
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 20 || height < 20 || width > 200 || height > 200) {
      showToast('Les dimensions du papier doivent être comprises entre 20 et 200 mm.');
      return;
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 500) {
      showToast('Indiquez un nombre d’étiquettes entre 1 et 500.');
      return;
    }
    const data = getCouloirLabelData(product);
    if (!data.width || !data.price) {
      showToast('LARGEUR ou PRIX introuvable dans la désignation/DETAIL de : ' + product.name);
      return;
    }

    // Capture the current settings and printer, then append this job to one shared FIFO.
    const characteristic = couloirPrinterCharacteristicRef.current;
    const job = async () => {
      setCouloirPrintBusyKey(key);
      showToast('Impression en cours : ' + product.name);
      try {
        if (!characteristic || !characteristic.service?.device?.gatt?.connected ||
            characteristic !== couloirPrinterCharacteristicRef.current) {
          throw new Error('Connexion Bluetooth interrompue. Reconnectez l’imprimante.');
        }
        const bytes = makeCouloirTspl(product, width, height, quantity);
        await sendCouloirToPrinter(characteristic, bytes);
        showToast('Données transmises à l’imprimante : ' + product.name + ' — ' + quantity + ' exemplaire(s).');
      } catch (error) {
        showToast('Impression Prix couloir impossible : ' + (error?.message || 'erreur inconnue'));
      } finally {
        setCouloirPrintBusyKey('');
      }
    };

    const queuedJob = couloirPrintQueueRef.current.catch(() => {}).then(job);
    couloirPrintQueueRef.current = queuedJob.catch(() => {});
    await queuedJob;
  }

  function addCouloirLine(product, requestedQuantity = 1) {
    if (!product) return;
    const quantity = Math.floor(Number(requestedQuantity));
    if (!Number.isFinite(quantity) || quantity <= 0) { window.alert('Saisissez un nombre d’étiquettes supérieur à zéro.'); return; }
    setCouloirLines((current) => {
      const exists = current.find((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source);
      return exists ? current.map((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source ? { ...line, quantity: Math.min(500, Number(line.quantity || 0) + quantity) } : line) : [...current, { ...product, quantity: Math.min(500, quantity) }];
    });
  }
  function updateCouloirLineQuantity(product, value) {
    const quantity = value === '' ? '' : Math.max(1, Math.min(500, Math.floor(Number(value) || 1)));
    setCouloirLines((current) => current.map((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source ? { ...line, quantity } : line));
  }
  function getCouloirLabelData(product) {
    const words = String(product.name || '').trim().split(/\s+/);
    // La largeur est la première valeur numérique située après le mot COULOIR
    // (ex. « COULOIR ESPLANA 83 AU ML » ou « COULOIR 0 NOMADE … »).
    const couloirIndex = words.findIndex((word) => /^COULOIR$/i.test(word));
    const width = couloirIndex >= 0
      ? (words.slice(couloirIndex + 1).find((word) => /^\d+(?:[.,]\d+)?$/.test(word)) || '')
      : '';
    // Le prix de l'étiquette Prix couloir est le Prix de détail du produit.
    const retailPrice = product.retail_price;
    const price = retailPrice == null || String(retailPrice).trim() === '' ? '' : String(retailPrice).trim();
    return { width, price };
  }
  async function makeCouloirPdf() {
    if (pdfBusy) return;
    const chosen = couloirLines.filter((line) => Number(line.quantity) > 0);
    const total = chosen.reduce((sum, line) => sum + Math.floor(Number(line.quantity)), 0);
    if (!total) { window.alert('Choisissez au moins un produit et un nombre d’étiquettes.'); return; }
    if (total > 500) { window.alert('Limite de sécurité : 500 étiquettes par PDF.'); return; }
    const missing = chosen.find((line) => { const data = getCouloirLabelData(line); return !data.width || !data.price; });
    if (missing) { window.alert('LARGEUR ou PRIX introuvable dans la désignation/DETAIL de : ' + missing.name); return; }
    setPdfBusy(true);
    try {
      const { jsPDF } = await import('jspdf');
      const width = 100, height = 100;
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [width, height] });
      let page = 0;
      for (const product of chosen) {
        const data = getCouloirLabelData(product);
        for (let copy = 0; copy < Math.floor(Number(product.quantity)); copy++) {
          if (page++) doc.addPage([width, height], 'portrait');
          // Nom de la boutique tout en haut de l'étiquette.
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(12);
          doc.text('Africha Shop Hamiz', 50, 8, { align: 'center' });

          // Désignation sur deux lignes maximum, centrée, avec une taille fixe de 25 pt.
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(25);
          const nameText = String(product.name || '');
          const nameLines = doc.splitTextToSize(nameText, 88).slice(0, 2);
          doc.text(nameLines, 50, 30, { align: 'center', lineHeightFactor: 1.0 });

          // Largeur : taille réduite pour rester visuellement sous la désignation.
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(14);
          doc.text('LARGEUR : ' + data.width + ' mm', 8, 60);

          // Prix : 5 fois la taille initiale (60 pt), gras et italique.
          const priceText = 'PRIX : ' + data.price + ' DA / m';
          doc.setFont('helvetica', 'bolditalic');
          let priceFontSize = 60;
          doc.setFontSize(priceFontSize);
          while (doc.getTextWidth(priceText) > 92 && priceFontSize > 30) {
            priceFontSize -= 1;
            doc.setFontSize(priceFontSize);
          }
          doc.text(priceText, 50, 79, { align: 'center' });

          // Mention des réseaux sociaux en bas, à la taille du nom de la boutique.
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(12);
          doc.text('FB/ INSTA : AFRICHA SHOP', 50, 97, { align: 'center' });
        }
      }
      // Téléchargement direct via Blob : évite l'ouverture d'une page PDF vide sur mobile.
      const pdfBlob = doc.output('blob');
      const pdfUrl = URL.createObjectURL(pdfBlob);
      const downloadLink = document.createElement('a');
      downloadLink.href = pdfUrl;
      downloadLink.download = 'prix-couloir-' + new Date().toISOString().slice(0, 10) + '.pdf';
      downloadLink.style.display = 'none';
      document.body.appendChild(downloadLink);
      downloadLink.click();
      downloadLink.remove();
      window.setTimeout(() => URL.revokeObjectURL(pdfUrl), 60000);
      setMessage('PDF Prix couloir prêt au téléchargement : ' + total + ' étiquette(s).');
    } catch (error) { window.alert('Erreur création PDF Prix couloir : ' + (error?.message || error)); }
    finally { setPdfBusy(false); }
  }


  function addMoquetteLine(product, requestedQuantity = 1) {
    if (!product) return;
    const quantity = Math.floor(Number(requestedQuantity));
    if (!Number.isFinite(quantity) || quantity <= 0) { window.alert('Saisissez un nombre d’étiquettes supérieur à zéro.'); return; }
    setMoquetteLines((current) => {
      const exists = current.find((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source);
      return exists ? current.map((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source ? { ...line, quantity: Math.min(500, Number(line.quantity || 0) + quantity) } : line) : [...current, { ...product, quantity: Math.min(500, quantity) }];
    });
  }
  function updateMoquetteLineQuantity(product, value) {
    const quantity = value === '' ? '' : Math.max(1, Math.min(500, Math.floor(Number(value) || 1)));
    setMoquetteLines((current) => current.map((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source ? { ...line, quantity } : line));
  }
  function getMoquetteLabelData(product) {
    const words = String(product.name || '').trim().split(/\s+/);
    // Pour les moquettes, la largeur est le premier nombre autonome de la désignation (ex. PLAZA 400 AU M).
    const width = words.find((word) => /^\d+(?:[.,]\d+)?$/.test(word)) || '';
    // Le prix de l'étiquette Prix moquette mosquée est le Prix de détail du produit.
    const retailPrice = product.retail_price;
    const price = retailPrice == null || String(retailPrice).trim() === '' ? '' : String(retailPrice).trim();
    return { width, price };
  }
  async function makeMoquettePdf() {
    if (pdfBusy) return;
    const chosen = moquetteLines.filter((line) => Number(line.quantity) > 0);
    const total = chosen.reduce((sum, line) => sum + Math.floor(Number(line.quantity)), 0);
    if (!total) { window.alert('Choisissez au moins un produit et un nombre d’étiquettes.'); return; }
    if (total > 500) { window.alert('Limite de sécurité : 500 étiquettes par PDF.'); return; }
    const missing = chosen.find((line) => { const data = getMoquetteLabelData(line); return !data.width || !data.price; });
    if (missing) { window.alert('LARGEUR ou PRIX introuvable dans la désignation/DETAIL de : ' + missing.name); return; }
    setPdfBusy(true);
    try {
      const { jsPDF } = await import('jspdf');
      const width = 100, height = 100;
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [width, height] });
      let page = 0;
      for (const product of chosen) {
        const data = getMoquetteLabelData(product);
        for (let copy = 0; copy < Math.floor(Number(product.quantity)); copy++) {
          if (page++) doc.addPage([width, height], 'portrait');
          // Nom de la boutique tout en haut de l'étiquette.
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(12);
          doc.text('Africha Shop Hamiz', 50, 8, { align: 'center' });

          // Désignation sur deux lignes maximum, centrée, avec une taille fixe de 25 pt.
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(25);
          const nameText = String(product.name || '');
          const nameLines = doc.splitTextToSize(nameText, 88).slice(0, 2);
          doc.text(nameLines, 50, 30, { align: 'center', lineHeightFactor: 1.0 });

          // Largeur : taille réduite pour rester visuellement sous la désignation.
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(14);
          doc.text('LARGEUR : ' + data.width + ' mm', 8, 60);

          // Prix : 5 fois la taille initiale (60 pt), gras et italique.
          const priceText = 'PRIX : ' + data.price + ' DA / m²';
          doc.setFont('helvetica', 'bolditalic');
          let priceFontSize = 60;
          doc.setFontSize(priceFontSize);
          while (doc.getTextWidth(priceText) > 92 && priceFontSize > 30) {
            priceFontSize -= 1;
            doc.setFontSize(priceFontSize);
          }
          doc.text(priceText, 50, 79, { align: 'center' });

          // Mention des réseaux sociaux en bas, à la taille du nom de la boutique.
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(12);
          doc.text('FB/ INSTA : AFRICHA SHOP', 50, 97, { align: 'center' });
        }
      }
      // Téléchargement direct via Blob : évite l'ouverture d'une page PDF vide sur mobile.
      const pdfBlob = doc.output('blob');
      const pdfUrl = URL.createObjectURL(pdfBlob);
      const downloadLink = document.createElement('a');
      downloadLink.href = pdfUrl;
      downloadLink.download = 'prix-moquette-mosquee-' + new Date().toISOString().slice(0, 10) + '.pdf';
      downloadLink.style.display = 'none';
      document.body.appendChild(downloadLink);
      downloadLink.click();
      downloadLink.remove();
      window.setTimeout(() => URL.revokeObjectURL(pdfUrl), 60000);
      setMessage('PDF Prix moquette mosquée prêt au téléchargement : ' + total + ' étiquette(s).');
    } catch (error) { window.alert('Erreur création PDF Prix moquette mosquée : ' + (error?.message || error)); }
    finally { setPdfBusy(false); }
  }


  function addSoldeLine(product) {
    if (!product) return;
    setSoldeLines(current => current.some(line => String(line.id)===String(product.id) && line.catalog_source===product.catalog_source)
      ? current : [...current, {...product, sale_price:'', quantity:1}]);
  }
  function addSoldeTapisLine(product) {
    if (!product) return;
    setSoldeTapisLines(current => current.some(line => String(line.id)===String(product.id) && line.catalog_source===product.catalog_source)
      ? current : [...current, {...product, sale_unit_price:'', sale_length:'', quantity:1}]);
  }
  async function makeSoldePdf(kind) {
    if (pdfBusy) return;
    const carpet = kind === 'tapis';
    const lines = carpet ? soldeTapisLines : soldeLines;
    const width = Number(carpet ? soldeTapisWidth : soldeWidth);
    const height = Number(carpet ? soldeTapisHeight : soldeHeight);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 20 || height < 20 || width > 500 || height > 500) {
      window.alert('Les dimensions doivent être comprises entre 20 et 500 mm.'); return;
    }
    if (!lines.length) { window.alert('Ajoutez au moins un produit.'); return; }
    const totalTickets = lines.reduce((sum,line)=>sum+Math.max(0,Math.floor(Number(line.quantity)||0)),0);
    if (lines.some(line=>!Number.isInteger(Number(line.quantity))||Number(line.quantity)<1) || totalTickets>500) { window.alert('Indiquez un nombre de tickets entre 1 et 500 au total.'); return; }
    const invalid = lines.find(line => carpet
      ? String(line.sale_length||'').trim()==='' || !(Number(line.sale_length)>0) || String(line.sale_unit_price??'').trim()==='' || !(Number(line.sale_unit_price)>=0) || !Number.isFinite(Number(line.retail_price))
      : String(line.sale_price??'').trim()==='' || !(Number(line.sale_price)>=0) || !Number.isFinite(Number(line.retail_price)));
    if (invalid) { window.alert(carpet ? 'Saisissez une longueur et un prix de solde au mètre pour chaque produit.' : 'Saisissez le prix de solde pour chaque produit.'); return; }
    setPdfBusy(true);
    try {
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF({orientation:'portrait',unit:'mm',format:[width,height]});
      const margin = Math.max(3, Math.min(8, width*0.06));
      const usable = width - margin*2;
      const center = width/2;
      const money = value => { const n=Number(value||0); if(!Number.isFinite(n)) return '0'; const fixed=Number(n.toFixed(2)).toString(); const parts=fixed.split('.'); parts[0]=parts[0].replace(/\B(?=(\d{3})+(?!\d))/g,' '); return parts.join(','); };
      const ticketItems = lines.flatMap(product=>Array.from({length:Math.floor(Number(product.quantity)||1)},()=>product));
      ticketItems.forEach((product,index) => {
        if (index) doc.addPage([width,height],'portrait');
        const oldPrice = carpet ? Number(product.sale_length)*Number(product.retail_price) : Number(product.retail_price);
        const salePrice = carpet ? Number(product.sale_length)*Number(product.sale_unit_price) : Number(product.sale_price);
        const discount = oldPrice > 0 ? Math.max(0,(oldPrice-salePrice)/oldPrice*100) : 0;
        const roundedDiscount = Math.ceil(discount / 5) * 5;
        doc.setFont('helvetica','bold');
        let promoSize=Math.max(20,Math.min(44,width*0.40));
        doc.setFontSize(promoSize);
        while(doc.getTextWidth('PROMOTION')>usable && promoSize>16){promoSize-=1;doc.setFontSize(promoSize);}
        doc.text('PROMOTION',center,Math.max(10,height*0.13),{align:'center'});
        const nameText=String(product.name||'');
        let nameSize=Math.max(12,Math.min(22,width*0.25));
        let nameLines=[];
        doc.setFont('helvetica','bold');
        while(nameSize>=4){
          doc.setFontSize(nameSize);
          nameLines=doc.splitTextToSize(nameText,usable);
          if(nameLines.length<=2 && nameLines.every(line=>doc.getTextWidth(line)<=usable)) break;
          nameSize-=0.5;
        }
        doc.setFontSize(nameSize);
        const nameY=Math.max(height*0.23,height*0.16);
        doc.text(nameLines,center,nameY,{align:'center',lineHeightFactor:1.05});
        const tableY=Math.min(height*0.58,nameY+nameLines.length*nameSize*0.36+height*0.12);
        const headers = carpet
          ? ['Largeur','Longueur','Ancien prix','Prix de solde','Remise %']
          : ['Ancien prix','Prix de solde','Remise %'];
        const widthValue = String(product.name||'').trim().split(/\s+/).find(word=>/^\d+(?:[.,]\d+)?$/.test(word))||'—';
        const values = carpet
          ? [widthValue+' mm',String(product.sale_length)+' m',money(oldPrice)+' DA',money(salePrice)+' DA','~'+money(roundedDiscount)+' %']
          : [money(oldPrice)+' DA',money(salePrice)+' DA','~'+money(roundedDiscount)+' %'];
        const colWidth=usable/headers.length;
        const headerHeight=Math.max(10,Math.min(17,height*0.16));
        const valueHeight=Math.max(16,Math.min(28,height*0.25));
        const tableHeight=headerHeight+valueHeight;
        const footerSize=Math.max(7,Math.min(11,width*0.10));
        const footerSpace=footerSize*0.55+margin;
        const safeTableY=Math.min(tableY,Math.max(margin,height-margin-tableHeight-footerSpace));
        for(let col=0;col<headers.length;col++){
          const x=margin+col*colWidth;
          doc.setDrawColor(70,85,100);doc.setLineWidth(0.25);
          doc.rect(x,safeTableY,colWidth,headerHeight);
          doc.rect(x,safeTableY+headerHeight,colWidth,valueHeight);
          doc.setFont('helvetica','normal');
          let headerSize=Math.max(5,Math.min(9,width/(headers.length*1.9)));
          doc.setFontSize(headerSize);
          const headerLines=doc.splitTextToSize(headers[col],colWidth-1.5).slice(0,2);
          doc.text(headerLines,x+colWidth/2,safeTableY+headerHeight*0.48,{align:'center',lineHeightFactor:1});
          const salePriceColumn = carpet ? col===3 : col===1;
          const important = carpet ? col===3 || col===4 : col===1 || col===2;
          doc.setFont('helvetica',important?'bold':'normal');
          let valueSize = salePriceColumn
            ? Math.max(8,Math.min(16,width/(headers.length*1.0)))
            : important ? Math.max(6,Math.min(11,width/(headers.length*1.45))) : Math.max(5.5,Math.min(8,width/(headers.length*1.8)));
          let valueLines=doc.splitTextToSize(values[col],colWidth-3).slice(0,2);
          doc.setFontSize(valueSize);
          while(valueLines.some(line=>doc.getTextWidth(line)>colWidth-3)&&valueSize>4.5){valueSize-=0.5;doc.setFontSize(valueSize);}
          doc.text(valueLines,x+colWidth/2,safeTableY+headerHeight+valueHeight*0.52,{align:'center',lineHeightFactor:1.1});
        }
        doc.setFont('helvetica','normal');
        doc.setFontSize(footerSize);
        doc.text('Africha Shop',center,height-margin,{align:'center'});
      });
      const blob=doc.output('blob');const url=URL.createObjectURL(blob);const a=document.createElement('a');
      a.href=url;a.download=(carpet?'ticket-solde-tapis-':'ticket-solde-')+new Date().toISOString().slice(0,10)+'.pdf';
      a.style.display='none';document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),60000);
      setMessage('PDF Ticket Solde prêt : '+ticketItems.length+' ticket(s).');
    } catch(error) { window.alert('Erreur création Ticket Solde : '+(error?.message||error)); }
    finally { setPdfBusy(false); }
  }

  function updateLabelLineQuantity(product, value) {
    const quantity = value === '' ? '' : Math.max(1, Math.min(500, Math.floor(Number(value) || 1)));
    setLabelLines((current) => current.map((line) =>
      String(line.id) === String(product.id) && line.catalog_source === product.catalog_source ? { ...line, quantity } : line
    ));
  }

  async function makePdf(kind, action = 'download') {
    if (pdfBusy) return;
    if (kind === 'invoice' && (!salesCustomer.trim() || salesLines.length === 0)) {
      window.alert('Saisissez le nom du client et ajoutez au moins un produit.');
      return;
    }
    const labelProducts = kind === 'labels' ? labelLines.filter((line) => Number(line.quantity) > 0) : [];
    const labelItems = kind === 'labels' ? labelProducts.flatMap((line) => Array.from({ length: Math.floor(Number(line.quantity)) }, () => line)) : [];
    if (kind === 'labels' && labelItems.length === 0) { window.alert('Choisissez au moins un produit et une quantité.'); return; }
    if (kind === 'labels' && labelItems.length > 500) { window.alert('Limite de sécurité : 500 étiquettes par document.'); return; }
    setPdfBusy(true);
    try {
      const { jsPDF } = await import('jspdf');
      let doc;
      if (kind === 'invoice') {
        const width = Number(printSettings.invoice_width_cm) * 10;
        const height = Number(printSettings.invoice_height_cm) * 10;
        doc = new jsPDF({ orientation: width > height ? 'landscape' : 'portrait', unit: 'mm', format: [width, height] });
        const margin = Math.max(3, Math.min(8, width * 0.05));
        let y = margin + 3;
        const lineHeight = Math.max(4, Math.min(7, height / 18));
        doc.setFont('helvetica', 'bold'); doc.setFontSize(Math.max(8, Math.min(15, width / 8)));
        doc.text('BON DE VENTE', margin, y); y += lineHeight * 1.2;
        doc.setFont('helvetica', 'normal'); doc.setFontSize(Math.max(6, Math.min(10, width / 12)));
        doc.text('Date : ' + new Date().toLocaleDateString('fr-FR'), margin, y); y += lineHeight;
        doc.text('Client : ' + salesCustomer.trim().slice(0, 90), margin, y); y += lineHeight * 1.3;
        doc.setFont('helvetica', 'bold');
        doc.text('Produit', margin, y); doc.text('Qté', width * 0.59, y); doc.text('PU gros', width * 0.70, y); doc.text('Total', width - margin, y, { align: 'right' }); y += lineHeight;
        doc.line(margin, y - lineHeight * 0.55, width - margin, y - lineHeight * 0.55);
        doc.setFont('helvetica', 'normal');
        for (const line of salesLines) {
          if (y > height - margin - lineHeight * 2) {
            doc.addPage([width, height], width > height ? 'landscape' : 'portrait');
            y = margin + lineHeight;
          }
          const name = doc.splitTextToSize(String(line.name || ''), width * 0.40)[0] || '';
          doc.text(name, margin, y);
          doc.text(String(line.quantity), width * 0.59, y);
          doc.text(Number(line.wholesale_price || 0).toFixed(2), width * 0.70, y);
          doc.text((Number(line.quantity) * Number(line.wholesale_price || 0)).toFixed(2), width - margin, y, { align: 'right' });
          y += lineHeight;
        }
        y += lineHeight * 0.4; doc.line(margin, y - lineHeight * 0.55, width - margin, y - lineHeight * 0.55);
        doc.setFont('helvetica', 'bold'); doc.text('TOTAL : ' + salesTotal.toFixed(2) + ' DA', width - margin, Math.min(height - margin, y + lineHeight), { align: 'right' });
      } else {
        const width = Number(printSettings.label_width_cm) * 10;
        const height = Number(printSettings.label_height_cm) * 10;
        doc = new jsPDF({ orientation: width > height ? 'landscape' : 'portrait', unit: 'mm', format: [width, height] });
        labelItems.forEach((product, index) => {
          if (index > 0) doc.addPage([width, height], width > height ? 'landscape' : 'portrait');
          const margin = 1.5;
          // Shop name at the top: regular weight, smaller than the product name.
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(Math.max(5, Math.min(6.5, width / 7.5)));
          doc.text('Africha SHOP', width / 2, Math.max(3.5, height * 0.15), { align: 'center' });
          // Product name in the middle: slightly larger and bold, centered.
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(Math.max(6.5, Math.min(9, width / 5.5)));
          const nameLines = doc.splitTextToSize(String(product.name || ''), width - margin * 2).slice(0, 3);
          const nameY = height * 0.47 - (nameLines.length > 1 ? (nameLines.length - 1) * 2 : 0);
          doc.text(nameLines, width / 2, nameY, { align: 'center', lineHeightFactor: 1.05 });
          // Retail price at the bottom: larger/bolder and with no decimal places.
          doc.setFontSize(16);
          const formattedRetailPrice = Math.round(Number(product.retail_price || 0)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
          doc.text(formattedRetailPrice + ' DA', width / 2, height * 0.86, { align: 'center' });
        });
      }

      const now = new Date();
      const documentDate = now.toISOString().slice(0, 10);
      const documentTitle = kind === 'invoice' ? ('Bon - ' + salesCustomer.trim()) : 'Étiquettes prix';
      const savedItems = kind === 'invoice'
        ? salesLines.map((line) => ({ product_id: line.id, product_ref: line.product_ref || '', name: line.name || '', quantity: Number(line.quantity), unit_price: Number(line.wholesale_price || 0), line_total: Number(line.quantity) * Number(line.wholesale_price || 0) }))
        : labelProducts.map((product) => ({ product_id: product.id, product_ref: product.product_ref || '', name: product.name || '', retail_price: Number(product.retail_price || 0), quantity: Math.floor(Number(product.quantity)) }));
      const total = kind === 'invoice' ? salesTotal : labelItems.length;
      const { error: saveError } = await supabase.from('app_pdf_documents').insert({
        doc_type: kind,
        title: documentTitle.slice(0, 160),
        customer_name: kind === 'invoice' ? salesCustomer.trim().slice(0, 160) : null,
        document_date: documentDate,
        items: savedItems,
        total: Number(total),
        created_by: user.id,
      });
      if (saveError) throw new Error('Le PDF n’a pas été enregistré dans l’historique : ' + saveError.message);
      await loadSavedPdfDocuments();

      const filename = (kind === 'invoice' ? 'bon-de-vente' : 'etiquettes-prix') + '-' + documentDate + '.pdf';
      const blob = doc.output('blob');
      const file = new File([blob], filename, { type: 'application/pdf' });
      if (action === 'share' && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: kind === 'invoice' ? 'Bon de vente' : 'Étiquettes prix' });
      } else {
        doc.save(filename);
        if (action === 'share') window.alert('Le partage direct n’est pas disponible sur cet appareil : le PDF a été téléchargé pour que vous puissiez le partager.');
      }
      setMessage('Document enregistré dans l’historique et PDF préparé.');
    } catch (error) {
      window.alert('Erreur création/enregistrement PDF : ' + (error?.message || error));
    } finally { setPdfBusy(false); }
  }

  useEffect(() => {
    if (!scannerTarget) return undefined;
    let stream, animationFrame, stopped = false, lastScannedValue = '', lastSeenAt = 0;
    const cleanup = () => { stopped = true; if (animationFrame) cancelAnimationFrame(animationFrame); if (stream) stream.getTracks().forEach((track) => track.stop()); if (scannerVideoRef.current) scannerVideoRef.current.srcObject = null; };
    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Caméra indisponible. Utilisez HTTPS ou l’APK.');
        if (!('BarcodeDetector' in window)) throw new Error('Lecture QR native non prise en charge. Mettez à jour Chrome / Android System WebView.');
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (stopped) { stream.getTracks().forEach((track) => track.stop()); return; }
        const video = scannerVideoRef.current; if (!video) return;
        video.srcObject = stream; await video.play(); setScannerStatus('Placez le QR dans le cadre.');
        const scan = async () => {
          if (stopped) return;
          try {
            if (video.readyState >= 2) {
              const results = await detector.detect(video), value = results?.[0]?.rawValue?.trim();
              if (value) {
                lastSeenAt = Date.now();
                if (value !== lastScannedValue) {
                  lastScannedValue = value;
                  const product = catalogProducts.find((item) => String(item.reference_1 || '').trim() === value);
                  if (product) {
                    if (scannerTarget === 'sales') {
                      setSalesLines((current) => {
                        const exists = current.some((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source);
                        return exists ? current.map((line) => String(line.id) === String(product.id) && line.catalog_source === product.catalog_source ? { ...line, quantity: Number(line.quantity || 0) + 1 } : line) : [...current, { ...product, quantity: 1 }];
                      });
                      setSalesSearch('');
                      setScannerStatus('Produit ajouté : ' + product.name + '. Caméra arrêtée.');
                      setScannerTarget(null);
                      return;
                    } else {
                      setSearchTerm(product.name); setCurrentPage(1);
                      setScannerStatus('Produit trouvé : ' + product.name); setScannerTarget(null); return;
                    }
                  } else {
                    setScannerStatus('Aucun produit associé à ce QR : ' + value);
                  }
                }
              } else if (lastScannedValue && Date.now() - lastSeenAt > 800) {
                lastScannedValue = '';
              }
            }
          } catch (error) { setScannerStatus('Lecture en cours…'); }
          animationFrame = requestAnimationFrame(scan);
        };
        scan();
      } catch (error) { setScannerStatus(error?.message || 'Impossible de démarrer la caméra.'); }
    };
    start(); return cleanup;
  }, [scannerTarget, catalogProducts]);


  async function loadTapisTickets() {
    const {data,error}=await supabase.from('tapis_ticket_catalog').select('id,type,denomination,dimension,dessin,couleur,reference,code_barres,created_at').order('created_at',{ascending:false}).limit(500);
    if(error) setTicketMessage('Erreur : '+error.message); else setTapisTickets(data||[]);
  }

  async function loadTapisTicketQueue() {
    setTicketQueueBusy(true);
    const {data,error}=await supabase.from('tapis_ticket_queue').select('*').order('created_at',{ascending:false}).limit(100);
    if(error){setTicketMessage('تعذر تحميل طابور الصور: '+error.message);setTicketQueueBusy(false);return;}
    const rows=await Promise.all((data||[]).map(async row=>{
      if(!row.storage_path || ['saved'].includes(row.status)) return row;
      const {data:signed}=await supabase.storage.from('tapis-ticket-queue').createSignedUrl(row.storage_path,3600);
      return {...row,preview_url:signed?.signedUrl||''};
    }));
    setTicketQueue(rows);
    setTicketQueueDrafts(old=>{const next={...old};for(const row of rows){const extracted=row.extracted_fields||{};if(!next[row.id])next[row.id]={type:'',denomination:'',dimension:'',dessin:'',couleur:'',reference:'',code_barres:'',...extracted};else if(row.status==='ready'){const draft={...next[row.id]};for(const k of ['type','denomination','dimension','dessin','couleur','reference','code_barres'])if(!String(draft[k]||'').trim()&&String(extracted[k]||'').trim())draft[k]=extracted[k];next[row.id]=draft;}}return next;});
    setTicketQueueBusy(false);
  }
  async function retryQueuedTapisTicket(row) {
    const quotaPending=row.status==='pending'&&/الحصة اليومية/i.test(String(row.error_message||''));
    if (!['ready','failed'].includes(row.status)&&!quotaPending) return;
    if (!window.confirm('هل تريد إعادة قراءة نفس الصورة بواسطة Gemini؟')) return;
    setTicketQueueDeleting(old=>({...old,[row.id]:true}));
    try {
      const {data,error}=await supabase.from('tapis_ticket_queue').update({
        status:'pending',attempts:0,next_attempt_at:new Date().toISOString(),
        extracted_fields:{},review:[],error_message:null,processed_at:null,updated_at:new Date().toISOString()
      }).eq('id',row.id).eq('status',row.status).select('id').maybeSingle();
      if(error||!data) throw error||new Error('تغيرت حالة الصورة؛ حدّث الطابور وحاول مجدداً.');
      setTicketQueueDrafts(old=>({...old,[row.id]:{type:'',denomination:'',dimension:'',dessin:'',couleur:'',reference:'',code_barres:''}}));
      setTicketMessage('تمت إعادة الصورة إلى الطابور. سيعيد Gemini قراءة نفس الصورة تلقائياً.');
      await loadTapisTicketQueue();
    } catch(error) {
      setTicketMessage('تعذرت إعادة القراءة: '+(error?.message||'خطأ غير معروف'));
    } finally {
      setTicketQueueDeleting(old=>({...old,[row.id]:false}));
    }
  }
  async function retryAllFailedTapisTickets() {
    const failedRows=ticketQueue.filter(row=>row.status==='failed');
    if(!failedRows.length)return;
    if(!window.confirm('إعادة إرسال '+failedRows.length+' صورة فاشلة إلى Gemini؟ ستبقى الصور محفوظة ويعاد تحليلها بالتتابع.'))return;
    setTicketQueueBusy(true);
    try {
      const ids=failedRows.map(row=>row.id);
      const {data,error}=await supabase.from('tapis_ticket_queue').update({
        status:'pending',attempts:0,next_attempt_at:new Date().toISOString(),
        error_message:null,processed_at:null,updated_at:new Date().toISOString()
      }).in('id',ids).eq('status','failed').select('id');
      if(error)throw error;
      setTicketMessage('تمت إعادة '+(data||[]).length+' صورة فاشلة إلى الطابور. سيعاد تحليلها بالتتابع دون حذف الصور، ومع انتظار أطول عند ضغط Gemini.');
      await loadTapisTicketQueue();
    } catch(error) {
      setTicketMessage('تعذرت إعادة الصور: '+(error?.message||'خطأ غير معروف'));
    } finally {setTicketQueueBusy(false);}
  }
  async function deleteQueuedTapisTicket(row) {
    const deletableStatuses = ['pending','ready','failed','cleanup_pending','deleting'];
    if (!deletableStatuses.includes(row.status)) return;
    if (!window.confirm('هل تريد حذف هذه الصورة وسجلها من طابور قاعدة البيانات؟')) return;
    setTicketQueueDeleting(old=>({...old,[row.id]:true}));
    const originalStatus = row.status;
    try {
      if (row.status !== 'deleting') {
        const {data:claimed,error:claimError}=await supabase.from('tapis_ticket_queue').update({status:'deleting',error_message:null,updated_at:new Date().toISOString()}).eq('id',row.id).eq('status',row.status).select('id').maybeSingle();
        if (claimError || !claimed) {
          setTicketMessage('لم نحذف الصورة: يبدو أن Gemini بدأ معالجتها الآن. حدّث الطابور وحاول بعد انتهاء التحليل.');
          await loadTapisTicketQueue();
          return;
        }
      }
      if (row.storage_path) {
        const {error:removeError}=await supabase.storage.from('tapis-ticket-queue').remove([row.storage_path]);
        if (removeError) {
          const {error:restoreError}=await supabase.from('tapis_ticket_queue').update({status:originalStatus,error_message:'تعذر حذف الصورة: '+removeError.message,updated_at:new Date().toISOString()}).eq('id',row.id).eq('status','deleting');
          setTicketMessage(restoreError ? 'تعذر حذف الصورة، وبقي السجل محمياً في حالة حذف لإعادة المحاولة.' : 'تعذر حذف الصورة من التخزين؛ لم نحذف سجلها من قاعدة البيانات.');
          await loadTapisTicketQueue();
          return;
        }
      }
      const {error:deleteError}=await supabase.from('tapis_ticket_queue').delete().eq('id',row.id).eq('status','deleting');
      if (deleteError) {
        setTicketMessage('حُذفت الصورة من التخزين، لكن تعذر حذف سجلها من قاعدة البيانات. اضغط × مرة أخرى لإكمال العملية.');
        await loadTapisTicketQueue();
        return;
      }
      setTicketQueueDrafts(old=>{const next={...old};delete next[row.id];return next;});
      setTicketMessage('تم حذف الصورة وسجلها من طابور قاعدة البيانات بنجاح.');
      await loadTapisTicketQueue();
    } catch(error) {
      setTicketMessage('تعذر إكمال الحذف: '+(error?.message||'خطأ غير معروف'));
      await loadTapisTicketQueue();
    } finally {
      setTicketQueueDeleting(old=>({...old,[row.id]:false}));
    }
  }

  async function uploadTapisTicketBatch(files) {
    const selected=Array.from(files||[]);
    if(!selected.length || ticketQueueUploading) return;
    if(!user?.id){setTicketMessage('يلزم تسجيل الدخول قبل رفع الصور.');return;}
    setTicketQueueUploading(true);setTicketMessage('جاري رفع الصور وإضافتها إلى طابور التحليل…');
    let uploaded=0;let failed=[];
    for(const original of selected){
      try{
        if(!/^image\/(jpeg|png|webp)$/i.test(original.type)) throw new Error('صيغة غير مدعومة');
        const objectUrl=URL.createObjectURL(original);
        let blob;
        try{
          const img=new Image();img.src=objectUrl;
          await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=reject;});
          const scale=Math.min(1,2000/Math.max(img.width,img.height));
          const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
          const ctx=canvas.getContext('2d');if(!ctx)throw new Error('تعذر تجهيز الصورة');
          ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
          blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.84));
          if(!blob)throw new Error('تعذر ضغط الصورة');
        }finally{URL.revokeObjectURL(objectUrl);}
        const path=user.id+'/'+crypto.randomUUID()+'.jpg';
        const {error:uploadError}=await supabase.storage.from('tapis-ticket-queue').upload(path,blob,{contentType:'image/jpeg',upsert:false});
        if(uploadError)throw uploadError;
        const {error:insertError}=await supabase.from('tapis_ticket_queue').insert({user_id:user.id,storage_path:path,model_hint:String(ticketModel||'').trim(),status:'pending'});
        if(insertError){await supabase.storage.from('tapis-ticket-queue').remove([path]);throw insertError;}
        uploaded++;
      }catch(error){failed.push(original.name+': '+(error?.message||'خطأ'));}
    }
    setTicketQueueUploading(false);
    setTicketMessage('تم رفع '+uploaded+' صورة وإضافتها للطابور.'+(failed.length?' فشل '+failed.length+': '+failed.slice(0,3).join(' | '):' يبدأ Gemini التحليل تلقائياً بالتتابع.'));
    if(ticketBatchRef.current)ticketBatchRef.current.value='';
    await loadTapisTicketQueue();
  }
  async function saveQueuedTapisTicket(row) {
    const raw=ticketQueueDrafts[row.id]||row.extracted_fields||{};
    const v=Object.fromEntries(['type','denomination','dimension','dessin','couleur','reference','code_barres'].map(k=>[k,String(raw[k]||'').trim()]));
    if(['type','denomination','dimension','couleur','code_barres'].some(k=>!v[k])){setTicketMessage('أكمل الخانات الأساسية: Type وDénomination وDimension وCouleur ورقم الباركود. Dessin وRéférence اختياريان حسب نوع البطاقة.');return;}
    if(!/^\d{10,14}$/.test(v.code_barres)){setTicketMessage('رقم التعريف بجانب QR يجب أن يكون من 10 إلى 14 رقماً.');return;}
    const {data:old,error:check}=await supabase.from('tapis_ticket_catalog').select('id,type,denomination,dimension,dessin,couleur,reference,code_barres').eq('code_barres',v.code_barres).maybeSingle();
    if(check){setTicketMessage('تعذر التحقق من QR: '+check.message);return;}
    if(old){
      const keys=['type','denomination','dimension','dessin','couleur','reference'];
      const diff=keys.filter(k=>String(old[k]||'').trim().toLowerCase()!==String(v[k]||'').trim().toLowerCase());
      const labels={type:'Type',denomination:'Dénomination',dimension:'Dimension',dessin:'Dessin',couleur:'Couleur',reference:'Référence'};
      setTicketMessage(diff.length?'QR مسجل بمعلومات مختلفة ('+diff.map(k=>labels[k]).join('، ')+'). لم نحفظ ولم نحذف الصورة.':'هذا التيكي مسجل من قبل. لم نحفظ ولم نحذف الصورة.');
      return;
    }
    const {data:inserted,error:insertError}=await supabase.from('tapis_ticket_catalog').insert({...v,created_by:user.id,source_label:'image'}).select('id').single();
    if(insertError){setTicketMessage(insertError.code==='23505'?'رقم QR مسجل من قبل؛ الصورة باقية في الطابور.':'فشل الحفظ؛ الصورة باقية: '+insertError.message);return;}
    const {error:removeError}=await supabase.storage.from('tapis-ticket-queue').remove([row.storage_path]);
    await supabase.from('tapis_ticket_queue').update({status:removeError?'cleanup_pending':'saved',catalog_id:inserted.id,saved_at:new Date().toISOString(),storage_path:row.storage_path,updated_at:new Date().toISOString(),error_message:removeError?'تم الحفظ لكن تعذر حذف الصورة: '+removeError.message:null}).eq('id',row.id);
    setTicketMessage(removeError?'تم حفظ التيكي. تعذر حذف الصورة حالياً وستعاد محاولة الحذف تلقائياً.':'تم حفظ التيكي وحذف صورته من التخزين بنجاح.');
    await Promise.all([loadTapisTicketQueue(),loadTapisTickets()]);
  }

  async function readTapisTicket(file) {
    if (!file || ticketBusy) return;
    if (ticketPhoto && ticketPhoto.startsWith('blob:')) URL.revokeObjectURL(ticketPhoto);
    const photoUrl = URL.createObjectURL(file);
    setTicketPhoto(photoUrl);
    setTicketBusy(true);
    setTicketMessage('تحليل التيكي بالذكاء البصري…');
    try {
      const image = new Image();
      image.src = photoUrl;
      await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
      const scale = Math.min(1, 2000 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('تعذر تجهيز الصورة. جرّب صورة أخرى.');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const imageBase64 = canvas.toDataURL('image/jpeg', 0.86).split(',')[1];
      if (!imageBase64) throw new Error('تعذر تحويل الصورة للإرسال.');
      const { data, error } = await supabase.functions.invoke('tapis-ticket-vision', {
        body: { imageBase64, mimeType: 'image/jpeg', modelHint: String(ticketModel || '').trim() }
      });
      if (error) {
        let detail = error.message || 'فشل الاتصال بخدمة القراءة الذكية.';
        try { if (error.context && typeof error.context.json === 'function') { const body = await error.context.json(); detail = body.error || body.message || detail; } } catch {}
        throw new Error(detail);
      }
      if (!data || !data.fields) throw new Error(data?.error || 'لم ترجع خدمة الرؤية معلومات صالحة.');
      const fields = data.fields;
      const draft = {
        type: String(fields.type || '').trim(),
        denomination: String(fields.denomination || '').trim(),
        dimension: String(fields.dimension || '').trim(),
        dessin: String(fields.dessin || '').trim(),
        couleur: String(fields.couleur || '').trim(),
        reference: String(fields.reference || '').trim(),
        code_barres: String(fields.code_barres || '').replace(/\\s+/g, '').trim()
      };
      setTicketDraft(draft);
      const found = Object.values(draft).filter(Boolean).length;
      const notes = Array.isArray(data.review) ? data.review.filter(Boolean) : [];
      setTicketMessage('قراءة Gemini Vision: ' + found + '/7 خانات' + (notes.length ? ' — راجع خصوصاً: ' + notes.join('، ') : '') + '. راجع القيم قبل الحفظ.');
    } catch (e) {
      setTicketMessage(e.message || 'تعذرت قراءة الصورة؛ يمكنك إدخال المعلومات يدوياً.');
    } finally { setTicketBusy(false); }
  }
  async function saveTapisTicket() {
    const v=Object.fromEntries(Object.entries(ticketDraft).map(([k,x])=>[k,String(x||'').trim()]));
    if(['type','denomination','dimension','couleur','code_barres'].some(k=>!v[k])){setTicketMessage('أكمل الخانات الأساسية: Type وDénomination وDimension وCouleur ورقم الباركود. Dessin وRéférence اختياريان حسب نوع البطاقة.');return;}
    if(!/^\d{10,14}$/.test(v.code_barres)){setTicketMessage('رقم التعريف المطبوع بجانب QR يجب أن يكون من 10 إلى 14 رقماً.');return;}
    const {data:old,error:check}=await supabase.from('tapis_ticket_catalog').select('id,type,denomination,dimension,dessin,couleur,reference,code_barres').eq('code_barres',v.code_barres).maybeSingle();
    if(check){setTicketMessage('تعذر التحقق من رقم التيكي: '+check.message);return;}
    if(old){
      const fields=['type','denomination','dimension','dessin','couleur','reference'];
      const differences=fields.filter(key=>String(old[key]||'').trim().toLowerCase()!==String(v[key]||'').trim().toLowerCase());
      if(differences.length){
        const labels={type:'Type',denomination:'Dénomination',dimension:'Dimension',dessin:'Dessin',couleur:'Couleur',reference:'Référence'};
        setTicketMessage('تنبيه: رقم QR هذا مسجل من قبل، لكن توجد معلومات مختلفة ('+differences.map(key=>labels[key]).join('، ')+'). لم تتم إضافة سجل جديد؛ راجع التيكي المسجل.');
      } else {
        setTicketMessage('هذا التيكي مسجل بنفس المعلومات من قبل. لم تتم إضافة تكرار.');
      }
      return;
    }
    const {error}=await supabase.from('tapis_ticket_catalog').insert({...v,created_by:user.id,source_label:'image'});
    if(error){
      setTicketMessage(error.code==='23505'?'هذا رقم QR مسجل من قبل؛ لم تتم إضافة تكرار.':'فشل الحفظ: '+error.message);
      return;
    }
    // The image is processed locally only; after the database confirms the
    // text fields were saved, release the preview URL and clear the file input.
    if(ticketPhoto && ticketPhoto.startsWith('blob:')) URL.revokeObjectURL(ticketPhoto);
    setTicketPhoto('');
    if(ticketFileRef.current) ticketFileRef.current.value='';
    if(ticketCameraFileRef.current) ticketCameraFileRef.current.value='';
    setTicketDraft({type:'',denomination:'',dimension:'',dessin:'',couleur:'',reference:'',code_barres:''});
    setTicketMessage('تم حفظ المعلومات بنجاح وحذف الصورة المؤقتة من الجهاز.');
    await loadTapisTickets();
  }

  function navigateTo(page) {
    setScannerTarget(null);
    sessionStorage.setItem(APP_ACTIVE_PAGE_KEY, page);
    setActivePage(page);
    // Reuse the short-lived catalogue cache when returning to product pages.
    if (page === 'products' || page === 'tapis') loadProducts();
    setCurrentPage(1);
    setSearchTerm('');
    setTableSearch('');
    if (page === 'analysis') {
      loadSuggestedProducts();
      loadStockDecreaseAnalysis();
      loadTapisSuggestedProducts();
      loadTapisStockDecreaseAnalysis();
      setAnalysisTab('linge');
    }
    if (page === 'statistics') {
      if (isAdmin) loadHiddenProducts();
      loadStockDecreaseAnalysis();
      loadTapisStockDecreaseAnalysis();
    }
    if (page === 'tapis-analysis') { loadTapisSuggestedProducts(); loadTapisStockDecreaseAnalysis(); }
    if (page === 'tapis') { loadTapisTickets(); loadTapisTicketQueue(); }
    if (page === 'requests') loadReplenishmentRequests();
    if (page === 'notes') loadProductNotes();
    if (page === 'settings' && user?.profile?.role === 'admin') {
      loadSuggestions();
      loadAccountPermissions();
      loadPrintSettings();
    }
    if (page === 'photos' || page === 'sales') loadProductPhotos();
    if (page === 'sales' || page === 'labels') loadSavedPdfDocuments();
  }



  const rfidStageNames = ['Création de la commande','Envoyé à l’atelier','Retour au magasin','Libération du tag'];
  const rfidRegistryByUid = new Map(rfidTagRegistry.filter(item=>item.uid).map(item=>[String(item.uid).toUpperCase(),item]));
  const rfidAllTags = rfidDemoOrders.flatMap(order => order.tags.map(tag => ({...tag, tagNumber:rfidRegistryByUid.get(String(tag.uid).toUpperCase())?.tag_number||null, orderId:order.dbId, orderCode:order.id, client:order.client, phone:order.phone, phone2:order.phone2, rug:order.rug, orderCreatedAt:order.createdAt})));
  const rfidTagReuseLabel=(tag,order)=>{const currentUse=rfidAllTags.find(item=>String(item.uid||'').trim().toUpperCase()===String(tag.uid||'').trim().toUpperCase()&&item.orderId!==order.dbId&&item.status!==4);return currentUse?' · مستعمل حالياً في '+(currentUse.client||'طلبية أخرى')+' — '+(currentUse.rug||currentUse.orderCode):'';};
  const completedRfidOrders = rfidDemoOrders.filter(order=>order.tags.length>0&&order.tags.every(tag=>tag.status===4));
  const rfidStatsDefinitions = [
    {id:'shop_pending',label:'En attente de confirmation',value:shopOrders.filter(order=>order.status==='pending').length,icon:'⌛'},
    {id:'shop_preparing',label:'En préparation',value:rfidDemoOrders.filter(order=>order.tags.some(tag=>tag.status===1)).length,icon:'⚙'},
    {id:'atelier',label:'À l’atelier',value:rfidAllTags.filter(tag=>tag.status===2).length,icon:'⇧'},
    {id:'store',label:'Prêts au magasin',value:rfidAllTags.filter(tag=>tag.status===3).length,icon:'✓'},
    {id:'released',label:'Commandes terminées',value:completedRfidOrders.length,icon:'✓'},
    {id:'orders',label:'Toutes les commandes',value:rfidDemoOrders.length,icon:'▤'},
    {id:'total_tags',label:'Total des tags',value:rfidTagRegistry.length,icon:'▣'},
    {id:'available_tags',label:'Disponibles',value:rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Disponible').length,icon:'✓'},
    {id:'tags',label:'Liés actuellement',value:rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Lié').length,icon:'◉'},
    {id:'disabled_tags',label:'Désactivés',value:rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Désactivé').length,icon:'⊘'},
    {id:'reserved_tags',label:'Réservés',value:rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Réservé').length,icon:'⌛'},
    {id:'registry',label:'Tags enregistrés',value:rfidTagRegistry.filter(item=>item.uid).length,icon:'▤'}
  ];
    async function loadRfidDatabase() {
    setRfidDemoLoading(true);
    const [ordersResult,historyResult,registryResult,shopOrdersResult,shopReservationsResult] = await Promise.all([
      supabase.from('rfid_orders').select('*').order('created_at',{ascending:false}),
      supabase.from('rfid_history').select('uid,order_id,stage,action,created_at,model').order('created_at',{ascending:true}),
      supabase.rpc('rfid_get_tag_management'),
      supabase.rpc('shop_admin_orders'),
      supabase.from('shop_tag_reservations').select('tag_number,order_id,reserved_at')
    ]);
    if(shopOrdersResult.error){setShopOrdersMessage('تعذر تحميل طلبيات الموقع الجديد: '+shopOrdersResult.error.message);}
    else {setShopOrders(shopOrdersResult.data||[]);setShopOrdersMessage('');}
    if(shopReservationsResult.error){setShopOrdersMessage(current=>current||('تعذر تحميل إحصائيات حجز NFC: '+shopReservationsResult.error.message));}
    else {setShopTagReservations(shopReservationsResult.data||[]);}
    const error=ordersResult.error||historyResult.error||registryResult.error;
    if(error){setRfidDemoMessage('تعذر تحميل بيانات RFID من قاعدة البيانات: '+error.message);setRfidDemoLoading(false);return;}
    setRfidTagRegistry(registryResult.data||[]);
    setRfidRegistryTagNumber(current=>current || String((registryResult.data||[]).find(item=>!item.uid)?.tag_number || 1));
    const orders=ordersResult.data||[],history=historyResult.data||[];
    const mapped=orders.map(order=>{
      const orderEvents=history.filter(event=>event.order_id===order.id);
      const tagsByUid=new Map();
      orderEvents.forEach(event=>{
        const current=tagsByUid.get(event.uid)||{uid:event.uid,status:0,model:'',history:[]};
        current.status=event.stage;
        if(event.model) current.model=event.model;
        current.history.push({stage:event.stage,action:event.action,at:event.created_at,model:event.model||current.model});
        tagsByUid.set(event.uid,current);
      });
      return {id:order.order_code,dbId:order.id,client:order.client_name,phone:order.phone,phone2:order.phone2||'',rug:order.rug_description,notes:order.notes,createdAt:order.created_at,tags:Array.from(tagsByUid.values())};
    });
    setRfidDemoOrders(mapped);setRfidDemoHistory(history);setRfidDemoLoading(false);
  }
  const updateRfidTagAvailability = async (tag, disabled) => {
    if(!tag?.tag_number)return;
    let reason=null;
    if(disabled){
      reason=window.prompt('سبب تعطيل Tag '+tag.tag_number+' (ضائع، تالف...)');
      if(reason===null)return;
      reason=reason.trim();
      if(!reason){setRfidDemoMessage('أدخل سبب التعطيل قبل المتابعة.');return;}
      if(!window.confirm('تأكيد تعطيل Tag '+tag.tag_number+'؟ لن يكون متاحاً لأي طلبية جديدة.'))return;
    } else if(!window.confirm('إعادة تفعيل Tag '+tag.tag_number+' وإرجاعه إلى Disponible؟')) return;
    setRfidDemoLoading(true);
    const {error}=await supabase.rpc('rfid_set_tag_availability',{p_tag_number:tag.tag_number,p_disabled:disabled,p_reason:reason});
    if(error){
      setRfidDemoMessage('تعذر تحديث حالة Tag '+tag.tag_number+': '+error.message);
      setRfidDemoLoading(false);
      return;
    }
    await loadRfidDatabase();
    setRfidDemoMessage(disabled?'تم تعطيل Tag '+tag.tag_number+' بنجاح.':'تمت إعادة تفعيل Tag '+tag.tag_number+' وأصبح Disponible.');
    setRfidDemoLoading(false);
  };
  const updateShopOrderStatus = async (orderId, status) => {
    if(status==='preparing' && !window.confirm('تأكيد قبول الطلبية؟ سيتم إدخالها مباشرة في نظام RFID القديم.')) return;
    if(status==='rejected' && !window.confirm('تأكيد رفض الطلبية؟ سيتم تحرير Tags المحجوزة ولن تنتقل إلى نظام RFID.')) return;
    setShopOrdersMessage('جارٍ تحديث حالة الطلبية…');
    const {error}=await supabase.rpc('shop_admin_set_status',{p_order_id:orderId,p_status:status});
    if(error){setShopOrdersMessage('تعذر تحديث الطلبية: '+error.message);return;}
    await loadRfidDatabase();
    setShopOrdersMessage('تم تحديث حالة الطلبية بنجاح.');
  };
  const markShopOrderTagDelivered = async (orderId, tagNumber) => {
    setShopOrdersMessage('جارٍ تأكيد تسليم القطعة…');
    const {data,error}=await supabase.rpc('shop_admin_mark_tag_delivered',{p_order_id:orderId,p_tag_number:tagNumber});
    if(error){setShopOrdersMessage('تعذر تأكيد التسليم: '+error.message);return;}
    if(data===false){setShopOrdersMessage('هذه القطعة مسجلة كمُسلّمة مسبقاً أو لم تعد مرتبطة بالطلبية.');return;}
    await loadRfidDatabase();
    setShopOrdersMessage('تم تأكيد تسليم Tag رقم '+tagNumber+'.');
  };
  const addRfidUid = (target='stage', rawUid=rfidDemoUid) => {
    const uid=String(rawUid||'').trim().toUpperCase().replace(/\\s+/g,'');
    if(!uid){setRfidDemoMessage('أدخل UID الخاص بالـ Tag أولاً.');return;}
    if(!/^[A-F0-9]{4,32}$/.test(uid)){setRfidDemoMessage('صيغة UID غير صحيحة.');return;}
    const registry=rfidRegistryByUid.get(uid);
    if(!registry){setRfidDemoMessage('هذا UID غير مربوط برقم Tag. اذهب إلى قسم Associer les Tags أسفل الصفحة واربطه أولاً.');return;}
    if(registry.disabled_at){setRfidDemoMessage('هذا Tag معطل ولا يمكن استعماله في طلبية جديدة.');return;}
    if(target==='draft'){
      if(rfidDemoDraftTags.some(item=>item.uid===uid)||rfidDemoDraftTags.some(item=>Number(item.tag_number)===Number(registry.tag_number))||rfidAllTags.some(tag=>tag.uid===uid&&tag.status!==4)){setRfidDemoMessage('هذا Tag مرتبط حالياً بطلبية أو مضاف مسبقاً.');return;}
      if(!rfidDraftModel.trim()){setRfidDemoMessage('أدخل المودال الخاص بهذا Tag قبل إضافته.');return;}
      setRfidDemoDraftTags(old=>[...old,{uid,tag_number:registry.tag_number,model:rfidDraftModel.trim()}]);
      setRfidDraftModel('');setRfidDraftTagNumber('');setRfidDemoUid('');setRfidDemoMessage('تمت إضافة رقم Tag والمودال إلى الطلبية.');return;
    }
    const tag=rfidAllTags.find(item=>item.uid===uid&&item.status===rfidDemoStage-1);
    if(!tag){setRfidDemoMessage('هذا Tag غير موجود في المرحلة السابقة المطلوبة.');return;}
    if(rfidDemoBatch.includes(uid)){setRfidDemoMessage('هذا Tag موجود بالفعل في قائمة العملية الحالية.');return;}
    setRfidDemoBatch(old=>[...old,uid]);setRfidDemoUid('');setRfidDemoMessage('تمت إضافة Tag إلى قائمة التأكيد.');
  };
  const scanRfidNfc = async (target='stage') => {
    if (typeof window === 'undefined' || !('NDEFReader' in window)) { setRfidDemoMessage('هذا المتصفح لا يدعم Web NFC. جرّب Chrome على Android مع تفعيل NFC.'); return; }
    if (!window.isSecureContext) { setRfidDemoMessage('قراءة NFC تتطلب اتصالاً آمناً HTTPS.'); return; }
    if (rfidNfcScanning) return;
    const controller = new AbortController(); rfidNfcAbortRef.current = controller;
    setRfidNfcScanning(true); setRfidDemoMessage('قرّب بطاقة NFC من ظهر الهاتف…');
    try {
      const reader = new window.NDEFReader();
      reader.onreading = (event) => {
        const rawSerial = String(event.serialNumber || '').trim();
        const uid = rawSerial.toUpperCase().replace(/[^A-F0-9]/g, '');
        controller.abort(); rfidNfcAbortRef.current = null; setRfidNfcScanning(false);
        if (!uid) { setRfidDemoMessage('تم اكتشاف البطاقة، لكن Chrome لم يُرجع UID. قد تكون البطاقة غير متوافقة مع Web NFC أو لا تكشف المعرّف.'); return; }
        if (uid.length < 4 || uid.length > 32) { setRfidDemoMessage('تمت قراءة معرّف، لكن صيغته غير مدعومة حالياً: ' + rawSerial); return; }
        setRfidDemoUid(uid);
        if(target==='registry'){setRfidDemoMessage('تمت قراءة UID. اختر رقم Tag ثم اضغط Enregistrer le lien.');return;}
        addRfidUid(target, uid);
      };
      reader.onreadingerror = () => setRfidDemoMessage('تم اكتشاف البطاقة لكن تعذرت قراءة سجل NDEF. هذا لا يؤكد إمكانية قراءة UID عبر المتصفح.');
      await reader.scan({signal:controller.signal}); setRfidDemoMessage('قارئ NFC جاهز. قرّب البطاقة من الهاتف.');
    } catch (error) {
      rfidNfcAbortRef.current = null; setRfidNfcScanning(false);
      const reason = error?.name === 'NotAllowedError' ? 'لم يتم منح إذن NFC للصفحة.' : error?.name === 'NotSupportedError' ? 'الهاتف أو البطاقة لا يدعمان طريقة القراءة المطلوبة.' : error?.name === 'AbortError' ? 'تم إيقاف قراءة NFC.' : (error?.message || 'تعذر تشغيل قارئ NFC.');
      setRfidDemoMessage(reason);
    }
  };
  const stopRfidNfcScan = () => { if (rfidNfcAbortRef.current) rfidNfcAbortRef.current.abort(); rfidNfcAbortRef.current = null; setRfidNfcScanning(false); };
  const saveRfidDemoOrder = async () => {
    if(!rfidDemoDraft.client.trim()||!rfidDemoDraft.phone.trim()||!rfidDemoDraft.rug.trim()){setRfidDemoMessage('أكمل اسم العميل ورقم الهاتف ومعلومات الزربية.');return;}
    if(!rfidDemoDraftTags.length){setRfidDemoMessage('أضف Tag واحداً على الأقل إلى الطلبية.');return;}
    setRfidDemoLoading(true);
    setRfidCustomerTrackingLink('');
    const {data,error}=await supabase.rpc('rfid_create_order_v2',{p_client_name:rfidDemoDraft.client.trim(),p_phone:rfidDemoDraft.phone.trim(),p_phone2:rfidDemoDraft.phone2.trim(),p_rug_description:rfidDemoDraft.rug.trim(),p_notes:rfidDemoDraft.notes.trim(),p_tags:rfidDemoDraftTags});
    if(error){setRfidDemoMessage('لم يتم حفظ الطلبية: '+error.message);setRfidDemoLoading(false);return;}
    setRfidDemoDraft({client:'',phone:'',phone2:'',rug:'',notes:''});setRfidDemoDraftTags([]);
    setRfidCustomerTrackingOrderId(data?.order_id||'');
    const {data: trackingToken,error: trackingError}=await supabase.rpc('rfid_create_customer_tracking_token',{p_order_id:data?.order_id});
    await loadRfidDatabase();
    if(trackingError||!trackingToken){
      setRfidDemoMessage('تم حفظ الطلبية '+(data?.order_code||'')+'، لكن تعذر إنشاء QR. اضغط على «Enregistrer et sauvegarder code QR» لإعادة المحاولة: '+(trackingError?.message||'خطأ غير معروف'));
    } else {
      setRfidCustomerTrackingLink('https://suivimontapis.vercel.app/t/'+trackingToken);
      setRfidDemoMessage('تم حفظ الطلبية '+(data?.order_code||'')+' وإنشاء رابط وQR خاص بها. يمكنك الآن حفظ صورة QR.');
    }
    setRfidDemoLoading(false);
  };
  const openRfidOrderEditor = (order) => {
    setRfidEditingOrder({
      ...order,
      source:'rfid',
      tags: order.tags.map(tag=>({uid:tag.uid,model:tag.model||''}))
    });
    setRfidDemoMessage('');
  };
  const openShopOrderEditor = (order) => {
    setRfidEditingOrder({
      id:order.order_code,
      dbId:order.id,
      source:'shop',
      client:order.client_name||'',
      phone:order.phone||'',
      phone2:order.phone2||'',
      rug:order.description||'',
      notes:order.notes||'',
      tags:(order.tags||[]).map(tag=>({tag_number:tag.tag_number,model:tag.model||''}))
    });
    setRfidDemoMessage('');
  };
  const saveRfidOrderEdits = async () => {
    if(!rfidEditingOrder)return;
    const isShopOrder=rfidEditingOrder.source==='shop';
    if(!String(rfidEditingOrder.client||'').trim()||(!isShopOrder&&(!String(rfidEditingOrder.phone||'').trim()||!String(rfidEditingOrder.rug||'').trim()))){
      setRfidDemoMessage(isShopOrder?'اسم الزبون مطلوب.':'أكمل اسم العميل ورقم الهاتف ومعلومات الزربية.');
      return;
    }
    if(!rfidEditingOrder.tags.length||(!isShopOrder&&rfidEditingOrder.tags.some(tag=>!String(tag.model||'').trim()))){
      setRfidDemoMessage('أدخل المودال لكل Tag.');
      return;
    }
    setRfidDemoLoading(true);
    const result=isShopOrder
      ? await supabase.rpc('shop_admin_update_order',{
          p_order_id:rfidEditingOrder.dbId,
          p_client_name:rfidEditingOrder.client.trim(),
          p_phone:String(rfidEditingOrder.phone||'').trim(),
          p_phone2:String(rfidEditingOrder.phone2||'').trim(),
          p_description:String(rfidEditingOrder.rug||'').trim(),
          p_notes:String(rfidEditingOrder.notes||'').trim(),
          p_tag_models:rfidEditingOrder.tags.map(tag=>({tag_number:tag.tag_number,model:String(tag.model||'').trim()}))
        })
      : await supabase.rpc('rfid_update_order_v1',{
          p_order_id:rfidEditingOrder.dbId,
          p_client_name:rfidEditingOrder.client.trim(),
          p_phone:rfidEditingOrder.phone.trim(),
          p_phone2:rfidEditingOrder.phone2.trim(),
          p_rug_description:rfidEditingOrder.rug.trim(),
          p_notes:String(rfidEditingOrder.notes||'').trim(),
          p_tags:rfidEditingOrder.tags.map(tag=>({uid:tag.uid,model:String(tag.model||'').trim()}))
        });
    if(result.error){
      setRfidDemoMessage('تعذر تعديل الطلبية: '+result.error.message);
      setRfidDemoLoading(false);
      return;
    }
    setRfidEditingOrder(null);
    await loadRfidDatabase();
    setRfidDemoMessage(isShopOrder?'تم تحديث طلبية Africha Shop بنجاح، مع الحفاظ على أرقام Tags.':'تم تحديث معلومات الطلبية بنجاح، مع الحفاظ على أرقام Tags ومراحل التتبع.');
    setRfidDemoLoading(false);
  };
  const retryCreateRfidCustomerQr = async () => {
    if(!rfidCustomerTrackingOrderId)return;
    setRfidDemoLoading(true);
    const {data: trackingToken,error}=await supabase.rpc('rfid_create_customer_tracking_token',{p_order_id:rfidCustomerTrackingOrderId});
    if(error||!trackingToken){setRfidDemoMessage('تعذر إنشاء QR: '+(error?.message||'لم يرجع الخادم رمز التتبع.'));}
    else {setRfidCustomerTrackingLink('https://suivimontapis.vercel.app/t/'+trackingToken);setRfidDemoMessage('تم إنشاء QR بنجاح. اضغط على «Sauvegarder le code QR» لحفظ الصورة.');}
    setRfidDemoLoading(false);
  };
  const openRfidOrderQr = async (order) => {
    setRfidCustomerTrackingOrderId(order.dbId);
    setRfidQrOrderLabel(order.id);
    setRfidDemoLoading(true);
    setRfidDemoMessage('');
    const {data: trackingToken,error}=await supabase.rpc('rfid_get_customer_tracking_token',{p_order_id:order.dbId});
    if(!error&&trackingToken){
      setRfidCustomerTrackingLink('https://suivimontapis.vercel.app/t/'+trackingToken);
      setRfidDemoMessage('تم عرض نفس QR الأصلي للطلبية '+order.id+' دون تغيير الرابط.');
      setRfidDemoLoading(false);
      return;
    }
    const isLegacyToken=String(error?.message||'').includes('QR_LEGACY_NOT_RECOVERABLE');
    if(isLegacyToken){
      const shouldCreate=window.confirm('هذا QR قديم ولا يمكن استرجاع صورته من قاعدة البيانات، لكن الرمز القديم يبقى صالحاً. هل تريد إنشاء QR جديد؟ سيُبطل الرمز القديم عند الزبون.');
      if(shouldCreate){
        const {data:newToken,error:createError}=await supabase.rpc('rfid_create_customer_tracking_token',{p_order_id:order.dbId});
        if(createError||!newToken) setRfidDemoMessage('تعذر إنشاء QR جديد: '+(createError?.message||'خطأ غير معروف.'));
        else {
          setRfidCustomerTrackingLink('https://suivimontapis.vercel.app/t/'+newToken);
          setRfidDemoMessage('تم إنشاء QR جديد للطلبية '+order.id+'. الرمز القديم لم يعد صالحاً.');
        }
      } else {
        setRfidDemoMessage('تم إلغاء العملية. لم يتم تغيير QR القديم وما زال صالحاً عند الزبون.');
      }
    } else {
      setRfidDemoMessage('تعذر استرجاع QR: '+(error?.message||'لم يرجع الخادم رمز التتبع.'));
    }
    setRfidDemoLoading(false);
  };
  const renewRfidCustomerQr = async () => {
    if(!rfidCustomerTrackingOrderId)return;
    if(!window.confirm('تجديد QR سيُبطل الرمز القديم الذي قد يكون عند الزبون. هل تريد إنشاء رابط جديد؟'))return;
    setRfidDemoLoading(true);
    const {data:trackingToken,error}=await supabase.rpc('rfid_create_customer_tracking_token',{p_order_id:rfidCustomerTrackingOrderId});
    if(error||!trackingToken) setRfidDemoMessage('تعذر تجديد QR: '+(error?.message||'خطأ غير معروف.'));
    else {
      setRfidCustomerTrackingLink('https://suivimontapis.vercel.app/t/'+trackingToken);
      setRfidDemoMessage('تم تجديد QR. الرابط السابق لم يعد صالحاً.');
    }
    setRfidDemoLoading(false);
  };
  const downloadRfidCustomerQr = () => {
    const target=document.getElementById('rfid-customer-qr-active') || document.getElementById('rfid-customer-qr');
    const canvas=target?.querySelector('canvas');
    const img=target?.querySelector('img');
    const dataUrl=canvas?.toDataURL('image/png')||img?.src;
    if(!dataUrl){setRfidDemoMessage('رمز QR لم يجهز بعد. انتظر لحظة ثم أعد المحاولة.');return;}
    const link=document.createElement('a');link.href=dataUrl;link.download='QR-Suivi-Mon-Tapis.png';document.body.appendChild(link);link.click();link.remove();
    setRfidDemoMessage('تم تجهيز صورة QR للحفظ على هاتفك.');
  };
  const confirmRfidDemoBatch = async () => {
    if(!rfidDemoBatch.length){setRfidDemoMessage('امسح Tag واحداً على الأقل قبل التأكيد.');return;}
    setRfidDemoLoading(true);
    const {data,error}=await supabase.rpc('rfid_confirm_batch',{p_stage:rfidDemoStage,p_tag_uids:rfidDemoBatch});
    if(error){setRfidDemoMessage('لم يتم تأكيد العملية: '+error.message);setRfidDemoLoading(false);return;}
    const count=data?.confirmed_count||rfidDemoBatch.length;
    setRfidDemoBatch([]);await loadRfidDatabase();setRfidDemoMessage('تم تأكيد '+count+' Tag وحفظ انتقالها في قاعدة البيانات.');
  };
  const navItems = [
    {
      id: 'dashboard',
      label: language === 'ar' ? 'لوحة التحكم' : 'Tableau de bord',
      icon: '⌂',
      adminOnly: true,
    },
    {
      id: 'imports',
      label: language === 'ar' ? 'الاستيراد والمراقبة' : 'Imports et contrôle',
      icon: '⇧',
      adminOnly: true,
    },
    {
      id: 'inventaire',
      label: 'Inventaire',
      icon: '▦',
    },
    {
      id: 'inventaire-settings',
      label: 'Paramètres inventaire',
      icon: '⚙',
      adminOnly: true,
    },
    {
      id: 'statistics',
      label: language === 'ar' ? 'الإحصائيات' : 'Statistiques',
      icon: '▥',
      admin: true,
    },
    {
      id: 'products',
      label: language === 'ar' ? 'جميع المنتجات' : 'Tous les produits',
      icon: '▦',
    },
    {
      id: 'analysis',
      label: language === 'ar' ? 'تحليل البضاعة' : 'Analyse Marchandise',
      icon: '⌁',
      admin: true,
    },
    { id: 'tapis', label: 'Tapis', icon: '▧', adminOnly: true },
    { id: 'rfid-couloir', label: 'Suivie Couloir Moquette', icon: '◉', adminOnly: true },
    { id: 'mosque-simulation', label: 'Simulation mosquée', icon: '▦' },
    {
      id: 'ai-analysis',
      label: language === 'ar' ? 'التحليل الذكي' : 'Analyse intelligente',
      icon: '✧',
      admin: true,
    },
    {
      id: 'chora-matelas',
      label: language === 'ar' ? 'Chora & Matelas' : 'Chora & Matelas',
      icon: '▤',
    },
    { id: 'sales', label: 'Bon de vente', icon: '▧' },
    { id: 'labels', label: 'Étiquettes prix', icon: '▤' },
    { id: 'barcode', label: 'Code à barre', icon: '▦' },
    {
      id: 'photos',
      label: language === 'ar' ? 'صور المنتجات' : 'Photos des produits',
      icon: '▧',
    },
    {
      id: 'requests',
      label: language === 'ar' ? 'طلبات الزبائن' : 'Demandes clients',
      icon: '☷',
      adminOnly: true,
    },
    {
      id: 'notes',
      label: language === 'ar' ? 'ملاحظات الزبائن' : 'Notes clients',
      icon: '✎',
      adminOnly: false,
    },
    {
      id: 'settings',
      label: language === 'ar' ? 'الإعدادات' : 'Paramètres',
      icon: '⚙',
    },
  ];

  const isAdmin = user?.profile?.role === 'admin';
  useEffect(()=>{if(activePage==='rfid-couloir'&&isAdmin)loadRfidDatabase();},[activePage,isAdmin]);
  useEffect(()=>{
    if(!rfidCustomerTrackingLink)return;
    const target=document.getElementById('rfid-customer-qr-active') || document.getElementById('rfid-customer-qr');
    if(!target)return;
    target.innerHTML='';
    if(window.QRCode){
      new window.QRCode(target,{text:rfidCustomerTrackingLink,width:180,height:180,colorDark:'#102d50',colorLight:'#ffffff',correctLevel:window.QRCode.CorrectLevel?.M||0});
    }
    return ()=>{target.innerHTML='';};
  },[rfidCustomerTrackingLink]);

  const canViewPage = (pageId) => pageId === 'tapis' ? isAdmin : isAdmin || (['sales', 'labels', 'barcode'].includes(pageId) ? pagePermissions[pageId] === true : pagePermissions[pageId] === true || (!navItems?.find?.((item) => item.id === pageId)?.admin && !navItems?.find?.((item) => item.id === pageId)?.adminOnly && pagePermissions[pageId] !== false));
  const normalizeName = (value) =>
    String(value || '')
      .toLocaleUpperCase('fr')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Z0-9]/g, '');
  const matchesTableSearch = (query, ...values) => {
    const tokens = String(query || '').toLocaleUpperCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9]+/).filter(Boolean);
    if (!tokens.length) return true;
    const words = values.join(' ').toLocaleUpperCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9]+/).filter(Boolean);
    return tokens.every((token) => words.some((word) => word.startsWith(token) || word.includes(token)));
  };
  const pageProducts = (activePage === 'products' ? catalogProducts : products).filter((product) => {
    const normalizedName = normalizeName(product.name);
    const searchTokens = String(searchTerm || '').toLocaleUpperCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9]+/).filter(Boolean);
    const nameTokens = String(product.name || '').toLocaleUpperCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9]+/).filter(Boolean);
    const searchMatch = !searchTokens.length || searchTokens.every((token) =>
      nameTokens.some((word) => word.startsWith(token) || word.includes(token))
    );
    const isArina = normalizedName.includes('EUROPARINA') || (normalizedName.includes('EUROP') && normalizedName.includes('ARINA'));
    const isChora = normalizedName.includes('CHORA');
    const isVoilage = normalizedName.includes('VOILAGE');
    const isRideau = normalizedName.includes('RIDEAU') && !normalizedName.includes('CUISINE');
    const pageMatch =
      activePage === 'arina' ? isArina :
      activePage === 'textiles' ? (isChora || isVoilage || isRideau) : true;
    const canSeeZeroNegativeOnArina =
      activePage === 'arina' &&
      showArinaZeroStock &&
      (isAdmin || Boolean(user?.profile?.can_view_zero_negative_products));
    const inactiveArinaAllowed =
      activePage === 'arina' &&
      showArinaZeroStock &&
      (isAdmin || Boolean(user?.profile?.can_view_zero_negative_products)) &&
      product.is_active === false &&
      Number(product.current_quantity) === 0;
    const stockAllowed =
      Number(product.current_quantity) > 0 ||
      activePage === 'products' ||
      (isAdmin && activePage !== 'arina') ||
      canSeeZeroNegativeOnArina;
    const activeAllowed = product.is_active !== false || inactiveArinaAllowed;
    // Les produits absents du dernier PDF doivent rester visibles :
    // leur quantité affichée est déjà ramenée à 0 dans loadProducts().
    return searchMatch && pageMatch && activeAllowed && stockAllowed;
  });

  const sortedProducts = [...pageProducts].sort((a, b) => {
    const aValue = a[sortKey];
    const bValue = b[sortKey];
    let comparison = 0;

    if (
      ['current_quantity', 'wholesale_price', 'retail_price'].includes(sortKey)
    ) {
      const aNumber = aValue == null ? 0 : Number(aValue);
      const bNumber = bValue == null ? 0 : Number(bValue);
      comparison = aNumber - bNumber;
    } else {
      comparison = String(aValue ?? '').localeCompare(
        String(bValue ?? ''),
        'fr',
        { numeric: true, sensitivity: 'base' }
      );
    }

    return sortDirection === 'asc' ? comparison : -comparison;
  });
  const africhaSortedProducts = products.filter((product) => {
    const normalized = normalizeName(product.name);
    const tokens = String(searchTerm || '').toLocaleUpperCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9]+/).filter(Boolean);
    const words = String(product.name || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9]+/).filter(Boolean);
    const isAfrichaShop = normalized.includes('AFRICHASHOP') || (normalized.includes('AFRICHA') && normalized.includes('SHOP'));
    const match = isAfrichaShop && (!tokens.length || tokens.every((token)=>words.some((word)=>word.startsWith(token)||word.includes(token))));
    return match && (Number(product.current_quantity) > 0 || (showArinaZeroStock && (isAdmin || Boolean(user?.profile?.can_view_zero_negative_products))));
  }).sort((a,b)=>{
    const av=a[sortKey], bv=b[sortKey];
    const numeric=['current_quantity','wholesale_price','retail_price'].includes(sortKey);
    const cmp=numeric ? Number(av||0)-Number(bv||0) : String(av??'').localeCompare(String(bv??''),'fr',{numeric:true,sensitivity:'base'});
    return sortDirection==='asc'?cmp:-cmp;
  });
  const africhaTotalPages = Math.max(1, Math.ceil(africhaSortedProducts.length / pageSize));
  const africhaPageProducts = africhaSortedProducts.slice((Math.min(currentPage,africhaTotalPages)-1)*pageSize, Math.min(currentPage,africhaTotalPages)*pageSize);
  const totalPages = Math.max(1, Math.ceil(sortedProducts.length / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const paginatedProducts = sortedProducts.slice(
    (safeCurrentPage - 1) * pageSize,
    safeCurrentPage * pageSize
  );

  function changeSort(key) {
    if (sortKey === key) {
      setSortDirection((direction) => (direction === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDirection('asc');
    }
    setCurrentPage(1);
  }

  function sortLabel(key, label) {
    return `${label}${
      sortKey === key ? (sortDirection === 'asc' ? ' ▲' : ' ▼') : ''
    }`;
  }

  function getLastStockAdjustment(productRef) {
    return stockHistory.find(
      (item) => (item.details?.product_ref || item.entity_id) === productRef
    );
  }

  const negativeProducts = products
    .filter((product) => Number(product.current_quantity) < 0)
    .sort((a, b) => {
      const aChange = getLastStockAdjustment(a.product_ref)?.created_at;
      const bChange = getLastStockAdjustment(b.product_ref)?.created_at;
      if (aChange && bChange) return new Date(bChange) - new Date(aChange);
      if (aChange) return -1;
      if (bChange) return 1;
      return String(a.product_ref ?? '').localeCompare(
        String(b.product_ref ?? ''),
        'fr',
        { numeric: true }
      );
    });

  const negativeTapisProducts = (catalogProducts || [])
    .filter((product) => product.catalog_source === 'tapis_products' && Number(product.current_quantity) < 0)
    .sort((a, b) => String(a.product_ref || '').localeCompare(String(b.product_ref || ''), 'fr', { numeric: true }));

  const activeRequests = replenishmentRequests.filter(
    (request) => !request.archived_at
  );
  const archivedRequests = replenishmentRequests.filter((request) =>
    Boolean(request.archived_at)
  );
  const newRequestsCount = activeRequests.filter(
    (request) => request.status === 'new'
  ).length;

  const visibleNavItems = navItems
    .filter((item) => item.id !== 'tapis' || isAdmin)
    .filter((item) => (!item.admin || isAdmin || pagePermissions[item.id] === true) && (!item.adminOnly || isAdmin || pagePermissions[item.id] === true))
    .filter((item) => !hiddenPages.includes(item.id))
    .filter((item) => isAdmin || pagePermissions[item.id] !== false)
    .filter((item) => isAdmin || !['sales', 'labels', 'barcode'].includes(item.id) || pagePermissions[item.id] === true)
    .sort((a, b) => {
      if (a.id === 'dashboard') return -1;
      if (b.id === 'dashboard') return 1;
      if (a.id === 'imports') return -1;
      if (b.id === 'imports') return 1;
      const ai = pageOrder.indexOf(a.id); const bi = pageOrder.indexOf(b.id);
      if (ai < 0 && bi < 0) return navItems.findIndex(x => x.id === a.id) - navItems.findIndex(x => x.id === b.id);
      if (ai < 0) return 1; if (bi < 0) return -1; return ai - bi;
    });
  const activePageTitle =
    navItems.find((item) => item.id === activePage)?.label || 'Africha Hamiz Assistant';
  const lastStockUpdate = stockHistory[0]?.created_at;
  const newRequests = activeRequests.filter(
    (request) => request.status === 'new'
  );
  const urgentNewRequests = newRequests.filter((request) => request.is_urgent);
  const tableSortButtonStyle = { border: 0, padding: 0, background: 'transparent', color: 'inherit', font: 'inherit', fontWeight: 700, cursor: 'pointer', textAlign: 'inherit' };
  const styles = {
    button: {
      border: 0,
      borderRadius: 9,
      padding: '10px 14px',
      cursor: 'pointer',
      fontWeight: 700,
      background: '#102b46',
      color: '#fff',
    },
    secondary: {
      border: '1px solid #d5dfeb',
      borderRadius: 9,
      padding: '9px 12px',
      cursor: 'pointer',
      fontWeight: 600,
      background: '#fff',
      color: '#102b46',
    },
    card: {
      background: '#fff',
      border: '1px solid #e2e8f0',
      borderRadius: 14,
      padding: 18,
      boxShadow: '0 3px 12px rgba(16,43,70,.04)',
      minWidth: 0,
    },
    field: {
      boxSizing: 'border-box',
      width: '100%',
      border: '1px solid #d5dfeb',
      borderRadius: 9,
      padding: '11px 12px',
      font: 'inherit',
      background: '#fff',
      color: '#102b46',
    },
    th: {
      textAlign: 'left',
      padding: '12px 10px',
      background: '#f1f5f9',
      color: '#526477',
      fontSize: 12,
      whiteSpace: 'nowrap',
      cursor: 'pointer',
    },
    td: {
      padding: '12px 10px',
      borderTop: '1px solid #edf1f5',
      verticalAlign: 'middle',
    },
  };

  function productActions(product) {
    return (
      <div className="ls-actions">
        <button style={styles.secondary} onClick={() => hideProduct(product)}>{language === 'ar' ? 'إخفاء' : 'Masquer'}</button>
        {isAdmin ? null : product.catalog_source === 'tapis_products' ? (
          <span className="ls-muted">Consultation uniquement</span>
        ) : user?.profile?.role === 'trader' && (activePage === 'arina' || (activePage === 'chora-matelas' && (normalizeName(product.name).includes('EUROP') || normalizeName(product.name).includes('AFRICHA')))) ? (
          <>
            <label
              className="ls-muted"
              style={{ display: 'block', marginBottom: 5 }}
            >
              {language === 'ar' ? 'الكمية المطلوبة' : 'Quantité souhaitée'}
            </label>
            <input
              type="number"
              min="1"
              step="1"
              style={{ ...styles.field, width: 110, marginBottom: 8 }}
              value={arinaQuantities[product.id] ?? ''}
              onChange={(event) =>
                setArinaQuantities((current) => ({
                  ...current,
                  [product.id]: event.target.value,
                }))
              }
              placeholder={language === 'ar' ? 'الكمية' : 'Qté'}
            />
            <button
              style={styles.button}
              onClick={() => requestUrgentArina(product)}
            >
              {language === 'ar'
                ? 'طلب مرتبة مستعجل'
                : 'Demande matelas urgente'}
            </button>
          </>
        ) : user?.profile?.role === 'trader' ? (
          <>
            <button
              style={styles.button}
              onClick={() => requestReplenishment(product, 'quantity')}
            >
              {language === 'ar' ? 'طلب كمية' : 'Demander une quantité'}
            </button>
            <button
              style={styles.secondary}
              onClick={() => requestReplenishment(product, 'need_item')}
            >
              {language === 'ar'
                ? 'أحتاج هذا المنتج'
                : 'J’ai besoin de cet article'}
            </button>
          </>
        ) : (
          <span className="ls-muted">Consultation uniquement</span>
        )}
      </div>
    );
  }

  function productTableRows() {
    const hideProductActionColumn = activePage === 'products' && ['trader', 'viewer'].includes(String(user?.profile?.role || '').trim().toLowerCase());
    const catalogCell = { ...styles.td, fontSize: hideProductActionColumn ? 14 : undefined };
    if (!paginatedProducts.length)
      return (
        <tr>
          <td
            colSpan={(hideProductActionColumn ? 4 : 5) + (activePage === 'products' && showProductReference ? 1 : 0)}
            style={{ ...catalogCell, textAlign: 'center', color: '#64748b' }}
          >
            Aucun produit trouvé.
          </td>
        </tr>
      );
    return paginatedProducts.map((product) => (
      <tr key={`${product.catalog_source || 'products'}:${product.id || product.product_ref}`}>
        
        {activePage === 'products' && showProductReference && <td style={{ ...catalogCell, whiteSpace: 'nowrap' }}>{product.reference_1 || '—'}</td>}
        <td style={{ ...catalogCell, fontSize: hideProductActionColumn ? 15 : undefined }}>
          <span style={{display:'inline-flex',alignItems:'center',gap:8}}>
            {activePage === 'textiles' && product.catalog_source !== 'tapis_products' && photoFor(product.id) ? <img src={photoFor(product.id)} alt="" onClick={()=>setPhotoPreview({url:photoFor(product.id),name:product.name})} style={{width:38,height:38,objectFit:'cover',borderRadius:6,cursor:'zoom-in'}}/> : null}
            <span style={{ fontWeight: activePage === 'products' ? 700 : undefined }}>{product.name}{activePage === 'products' && product.catalog_source === 'tapis_products' ? <small style={{display:'inline-block',marginInlineStart:8,padding:'2px 7px',borderRadius:6,background:'#eef2ff',color:'#475569',fontSize:11,fontWeight:700}}>Tapis</small> : null}{activePage === 'arina' && normalizeName(product.name).includes('AFRICHA') ? <small style={{display:'block',color:'#64748b'}}>Africha Shop</small> : activePage === 'arina' ? <small style={{display:'block',color:'#64748b'}}>Europ Arina</small> : null}</span>
          </span>
        </td>
        <td
          style={{
            ...catalogCell,
            width: hideProductActionColumn ? '10%' : undefined,
            color: Number(product.current_quantity) < 0 ? '#b42318' : '#102b46',
            fontWeight: 800,
          }}
        >
          {isAdmin || showTraderQuantities
            ? product.current_quantity
            : Number(product.current_quantity) <= 0
            ? 'Rupture'
            : Number(product.current_quantity) <=
              Number(product.min_stock_level ?? 5)
            ? 'Proche rupture'
            : 'Disponible'}
          {Number(product.current_quantity) < 0 && ' ⚠️'}
        </td>
        <td style={styles.td}>{product.wholesale_price ?? '—'} DA</td>
        <td style={styles.td}>{product.retail_price ?? '—'} DA</td>
        {!hideProductActionColumn && <td style={catalogCell}>{productActions(product)}</td>}
      </tr>
    ));
  }

  function productCards() {
    if (!paginatedProducts.length)
      return (
        <div style={{ ...styles.card, textAlign: 'center', color: '#64748b' }}>
          Aucun produit trouvé.
        </div>
      );
    return (
      <div className="ls-product-cards">
        {paginatedProducts.map((product) => (
          <article key={`${product.catalog_source || 'products'}:${product.id || product.product_ref}`} style={styles.card}>
            <div style={{ minWidth: 0 }}>
              <div style={{ color: '#64748b', fontSize: 12 }}>
                Réf. {product.product_ref}
              </div>
              <strong style={{display:'flex',alignItems:'center',gap:8}}>{activePage === 'textiles' && product.catalog_source !== 'tapis_products' && photoFor(product.id) ? <img src={photoFor(product.id)} alt="" onClick={()=>setPhotoPreview({url:photoFor(product.id),name:product.name})} style={{width:42,height:42,objectFit:'cover',borderRadius:6,cursor:'zoom-in'}}/> : null}{product.name}{activePage === 'products' && product.catalog_source === 'tapis_products' ? <small style={{marginInlineStart:8,padding:'2px 7px',borderRadius:6,background:'#eef2ff',color:'#475569',fontSize:11}}>Tapis</small> : null}</strong>
            </div>
            <div className="ls-card-metrics">
              <div>
                <small>Quantité</small>
                <strong
                  style={{
                    color:
                      Number(product.current_quantity) < 0
                        ? '#b42318'
                        : '#102b46',
                  }}
                >
                  {isAdmin || showTraderQuantities
                    ? product.current_quantity
                    : Number(product.current_quantity) <= 0
                    ? 'Rupture'
                    : Number(product.current_quantity) <=
                      Number(product.min_stock_level ?? 5)
                    ? 'Proche rupture'
                    : 'Disponible'}
                </strong>
              </div>
              <div>
                <small>Prix de gros</small>
                <strong>{product.wholesale_price ?? '—'} DA</strong>
              </div>
              <div>
                <small>Prix de détail</small>
                <strong>{product.retail_price ?? '—'} DA</strong>
              </div>
            </div>
            {productActions(product)}
          </article>
        ))}
      </div>
    );
  }

  return (
    <div
      className={`ls-app ${typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() ? 'ls-native' : 'ls-web'} ${theme === 'dark' || (theme === 'system' && typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'ls-dark' : ''}`}
      style={{ '--ls-accent': accentColor }}
      dir={language === 'ar' ? 'rtl' : 'ltr'}
    >
      <style>{`
        .ls-app{--ls-card:#fff;--ls-card-soft:#f8fafc;--ls-border:#e2e8f0;--ls-text:#102b46;--ls-text-muted:#64748b;--ls-table-head:#f1f5f9;--ls-table-line:#edf1f5}.ls-app .analysis-layout{display:flex;flex-direction:column}.ls-app .analysis-decrease{order:1}.ls-app .analysis-suggestions{order:2}
        .ls-dark{--ls-card:#182431;--ls-card-soft:#223242;--ls-border:#405266;--ls-text:#e7edf4;--ls-text-muted:#bdc9d6;--ls-table-head:#263747;--ls-table-line:#334456}
        *{box-sizing:border-box} body{margin:0;background:#f3f6fa;font-family:Inter,Arial,sans-serif;color:#102b46}
        .ls-app{min-height:100vh;background:#f3f6fa;color:#102b46}.ls-login{max-width:440px;margin:7vh auto;padding:30px;background:#fff;border:1px solid #e2e8f0;border-radius:20px;box-shadow:0 15px 45px rgba(16,43,70,.09)}
        .ls-brand{display:flex;align-items:center;gap:12px}.ls-brand-mark{display:grid;place-items:center;background:#fff;color:#102b46;border-radius:12px;width:42px;height:42px;font-weight:900;font-size:19px}.ls-layout{display:grid;grid-template-columns:250px minmax(0,1fr);min-height:100vh}.ls-sidebar{background:#102b46;color:#fff;padding:22px 14px;display:flex;flex-direction:column;gap:20px}.ls-nav{display:flex;flex-direction:column;gap:5px}.ls-nav button{display:flex;gap:11px;align-items:center;width:100%;border:0;border-radius:10px;padding:12px;color:#d8e4f1;background:transparent;text-align:left;cursor:pointer;font-weight:600}.ls-nav button.active,.ls-nav button:hover{background:#214361;color:#fff}.ls-nav .ls-count{margin-left:auto;background:#e5484d;color:white;border-radius:20px;padding:2px 7px;font-size:11px}.ls-main{min-width:0;padding:26px clamp(14px,3vw,34px) 50px}.ls-topbar{display:flex;justify-content:space-between;align-items:center;gap:14px;margin-bottom:24px}.ls-panel{background:white;border:1px solid #e2e8f0;border-radius:14px;padding:18px;margin-bottom:18px;min-width:0}.ls-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:18px}.ls-stat{padding:18px;background:white;border:1px solid #e2e8f0;border-radius:14px}.ls-stat small{display:block;color:#64748b;margin-bottom:8px}.ls-stat strong{font-size:25px}.ls-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:12px 0 16px}.ls-search{flex:1;min-width:200px}.ls-table-wrap{width:100%;overflow-x:auto;border:1px solid #e2e8f0;border-radius:12px}.ls-table{width:100%;border-collapse:collapse;min-width:850px;background:white}.ls-products-readonly-table th{font-size:13px!important}.ls-products-readonly-table td{font-size:14px}.ls-table th button{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:0}.ls-actions{display:flex;gap:7px;flex-wrap:wrap}.ls-actions button{font-size:12px;padding:8px 9px}.ls-pagination{display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px}.ls-product-cards{display:none}.ls-photo-placeholder{width:78px;height:78px;display:grid;place-items:center;border-radius:10px;background:#edf2f7;color:#9aaabd;font-weight:900}.ls-card-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:16px 0}.ls-card-metrics>div{background:#f5f8fb;border-radius:9px;padding:10px;min-width:0}.ls-card-metrics small{display:block;color:#64748b;font-size:11px;margin-bottom:5px}.ls-card-metrics strong{font-size:13px;overflow-wrap:anywhere}.ls-alert{padding:12px 14px;border-radius:10px;background:#fff2e0;color:#9a4b00;border:1px solid #ffddb0;margin:12px 0}.ls-message{padding:12px 14px;background:#eaf2ff;border:1px solid #cbdcf5;border-radius:10px;margin-bottom:16px;overflow-wrap:anywhere}
        .ah-toast-positioner{position:fixed;top:calc(env(safe-area-inset-top,0px) + 16px);left:50%;transform:translateX(-50%);z-index:30000;width:min(440px,calc(100vw - 28px));pointer-events:none}
        .ah-floating-toast{display:flex;align-items:center;gap:11px;width:100%;min-height:58px;padding:11px 12px;border:1px solid;border-radius:15px;box-shadow:0 12px 34px rgba(15,23,42,.18);font-size:14px;font-weight:700;line-height:1.4;overflow-wrap:anywhere;pointer-events:auto;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none;animation:ah-toast-enter .24s cubic-bezier(.2,.8,.2,1) both}
        .ah-floating-toast:active{cursor:grabbing}.ah-toast-icon{width:30px;height:30px;flex:0 0 30px;border-radius:50%;display:grid;place-items:center;font-size:17px;font-weight:900}.ah-toast-text{flex:1;min-width:0}.ah-toast-close{width:28px;height:28px;flex:0 0 28px;padding:0;border:0;border-radius:50%;background:rgba(15,23,42,.06);color:inherit;font-size:21px;line-height:1;cursor:pointer;display:grid;place-items:center}
        @keyframes ah-toast-enter{from{opacity:0}to{opacity:1}}
        @media(prefers-reduced-motion:reduce){.ah-floating-toast{animation:none!important;transition:none!important}}.ls-request{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;padding:14px 0;border-top:1px solid #edf1f5}.ls-muted{color:#64748b;font-size:13px}.ls-photo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:14px}.ls-photo-grid img{width:100%;aspect-ratio:1/1;object-fit:cover;border-radius:10px;background:#f1f5f9}.ls-input-row{display:grid;grid-template-columns:1fr 1fr auto;gap:10px;align-items:end}.ls-footer-note{color:#8ba0b5;font-size:12px;line-height:1.5;margin-top:auto;padding:8px}
        .ls-app .ls-muted{color:#526477}.ls-app h1,.ls-app h2,.ls-app h3,.ls-app strong{color:inherit}.ls-app section,.ls-app article{color:#102b46}.ls-app .ls-panel strong{color:inherit}.ls-app .ls-panel h2,.ls-app .ls-panel h3{color:#102b46}.ls-app .ls-panel .ls-muted{color:#475569}.ls-import-panel{background:#ffffff!important;color:#102b46!important}.ls-import-panel h2,.ls-import-panel strong,.ls-import-panel .ls-muted{color:#243b53!important}.ls-dark .ls-import-panel{background:#182431!important;color:#e7edf4!important}.ls-dark .ls-import-panel h2,.ls-dark .ls-import-panel strong,.ls-dark .ls-import-panel .ls-muted{color:#e7edf4!important}.ls-dark{background:#101820!important;color:#e7edf4!important}.ls-dark .ls-panel h2,.ls-dark .ls-panel h3{color:#e7edf4!important}.ls-dark .ls-panel,.ls-dark .ls-panel strong,.ls-dark .ls-panel label{color:#e7edf4!important}.ls-dark .ls-panel [style*='background: rgb(245, 248, 251)'],.ls-dark .ls-panel [style*='background: rgb(245, 248, 251)']{background:#223242!important;color:#e7edf4!important}.ls-dark .ls-app .ls-muted{color:#bdc9d6!important}.ls-dark .ls-main,.ls-dark .ls-panel,.ls-dark .ls-stat,.ls-dark .ls-table,.ls-dark .ls-login{background:#182431!important;color:#e7edf4!important;border-color:#334456!important}.ls-dark .ls-table-wrap{border-color:#334456!important}.ls-dark .ls-app,.ls-dark .ls-panel,.ls-dark .ls-stat,.ls-dark .ls-table,.ls-dark .ls-login{color:#e7edf4!important}.ls-dark .ls-panel [style*='background: rgb(245, 248, 251)'],.ls-dark .ls-panel [style*='background: rgb(255, 255, 255)'],.ls-dark .ls-panel [style*='background: white']{background:#223242!important;color:#e7edf4!important}.ls-dark .ls-panel .ls-muted{color:#bdc9d6!important}.ls-dark [style*='background: rgb(245, 248, 251)'],.ls-dark [style*='background: rgb(255, 255, 255)'],.ls-dark [style*='background: white']{background:#182431!important;color:#e7edf4!important}.ls-dark .ls-alert{background:#3b2b19!important;color:#ffd7a8!important}.ls-dark .ls-table td,.ls-dark .ls-table th,.ls-dark article{border-color:#334456!important;color:#e7edf4}.ls-dark .ls-table td[style*='#102b46']{color:#e7edf4!important}.ls-dark .ls-table td[style*='color: rgb(16, 43, 70)'],.ls-dark .ls-table td[style*='color: #102b46']{color:#e7edf4!important}.ls-dark .ls-table td[style*='color: rgb(180, 35, 24)'],.ls-dark .ls-table td[style*='color: #b42318']{color:#ff9b9b!important}.ls-dark .ls-card-metrics strong[style*='#102b46']{color:#e7edf4!important}.ls-dark input,.ls-dark select,.ls-dark textarea{background:#111b25!important;color:#e7edf4!important;border-color:#405266!important}.ls-dark .ls-card-metrics>div,.ls-dark [style*="background: rgb(245, 248, 251)"],.ls-dark [style*="background: rgb(245, 248, 251)"]{background:#223242!important;color:#e7edf4!important}.ls-dark .ls-muted{color:#a9b8c8!important}.ls-dark .ls-message{background:#20344a!important;color:#e7edf4!important;border-color:#405266!important}
        @media(max-width:1050px){.ls-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.ls-layout{grid-template-columns:215px minmax(0,1fr)}}
        @media(max-width:760px){.stock-decrease-table{width:100%;min-width:0!important;table-layout:fixed}.stock-decrease-table th{font-size:10px!important;line-height:1.15;white-space:normal;overflow-wrap:anywhere;padding:7px 3px!important}.stock-decrease-table td{padding:8px 3px!important;text-align:center}.stock-decrease-table th:nth-child(1),.stock-decrease-table td:nth-child(1){width:7%}.stock-decrease-table th:nth-child(2),.stock-decrease-table td:nth-child(2){width:25%}.stock-decrease-table th:nth-child(3),.stock-decrease-table td:nth-child(3),.stock-decrease-table th:nth-child(4),.stock-decrease-table td:nth-child(4),.stock-decrease-table th:nth-child(5),.stock-decrease-table td:nth-child(5){width:11%}.stock-decrease-table th:nth-child(6),.stock-decrease-table td:nth-child(6),.stock-decrease-table th:nth-child(7),.stock-decrease-table td:nth-child(7){width:15%}.stock-decrease-table th:nth-child(8),.stock-decrease-table td:nth-child(8){width:9%}.stock-decrease-designation{font-size:16px!important;font-weight:700;line-height:1.2;white-space:normal;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden;overflow-wrap:break-word;word-break:normal}.ls-layout{display:block}.ls-sidebar{position:sticky;top:0;z-index:10;padding:10px 12px;gap:10px}.ls-sidebar-head{display:flex;justify-content:space-between;align-items:center}.ls-nav{flex-direction:row;overflow-x:auto;gap:6px;padding-bottom:2px;scrollbar-width:thin}.ls-nav button{white-space:nowrap;width:auto;flex-shrink:0;padding:10px 12px;font-size:12px}.ls-nav button .ls-nav-text{display:inline}.ls-footer-note{display:none}.ls-main{padding:16px 12px 38px}.ls-topbar{align-items:flex-start;flex-direction:column;margin-bottom:16px}.ls-topbar-actions{width:100%;display:flex;gap:8px;flex-wrap:wrap}.ls-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.ls-stat{padding:13px}.ls-stat strong{font-size:21px}.ls-table-wrap:not(.ls-force-table){display:none}.ls-product-cards{display:grid;grid-template-columns:1fr;gap:12px}.ls-panel{padding:13px}.ls-input-row{grid-template-columns:1fr}.ls-request{grid-template-columns:1fr}.ls-actions button{flex:1}.ls-login{margin:5vh 14px;padding:22px}.ls-card-metrics{gap:6px}.ls-card-metrics>div{padding:8px}.ls-card-metrics strong{font-size:12px}}

        /* Soft Editorial refresh — isolated to the preview branch */
        .ls-app{background:#f7f6f2;color:#2a2f38;font-family:Inter,Arial,sans-serif}
        .ls-layout{background:#f7f6f2;grid-template-columns:252px minmax(0,1fr)}
        .ls-sidebar{background:#fff;color:#2a2f38;border:1px solid #ebe9e3;border-radius:22px;margin:16px 0 16px 16px;padding:22px 14px;box-shadow:0 8px 28px rgba(43,48,58,.045)}
        .ls-brand-mark{background:#e8e2f4;color:#3e6fd8;border-radius:14px}
        .ls-sidebar .ls-brand strong{color:#2a2f38}
        .ls-sidebar .ls-brand div div{color:#81858d!important}
        .ls-nav button{color:#5f6570;border-radius:12px;padding:12px 11px}
        .ls-nav button.active,.ls-nav button:hover{background:#e8e2f4;color:#345fc0}
        .ls-nav .ls-count{background:#e6854c;color:#fff}
        .ls-main{padding:28px clamp(18px,3vw,42px) 52px}
        .ls-topbar{margin-bottom:28px}
        .ls-topbar h1{color:#2a2f38;letter-spacing:-.6px}
        .ls-panel,.ls-stat,.ls-login{background:#fff;border:1px solid #ebe9e3;border-radius:18px;box-shadow:0 7px 24px rgba(43,48,58,.035)}
        .ls-dashboard-stats{grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin-bottom:26px}
        .ls-dashboard-custom-grid .ls-dashboard-card-size-small{grid-column:span 1;min-height:125px;aspect-ratio:auto;padding:14px}
        .ls-dashboard-custom-grid .ls-dashboard-card-size-medium{grid-column:span 1}
        .ls-dashboard-custom-grid .ls-dashboard-card-size-large{grid-column:span 2;min-height:178px;aspect-ratio:auto}
        @media(max-width:700px){.ls-dashboard-custom-grid .ls-dashboard-card-size-large{grid-column:span 2;min-height:145px}.ls-dashboard-custom-grid .ls-dashboard-card-size-small{min-height:118px;padding:12px}}

        .ls-stat-clickable{appearance:none;text-align:left;font:inherit;color:inherit;cursor:pointer;min-height:178px;aspect-ratio:1.08/1;padding:20px;display:flex;flex-direction:column;align-items:flex-start;justify-content:space-between;transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease}
        .ls-stat-clickable:hover{transform:translateY(-3px);box-shadow:0 12px 28px rgba(43,48,58,.09);border-color:#d8d1e8}
        .ls-stat-icon,.ls-shortcut-icon{width:42px;height:42px;border-radius:14px;display:grid;place-items:center;font-size:21px;font-weight:800}
        .ls-icon-lavender{background:#e8e2f4;color:#3e6fd8}
        .ls-icon-peach{background:#f9e7da;color:#d87943}
        .ls-icon-sage{background:#e0ebe2;color:#568c69}
        .ls-icon-blue{background:#e7ecf7;color:#3e6fd8}
        .ls-stat-label{font-size:14px;font-weight:650;color:#727783;margin-top:8px}
        .ls-stat-clickable strong{font-size:clamp(32px,3vw,42px);line-height:1.05;letter-spacing:-1.2px;color:#D97706}
        .ls-dashboard-shortcuts{margin:8px 0 24px}
        .ls-section-heading{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:0 0 15px}
        .ls-section-heading h2{margin:0;color:#2a2f38;font-size:21px}
        .ls-section-heading span{color:#858994;font-size:13px}
        .ls-shortcut-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px}
        .ls-shortcut-card{min-height:112px;display:flex;align-items:center;gap:12px;text-align:left;padding:16px;background:#fff;border:1px solid #ebe9e3;border-radius:16px;color:#343943;font-size:14px;font-weight:700;cursor:pointer;box-shadow:0 5px 18px rgba(43,48,58,.025);transition:transform .18s ease,border-color .18s ease}
        .ls-shortcut-card:hover{transform:translateY(-2px);border-color:#cfc6e4}
        .ls-shortcut-icon{width:38px;height:38px;flex:0 0 38px;font-size:18px}
        .ls-shortcut-arrow{margin-left:auto;color:#9296a0;font-size:18px}
        .ls-stat-heading{display:flex;align-items:center;gap:12px;width:100%}
        .ls-stat-primary{justify-content:space-between;min-height:178px}
        .ls-stat-primary .ls-stat-label{margin:0;text-align:left;line-height:1.35;font-size:15px}
        .ls-stat-primary strong{font-size:clamp(42px,4vw,54px);line-height:1;letter-spacing:-1.8px;margin-top:auto}
        .ls-stat-icon,.ls-shortcut-icon{background:#e5eff0;color:var(--ls-accent, #607A9B)}
        .ls-stat-icon svg,.ls-shortcut-icon svg{width:23px;height:23px;display:block}
        .ls-shortcut-icon{width:42px;height:42px;flex:0 0 42px;border-radius:12px;display:grid;place-items:center}
        .ls-stat-primary .ls-stat-icon{width:46px;height:46px;flex:0 0 46px;border-radius:13px}
        .ls-stat-primary .ls-stat-icon svg{width:25px;height:25px}
        .ls-shortcut-card{color:#454b55}
        .ls-shortcut-card>span:nth-child(2){flex:1}
        .ls-dark .ls-stat-icon,.ls-dark .ls-shortcut-icon{background:#263f4a!important;color:var(--ls-accent, #607A9B)!important}
        .ls-dark .ls-stat-primary .ls-stat-label{color:#c4cad4!important}
        .ls-dark .ls-stat-primary strong{color:#ffad55!important}
        @media(max-width:760px){
          .ls-stat-primary{min-height:150px;aspect-ratio:1/1;padding:13px}
          .ls-stat-primary .ls-stat-label{font-size:12px}
          .ls-stat-primary strong{font-size:clamp(34px,9vw,43px)}
          .ls-stat-heading{gap:8px}
          .ls-stat-primary .ls-stat-icon{width:38px;height:38px;flex-basis:38px}
          .ls-stat-primary .ls-stat-icon svg{width:21px;height:21px}
          .ls-shortcut-icon{width:36px;height:36px;flex-basis:36px}
          .ls-shortcut-icon svg{width:21px;height:21px}
        }
        .ls-message{background:#eaf0ff;border-color:#d6e0fb;color:#345fc0}
        .ls-app .ls-muted{color:#7d828d}
        .ls-app input,.ls-app select,.ls-app textarea{border-color:#e3e1dc;border-radius:10px}
        .ls-app button{transition:background-color .15s ease,border-color .15s ease}
        .ls-app .ls-panel h2,.ls-app .ls-panel h3{color:#2a2f38}
        .ls-table-wrap{border-color:#ebe9e3;border-radius:14px}
        .ls-table{background:#fff}
        @media(max-width:1120px){.ls-dashboard-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.ls-shortcut-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
        @media(max-width:760px){
          .ls-layout{display:block}
          .ls-sidebar{margin:8px 8px 0;border-radius:16px;padding:10px;background:#fff}
          .ls-nav button.active,.ls-nav button:hover{background:#e8e2f4;color:#345fc0}
          .ls-main{padding:18px 12px 36px}
          .ls-dashboard-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
          .ls-stat-clickable{min-height:150px;aspect-ratio:1/1;padding:14px}
          .ls-stat-clickable strong{font-size:32px}
          .ls-stat-label{font-size:12px}
          .ls-shortcut-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
          .ls-shortcut-card{min-height:100px;padding:11px;gap:8px;font-size:12px}
          .ls-shortcut-icon{width:34px;height:34px;flex-basis:34px}
          .ls-section-heading{align-items:flex-start;flex-direction:column;gap:4px}
        }
        .ls-dark{background:#222731!important;color:#edf0f5!important}
        .ls-dark .ls-sidebar{background:#2f3541!important;border-color:#414957!important;color:#edf0f5!important}
        .ls-dark .ls-sidebar .ls-brand strong,.ls-dark .ls-topbar h1{color:#edf0f5!important}
        .ls-dark .ls-nav button{color:#c4cad4}
        .ls-dark .ls-nav button.active,.ls-dark .ls-nav button:hover{background:#414b60;color:#fff}
        .ls-dark .ls-stat-clickable,.ls-dark .ls-shortcut-card{background:#2f3541!important;border-color:#414957!important;color:#edf0f5!important}
        .ls-dark .ls-stat-clickable strong,.ls-dark .ls-shortcut-card{color:#edf0f5!important}
        .ls-dark .ls-stat-label,.ls-dark .ls-section-heading span{color:#b7bfcb!important}
        .ls-dark .ls-section-heading h2{color:#edf0f5!important}
        .ls-dark .ls-dashboard-shortcuts .ls-shortcut-arrow{color:#b7bfcb}
        .ls-dark .ls-icon-lavender,.ls-dark .ls-icon-blue{background:#414b60;color:#a9bcff}
        .ls-dark .ls-icon-peach{background:#594334;color:#ffbd91}
        .ls-dark .ls-icon-sage{background:#354b40;color:#a4d2b2}

        /* Mobile web only: reclaim screen width for tables; keep native APK and desktop unchanged. */
        @media(max-width:760px){
          .ls-app.ls-web .ls-layout{display:block}
          .ls-app.ls-web .ls-sidebar{display:none}
          .ls-app.ls-web .ls-nav-open .ls-sidebar{display:flex;position:fixed;inset:0 auto 0 0;z-index:1000;width:min(82vw,300px);height:100dvh;margin:0;border-radius:0;padding:18px 12px;overflow-y:auto;box-shadow:12px 0 32px rgba(0,0,0,.22)}
          .ls-app.ls-web .ls-nav-open .ls-nav{display:flex;flex-direction:column;overflow:visible}
          .ls-app.ls-web .ls-nav-open .ls-nav button{width:100%;white-space:normal;flex-shrink:1;font-size:13px}
          .ls-app.ls-web .ls-mobile-menu{display:inline-flex!important;position:fixed!important;top:calc(10px + env(safe-area-inset-top, 0px))!important;left:10px!important;z-index:9999!important;transform:none!important;contain:none!important;align-items:center;justify-content:center;gap:7px;min-height:38px;padding:7px 12px;border:1px solid #d8dee8;border-radius:9px;background:#fff;color:#102b46;font-weight:700;box-shadow:0 2px 8px rgba(0,0,0,.18);pointer-events:auto!important}
          .ls-app.ls-web .ls-main{padding:56px 7px 28px}
          .ls-app.ls-web .ls-topbar{gap:8px;margin-bottom:12px}
          .ls-app.ls-web .ls-topbar h1{font-size:22px!important}
          .ls-app.ls-web .ls-topbar-actions{width:100%;gap:6px}
          .ls-app.ls-web .ls-panel{padding:8px;margin-bottom:10px;border-radius:10px}
          .ls-app.ls-web .ls-table-wrap{display:block!important;width:100%;max-width:100%;overflow-x:hidden!important}
          .ls-app.ls-web .ls-table-wrap:not(.ls-force-table){display:block!important}
          .ls-app.ls-web .ls-product-cards{display:none!important}
          .ls-app.ls-web .ls-table{width:100%!important;min-width:0!important;table-layout:fixed;font-size:10px;line-height:1.25}
          .ls-app.ls-web .ls-table th,.ls-app.ls-web .ls-table td{padding:5px 3px!important;white-space:normal!important;overflow-wrap:anywhere;word-break:normal;vertical-align:middle}
          .ls-app.ls-web .ls-table td strong{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;line-height:1.2}
          .ls-app.ls-web .ls-table button{font-size:10px!important;padding:5px 4px!important;white-space:normal}
          .ls-app.ls-web .ls-actions{gap:3px}
          .ls-app.ls-web .ls-actions button{font-size:9px;padding:4px 3px}
          .ls-app.ls-web .ls-toolbar{gap:6px}
          .ls-app.ls-web .ls-search{min-width:0}
          .ls-app.ls-web .barcode-picker-table,.ls-app.ls-web .sales-lines-table{table-layout:fixed!important;width:100%!important;min-width:0!important}
          .ls-app.ls-web .barcode-picker-table th,.ls-app.ls-web .barcode-picker-table td,.ls-app.ls-web .sales-lines-table th,.ls-app.ls-web .sales-lines-table td{padding:4px 2px!important;font-size:10px!important;overflow-wrap:anywhere;min-width:0!important}
          .ls-app.ls-web .barcode-picker-table input[type="number"],.ls-app.ls-web .sales-lines-table input[type="number"]{display:block!important;width:42px!important;max-width:42px!important;min-width:0!important;box-sizing:border-box;padding:4px 2px!important;margin:0!important}
          .ls-app.ls-web .barcode-picker-table button,.ls-app.ls-web .sales-lines-table button{display:inline-block!important;width:auto!important;max-width:64px!important;min-width:0!important;white-space:nowrap!important;padding:4px 5px!important;font-size:9px!important;line-height:1.2!important}
          .ls-app.ls-web .barcode-picker-table .label-qty-control,.ls-app.ls-web .sales-lines-table .label-qty-control{display:flex!important;align-items:center!important;justify-content:center!important;gap:3px!important;min-width:0!important}
          .ls-app.ls-web .barcode-picker-table .label-qty-plus,.ls-app.ls-web .sales-lines-table .label-qty-plus{width:23px!important;height:27px!important;min-width:23px!important;max-width:23px!important;padding:0!important;font-size:16px!important;line-height:1!important;border-radius:5px!important}
          .ls-app.ls-web .sales-lines-table td:first-child>div{gap:4px!important}
          .ls-app.ls-web .sales-lines-table td:first-child img{display:none!important}
          .ls-app.ls-web .sales-lines-table{display:table!important;border-collapse:collapse!important;table-layout:fixed!important;width:100%!important;min-width:0!important}
          .ls-app.ls-web .sales-lines-table th,.ls-app.ls-web .sales-lines-table td{font-size:10px!important;padding:5px 2px!important;white-space:normal!important;overflow-wrap:anywhere!important;word-break:break-word!important}
          .ls-app.ls-web .sales-search-table{display:table!important;border-collapse:collapse!important;table-layout:fixed!important;width:100%!important;min-width:0!important}
          .ls-app.ls-web .sales-search-table th,.ls-app.ls-web .sales-search-table td{font-size:10px!important;padding:5px 2px!important;white-space:normal!important;overflow-wrap:anywhere!important}

          .ls-app.ls-web .label-picker-table{table-layout:fixed!important;width:100%!important;min-width:0!important}
          .ls-app.ls-web .label-picker-table th,.ls-app.ls-web .label-picker-table td{padding:4px 2px!important;font-size:10px!important;overflow-wrap:anywhere;min-width:0!important}
          .ls-app.ls-web .label-picker-table th:first-child,.ls-app.ls-web .label-picker-table td:first-child{font-size:10px!important}
          .ls-app.ls-web .label-picker-table input[type="number"]{display:block!important;width:42px!important;max-width:42px!important;min-width:0!important;box-sizing:border-box;padding:4px 2px!important;margin:0!important}
          .ls-app.ls-web .label-picker-table button{display:inline-block!important;width:auto!important;max-width:64px!important;min-width:0!important;white-space:nowrap!important;padding:4px 5px!important;font-size:9px!important;line-height:1.2!important}
          .ls-app.ls-web .label-picker-table .label-qty-control{display:flex!important;align-items:center!important;justify-content:center!important;gap:3px!important;min-width:0!important}
          .ls-app.ls-web .label-picker-table .label-qty-plus{width:23px!important;height:27px!important;min-width:23px!important;max-width:23px!important;padding:0!important;font-size:16px!important;line-height:1!important;border-radius:5px!important}
          .ls-app.ls-web .label-picker-table td:last-child{text-align:center!important}
          .ls-app.ls-web .label-picker-table td strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        }
        @media(min-width:761px){.ls-app.ls-web .ls-mobile-menu{display:none!important}}

        /* Africha Hamiz — Petrol / Terracotta / Sand palette preview */
        .ls-app{
          --ls-primary:#0E5E6F;
          --ls-accent:#D9622B;
          --ls-sand:#8FA7A0;
          --ls-charcoal:#2B2D33;
          --ls-card:#FFFFFF;
          --ls-card-soft:#F5F1E7;
          --ls-border:#E5DCC9;
          --ls-text:#26343A;
          --ls-text-muted:#65747A;
          --ls-table-head:#F1E8D7;
          --ls-table-line:#E9E1D3;
          background:#F7F5EF!important;color:var(--ls-text)!important;
        }
        .ls-app .ls-sidebar{background:var(--ls-primary)!important;color:#fff!important;border-color:var(--ls-primary)!important}
        .ls-app .ls-sidebar .ls-brand strong,.ls-app .ls-sidebar .ls-brand div div{color:#fff!important}
        .ls-app .ls-nav button{color:#EAF2F2!important}
        .ls-app .ls-nav button.active,.ls-app .ls-nav button:hover{background:rgba(227,207,164,.22)!important;color:#fff!important}
        .ls-app .ls-nav .ls-count{background:var(--ls-accent)!important;color:#fff!important}
        .ls-app .ls-brand-mark{background:var(--ls-sand)!important;color:var(--ls-primary)!important}
        .ls-app .ls-topbar h1,.ls-app .ls-section-heading h2{color:var(--ls-primary)!important}
        .ls-app .ls-panel,.ls-app .ls-stat,.ls-app .ls-shortcut-card,.ls-app .ls-login{background:var(--ls-card)!important;border-color:var(--ls-border)!important;color:var(--ls-text)!important}
        .ls-app .ls-stat-clickable strong{color:var(--ls-primary)!important}
        .ls-app .ls-stat-icon,.ls-app .ls-shortcut-icon{background:#EAF1EF!important;color:var(--ls-primary)!important}
        .ls-app .ls-icon-peach{background:#F8E6DC!important;color:var(--ls-accent)!important}
        .ls-app .ls-table{background:var(--ls-card)!important;color:var(--ls-text)!important}
        .ls-app .ls-table th{background:var(--ls-table-head)!important;color:var(--ls-primary)!important}
        .ls-app .ls-table td{border-color:var(--ls-table-line)!important}
        .ls-app .ls-muted{color:var(--ls-text-muted)!important}
        .ls-app .ls-message{background:#EAF1EF!important;border-color:#C8DAD8!important;color:var(--ls-primary)!important}
        .ls-app button:not(.ls-nav button){accent-color:var(--ls-primary)}
        /* Black AMOLED: pure black background, near-black cards */
        .ls-app .ls-dark,.ls-app.ls-dark{
          --ls-card:#0A0A0A;--ls-card-soft:#101010;--ls-border:#242424;
          --ls-text:#F5F5F5;--ls-text-muted:#A3A3A3;
          --ls-table-head:#111111;--ls-table-line:#242424;
          background:#000000!important;color:#F5F5F5!important;
        }
        .ls-app.ls-dark,.ls-app.ls-dark .ls-layout,.ls-app.ls-dark .ls-main{background:#000000!important;color:#F5F5F5!important}
        .ls-app.ls-dark .ls-sidebar{background:#050505!important;border-color:#202020!important}
        .ls-app.ls-dark .ls-sidebar .ls-brand strong,.ls-app.ls-dark .ls-sidebar .ls-brand div div{color:#F5F5F5!important}
        .ls-app.ls-dark .ls-nav button.active,.ls-app.ls-dark .ls-nav button:hover{background:rgba(14,94,111,.28)!important;color:#8FA7A0!important}
        .ls-app.ls-dark .ls-panel,.ls-app.ls-dark .ls-stat,.ls-app.ls-dark .ls-stat-clickable,.ls-app.ls-dark .ls-shortcut-card,.ls-app.ls-dark .ls-login,.ls-app.ls-dark .ls-import-card{background:var(--ls-card)!important;border-color:var(--ls-border)!important;color:var(--ls-text)!important}
        .ls-app.ls-dark .ls-topbar h1,.ls-app.ls-dark .ls-section-heading h2,.ls-app.ls-dark .ls-panel h2,.ls-app.ls-dark .ls-panel h3{color:#8FA7A0!important}
        .ls-app.ls-dark .ls-stat-clickable strong{color:#8FA7A0!important}
        .ls-app.ls-dark .ls-stat-icon,.ls-app.ls-dark .ls-shortcut-icon{background:#102326!important;color:#8FA7A0!important}
        .ls-app.ls-dark .ls-table,.ls-app.ls-dark .ls-table td{background:var(--ls-card)!important;color:var(--ls-text)!important}
        .ls-app.ls-dark .ls-table th{background:var(--ls-table-head)!important;color:#8FA7A0!important}
        .ls-app.ls-dark .ls-muted{color:var(--ls-text-muted)!important}
        .ls-app.ls-dark input,.ls-app.ls-dark select,.ls-app.ls-dark textarea{background:#080808!important;color:#F5F5F5!important;border-color:#303030!important}
        .ls-app.ls-dark .ls-alert{background:#29150F!important;color:#FFD5C2!important;border-color:#633522!important}
        .ls-app.ls-dark .ls-message{background:#0D2023!important;color:#DDECEB!important;border-color:#21464B!important}
        .ls-app.ls-dark .ls-import-panel{background:var(--ls-card)!important;color:var(--ls-text)!important}
        .ls-app.ls-dark .ls-import-panel h2,.ls-app.ls-dark .ls-import-panel strong,.ls-app.ls-dark .ls-import-panel .ls-muted{color:var(--ls-text)!important}
        .ls-app.ls-web .ls-mobile-menu{border-color:var(--ls-border)!important;color:var(--ls-primary)!important}
        .ls-app.ls-dark.ls-web .ls-mobile-menu{background:#0A0A0A!important;color:#8FA7A0!important;border-color:#242424!important}
        /* Remove leftover blue-tinted surfaces from legacy component styles */
        .ls-app.ls-dark .ls-icon-lavender,
        .ls-app.ls-dark .ls-icon-blue{background:#0A0A0A!important;color:#8FA7A0!important}
        .ls-app.ls-dark [style*="background: rgb(245, 248, 251)"],
        .ls-app.ls-dark [style*="background-color: rgb(245, 248, 251)"]{
          background:#0A0A0A!important;color:#F5F5F5!important;border-color:#242424!important
        }
        .ls-app.ls-dark .ls-card-metrics>div{background:#0A0A0A!important;border-color:#242424!important;color:#F5F5F5!important}
        /* Futuristic Africha boot screen */
        .ah-boot-screen{position:fixed;inset:0;z-index:20000;min-height:100vh;min-height:100dvh;width:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;background:radial-gradient(ellipse at 50% 42%,rgba(37,99,235,.10),transparent 42%),#f7f9fc;color:#13243a}
        .ah-boot-screen:before,.ah-boot-screen:after{content:"";position:absolute;inset:-35%;pointer-events:none;border:1px solid rgba(59,130,246,.09);border-radius:50%;transform:scale(.72);animation:ah-orbit 8s linear infinite}
        .ah-boot-screen:after{inset:-20%;transform:scale(.72) rotate(35deg);animation-duration:12s;border-color:rgba(14,94,111,.08)}
        .ah-boot-content{position:relative;z-index:1;display:flex;flex-direction:column;align-items:center;text-align:center;padding:28px;gap:18px}
        .ah-boot-emblem{position:relative;width:116px;height:116px;display:grid;place-items:center;border-radius:50%;background:linear-gradient(145deg,#fff,#eaf1fb);box-shadow:0 14px 45px rgba(37,99,235,.14),inset 0 0 0 1px rgba(59,130,246,.14)}
        .ah-boot-emblem:before{content:"";position:absolute;inset:-8px;border-radius:50%;border:2px solid transparent;border-top-color:#3b82f6;border-right-color:rgba(59,130,246,.25);animation:ah-spin 1.8s linear infinite}
        .ah-boot-emblem:after{content:"";position:absolute;inset:7px;border-radius:50%;border:1px dashed rgba(59,130,246,.28);animation:ah-spin 12s linear infinite reverse}
        .ah-boot-monogram{font-size:38px;font-weight:900;letter-spacing:-3px;color:#174b83;text-shadow:0 3px 16px rgba(59,130,246,.18)}
        .ah-boot-kicker{font-size:10px;font-weight:800;letter-spacing:3px;color:#3b82f6}
        .ah-boot-title{font-size:19px;font-weight:900;letter-spacing:1.2px;color:#17324f}
        .ah-boot-subtitle{font-size:13px;color:#64748b}
        .ah-boot-track{width:168px;height:3px;border-radius:99px;background:rgba(100,116,139,.18);overflow:hidden;margin-top:5px}
        .ah-boot-track span{display:block;width:38%;height:100%;border-radius:99px;background:linear-gradient(90deg,#2563eb,#38bdf8);animation:ah-loading 1.35s ease-in-out infinite}
        .ah-boot-status{font-size:11px;letter-spacing:.4px;color:#718096}
        @keyframes ah-spin{to{transform:rotate(360deg)}}
        @keyframes ah-orbit{0%{transform:rotate(0deg) scale(.72)}100%{transform:rotate(360deg) scale(.72)}}
        @keyframes ah-loading{0%{transform:translateX(-130%)}100%{transform:translateX(360%)}}
        .ls-app.ls-dark .ah-boot-screen{background:radial-gradient(ellipse at 50% 42%,rgba(37,99,235,.18),transparent 42%),#000;color:#f5f7fb}
        .ls-app.ls-dark .ah-boot-emblem{background:linear-gradient(145deg,#101827,#05080d);box-shadow:0 14px 50px rgba(37,99,235,.2),inset 0 0 0 1px rgba(96,165,250,.2)}
        .ls-app.ls-dark .ah-boot-monogram{color:#bfdbfe;text-shadow:0 0 22px rgba(59,130,246,.42)}
        .ls-app.ls-dark .ah-boot-title{color:#f1f5f9}
        .ls-app.ls-dark .ah-boot-subtitle,.ls-app.ls-dark .ah-boot-status{color:#94a3b8}
        @media(prefers-reduced-motion:reduce){.ah-boot-screen:before,.ah-boot-screen:after,.ah-boot-emblem:before,.ah-boot-emblem:after,.ah-boot-track span{animation:none!important}}
        /* Africha UI polish — consistent blue / white / gold system */
        .ls-app{
          --ls-primary:#24486B;
          --ls-accent:var(--ls-accent, #607A9B);
          --ls-sand:var(--ls-accent, #607A9B);
          --ls-charcoal:#1D2938;
          --ls-card:#FFFFFF;
          --ls-card-soft:#F6F8FB;
          --ls-border:#DDE5EE;
          --ls-text:#243447;
          --ls-text-muted:#6B7B8D;
          --ls-table-head:#EDF2F8;
          --ls-table-line:#E6ECF2;
          background:#F4F7FB!important;
          color:var(--ls-text)!important;
        }
        .ls-app .ls-layout{background:#F4F7FB}
        .ls-app .ls-sidebar{
          background:#1D3D5D!important;
          color:#F7FAFD!important;
          border:1px solid #193650!important;
          box-shadow:0 8px 24px rgba(25,54,80,.10);
        }
        .ls-app .ls-sidebar .ls-brand strong,
        .ls-app .ls-sidebar .ls-brand div div{color:#F7FAFD!important}
        .ls-app .ls-brand-mark{
          background:var(--ls-accent, #607A9B)!important;
          color:#1D3D5D!important;
          border-radius:11px;
        }
        .ls-app .ls-nav button{
          color:#DCE7F1!important;
          border-radius:9px;
          transition:background-color .16s ease,color .16s ease;
        }
        .ls-app .ls-nav button.active,
        .ls-app .ls-nav button:hover{
          background:rgba(96,122,155,.18)!important;
          color:#DCE5EF!important;
        }
        .ls-app .ls-nav .ls-count{background:var(--ls-accent, #607A9B)!important;color:#172B40!important}
        .ls-app .ls-main{color:var(--ls-text)}
        .ls-app .ls-topbar h1,
        .ls-app .ls-section-heading h2{color:#24486B!important}
        .ls-app .ls-panel,
        .ls-app .ls-stat,
        .ls-app .ls-shortcut-card,
        .ls-app .ls-login{
          background:#FFFFFF!important;
          border:1px solid #DDE5EE!important;
          border-radius:14px;
          box-shadow:0 4px 16px rgba(34,59,84,.045);
          color:#243447!important;
        }
        .ls-app .ls-panel{padding:18px}
        .ls-app .ls-panel h2,
        .ls-app .ls-panel h3{color:#24486B!important}
        .ls-app .ls-stat-clickable{transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease}
        .ls-app .ls-stat-clickable:hover{
          transform:translateY(-2px);
          border-color:var(--ls-accent, #607A9B)!important;
          box-shadow:0 9px 22px rgba(34,59,84,.09);
        }
        .ls-app .ls-stat-primary strong,
        .ls-app .ls-stat-clickable strong{color:var(--ls-accent, #607A9B)!important}
        .ls-app .ls-stat-label{color:#63758A!important}
        .ls-app .ls-stat-icon,
        .ls-app .ls-shortcut-icon{
          background:#EDF2F8!important;
          color:var(--ls-accent, #607A9B)!important;
        }
        .ls-app .ls-shortcut-card{box-shadow:0 3px 12px rgba(34,59,84,.035)}
        .ls-app .ls-shortcut-card:hover{border-color:var(--ls-accent, #607A9B)!important}
        .ls-app .ls-shortcut-arrow{color:#9AA8B7}
        .ls-app .ls-table-wrap{
          border:1px solid #DDE5EE!important;
          border-radius:11px;
          background:#FFFFFF;
        }
        .ls-app .ls-table{
          background:#FFFFFF!important;
          color:#243447!important;
          border-collapse:separate;
          border-spacing:0;
        }
        .ls-app .ls-table th{
          background:#EDF2F8!important;
          color:#24486B!important;
          font-weight:750;
          border-bottom:1px solid #DDE5EE!important;
        }
        .ls-app .ls-table td{
          color:#34465A;
          border-bottom:1px solid #E6ECF2!important;
        }
        .ls-app .ls-table tbody tr:last-child td{border-bottom:0!important}
        .ls-app .ls-table tbody tr:hover td{background:#F7F9FC}
        .ls-app .ls-muted{color:#6B7B8D!important}
        .ls-app input:focus-visible,
        .ls-app select:focus-visible,
        .ls-app textarea:focus-visible{
          outline:2px solid rgba(96,122,155,.55);
          outline-offset:1px;
        }
        .ls-app button{transition:background-color .16s ease,border-color .16s ease,box-shadow .16s ease}
        /* True AMOLED dark theme */
        .ls-app.ls-dark{
          --ls-primary:var(--ls-accent, #607A9B);
          --ls-accent:var(--ls-accent, #607A9B);
          --ls-card:#090909;
          --ls-card-soft:#101010;
          --ls-border:#262626;
          --ls-text:#F2F2F2;
          --ls-text-muted:#A3A3A3;
          --ls-table-head:#111111;
          --ls-table-line:#242424;
          background:#000000!important;
          color:#F2F2F2!important;
        }
        .ls-app.ls-dark,
        .ls-app.ls-dark .ls-layout,
        .ls-app.ls-dark .ls-main{background:#000000!important;color:#F2F2F2!important}
        .ls-app.ls-dark .ls-sidebar{
          background:#050505!important;
          border-color:#242424!important;
          box-shadow:none;
        }
        .ls-app.ls-dark .ls-brand-mark{background:var(--ls-accent, #607A9B)!important;color:#090909!important}
        .ls-app.ls-dark .ls-sidebar .ls-brand strong,
        .ls-app.ls-dark .ls-sidebar .ls-brand div div{color:#F2F2F2!important}
        .ls-app.ls-dark .ls-nav button{color:#C8C8C8!important}
        .ls-app.ls-dark .ls-nav button.active,
        .ls-app.ls-dark .ls-nav button:hover{
          background:rgba(96,122,155,.13)!important;
          color:#DCE5EF!important;
        }
        .ls-app.ls-dark .ls-panel,
        .ls-app.ls-dark .ls-stat,
        .ls-app.ls-dark .ls-stat-clickable,
        .ls-app.ls-dark .ls-shortcut-card,
        .ls-app.ls-dark .ls-login,
        .ls-app.ls-dark .ls-import-card{
          background:#090909!important;
          border-color:#262626!important;
          color:#F2F2F2!important;
          box-shadow:none;
        }
        .ls-app.ls-dark .ls-topbar h1,
        .ls-app.ls-dark .ls-section-heading h2,
        .ls-app.ls-dark .ls-panel h2,
        .ls-app.ls-dark .ls-panel h3{color:var(--ls-accent, #607A9B)!important}
        .ls-app.ls-dark .ls-stat-primary strong,
        .ls-app.ls-dark .ls-stat-clickable strong{color:var(--ls-accent, #607A9B)!important}
        .ls-app.ls-dark .ls-stat-label,
        .ls-app.ls-dark .ls-section-heading span{color:#B5B5B5!important}
        .ls-app.ls-dark .ls-stat-icon,
        .ls-app.ls-dark .ls-shortcut-icon{background:#111111!important;color:var(--ls-accent, #607A9B)!important}
        .ls-app.ls-dark .ls-table-wrap{background:#090909!important;border-color:#262626!important}
        .ls-app.ls-dark .ls-table,
        .ls-app.ls-dark .ls-table td{background:#090909!important;color:#F2F2F2!important}
        .ls-app.ls-dark .ls-table th{background:#111111!important;color:var(--ls-accent, #607A9B)!important;border-color:#262626!important}
        .ls-app.ls-dark .ls-table td{border-color:#242424!important}
        .ls-app.ls-dark .ls-table tbody tr:hover td{background:#141414!important}
        .ls-app.ls-dark .ls-muted{color:#A3A3A3!important}
        .ls-app.ls-dark input,
        .ls-app.ls-dark select,
        .ls-app.ls-dark textarea{background:#080808!important;color:#F2F2F2!important;border-color:#303030!important}
        .ls-app.ls-dark .ls-message{background:#111!important;color:#E8E8E8!important;border-color:#333!important}
        @media(max-width:760px){
          .ls-app .ls-main{padding-top:54px}
          .ls-app .ls-topbar{margin-bottom:14px}
          .ls-app .ls-panel{padding:12px;border-radius:11px}
          .ls-app .ls-dashboard-stats{gap:9px}
          .ls-app .ls-stat-primary{min-height:145px;padding:13px;border-radius:12px}
          .ls-app .ls-stat-primary strong{font-size:clamp(32px,8vw,42px)}
          .ls-app .ls-shortcut-grid{gap:9px}
          .ls-app .ls-shortcut-card{min-height:86px;padding:11px;border-radius:11px}
          .ls-app .ls-shortcut-icon{width:36px;height:36px;flex-basis:36px}
        }
        @media(prefers-reduced-motion:reduce){
          .ls-app .ls-stat-clickable,
          .ls-app .ls-shortcut-card,
          .ls-app button{transition:none!important}
        }

        /* Dashboard v2 — stronger visual hierarchy */
        .ls-app .ls-topbar{
          background:#FFFFFF!important;
          border:1px solid #DDE5EE!important;
          border-radius:16px!important;
          padding:18px 22px!important;
          margin-bottom:22px!important;
          box-shadow:0 8px 24px rgba(29,61,93,.055)!important;
        }
        .ls-app .ls-topbar h1{font-size:clamp(27px,3vw,34px)!important;font-weight:850!important;letter-spacing:-.7px}
        .ls-app .ls-dashboard-stats{
          display:grid!important;
          grid-template-columns:repeat(4,minmax(0,1fr))!important;
          gap:16px!important;
          margin-bottom:28px!important;
        }
        .ls-app .ls-stat-primary{
          min-height:168px!important;
          padding:19px 20px!important;
          display:flex!important;
          flex-direction:column!important;
          align-items:stretch!important;
          justify-content:space-between!important;
          text-align:left!important;
          border-radius:16px!important;
          border:1px solid #D8E2EC!important;
          border-inline-start:4px solid var(--ls-accent, #607A9B)!important;
          box-shadow:0 7px 20px rgba(29,61,93,.065)!important;
        }
        .ls-app .ls-stat-primary:nth-child(1){
          background:#24486B!important;
          border-color:#24486B!important;
          color:#FFFFFF!important;
        }
        .ls-app .ls-stat-primary:nth-child(1) .ls-stat-label{color:#E5EDF5!important}
        .ls-app .ls-stat-primary:nth-child(1) .ls-stat-icon{background:rgba(255,255,255,.13)!important;color:#C8D5E3!important}
        .ls-app .ls-stat-heading{display:flex!important;align-items:center!important;gap:12px!important}
        .ls-app .ls-stat-icon{width:46px!important;height:46px!important;flex:0 0 46px!important;border-radius:13px!important}
        .ls-app .ls-stat-label{font-size:14px!important;font-weight:750!important;line-height:1.35!important}
        .ls-app .ls-stat-primary strong{display:block!important;font-size:clamp(38px,4vw,50px)!important;line-height:1!important;font-weight:900!important;letter-spacing:-1.5px!important}
        .ls-app .ls-stat-primary:nth-child(1) strong{color:#C8D5E3!important}
        .ls-app .ls-stat-clickable:hover{transform:translateY(-4px)!important;box-shadow:0 14px 28px rgba(29,61,93,.12)!important}
        .ls-app .ls-dashboard-shortcuts{margin-top:8px!important}
        .ls-app .ls-section-heading{display:flex!important;align-items:baseline!important;justify-content:space-between!important;gap:12px!important;margin:0 2px 14px!important}
        .ls-app .ls-section-heading h2{font-size:21px!important;font-weight:850!important;letter-spacing:-.35px}
        .ls-app .ls-shortcut-grid{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;gap:14px!important}
        .ls-app .ls-shortcut-card{
          min-height:112px!important;
          padding:17px!important;
          display:flex!important;
          align-items:center!important;
          gap:13px!important;
          text-align:left!important;
          border-radius:15px!important;
          border:1px solid #DDE5EE!important;
          box-shadow:0 5px 16px rgba(29,61,93,.045)!important;
          font-size:14px!important;
          font-weight:800!important;
          line-height:1.35!important;
        }
        .ls-app .ls-shortcut-icon{width:48px!important;height:48px!important;flex:0 0 48px!important;border-radius:14px!important}
        .ls-app .ls-shortcut-icon svg{width:23px!important;height:23px!important}
        .ls-app .ls-shortcut-card:hover{transform:translateY(-3px)!important;border-color:var(--ls-accent, #607A9B)!important;box-shadow:0 12px 24px rgba(29,61,93,.09)!important}
        .ls-app .ls-table-wrap{border-radius:13px!important;box-shadow:0 4px 15px rgba(29,61,93,.035)!important}
        .ls-app .ls-table{font-size:13.5px!important}
        .ls-app .ls-table thead th{position:sticky;top:0;z-index:2;padding:13px 14px!important;font-size:12px!important;letter-spacing:.25px!important;text-transform:uppercase!important;white-space:nowrap}
        .ls-app .ls-table tbody td{padding:12px 14px!important;line-height:1.4!important;vertical-align:middle!important}
        .ls-app .ls-table tbody tr:nth-child(even) td{background:#FAFBFD}
        .ls-app .ls-table tbody tr:hover td{background:#F3F6FA!important}
        .ls-app .ls-table tbody tr td:first-child{border-inline-start:2px solid transparent}
        .ls-app .ls-table tbody tr:hover td:first-child{border-inline-start-color:var(--ls-accent, #607A9B)}
        .ls-app .ls-table th button{font-weight:800!important}
        .ls-app .ls-toolbar button,.ls-app .ls-topbar-actions button{min-height:38px;border-radius:9px!important;font-weight:750!important}
        .ls-app.ls-dark .ls-topbar{background:#050505!important;border-color:#242424!important;box-shadow:none!important}
        .ls-app.ls-dark .ls-topbar h1{color:var(--ls-accent, #607A9B)!important}
        .ls-app.ls-dark .ls-stat-primary{background:#090909!important;border-color:#292929!important;border-inline-start-color:var(--ls-accent, #607A9B)!important;box-shadow:none!important}
        .ls-app.ls-dark .ls-stat-primary:nth-child(1){background:#101010!important;border-color:#303030!important}
        .ls-app.ls-dark .ls-stat-primary:nth-child(1) strong,
        .ls-app.ls-dark .ls-stat-primary strong{color:var(--ls-accent, #607A9B)!important}
        .ls-app.ls-dark .ls-stat-primary:nth-child(1) .ls-stat-label{color:#E5E5E5!important}
        .ls-app.ls-dark .ls-shortcut-card{background:#080808!important;border-color:#262626!important;box-shadow:none!important}
        .ls-app.ls-dark .ls-shortcut-card:hover{border-color:var(--ls-accent, #607A9B)!important}
        .ls-app.ls-dark .ls-table-wrap{box-shadow:none!important}
        .ls-app.ls-dark .ls-table tbody tr:nth-child(even) td{background:#0D0D0D!important}
        .ls-app.ls-dark .ls-table tbody tr:hover td{background:#171717!important}
        @media(max-width:900px){
          .ls-app .ls-dashboard-stats{grid-template-columns:repeat(2,minmax(0,1fr))!important}
          .ls-app .ls-shortcut-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important}
        }
        @media(max-width:560px){
          .ls-app .ls-topbar{padding:14px!important;border-radius:13px!important}
          .ls-app .ls-topbar-actions{width:100%;display:grid;grid-template-columns:1fr 1fr;gap:8px}
          .ls-app .ls-topbar-actions button{width:100%}
          .ls-app .ls-dashboard-stats{gap:10px!important}
          .ls-app .ls-stat-primary{min-height:142px!important;padding:13px!important;border-radius:13px!important}
          .ls-app .ls-stat-icon{width:38px!important;height:38px!important;flex-basis:38px!important}
          .ls-app .ls-stat-label{font-size:12px!important}
          .ls-app .ls-stat-primary strong{font-size:clamp(31px,9vw,40px)!important}
          .ls-app .ls-shortcut-grid{gap:9px!important}
          .ls-app .ls-shortcut-card{min-height:92px!important;padding:11px!important;gap:9px!important;font-size:12px!important}
          .ls-app .ls-shortcut-icon{width:38px!important;height:38px!important;flex-basis:38px!important}
          .ls-app .ls-section-heading{align-items:flex-start!important;flex-direction:column!important;gap:3px!important}
          .ls-app .ls-table thead th{padding:10px 9px!important;font-size:10px!important}
          .ls-app .ls-table tbody td{padding:10px 9px!important}
        }

        /* Global page system — apply the same visual language across every module */
        .ls-app .ls-panel{
          border-radius:15px!important;
          padding:20px!important;
          margin-bottom:18px!important;
          box-shadow:0 5px 18px rgba(29,61,93,.045)!important;
        }
        .ls-app .ls-panel>h2,
        .ls-app .ls-panel h2{
          font-size:clamp(18px,2vw,21px)!important;
          font-weight:850!important;
          letter-spacing:-.3px!important;
          line-height:1.3!important;
        }
        .ls-app .ls-panel h3{
          font-size:15px!important;
          font-weight:800!important;
          line-height:1.35!important;
        }
        .ls-app .ls-panel p{line-height:1.55}
        .ls-app .ls-toolbar{
          align-items:center!important;
          gap:9px!important;
        }
        .ls-app .ls-toolbar button,
        .ls-app .ls-panel button:not(.ls-table button){
          border-radius:9px!important;
          font-weight:700;
          transition:transform .15s ease,box-shadow .15s ease,border-color .15s ease,background-color .15s ease;
        }
        .ls-app .ls-toolbar button:not(:disabled):hover,
        .ls-app .ls-panel button:not(:disabled):hover{
          box-shadow:0 3px 10px rgba(29,61,93,.09);
        }
        .ls-app input:not([type="checkbox"]):not([type="radio"]),
        .ls-app select,
        .ls-app textarea{
          border-radius:9px!important;
          min-height:38px;
          border-color:#D4DEE8!important;
          background:#FFFFFF;
          color:#243447;
        }
        .ls-app textarea{min-height:84px}
        .ls-app input:not([type="checkbox"]):not([type="radio"]):focus,
        .ls-app select:focus,
        .ls-app textarea:focus{
          border-color:var(--ls-accent, #607A9B)!important;
          box-shadow:0 0 0 3px rgba(96,122,155,.13)!important;
          outline:none!important;
        }
        .ls-app input[type="checkbox"],
        .ls-app input[type="radio"]{accent-color:#24486B}
        .ls-app .ls-search{border-radius:10px!important}
        .ls-app .ls-pagination{gap:7px!important;flex-wrap:wrap}
        .ls-app .ls-pagination button{border-radius:8px!important;min-width:36px;min-height:36px}
        .ls-app .ls-import-card{
          border:1px solid #DDE5EE!important;
          border-radius:14px!important;
          box-shadow:0 4px 14px rgba(29,61,93,.04)!important;
        }
        .ls-app .ls-message,
        .ls-app .ls-alert{
          border-radius:11px!important;
          padding:11px 14px!important;
          line-height:1.45!important;
        }
        .ls-app .ls-product-cards{gap:13px!important}
        .ls-app .ls-card-metrics>div{
          border-radius:12px!important;
          border-color:#DDE5EE!important;
        }
        .ls-app .ls-table-wrap{
          overflow:auto;
          overscroll-behavior-x:contain;
          scrollbar-width:thin;
          scrollbar-color:#B9C7D5 transparent;
        }
        .ls-app .ls-table{min-width:100%}
        .ls-app .ls-table tbody tr{transition:background-color .14s ease}
        .ls-app .ls-table td button{border-radius:8px!important}
        .ls-app .ls-muted{line-height:1.45}
        .ls-app .ls-dark .ls-muted{color:#A3A3A3!important}
        .ls-app.ls-dark .ls-panel{
          background:#080808!important;
          border-color:#262626!important;
          box-shadow:none!important;
        }
        .ls-app.ls-dark .ls-panel h2,
        .ls-app.ls-dark .ls-panel h3{color:var(--ls-accent, #607A9B)!important}
        .ls-app.ls-dark input:not([type="checkbox"]):not([type="radio"]),
        .ls-app.ls-dark select,
        .ls-app.ls-dark textarea{
          background:#090909!important;
          color:#F2F2F2!important;
          border-color:#303030!important;
        }
        .ls-app.ls-dark input[type="checkbox"],
        .ls-app.ls-dark input[type="radio"]{accent-color:var(--ls-accent, #607A9B)}
        .ls-app.ls-dark .ls-import-card,
        .ls-app.ls-dark .ls-card-metrics>div{
          background:#090909!important;
          border-color:#262626!important;
          box-shadow:none!important;
        }
        .ls-app.ls-dark .ls-message,
        .ls-app.ls-dark .ls-alert{
          background:#111111!important;
          border-color:#303030!important;
          color:#E8E8E8!important;
        }
        .ls-app.ls-dark .ls-table-wrap{scrollbar-color:#454545 transparent}
        @media(max-width:760px){
          .ls-app .ls-panel{padding:14px!important;margin-bottom:13px!important;border-radius:12px!important}
          .ls-app .ls-toolbar{gap:7px!important}
          .ls-app .ls-toolbar button{min-height:36px}
          .ls-app .ls-table-wrap{border-radius:10px!important}
        }
        @media(prefers-reduced-motion:reduce){
          .ls-app .ls-toolbar button,
          .ls-app .ls-panel button,
          .ls-app .ls-table tbody tr{transition:none!important}
        }
      `}</style>

      {!authReady ? (
        <div className="ah-boot-screen" role="status" aria-live="polite">
          <div className="ah-boot-content">
            <div className="ah-boot-emblem"><div className="ah-boot-monogram">AH</div></div>
            <div className="ah-boot-kicker">SMART STOCK EXPERIENCE</div>
            <div className="ah-boot-title">AFRICHA HAMIZ ASSISTANT</div>
            <div className="ah-boot-subtitle">جاري تحديث الصفحة</div>
            <div className="ah-boot-track"><span /></div>
            <div className="ah-boot-status">SECURE SESSION · INITIALIZING</div>
          </div>
        </div>
      ) : !user ? (
        <div className="ls-login">
          <div className="ls-brand" style={{ marginBottom: 24 }}>
            <div
              className="ls-brand-mark"
              style={{ background: '#102b46', color: '#fff' }}
            >
              AH
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: 23 }}>Africha Hamiz Assistant</h1>
              <div className="ls-muted">Gestion intelligente du stock</div>
            </div>
          </div>
          <form onSubmit={login} autoComplete="off">
            <label
              style={{ display: 'block', fontWeight: 700, marginBottom: 7 }}
            >
              Adresse e-mail
            </label>
            <input
              style={{ ...styles.field, marginBottom: 16 }}
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="username"
            />
            <label
              style={{ display: 'block', fontWeight: 700, marginBottom: 7 }}
            >
              Mot de passe
            </label>
            <input
              style={{ ...styles.field, marginBottom: 18 }}
              type="password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
            <button
              style={{ ...styles.button, width: '100%', padding: 13 }}
              type="submit"
              disabled={loading}
            >
              {loading ? 'Connexion…' : 'Se connecter'}
            </button>
          </form>
        </div>
      ) : (
        <div className={`ls-layout ${mobileNavOpen ? "ls-nav-open" : ""}`}>
          <button type="button" className="ls-mobile-menu" onClick={() => setMobileNavOpen((open) => !open)} aria-expanded={mobileNavOpen} aria-label="Ouvrir le menu">☰ Menu</button>
          <aside className="ls-sidebar">
            <div className="ls-sidebar-head">
              <div className="ls-brand">
                <div className="ls-brand-mark">AH</div>
                <div>
                  <strong style={{ fontSize: 16 }}>Africha Hamiz Assistant</strong>
                  <div style={{ color: '#a9bdd1', fontSize: 11 }}>
                    Gestion du stock
                  </div>
                </div>
              </div>
            </div>
            <nav className="ls-nav" aria-label="Navigation principale">
              {visibleNavItems.map((item) => (
                <button
                  key={item.id}
                  className={activePage === item.id ? 'active' : ''}
                  onClick={() => { navigateTo(item.id); setMobileNavOpen(false); }}
                >
                  <span style={{ width: 17, textAlign: 'center' }}>
                    {item.icon}
                  </span>
                  <span className="ls-nav-text">{item.label}</span>
                  {item.id === 'requests' && newRequestsCount > 0 && (
                    <span className="ls-count">{newRequestsCount}</span>
                  )}
                </button>
              ))}
            </nav>
            <div className="ls-footer-note">
              Connecté en tant que
              <br />
              <strong>{user.profile.full_name || user.email}</strong>
              <br />
              {isAdmin
                ? 'Administrateur'
                : user.profile.role === 'sous_admin'
                ? 'Sous-administrateur'
                : user.profile.role === 'viewer'
                ? 'Consultation'
                : 'Compte trader'}
            </div>
          </aside>
          <main className="ls-main">



            {activePage === 'rfid-couloir' && isAdmin && (
              <section style={{display:'grid',gap:14}}>
                <div className="ls-panel" style={{padding:16}}>
                  <h2 style={{margin:0}}>'Suivie Couloir Moquette'</h2>
                </div>
                <div style={{display:'grid',gap:14}}>
                <div className="ls-panel" style={{padding:14}}>
                  <button type="button" style={{...styles.secondary,width:'100%',display:'flex',justifyContent:'space-between',alignItems:'center',textAlign:'left'}} onClick={()=>{setRfidStatsOpen(value=>!value);setRfidOrderStatsDetail('');}}>
                    <strong>Gestionnaire de commandes</strong><span aria-hidden="true">{rfidStatsOpen?'−':'＋'}</span>
                  </button>
                  {rfidStatsOpen && !rfidOrderStatsDetail && <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:10,marginTop:12}}>
                    {rfidStatsDefinitions.filter(item=>['shop_pending','shop_preparing','atelier','store','released','orders'].includes(item.id)).map(item=><button key={item.id} type="button" className="ls-panel" onClick={()=>{setRfidOrderStatsDetail(item.id);}} style={{padding:14,textAlign:'left',cursor:'pointer',color:'inherit',border:'1px solid var(--ls-border)',background:'var(--ls-panel-bg,transparent)'}}>
                      <div className="ls-muted" style={{fontSize:12}}>{item.label}</div><div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginTop:5}}><strong style={{fontSize:27}}>{item.value}</strong><span style={{fontSize:22,color:'var(--ls-accent,#607A9B)'}}>{item.icon}</span></div>
                    </button>)}
                  </div>}
                </div>
                {rfidStatsOpen && rfidOrderStatsDetail && <div className="ls-panel" style={{padding:14}}>
                  {rfidOrderStatsDetail && (()=>{
                    const selected=rfidStatsDefinitions.find(item=>item.id===rfidOrderStatsDetail);
                    const shopStatus=rfidOrderStatsDetail==='shop_pending'?'pending':rfidOrderStatsDetail==='shop_preparing'?'preparing':null;
                    const shopStageOrders=shopStatus==='pending'?shopOrders.filter(order=>order.status==='pending'):shopStatus==='preparing'?rfidDemoOrders.filter(order=>order.tags.some(tag=>tag.status===1)):[];
                    const tags=rfidOrderStatsDetail==='tags'||rfidOrderStatsDetail==='orders'?rfidAllTags:rfidOrderStatsDetail==='shop_pending'||rfidOrderStatsDetail==='shop_preparing'?[]:rfidAllTags.filter(tag=>rfidOrderStatsDetail==='atelier'?tag.status===2:rfidOrderStatsDetail==='store'?tag.status===3:tag.status===4);
                    const storeView=rfidOrderStatsDetail==='store';
                    return <div style={{marginTop:12}}>
                      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap',marginBottom:10}}><div><strong>{selected?.label}</strong><div className="ls-muted" style={{fontSize:12}}>{rfidOrderStatsDetail==='orders'?rfidDemoOrders.length+' commande(s)':rfidOrderStatsDetail==='released'?completedRfidOrders.length+' commande(s)':rfidOrderStatsDetail==='total_tags'?rfidTagRegistry.length+' Tag(s)':rfidOrderStatsDetail==='available_tags'?rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Disponible').length+' Tag(s)':rfidOrderStatsDetail==='tags'?rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Lié').length+' Tag(s)':rfidOrderStatsDetail==='disabled_tags'?rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Désactivé').length+' Tag(s)':rfidOrderStatsDetail==='reserved_tags'?rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Réservé').length+' Tag(s)':rfidOrderStatsDetail==='registry'?rfidTagRegistry.filter(item=>item.uid).length+' Tag(s) avec UID':shopStatus?shopStageOrders.length+' commande(s)':tags.length+' Tag(s)'}</div></div><button type="button" style={styles.secondary} onClick={()=>setRfidOrderStatsDetail('')}>'Retour aux gestionnaires'</button></div>
                      <style>{`
                        .rfid-stats-scroll{width:100%;overflow:auto;border:1px solid var(--ls-border,#d7e0e9);border-radius:12px;background:var(--ls-card,#fff)}
                        .rfid-stats-table{width:100%;min-width:340px;border-collapse:separate;border-spacing:0;font-size:13px}
                        .rfid-stats-table th{background:#183b5b;color:#fff!important;text-align:left;padding:13px;font-size:12px;white-space:nowrap}
                        .rfid-stats-table td{padding:13px;border-bottom:1px solid var(--ls-border,#e2e8f0);color:var(--ls-text,#1e293b)}
                        .rfid-stats-table tbody tr:nth-child(even){background:rgba(96,122,155,.055)}
                        .ls-dark .rfid-stats-table td{color:#e7edf4}
                      `}</style>
                      {shopStatus ? (
                        <div className="rfid-stats-scroll"><table className="rfid-stats-table" style={{minWidth:shopStatus==='preparing'?500:650}}><thead><tr>{(shopStatus==='preparing'?['Client','Moquette / Désignation','Tags / Modèles']:['Commande','Client','Téléphone','Désignation','Nombre de Tags','Date','Action']).map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>
                          {shopStageOrders.map(order=>shopStatus==='preparing'?<tr key={order.dbId}><td><strong>{order.client||'—'}</strong></td><td>{order.rug||'—'}</td><td>{order.tags.filter(tag=>tag.status===1).map(tag=><div key={tag.uid}>Tag {(rfidRegistryByUid.get(String(tag.uid).toUpperCase()) ? rfidRegistryByUid.get(String(tag.uid).toUpperCase()).tag_number : '—')} · {tag.model||'—'}</div>)}</td></tr>:<tr key={order.id}><td><strong>{order.order_code||'—'}</strong></td><td>{order.client_name||'—'}</td><td>{order.phone||'—'}{order.phone2?<div className="ls-muted" style={{fontSize:11}}>{order.phone2}</div>:null}</td><td>{order.description||'—'}</td><td>{Number(order.items_count||order.tags?.length||0)}</td><td>{order.created_at?new Date(order.created_at).toLocaleString('fr-FR'):'—'}</td><td><div style={{display:'flex',gap:6,flexWrap:'wrap'}}><button type="button" style={styles.secondary} onClick={()=>openShopOrderEditor(order)}>Modifier la commande</button><button type="button" style={styles.button} onClick={()=>updateShopOrderStatus(order.id,'preparing')}>Accepter</button><button type="button" style={styles.secondary} onClick={()=>updateShopOrderStatus(order.id,'rejected')}>Refuser</button></div></td></tr>)}
                          {!shopStageOrders.length&&<tr><td colSpan={shopStatus==='preparing'?3:7} style={{textAlign:'center',padding:24}}>لا توجد طلبيات في هذه الحالة حالياً.</td></tr>}
                        </tbody></table></div>
                      ) : ['registry','total_tags','available_tags','tags','disabled_tags','reserved_tags'].includes(rfidOrderStatsDetail) ? (
                        <div style={{display:'grid',gap:10}}>
                          <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
                            <input value={rfidTagManagementSearch} onChange={e=>setRfidTagManagementSearch(e.target.value)} placeholder="بحث برقم Tag أو UID..." style={{...styles.field,flex:'1 1 210px',minWidth:0}}/>
                            <select value={rfidTagManagementFilter} onChange={e=>setRfidTagManagementFilter(e.target.value)} style={{...styles.field,flex:'0 1 190px'}}>
                              <option value="all">Toutes les états</option>
                              <option value="Disponible">Disponible</option>
                              <option value="Lié">Lié</option>
                              <option value="Désactivé">Désactivé</option>
                              <option value="Réservé">Réservé</option>
                              <option value="Non enregistré">Non enregistré</option>
                            </select>
                            <button type="button" style={styles.secondary} onClick={()=>setRfidShowTagUid(value=>!value)}>{rfidShowTagUid?'Masquer UID':'Afficher UID'}</button>
                          </div>
                          <div className="rfid-stats-scroll"><table className="rfid-stats-table" style={{minWidth:rfidShowTagUid?760:650}}><thead><tr>{['N° Tag',...(rfidShowTagUid?['UID']:[]),'État','Motif','Modèle','Commande','Client','Action'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>
                            {rfidTagRegistry.filter(item=>{
                              const status=!item.uid?'Non enregistré':item.current_status||'Disponible';
                              const q=rfidTagManagementSearch.trim().toLowerCase();
                              const matchesSearch=!q||String(item.tag_number).includes(q)||String(item.uid||'').toLowerCase().includes(q)||String(item.disabled_reason||'').toLowerCase().includes(q);
                              const matchesFilter=rfidTagManagementFilter==='all'||status===rfidTagManagementFilter;
                              const matchesCard=rfidOrderStatsDetail==='available_tags'?status==='Disponible':rfidOrderStatsDetail==='tags'?status==='Lié':rfidOrderStatsDetail==='disabled_tags'?status==='Désactivé':rfidOrderStatsDetail==='reserved_tags'?status==='Réservé':true;
                              return matchesSearch&&matchesFilter&&matchesCard;
                            }).map(item=>{
                              const linked=item.uid?rfidAllTags.find(tag=>String(tag.uid).toUpperCase()===String(item.uid).toUpperCase()&&tag.status!==4):null;
                              const status=!item.uid?'Non enregistré':item.current_status||'Disponible';
                              return <tr key={item.tag_number}>
                                <td><strong>Tag {item.tag_number}</strong></td>
                                {rfidShowTagUid&&<td style={{fontFamily:'monospace',fontSize:11}}>{item.uid||'—'}</td>}
                                <td><span style={{fontWeight:700,color:status==='Disponible'?'#16834a':status==='Désactivé'?'#b42318':status==='Lié'?'#2563a6':'var(--ls-muted)'}}>{status}</span></td>
                                <td>{item.disabled_reason||'—'}</td>
                                <td>{linked?.model||'—'}</td>
                                <td>{linked?.orderCode||'—'}</td>
                                <td>{linked?.client||'—'}</td>
                                <td>{status==='Disponible'?<button type="button" style={styles.secondary} disabled={rfidDemoLoading} onClick={()=>updateRfidTagAvailability(item,true)}>Désactiver</button>:status==='Désactivé'?<button type="button" style={styles.button} disabled={rfidDemoLoading} onClick={()=>updateRfidTagAvailability(item,false)}>Réactiver</button>:status==='Réservé'?<span className="ls-muted">Africha Shop</span>:status==='Lié'?<span className="ls-muted">En cours</span>:<span className="ls-muted">—</span>}</td>
                              </tr>;
                            })}
                            {!rfidTagRegistry.some(item=>{
                              const status=!item.uid?'Non enregistré':item.current_status||'Disponible';
                              const q=rfidTagManagementSearch.trim().toLowerCase();
                              return (!q||String(item.tag_number).includes(q)||String(item.uid||'').toLowerCase().includes(q)||String(item.disabled_reason||'').toLowerCase().includes(q))&&(rfidTagManagementFilter==='all'||status===rfidTagManagementFilter)&&(rfidOrderStatsDetail==='available_tags'?status==='Disponible':rfidOrderStatsDetail==='tags'?status==='Lié':rfidOrderStatsDetail==='disabled_tags'?status==='Désactivé':rfidOrderStatsDetail==='reserved_tags'?status==='Réservé':true);
                            })&&<tr><td colSpan={rfidShowTagUid?8:7} style={{textAlign:'center',padding:24}}>لا توجد Tags مطابقة.</td></tr>}
                          </tbody></table></div>
                          <div className="ls-muted" style={{fontSize:12}}>UID مخفي افتراضياً. تعطيل Tag مرتبط بطلبية أو محجوز لطلبية Africha Shop غير مسموح.</div>
                        </div>
                      ) : ['atelier','store'].includes(rfidOrderStatsDetail) ? (
                        <div className="rfid-stats-scroll"><table className="rfid-stats-table" style={{minWidth:900}}><thead><tr>{['N° Tag','Modèle','Commande','Client','Téléphone','Moquette / Désignation','Contact'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>
                          {tags.map(tag=>{
                            const rawPhone=String(tag.phone||tag.phone2||'').trim();
                            const digits=rawPhone.replace(/[^0-9]/g,'').replace(/^00/,'');
                            const waNumber=digits.startsWith('0')?'213'+digits.slice(1):digits;
                            const phoneDigits=rawPhone.replace(/[^0-9]/g,'').replace(/^00/,'');
                            const truecallerNumber=rawPhone.trim().startsWith('+')?'+'+phoneDigits:phoneDigits.startsWith('0')?'+213'+phoneDigits.slice(1):phoneDigits.startsWith('213')?'+'+phoneDigits:phoneDigits;
                            const truecallerUrl='intent://'+encodeURIComponent(truecallerNumber)+'#Intent;scheme=tel;package=com.truecaller;action=android.intent.action.DIAL;end';
                            return <tr key={tag.uid+'-'+tag.orderId}><td><strong>Tag {tag.tagNumber||'—'}</strong></td><td>{tag.model||'—'}</td><td>{tag.orderCode||'—'}</td><td>{tag.client||'—'}</td><td>{tag.phone||'—'}{tag.phone2?<div className="ls-muted" style={{fontSize:11}}>2: {tag.phone2}</div>:null}</td><td>{tag.rug||'—'}</td><td><div style={{display:'flex',gap:6,flexWrap:'wrap'}}>{rawPhone&&<><a href={truecallerUrl} style={{...styles.secondary,textDecoration:'none',display:'inline-flex',alignItems:'center'}}>Truecaller</a>{waNumber&&<a href={'https://wa.me/'+waNumber} target="_blank" rel="noopener noreferrer" style={{...styles.secondary,textDecoration:'none',display:'inline-flex',alignItems:'center'}}>WhatsApp</a>}</>}</div></td></tr>;
                          })}
                          {!tags.length&&<tr><td colSpan={7} style={{textAlign:'center',padding:24}}>لا توجد Tags في هذه المرحلة حالياً.</td></tr>}
                        </tbody></table></div>
                      ) : ['orders','released'].includes(rfidOrderStatsDetail) ? (()=>{
                          const baseOrders=rfidOrderStatsDetail==='released'?completedRfidOrders:rfidDemoOrders;
                          const visibleOrders=baseOrders.filter(order=>{const q=rfidOrdersSearch.trim().toLocaleLowerCase('fr');if(!q)return true;const hay=[order.id,order.client,order.phone,order.phone2,order.rug,...order.tags.flatMap(tag=>[tag.model,rfidRegistryByUid.get(String(tag.uid).toUpperCase())?.tag_number])].join(' ').toLocaleLowerCase('fr');return hay.includes(q);});
                          const selectedOrder=baseOrders.find(order=>String(order.dbId)===String(rfidSelectedOrderId));
                          return selectedOrder ? (
                            <div className="ls-panel" style={{padding:14,marginBottom:10}}>
                              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap',marginBottom:12}}>
                                <strong>{selectedOrder.id}</strong>
                                <button type="button" style={styles.secondary} onClick={()=>setRfidSelectedOrderId('')}>Retour à la liste</button>
                              </div>
                              <div className="rfid-stats-scroll"><table className="rfid-stats-table"><tbody>
                                <tr><th>Client</th><td>{selectedOrder.client||'—'}</td></tr>
                                <tr><th>Moquette / Désignation</th><td>{selectedOrder.rug||'—'}</td></tr>
                                <tr><th>Tags / Modèles</th><td>{selectedOrder.tags.map(tag=><div key={tag.uid}>Tag {(rfidRegistryByUid.get(String(tag.uid).toUpperCase()) ? rfidRegistryByUid.get(String(tag.uid).toUpperCase()).tag_number : '—')} · {tag.model||'—'}{tag.status===4?' · Libéré'+rfidTagReuseLabel(tag,selectedOrder):''}</div>)}</td></tr>
                              </tbody></table></div>
                              <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:12}}>
                                <button type="button" style={styles.button} onClick={()=>openRfidOrderEditor(selectedOrder)}>Modifier</button>
                                <button type="button" style={styles.secondary} onClick={()=>openRfidOrderQr(selectedOrder)}>Lien de suivi de la commande</button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div style={{marginBottom:10}}><input style={{...styles.field,width:'100%'}} value={rfidOrdersSearch} onChange={e=>setRfidOrdersSearch(e.target.value)} placeholder="Rechercher : client, désignation, Tag, modèle…" /></div>
                              <div className="rfid-stats-scroll"><table className="rfid-stats-table" style={{minWidth:500}}><thead><tr>{['Client','Moquette / Désignation','Tags / Modèles'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>
                                {visibleOrders.map(order=><tr key={order.dbId} onClick={()=>setRfidSelectedOrderId(String(order.dbId))} style={{cursor:'pointer'}} title="Ouvrir les détails de la commande"><td><strong>{order.client||'—'}</strong></td><td>{order.rug||'—'}</td><td>{order.tags.map(tag=><div key={tag.uid}>Tag {(rfidRegistryByUid.get(String(tag.uid).toUpperCase()) ? rfidRegistryByUid.get(String(tag.uid).toUpperCase()).tag_number : '—')} · {tag.model||'—'}{tag.status===4?' · Libéré'+rfidTagReuseLabel(tag,order):''}</div>)}</td></tr>)}
                                {!visibleOrders.length&&<tr><td colSpan={3} style={{textAlign:'center',padding:24}}>لا توجد طلبيات مطابقة للبحث.</td></tr>}
                              </tbody></table></div>
                            </>
                          );
                        })() : null}
                    </div>;
                  })()}
                </div>}

                {activePage === 'rfid-couloir' && rfidEditingOrder && <div role="dialog" aria-modal="true" aria-label="Modifier la commande" style={{position:'fixed',inset:0,zIndex:10000,background:'rgba(0,0,0,.58)',display:'grid',placeItems:'center',padding:14}}>
                  <div className="ls-panel" style={{width:'min(760px,100%)',maxHeight:'90vh',overflowY:'auto',padding:18,background:'var(--ls-card,#fff)'}}>
                    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,marginBottom:14}}><div><h3 style={{margin:0}}>Modifier la commande</h3><div className="ls-muted" style={{fontSize:12}}>{rfidEditingOrder.id} · تعديل المعلومات فقط</div></div><button type="button" style={styles.secondary} onClick={()=>setRfidEditingOrder(null)}>إغلاق</button></div>
                    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(190px,1fr))',gap:10}}>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600}}>Nom du client<input style={styles.field} value={rfidEditingOrder.client} onChange={e=>setRfidEditingOrder(v=>({...v,client:e.target.value}))}/></label>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600}}>Téléphone 1<input style={styles.field} inputMode="tel" value={rfidEditingOrder.phone} onChange={e=>setRfidEditingOrder(v=>({...v,phone:e.target.value}))}/></label>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600}}>Téléphone 2<input style={styles.field} inputMode="tel" value={rfidEditingOrder.phone2} onChange={e=>setRfidEditingOrder(v=>({...v,phone2:e.target.value}))}/></label>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600}}>Désignation de la moquette<input style={styles.field} value={rfidEditingOrder.rug} onChange={e=>setRfidEditingOrder(v=>({...v,rug:e.target.value}))}/></label>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600,gridColumn:'1/-1'}}>Notes<input style={styles.field} value={rfidEditingOrder.notes} onChange={e=>setRfidEditingOrder(v=>({...v,notes:e.target.value}))}/></label>
                    </div>
                    <div style={{marginTop:16,fontWeight:700}}>Tags et modèles</div>
                    <div style={{display:'grid',gap:8,marginTop:8}}>
                      {rfidEditingOrder.tags.map(tag=><div key={rfidEditingOrder.source==='shop'?tag.tag_number:tag.uid} style={{display:'grid',gridTemplateColumns:'auto minmax(120px,1fr)',alignItems:'center',gap:10,padding:9,border:'1px solid var(--ls-border)',borderRadius:10}}><strong>Tag {rfidEditingOrder.source==='shop'?tag.tag_number:(rfidRegistryByUid.get(String(tag.uid).toUpperCase()) ? rfidRegistryByUid.get(String(tag.uid).toUpperCase()).tag_number : '—')}</strong><input style={styles.field} value={tag.model} placeholder="Modèle" onChange={e=>setRfidEditingOrder(v=>({...v,tags:v.tags.map(x=>(rfidEditingOrder.source==='shop'?x.tag_number===tag.tag_number:x.uid===tag.uid)?{...x,model:e.target.value}:x)}))}/></div>)}
                    </div>
                    <p className="ls-muted" style={{fontSize:12,lineHeight:1.5}}>{rfidEditingOrder.source==='shop'?'يمكن تعديل معلومات الزبون والطلبية وموديلات جميع القطع. أرقام Tags وحالة الطلبية لا تتغير.':'رقم الطلبية، أرقام Tags، وUIDs ومراحل التتبع لا تتغير. لا يمكن إضافة أو حذف Tag من هذه النافذة.'}</p>
                    <div style={{display:'flex',justifyContent:'flex-end',gap:8,flexWrap:'wrap',marginTop:14}}><button type="button" style={styles.secondary} onClick={()=>setRfidEditingOrder(null)}>Annuler</button><button type="button" style={styles.button} onClick={saveRfidOrderEdits} disabled={rfidDemoLoading}>{rfidDemoLoading?'Enregistrement…':'Enregistrer les modifications'}</button></div>
                  </div>
                </div>}
                {activePage === 'rfid-couloir' && rfidCustomerTrackingLink && <div className="ls-panel" style={{padding:16,display:'flex',gap:18,alignItems:'center',flexWrap:'wrap',border:'2px solid var(--ls-accent,#607A9B)'}}>
                  <div id="rfid-customer-qr-active" style={{width:196,height:196,padding:8,background:'#fff',border:'1px solid var(--ls-border)',borderRadius:10,display:'grid',placeItems:'center'}} aria-label="QR Code de suivi client"></div>
                  <div style={{flex:'1 1 230px',minWidth:0}}><strong>QR Code · {rfidQrOrderLabel || 'Commande'}</strong><p className="ls-muted" style={{fontSize:12}}>هذا هو QR الحالي الذي أنشأته للتو. احتفظ به أو اطبعه.</p><input readOnly value={rfidCustomerTrackingLink} style={{...styles.field,width:'100%',fontSize:11,marginBottom:8}}/><div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button type="button" style={styles.secondary} onClick={()=>navigator.clipboard?.writeText(rfidCustomerTrackingLink)}>نسخ الرابط</button><button type="button" style={styles.secondary} onClick={()=>window.print()}>طباعة QR</button><button type="button" style={styles.button} onClick={downloadRfidCustomerQr}>حفظ صورة QR</button><button type="button" style={styles.secondary} onClick={renewRfidCustomerQr} disabled={rfidDemoLoading}>Renouveler QR</button><button type="button" style={styles.secondary} onClick={()=>{setRfidCustomerTrackingLink('');setRfidCustomerTrackingOrderId('');setRfidQrOrderLabel('');}}>إغلاق</button></div></div>
                </div>}
                {activePage === 'rfid-couloir' ? <div>
                <div className="ls-panel" style={{padding:14}}>
                  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(155px,1fr))',gap:8}}>
                    {rfidStageNames.map((name,index)=><button key={name} type="button" onClick={()=>{setRfidDemoStage(index+1);setRfidDemoBatch([]);setRfidDemoMessage('');}} style={{...((rfidDemoStage===index+1)?styles.button:styles.secondary),textAlign:'left',minHeight:64,display:'flex',alignItems:'center',gap:9}}><span style={{fontSize:20,fontWeight:800}}>{index+1}</span><span style={{fontSize:12,lineHeight:1.35}}>{name}</span></button>)}
                  </div>
                </div>
                {rfidDemoStage===1 ? (
                  <div className="ls-panel" style={{padding:16}}>
                    <h3 style={{marginTop:0}}>1. Création de la commande</h3>
                    <p className="ls-muted" style={{fontSize:13}}>أدخل معلومات الزبون والزربية، ثم اربط Tag واحداً أو عدة Tags بنفس الطلبية.</p>
                    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(190px,1fr))',gap:10}}>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600}}>Nom du client<input style={styles.field} value={rfidDemoDraft.client} onChange={e=>setRfidDemoDraft(v=>({...v,client:e.target.value}))} placeholder="Nom et prénom"/></label>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600}}>Téléphone 1<input style={styles.field} value={rfidDemoDraft.phone} onChange={e=>setRfidDemoDraft(v=>({...v,phone:e.target.value}))} placeholder="05 XX XX XX XX" inputMode="tel"/></label>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600}}>Téléphone 2 (facultatif)<input style={styles.field} value={rfidDemoDraft.phone2} onChange={e=>setRfidDemoDraft(v=>({...v,phone2:e.target.value}))} placeholder="05 XX XX XX XX" inputMode="tel"/></label>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600}}>Désignation de la moquette<input style={styles.field} value={rfidDemoDraft.rug} onChange={e=>setRfidDemoDraft(v=>({...v,rug:e.target.value}))} placeholder="Ex. Moquette salon 200×300"/></label>
                      <label style={{display:'grid',gap:5,fontSize:13,fontWeight:600}}>Notes (facultatif)<input style={styles.field} value={rfidDemoDraft.notes} onChange={e=>setRfidDemoDraft(v=>({...v,notes:e.target.value}))} placeholder="Informations supplémentaires"/></label>
                    </div>
                    <div style={{marginTop:16,padding:13,border:'1px solid var(--ls-border)',borderRadius:12}}>
                      <strong>Associer les Tags RFID</strong>
                      <div className="ls-muted" style={{fontSize:12,margin:'5px 0 10px'}}>اقرأ UID أو أدخله يدوياً؛ الموقع يستخرج رقم Tag من الربط المسجل، ثم أدخل مودال هذه الزربية.</div>
                      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:8}}>
                        <input style={styles.field} value={rfidDemoUid} onChange={e=>setRfidDemoUid(e.target.value)} onKeyDown={e=>e.key==='Enter'&&addRfidUid('draft')} placeholder="UID du Tag à lire"/>
                        <input style={styles.field} value={rfidDraftModel} onChange={e=>setRfidDraftModel(e.target.value)} placeholder="Modèle (ex. Nomade 1.5)"/>
                      </div>
                      <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:8}}>
                        <button type="button" style={styles.secondary} onClick={()=>addRfidUid('draft')}>＋ Ajouter le Tag</button>
                        <button type="button" style={styles.button} onClick={()=>rfidNfcScanning?stopRfidNfcScan():scanRfidNfc('draft')} disabled={rfidNfcScanning}>{rfidNfcScanning?'Arrêter le scan':'⌁ Scanner NFC'}</button>
                      </div>
                      <div style={{display:'grid',gap:7,marginTop:10}}>
                        {rfidDemoDraftTags.map(item=><div key={item.uid} style={{display:'grid',gridTemplateColumns:'auto minmax(120px,1fr) auto',alignItems:'center',gap:8,padding:'8px 10px',borderRadius:8,border:'1px solid var(--ls-border)'}}><strong>N° {item.tag_number}</strong><input style={{...styles.field,minWidth:0}} value={item.model} aria-label={'Modèle Tag '+item.tag_number} onChange={e=>setRfidDemoDraftTags(old=>old.map(x=>x.uid===item.uid?{...x,model:e.target.value}:x))}/><button type="button" style={styles.secondary} onClick={()=>setRfidDemoDraftTags(old=>old.filter(x=>x.uid!==item.uid))}>Retirer</button></div>)}
                        {!rfidDemoDraftTags.length&&<span className="ls-muted" style={{fontSize:13}}>Aucun Tag ajouté</span>}
                      </div>
                      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',marginTop:14}}>
                        <strong>{rfidDemoDraftTags.length} Tag(s) associé(s)</strong>
                        <button type="button" style={styles.button} onClick={saveRfidDemoOrder} disabled={rfidDemoLoading}>{rfidDemoLoading?'Enregistrement…':'Enregistrer la commande'}</button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="ls-panel" style={{padding:16}}>
                    <h3 style={{marginTop:0}}>{rfidDemoStage}. {rfidStageNames[rfidDemoStage-1]}</h3>
                    <p className="ls-muted" style={{fontSize:13}}>{rfidDemoStage===2?'Scan des Tags enregistrés qui partent vers l’atelier de couture.':rfidDemoStage===3?'Scan des Tags qui reviennent de l’atelier et sont prêts au magasin.':'Scan des Tags après la couture pour libérer leur association avec la commande.'}</p>
                    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
                      <input style={{...styles.field,flex:'1 1 220px'}} value={rfidDemoUid} onChange={e=>setRfidDemoUid(e.target.value)} onKeyDown={e=>e.key==='Enter'&&addRfidUid('stage')} placeholder="UID du Tag à scanner"/>
                      <button type="button" style={styles.button} onClick={()=>addRfidUid('stage')}>＋ Ajouter au lot</button>
                      <button type="button" style={styles.secondary} onClick={()=>rfidNfcScanning?stopRfidNfcScan():scanRfidNfc('stage')} disabled={rfidNfcScanning}>{rfidNfcScanning?'Arrêter le scan':'⌁ Scanner NFC'}</button>
                    </div>
                    <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:9}}>
                      <select style={{...styles.field,flex:'1 1 240px'}} value={rfidStageChoice} onChange={e=>setRfidStageChoice(e.target.value)}>
                        <option value="">Ou choisir un Tag de la liste</option>
                        {rfidAllTags.filter(tag=>tag.status===rfidDemoStage-1).map(tag=><option key={tag.uid} value={tag.uid}>N° {tag.tagNumber??'—'} · {tag.model||'Sans modèle'} · {tag.client||''}</option>)}
                      </select>
                      <button type="button" style={styles.secondary} disabled={!rfidStageChoice} onClick={()=>{addRfidUid('stage',rfidStageChoice);setRfidStageChoice('');}}>Ajouter le Tag sélectionné</button>
                    </div>
                    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,marginTop:16,flexWrap:'wrap'}}><strong>Lot en attente de confirmation</strong><span style={{fontSize:13,fontWeight:700,color:'var(--ls-accent,#607A9B)'}}>{rfidDemoBatch.length} Tag(s)</span></div>
                    <div style={{overflowX:'auto',marginTop:9}}>
                      <table className="ls-table"><thead><tr>{['N° Tag','Client','Modèle','Action'].map(x=><th key={x} style={styles.th}>{x}</th>)}</tr></thead><tbody>
                        {rfidDemoBatch.map(uid=>{const tag=rfidAllTags.find(t=>t.uid===uid);return <tr key={uid}><td style={styles.td}><strong>{tag?.tagNumber??'—'}</strong></td><td style={styles.td}>{tag?.client}</td><td style={styles.td}>{tag?.model||'—'}</td><td style={styles.td}><button type="button" style={styles.secondary} onClick={()=>setRfidDemoBatch(old=>old.filter(x=>x!==uid))}>Retirer</button></td></tr>;})}
                        {!rfidDemoBatch.length&&<tr><td style={styles.td} colSpan={4}><span className="ls-muted">Aucun Tag scanné pour le moment.</span></td></tr>}
                      </tbody></table>
                    </div>
                    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',marginTop:14}}>
                      <span className="ls-muted" style={{fontSize:12}}>Les changements d’état se font uniquement après confirmation.</span>
                      <button type="button" style={styles.button} onClick={confirmRfidDemoBatch} disabled={!rfidDemoBatch.length||rfidDemoLoading}>{rfidDemoLoading?'Traitement…':'Confirmer '+rfidDemoBatch.length+' Tag(s)'}</button>
                    </div>
                  </div>
                )}
                {rfidDemoLoading&&<div className="ls-muted" style={{fontSize:12}}>Chargement / synchronisation avec Supabase…</div>}{rfidDemoMessage&&<div className="ls-panel" style={{padding:12,borderLeft:'4px solid var(--ls-accent,#607A9B)'}}>{rfidDemoMessage}</div>}{rfidCustomerTrackingOrderId&&!rfidCustomerTrackingLink&&<button type="button" style={styles.button} onClick={retryCreateRfidCustomerQr} disabled={rfidDemoLoading}>{rfidDemoLoading?'Création…':'Enregistrer et sauvegarder code QR'}</button>}{rfidCustomerTrackingLink&&<div className="ls-panel" style={{padding:16,display:'flex',gap:18,alignItems:'center',flexWrap:'wrap'}}>
                  <div id="rfid-customer-qr" style={{width:196,height:196,padding:8,background:'#fff',border:'1px solid var(--ls-border)',borderRadius:10,display:'grid',placeItems:'center'}} aria-label="QR Code de suivi client"></div>
                  <div style={{flex:'1 1 230px',minWidth:0}}>
                    <strong>QR Code de suivi client</strong>
                    <p className="ls-muted" style={{fontSize:12,lineHeight:1.6}}>اطبع هذا الرمز وأرفقه بوصل الزبون. الرابط يسمح له بمشاهدة حالة الطلبية فقط.</p>
                    <input readOnly value={rfidCustomerTrackingLink} style={{...styles.field,width:'100%',fontSize:11,marginBottom:8}} onFocus={event=>event.target.select()}/>
                    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
                      <button type="button" style={styles.secondary} onClick={()=>navigator.clipboard?.writeText(rfidCustomerTrackingLink).then(()=>setRfidDemoMessage('تم نسخ رابط تتبع الزبون.'))}>نسخ الرابط</button>
                      <button type="button" style={styles.secondary} onClick={()=>window.print()}>طباعة QR</button>
                      <button type="button" style={styles.button} onClick={downloadRfidCustomerQr}>Sauvegarder le code QR</button>
                      <a href={rfidCustomerTrackingLink} target="_blank" rel="noreferrer" style={{fontSize:12,alignSelf:'center'}}>فتح رابط التتبع ↗</a>
                    </div>
                  </div>
                </div>}
                <div className="ls-panel" style={{padding:16}}>
                  <h3 style={{marginTop:0}}>Associer les Tags</h3>
                  <p className="ls-muted" style={{fontSize:13}}>الموقع يختار أول رقم Tag حرّ تلقائياً. قرّب الشريحة للهاتف ثم اضغط Enregistrer le lien؛ ينتقل بعدها مباشرة إلى الرقم الحر التالي.</p>
                  <div style={{padding:12,border:'1px solid var(--ls-border)',borderRadius:12,marginBottom:12}}>
                    <div style={{fontWeight:700,marginBottom:8}}>الرقم المختار: <span style={{color:'var(--ls-primary)'}}>Tag {rfidRegistryTagNumber || '—'}</span></div>
                    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:8}}>
                      <input style={styles.field} value={rfidDemoUid} onChange={e=>setRfidDemoUid(e.target.value)} placeholder="UID lu (ou saisie manuelle)"/>
                      <button type="button" style={styles.secondary} onClick={()=>rfidNfcScanning?stopRfidNfcScan():scanRfidNfc('registry')} disabled={rfidDemoLoading}>{rfidNfcScanning?'Arrêter le scan':'⌁ Lire la puce NFC'}</button>
                      <button type="button" style={styles.button} disabled={rfidDemoLoading||!rfidRegistryTagNumber||!rfidDemoUid.trim()} onClick={async()=>{
                        const selectedNumber=Number(rfidRegistryTagNumber);
                        setRfidDemoLoading(true);
                        const {error}=await supabase.rpc('rfid_set_tag_registry',{p_tag_number:selectedNumber,p_uid:rfidDemoUid.trim()});
                        if(error)setRfidDemoMessage('تعذر ربط Tag: '+error.message);
                        else{
                          const nextFree=Array.from({length:100},(_,i)=>i+1).find(n=>n!==selectedNumber&&!rfidTagRegistry.some(item=>Number(item.tag_number)===n&&item.uid));
                          setRfidDemoMessage('تم ربط Tag '+selectedNumber+' بنجاح. يمكنك قراءة الشريحة التالية.');
                          setRfidDemoUid('');
                          setRfidRegistryTagNumber(String(nextFree || selectedNumber));
                          await loadRfidDatabase();
                        }
                        setRfidDemoLoading(false);
                      }}>{rfidDemoLoading?'Enregistrement...':'Enregistrer le lien'}</button>
                    </div>
                  </div>
                </div>
                </div> : null}
                <div className="ls-panel" style={{padding:14}}>
                  <button type="button" style={{...styles.secondary,width:'100%',display:'flex',justifyContent:'space-between',alignItems:'center',textAlign:'left'}} onClick={()=>{setRfidTagStatsOpen(value=>!value);setRfidTagStatsDetail('');}}>
                    <strong>Gestionnaire de tags</strong><span aria-hidden="true">{rfidTagStatsOpen?'−':'＋'}</span>
                  </button>
                  {rfidTagStatsOpen && !rfidTagStatsDetail && <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:10,marginTop:12}}>
                    {rfidStatsDefinitions.filter(item=>['total_tags','available_tags','tags','disabled_tags','reserved_tags','registry'].includes(item.id)).map(item=><button key={item.id} type="button" className="ls-panel" onClick={()=>{setRfidTagStatsDetail(item.id);setRfidTagManagementFilter(item.id==='available_tags'?'Disponible':item.id==='tags'?'Lié':item.id==='disabled_tags'?'Désactivé':item.id==='reserved_tags'?'Réservé':'all');setRfidTagManagementSearch('');}} style={{padding:14,textAlign:'left',cursor:'pointer',color:'inherit',border:'1px solid var(--ls-border)',background:'var(--ls-panel-bg,transparent)'}}>
                      <div className="ls-muted" style={{fontSize:12}}>{item.label}</div><div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginTop:5}}><strong style={{fontSize:27}}>{item.value}</strong><span style={{fontSize:22,color:'var(--ls-accent,#607A9B)'}}>{item.icon}</span></div>
                    </button>)}
                  </div>}
                </div>
                {rfidTagStatsOpen && rfidTagStatsDetail && <div className="ls-panel" style={{padding:14}}>
                  {rfidTagStatsDetail && (()=>{
                    const selected=rfidStatsDefinitions.find(item=>item.id===rfidTagStatsDetail);
                    const shopStatus=rfidTagStatsDetail==='shop_pending'?'pending':rfidTagStatsDetail==='shop_preparing'?'preparing':null;
                    const shopStageOrders=shopStatus==='pending'?shopOrders.filter(order=>order.status==='pending'):shopStatus==='preparing'?rfidDemoOrders.filter(order=>order.tags.some(tag=>tag.status===1)):[];
                    const tags=rfidTagStatsDetail==='tags'||rfidTagStatsDetail==='orders'?rfidAllTags:rfidTagStatsDetail==='shop_pending'||rfidTagStatsDetail==='shop_preparing'?[]:rfidAllTags.filter(tag=>rfidTagStatsDetail==='atelier'?tag.status===2:rfidTagStatsDetail==='store'?tag.status===3:tag.status===4);
                    const storeView=rfidTagStatsDetail==='store';
                    return <div style={{marginTop:12}}>
                      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap',marginBottom:10}}><div><strong>{selected?.label}</strong><div className="ls-muted" style={{fontSize:12}}>{rfidTagStatsDetail==='orders'?rfidDemoOrders.length+' commande(s)':rfidTagStatsDetail==='total_tags'?rfidTagRegistry.length+' Tag(s)':rfidTagStatsDetail==='available_tags'?rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Disponible').length+' Tag(s)':rfidTagStatsDetail==='tags'?rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Lié').length+' Tag(s)':rfidTagStatsDetail==='disabled_tags'?rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Désactivé').length+' Tag(s)':rfidTagStatsDetail==='reserved_tags'?rfidTagRegistry.filter(item=>item.uid&&item.current_status==='Réservé').length+' Tag(s)':rfidTagStatsDetail==='registry'?rfidTagRegistry.filter(item=>item.uid).length+' Tag(s) avec UID':shopStatus?shopStageOrders.length+' commande(s)':tags.length+' Tag(s)'}</div></div><button type="button" style={styles.secondary} onClick={()=>setRfidTagStatsDetail('')}>'Retour aux gestionnaires'</button></div>
                      <style>{`
                        .rfid-stats-scroll{width:100%;overflow:auto;border:1px solid var(--ls-border,#d7e0e9);border-radius:12px;background:var(--ls-card,#fff)}
                        .rfid-stats-table{width:100%;min-width:340px;border-collapse:separate;border-spacing:0;font-size:13px}
                        .rfid-stats-table th{background:#183b5b;color:#fff!important;text-align:left;padding:13px;font-size:12px;white-space:nowrap}
                        .rfid-stats-table td{padding:13px;border-bottom:1px solid var(--ls-border,#e2e8f0);color:var(--ls-text,#1e293b)}
                        .rfid-stats-table tbody tr:nth-child(even){background:rgba(96,122,155,.055)}
                        .ls-dark .rfid-stats-table td{color:#e7edf4}
                      `}</style>
                      {shopStatus ? (
                        <div className="rfid-stats-scroll"><table className="rfid-stats-table" style={{minWidth:650}}><thead><tr>{['Commande','Client','Téléphone','Désignation','Nombre de Tags','Date'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>
                          {shopStageOrders.map(order=><tr key={shopStatus==='pending'?order.id:order.dbId}><td><strong>{shopStatus==='pending'?(order.order_code||'—'):(order.id||'—')}</strong></td><td>{shopStatus==='pending'?(order.client_name||'—'):(order.client||'—')}</td><td>{order.phone||'—'}{order.phone2?<div className="ls-muted" style={{fontSize:11}}>{order.phone2}</div>:null}</td><td>{shopStatus==='pending'?(order.description||'—'):(order.rug||'—')}</td><td>{shopStatus==='pending'?Number(order.items_count||order.tags?.length||0):order.tags.filter(tag=>tag.status===1).length}</td><td>{(shopStatus==='pending'?order.created_at:order.createdAt)?new Date(shopStatus==='pending'?order.created_at:order.createdAt).toLocaleString('fr-FR'):'—'}</td></tr>)}
                          {!shopStageOrders.length&&<tr><td colSpan={6} style={{textAlign:'center',padding:24}}>لا توجد طلبيات في هذه الحالة حالياً.</td></tr>}
                        </tbody></table></div>
                      ) : ['registry','total_tags','available_tags','tags','disabled_tags','reserved_tags'].includes(rfidTagStatsDetail) ? (
                        <div style={{display:'grid',gap:10}}>
                          <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
                            <input value={rfidTagManagementSearch} onChange={e=>setRfidTagManagementSearch(e.target.value)} placeholder="بحث برقم Tag أو UID..." style={{...styles.field,flex:'1 1 210px',minWidth:0}}/>
                            <select value={rfidTagManagementFilter} onChange={e=>setRfidTagManagementFilter(e.target.value)} style={{...styles.field,flex:'0 1 190px'}}>
                              <option value="all">Toutes les états</option>
                              <option value="Disponible">Disponible</option>
                              <option value="Lié">Lié</option>
                              <option value="Désactivé">Désactivé</option>
                              <option value="Réservé">Réservé</option>
                              <option value="Non enregistré">Non enregistré</option>
                            </select>
                            <button type="button" style={styles.secondary} onClick={()=>setRfidShowTagUid(value=>!value)}>{rfidShowTagUid?'Masquer UID':'Afficher UID'}</button>
                          </div>
                          <div className="rfid-stats-scroll"><table className="rfid-stats-table" style={{minWidth:rfidShowTagUid?760:650}}><thead><tr>{['N° Tag',...(rfidShowTagUid?['UID']:[]),'État','Motif','Modèle','Commande','Client','Action'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>
                            {rfidTagRegistry.filter(item=>{
                              const status=!item.uid?'Non enregistré':item.current_status||'Disponible';
                              const q=rfidTagManagementSearch.trim().toLowerCase();
                              const matchesSearch=!q||String(item.tag_number).includes(q)||String(item.uid||'').toLowerCase().includes(q)||String(item.disabled_reason||'').toLowerCase().includes(q);
                              const matchesFilter=rfidTagManagementFilter==='all'||status===rfidTagManagementFilter;
                              const matchesCard=rfidTagStatsDetail==='available_tags'?status==='Disponible':rfidTagStatsDetail==='tags'?status==='Lié':rfidTagStatsDetail==='disabled_tags'?status==='Désactivé':rfidTagStatsDetail==='reserved_tags'?status==='Réservé':true;
                              return matchesSearch&&matchesFilter&&matchesCard;
                            }).map(item=>{
                              const linked=item.uid?rfidAllTags.find(tag=>String(tag.uid).toUpperCase()===String(item.uid).toUpperCase()&&tag.status!==4):null;
                              const status=!item.uid?'Non enregistré':item.current_status||'Disponible';
                              return <tr key={item.tag_number}>
                                <td><strong>Tag {item.tag_number}</strong></td>
                                {rfidShowTagUid&&<td style={{fontFamily:'monospace',fontSize:11}}>{item.uid||'—'}</td>}
                                <td><span style={{fontWeight:700,color:status==='Disponible'?'#16834a':status==='Désactivé'?'#b42318':status==='Lié'?'#2563a6':'var(--ls-muted)'}}>{status}</span></td>
                                <td>{item.disabled_reason||'—'}</td>
                                <td>{linked?.model||'—'}</td>
                                <td>{linked?.orderCode||'—'}</td>
                                <td>{linked?.client||'—'}</td>
                                <td>{status==='Disponible'?<button type="button" style={styles.secondary} disabled={rfidDemoLoading} onClick={()=>updateRfidTagAvailability(item,true)}>Désactiver</button>:status==='Désactivé'?<button type="button" style={styles.button} disabled={rfidDemoLoading} onClick={()=>updateRfidTagAvailability(item,false)}>Réactiver</button>:status==='Réservé'?<span className="ls-muted">Africha Shop</span>:status==='Lié'?<span className="ls-muted">En cours</span>:<span className="ls-muted">—</span>}</td>
                              </tr>;
                            })}
                            {!rfidTagRegistry.some(item=>{
                              const status=!item.uid?'Non enregistré':item.current_status||'Disponible';
                              const q=rfidTagManagementSearch.trim().toLowerCase();
                              return (!q||String(item.tag_number).includes(q)||String(item.uid||'').toLowerCase().includes(q)||String(item.disabled_reason||'').toLowerCase().includes(q))&&(rfidTagManagementFilter==='all'||status===rfidTagManagementFilter)&&(rfidTagStatsDetail==='available_tags'?status==='Disponible':rfidTagStatsDetail==='tags'?status==='Lié':rfidTagStatsDetail==='disabled_tags'?status==='Désactivé':rfidTagStatsDetail==='reserved_tags'?status==='Réservé':true);
                            })&&<tr><td colSpan={rfidShowTagUid?8:7} style={{textAlign:'center',padding:24}}>لا توجد Tags مطابقة.</td></tr>}
                          </tbody></table></div>
                          <div className="ls-muted" style={{fontSize:12}}>UID مخفي افتراضياً. تعطيل Tag مرتبط بطلبية أو محجوز لطلبية Africha Shop غير مسموح.</div>
                        </div>
                      ) : rfidTagStatsDetail==='orders' ? (()=>{
                          const visibleOrders=rfidDemoOrders.filter(order=>{const q=rfidOrdersSearch.trim().toLocaleLowerCase('fr');if(!q)return true;const hay=[order.id,order.client,order.phone,order.phone2,order.rug,...order.tags.flatMap(tag=>[tag.model,rfidRegistryByUid.get(String(tag.uid).toUpperCase())?.tag_number])].join(' ').toLocaleLowerCase('fr');return hay.includes(q);});
                          const selectedOrder=rfidDemoOrders.find(order=>String(order.dbId)===String(rfidSelectedOrderId));
                          return selectedOrder ? (
                            <div className="ls-panel" style={{padding:14,marginBottom:10}}>
                              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap',marginBottom:12}}>
                                <strong>{selectedOrder.id}</strong>
                                <button type="button" style={styles.secondary} onClick={()=>setRfidSelectedOrderId('')}>Retour à la liste</button>
                              </div>
                              <div className="rfid-stats-scroll"><table className="rfid-stats-table"><tbody>
                                <tr><th>Client</th><td>{selectedOrder.client||'—'}</td></tr>
                                <tr><th>Moquette / Désignation</th><td>{selectedOrder.rug||'—'}</td></tr>
                                <tr><th>Tags / Modèles</th><td>{selectedOrder.tags.map(tag=><div key={tag.uid}>Tag {(rfidRegistryByUid.get(String(tag.uid).toUpperCase()) ? rfidRegistryByUid.get(String(tag.uid).toUpperCase()).tag_number : '—')} · {tag.model||'—'}{tag.status===4?' · Libéré'+rfidTagReuseLabel(tag,selectedOrder):''}</div>)}</td></tr>
                              </tbody></table></div>
                              <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:12}}>
                                <button type="button" style={styles.button} onClick={()=>openRfidOrderEditor(selectedOrder)}>Modifier</button>
                                <button type="button" style={styles.secondary} onClick={()=>openRfidOrderQr(selectedOrder)}>Lien de suivi de la commande</button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div style={{marginBottom:10}}><input style={{...styles.field,width:'100%'}} value={rfidOrdersSearch} onChange={e=>setRfidOrdersSearch(e.target.value)} placeholder="Rechercher : client, désignation, Tag, modèle…" /></div>
                              <div className="rfid-stats-scroll"><table className="rfid-stats-table" style={{minWidth:500}}><thead><tr>{['Client','Moquette / Désignation','Tags / Modèles'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>
                                {visibleOrders.map(order=><tr key={order.dbId} onClick={()=>setRfidSelectedOrderId(String(order.dbId))} style={{cursor:'pointer'}} title="Ouvrir les détails de la commande"><td><strong>{order.client||'—'}</strong></td><td>{order.rug||'—'}</td><td>{order.tags.map(tag=><div key={tag.uid}>Tag {(rfidRegistryByUid.get(String(tag.uid).toUpperCase()) ? rfidRegistryByUid.get(String(tag.uid).toUpperCase()).tag_number : '—')} · {tag.model||'—'}{tag.status===4?' · Libéré'+rfidTagReuseLabel(tag,order):''}</div>)}</td></tr>)}
                                {!visibleOrders.length&&<tr><td colSpan={3} style={{textAlign:'center',padding:24}}>لا توجد طلبيات مطابقة للبحث.</td></tr>}
                              </tbody></table></div>
                            </>
                          );
                        })() : null}
                    </div>;
                  })()}
                </div>}
                </div>
              </section>
            )}

            {activePage === 'inventaire' && canViewPage('inventaire') && (
              <Inventaire catalogProducts={catalogProducts} productMatchesSearch={productMatchesSearch} user={user} />
            )}

            {activePage === 'inventaire-settings' && isAdmin && (
              <InventaireSettings user={user} />
            )}

            {activePage === 'ai-analysis' && canViewPage('ai-analysis') && <AIAnalysis />}

            {activePage === 'dashboard' && canViewPage('dashboard') && (
              <>
                <div className="ls-panel" style={{marginBottom:16,display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}>
                  <div>
                    <strong>Tableau de bord</strong>
                    <div className="ls-muted" style={{fontSize:13}}>{dashboardEditMode ? 'Mode édition : modifiez les cartes directement ici.' : 'Vos indicateurs et raccourcis personnalisés.'}</div>
                  </div>
                  <button type="button" style={dashboardEditMode ? styles.secondary : styles.button} onClick={()=>setDashboardEditMode(value=>!value)}>
                    {dashboardEditMode ? 'Terminer la modification' : 'Modifier le tableau de bord'}
                  </button>
                </div>
                {dashboardEditMode && <section className="ls-panel" style={{marginBottom:16}}>
                  <strong>Ajouter un indicateur</strong>
                  <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center',marginTop:10}}>
                    <select value={dashboardNewCard} onChange={event=>setDashboardNewCard(event.target.value)} style={{...styles.field,maxWidth:260}}>
                      {[
                        ['linge-products','Produits Linge'],['tapis-products','Produits Tapis'],
                        ['linge-negative','Stocks négatifs Linge'],['tapis-negative','Stocks négatifs Tapis']
                      ].filter(([id])=>!dashboardLayout.cards.some(card=>card.id===id)).map(([id,label])=><option key={id} value={id}>{label}</option>)}
                    </select>
                    <button type="button" style={styles.button} disabled={dashboardLayout.cards.length>=8 || dashboardLayout.cards.some(card=>card.id===dashboardNewCard)} onClick={()=>{
                      const id=dashboardNewCard;
                      if(!id || dashboardLayout.cards.some(card=>card.id===id))return;
                      const next={...dashboardLayout,cards:[...dashboardLayout.cards,{id,visible:true,size:'medium'}],order:[...dashboardLayout.order,id]};
                      saveDashboardLayout(next);
                      setDashboardNewCard(['linge-products','tapis-products','linge-negative','tapis-negative'].find(value=>value!==id&&!next.cards.some(card=>card.id===value))||'');
                    }}>+ Ajouter</button>
                    <button type="button" style={styles.secondary} onClick={()=>saveDashboardLayout(defaultDashboardLayout)}>Réinitialiser</button>
                  </div>
                </section>}
                {(() => {
                  const cardDefinitions = [
                    {id:'products',label:'Produits visibles',icon:'products',value:catalogProducts.filter(product=>product.is_active!==false).length,page:'products'},
                    {id:'negative',label:'Quantités négatives',icon:'analysis',value:negativeProducts.length+negativeTapisProducts.length,page:'analysis'},
                    {id:'requests',label:'Nouvelles demandes',icon:'requests',value:newRequestsCount,page:'requests'},
                    {id:'photos',label:'Photos enregistrées',icon:'photos',value:productPhotos.length,page:'photos'},
                    {id:'linge-products',label:'Produits Linge',icon:'products',value:products.filter(product=>product.is_active!==false).length,page:'products'},
                    {id:'tapis-products',label:'Produits Tapis',icon:'tapis',value:catalogProducts.filter(product=>product.catalog_source==='tapis_products'&&product.is_active!==false).length,page:'tapis'},
                    {id:'linge-negative',label:'Stocks négatifs Linge',icon:'analysis',value:negativeProducts.length,page:'analysis'},
                    {id:'tapis-negative',label:'Stocks négatifs Tapis',icon:'tapis',value:negativeTapisProducts.length,page:'tapis'}
                  ];
                  const configById = new Map(dashboardLayout.cards.map(card=>[card.id,card]));
                  const orderedCards = dashboardLayout.order.map(id=>cardDefinitions.find(card=>card.id===id)).filter(card=>card&&(dashboardEditMode||configById.get(card.id)?.visible!==false));
                  return <div className="ls-grid ls-dashboard-stats ls-dashboard-custom-grid">
                    {orderedCards.map(card=>{
                      const config=configById.get(card.id)||{size:'medium'};
                      return <div key={card.id} draggable={dashboardEditMode}
                        onDragStart={()=>dashboardEditMode&&setDashboardDragId(card.id)} onDragOver={event=>dashboardEditMode&&event.preventDefault()}
                        onDrop={()=>{if(dashboardEditMode)moveDashboardCard(dashboardDragId,card.id);setDashboardDragId(null);}} onDragEnd={()=>setDashboardDragId(null)}
                        style={{position:'relative',minWidth:0}}
                        className={`ls-dashboard-card-size-${config.size||'medium'}`}>
                        <button type="button" className="ls-stat ls-stat-clickable ls-stat-primary"
                          onClick={()=>!dashboardEditMode&&navigateTo(card.page)}>
                          <span className="ls-stat-heading"><span className="ls-stat-icon"><DashboardIcon name={card.icon}/></span><span className="ls-stat-label">{config.label || card.label}</span></span>
                          <strong>{Number(card.value||0).toLocaleString('fr-FR')}</strong>
                        </button>
                        {dashboardEditMode && <div className="ls-panel" style={{padding:10,marginTop:6,display:'grid',gap:8}}>
                          <label style={{display:'flex',gap:6,alignItems:'center',fontSize:13}}><input type="checkbox" checked={config.visible!==false} onChange={event=>saveDashboardLayout({...dashboardLayout,cards:dashboardLayout.cards.map(item=>item.id===card.id?{...item,visible:event.target.checked}:item)})}/> Afficher cette carte</label>
                          <input aria-label="Nom de la carte" value={config.label||card.label} onChange={event=>setDashboardLayout(current=>({...current,cards:current.cards.map(item=>item.id===card.id?{...item,label:event.target.value}:item)}))} onBlur={()=>saveDashboardLayout(dashboardLayout)} style={{...styles.field,padding:7,minWidth:0}}/>
                          <select aria-label="Taille de la carte" value={config.size||'medium'} onChange={event=>saveDashboardLayout({...dashboardLayout,cards:dashboardLayout.cards.map(item=>item.id===card.id?{...item,size:event.target.value}:item)})} style={{...styles.field,padding:7}}><option value="small">صغيرة</option><option value="medium">متوسطة</option><option value="large">كبيرة</option></select>
                          {!['products','negative','requests','photos'].includes(card.id) && <button type="button" style={styles.secondary} onClick={()=>saveDashboardLayout({...dashboardLayout,cards:dashboardLayout.cards.filter(item=>item.id!==card.id),order:dashboardLayout.order.filter(id=>id!==card.id)})}>حذف البطاقة</button>}
                          <span style={{fontSize:11,color:'var(--ls-muted)'}}>⠿ اسحب البطاقة لتغيير مكانها</span>
                        </div>}
                      </div>;
                    })}
                  </div>;
                })()}
                <section className="ls-dashboard-shortcuts">
                  <div className="ls-section-heading">
                    <h2>Accès rapide</h2>
                    <span>Choisissez une section pour ouvrir son tableau</span>
                  </div>
                  <div className="ls-shortcut-grid">
                    {[
                      { id: 'imports', label: 'Imports et contrôle', icon: 'imports' },
                      { id: 'statistics', label: 'Statistiques', icon: 'statistics' },
                      { id: 'products', label: 'Liste des produits', icon: 'products' },
                      { id: 'analysis', label: 'Analyse Marchandise', icon: 'analysis' },
                      { id: 'tapis', label: 'Tapis', icon: 'tapis' },
                      { id: 'mosque-simulation', label: 'Simulation mosquée', icon: 'mosque-simulation' },
                      { id: 'ai-analysis', label: 'Analyse intelligente', icon: 'ai-analysis' },
                      { id: 'chora-matelas', label: 'Chora & Matelas', icon: 'textiles' },
                      { id: 'sales', label: 'Bon de vente', icon: 'sales' },
                      { id: 'labels', label: 'Étiquettes & Prix', icon: 'labels' },
                      { id: 'barcode', label: 'Code à barre', icon: 'barcode' },
                      { id: 'photos', label: 'Photos des produits', icon: 'photos' },
                      { id: 'requests', label: 'Demandes clients', icon: 'requests' },
                      { id: 'notes', label: 'Notes clients', icon: 'notes' },
                    ].filter((item) => visibleNavItems.some((nav) => nav.id === item.id) && dashboardPages.includes(item.id)).map((item) => (
                      <button key={item.id} type="button" className="ls-shortcut-card" onClick={() => navigateTo(item.id)}>
                        <span className="ls-shortcut-icon"><DashboardIcon name={item.icon} /></span>
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                </section>
              </>
            )}

            {activePage === 'statistics' && isAdmin && (() => {
              const sourceProducts = statsScope === 'linge' ? products : statsScope === 'tapis' ? catalogProducts.filter(p=>p.catalog_source==='tapis_products') : catalogProducts;
              const total = sourceProducts.length;
              const quantity = sourceProducts.reduce((sum,p)=>sum+(Number(p.current_quantity)||0),0);
              const negative = sourceProducts.filter(p=>Number(p.current_quantity)<0).length;
              const zero = sourceProducts.filter(p=>Number(p.current_quantity)===0).length;
              const positive = sourceProducts.filter(p=>Number(p.current_quantity)>0).length;
              const currentQuantityById = new Map(sourceProducts.map(p=>[String(p.id),p.current_quantity]));
              const currentQuantityByRef = new Map(sourceProducts.map(p=>[String(p.catalog_source||'products')+'|'+String(p.product_ref||''),p.current_quantity]));
              const decreases = (statsScope==='tapis'
                ? tapisStockDecreaseProducts.map(p=>({...p,catalog_source:'tapis_products'}))
                : statsScope==='linge'
                  ? stockDecreaseProducts.map(p=>({...p,catalog_source:'products'}))
                  : [...stockDecreaseProducts.map(p=>({...p,catalog_source:'products'})),...tapisStockDecreaseProducts.map(p=>({...p,catalog_source:'tapis_products'}))]
              ).map(p=>({
                ...p,
                current_quantity: currentQuantityById.get(String(p.product_id||p.id||'')) ?? currentQuantityByRef.get(String(p.catalog_source)+'|'+String(p.product_ref||'')) ?? p.current_quantity ?? null
              }));
              const sortedDecreases=[...decreases].sort((a,b)=>Number(b.quantity_decreased||0)-Number(a.quantity_decreased||0));
              const maxDecrease=Math.max(1,...sortedDecreases.map(p=>Number(p.quantity_decreased)||0));
              const metrics=[{key:'products',label:'Produits suivis',value:total},{key:null,label:'Quantité totale actuelle',value:quantity.toLocaleString('fr-FR',{maximumFractionDigits:2})},{key:'positive',label:'Stock positif',value:positive},{key:'negative',label:'Stock négatif',value:negative},{key:'zero',label:'Stock épuisé',value:zero},{key:'decreases',label:'Baisses PDF détectées',value:decreases.length},{key:'hidden',label:'Produits masqués',value:hiddenProducts.length}];
              const statsRows = statsMetric==='positive' ? sourceProducts.filter(p=>Number(p.current_quantity)>0) : statsMetric==='negative' ? sourceProducts.filter(p=>Number(p.current_quantity)<0) : statsMetric==='zero' ? sourceProducts.filter(p=>Number(p.current_quantity)===0) : statsMetric==='hidden' ? hiddenProducts : sourceProducts;
              const statsRowsPages=Math.max(1,Math.ceil(statsRows.length/statsPageSize));
              const statsRowsSafePage=Math.min(statsPage,statsRowsPages);
              const statsRowsVisible=statsRows.slice((statsRowsSafePage-1)*statsPageSize,statsRowsSafePage*statsPageSize);
              const statsMetricTitle=statsMetric==='positive'?'Stock positif':statsMetric==='negative'?'Stock négatif':statsMetric==='zero'?'Stock épuisé':statsMetric==='hidden'?'Produits masqués':'Produits suivis';
              const pages=Math.max(1,Math.ceil(sortedDecreases.length/statsPageSize));
              const safePage=Math.min(statsPage,pages);
              const visible=sortedDecreases.slice((safePage-1)*statsPageSize,safePage*statsPageSize);
              const selectedItems=sortedDecreases.filter(p=>statsSelection.includes(String(p.product_id||p.id||p.product_ref))).map(p=>({...p,id:p.product_id||p.id,catalog_source:p.catalog_source}));
              return <section className="ls-panel">
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}>
                  <div><h2 style={{margin:'0 0 5px'}}>Statistiques du stock</h2><p className="ls-muted" style={{margin:0}}>Vue synthétique calculée à partir des quantités actuelles et des comparaisons PDF.</p></div>
                  <div className="ls-toolbar"><button style={statsScope==='all'?styles.button:styles.secondary} onClick={()=>{setStatsScope('all');setStatsPage(1);setStatsSelection([]);}}>Tout</button><button style={statsScope==='linge'?styles.button:styles.secondary} onClick={()=>{setStatsScope('linge');setStatsPage(1);setStatsSelection([]);}}>Linge</button><button style={statsScope==='tapis'?styles.button:styles.secondary} onClick={()=>{setStatsScope('tapis');setStatsPage(1);setStatsSelection([]);}}>Tapis</button><button style={styles.secondary} onClick={()=>{loadStockDecreaseAnalysis();loadTapisStockDecreaseAnalysis();loadProducts({ force: true });}}>Actualiser</button></div>
                </div>
                <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:10,margin:'16px 0'}}>
                  {metrics.map(m=>m.key ? <button key={m.label} type="button" onClick={()=>{setStatsMetric(m.key);setStatsPage(1);setStatsSelection([]);}} style={{textAlign:'left',border:statsMetric===m.key?'2px solid var(--ls-accent)':'1px solid #e2e8f0',borderRadius:12,padding:14,background:'var(--ls-card,#fff)',color:'inherit',cursor:'pointer'}}><div className="ls-muted">{m.label}</div><strong style={{fontSize:26}}>{m.value}</strong></button> : <div key={m.label} style={{border:'1px solid #e2e8f0',borderRadius:12,padding:14,background:'var(--ls-card,#fff)'}}><div className="ls-muted">{m.label}</div><strong style={{fontSize:26}}>{m.value}</strong></div>)}
                </div>
                <h3 style={{marginTop:20}}>Répartition du stock</h3>
                {[{label:'Stock positif',value:positive,color:'#1570ef'},{label:'Stock négatif',value:negative,color:'#d92d20'},{label:'Stock épuisé',value:zero,color:'#b54708'}].map(item=><div key={item.label} style={{margin:'12px 0'}}><div style={{display:'flex',justifyContent:'space-between',marginBottom:5}}><span>{item.label}</span><strong>{item.value}</strong></div><div style={{height:9,background:'#e9eef5',borderRadius:20,overflow:'hidden'}}><div style={{height:'100%',width:(total?Math.min(100,item.value/total*100):0)+'%',background:item.color,borderRadius:20}}/></div></div>)}
                {statsMetric!=='decreases' && <section style={{marginTop:22}}>
                   <h3 style={{marginTop:0}}>{statsMetricTitle} ({statsRows.length})</h3>
                   {statsRows.length===0 ? <p className="ls-muted">Aucun produit dans cette catégorie.</p> : <>
                     <div className="ls-table-wrap"><table className="ls-table"><thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>Stock actuel</th><th style={styles.th}>Catalogue</th><th style={styles.th}>Action</th></tr></thead><tbody>{statsRowsVisible.map((p,i)=><tr key={`${p.catalog_source||'products'}:${p.id||i}`}><td style={styles.td}>{p.name||p.product_name||'—'}</td><td style={styles.td}>{p.current_quantity??'—'}</td><td style={styles.td}>{p.catalog_source==='tapis_products'?'Tapis':'Linge'}</td><td style={styles.td}>{statsMetric==='hidden' ? <button type="button" style={styles.button} onClick={()=>unhideProduct(p)}>Réafficher</button> : <button type="button" style={styles.secondary} onClick={()=>hideProduct(p)}>Masquer</button>}</td></tr>)}</tbody></table></div>
                     <div className="ls-pagination"><span className="ls-muted">Page {statsRowsSafePage} / {statsRowsPages} · {statsRows.length} produit(s)</span><div className="ls-toolbar" style={{margin:0}}><button style={styles.secondary} disabled={statsRowsSafePage<=1} onClick={()=>setStatsPage(p=>Math.max(1,p-1))}>← Précédent</button><button style={styles.secondary} disabled={statsRowsSafePage>=statsRowsPages} onClick={()=>setStatsPage(p=>Math.min(statsRowsPages,p+1))}>Suivant →</button></div></div>
                   </>}
                 </section>}
                 {statsMetric==='decreases' && <><h3 style={{marginTop:22}}>Plus fortes baisses de stock (PDF)</h3>
                <div className="ls-toolbar" style={{flexWrap:'wrap',marginBottom:8}}>
                  <button style={styles.secondary} disabled={!statsSelection.length} onClick={()=>copyCatalogItems(selectedItems)}>Copier ({statsSelection.length})</button>
                  <button style={styles.secondary} disabled={!statsSelection.length} onClick={()=>hideCatalogItems(selectedItems,()=>setStatsSelection([]))}>Masquer sélection ({statsSelection.length})</button>
                  <button style={styles.secondary} disabled={!statsSelection.length} onClick={()=>setStatsSelection([])}>Désélectionner</button>
                  <label className="ls-muted">Lignes par page <select style={{...styles.field,width:'auto'}} value={statsPageSize} onChange={e=>{setStatsPageSize(Number(e.target.value));setStatsPage(1);}}>{[10,20,100].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
                </div>
                {sortedDecreases.length===0?<p className="ls-muted">Aucune baisse PDF chargée. Actualisez les données ou vérifiez les imports PDF.</p>:<>
                  <div className="ls-table-wrap"><table className="ls-table"><thead><tr>
                    <th style={styles.th}><input type="checkbox" aria-label="Tout sélectionner" checked={visible.length>0&&visible.every(p=>statsSelection.includes(String(p.product_id||p.id||p.product_ref)))} onChange={e=>setStatsSelection(e.target.checked?Array.from(new Set([...statsSelection,...visible.map(p=>String(p.product_id||p.id||p.product_ref))])):statsSelection.filter(id=>!visible.some(p=>String(p.product_id||p.id||p.product_ref)===id)))}/></th>
                    <th style={styles.th}>Désignation</th><th style={styles.th}>Quantité actuelle</th><th style={styles.th}>Quantité diminuée</th><th style={styles.th}>Action</th>
                  </tr></thead><tbody>{visible.map((p,i)=>{const key=String(p.product_id||p.id||p.product_ref);const product={...p,id:p.product_id||p.id,name:p.name||p.product_name||'Produit',catalog_source:p.catalog_source};return <tr key={key||i}>
                    <td style={styles.td}><input type="checkbox" checked={statsSelection.includes(key)} onChange={e=>setStatsSelection(e.target.checked?[...statsSelection,key]:statsSelection.filter(id=>id!==key))}/></td>
                    <td style={styles.td}>{p.name||p.product_name||'—'}</td>
                    <td style={styles.td}>{p.current_quantity??'—'}</td>
                    <td style={styles.td}><div style={{display:'flex',alignItems:'center',gap:8}}><strong>{p.quantity_decreased??'—'}</strong><div style={{height:7,background:'#e9eef5',borderRadius:20,flex:1,overflow:'hidden'}}><div style={{height:'100%',width:Math.min(100,(Number(p.quantity_decreased)||0)/maxDecrease*100)+'%',background:'#d97706'}}/></div></div></td>
                    <td style={styles.td}><button style={{...styles.secondary,padding:'5px 9px',fontSize:12}} onClick={()=>hideProduct(product)}>Masquer</button></td>
                  </tr>})}</tbody></table></div>
                  <div className="ls-toolbar" style={{justifyContent:'space-between',marginTop:8}}><span className="ls-muted">Page {safePage} / {pages} · {sortedDecreases.length} produit(s)</span><div className="ls-toolbar"><button style={styles.secondary} disabled={safePage<=1} onClick={()=>setStatsPage(safePage-1)}>Précédent</button><button style={styles.secondary} disabled={safePage>=pages} onClick={()=>setStatsPage(safePage+1)}>Suivant</button></div></div>
                </>}
              </>}
               </section>;
            })()}
            {activePage === 'imports' && isAdmin && (
              <>
                {isAdmin && (
                  <section className="ls-panel ls-import-panel">
                    <h2 style={{ marginTop: 0 }}>Dernier import historique</h2>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
                      <div className="ls-import-card" style={{ border: '1px solid var(--ls-border, #dbe3ec)', borderRadius: 14, padding: 16, background: 'var(--ls-card-soft, #f8fafc)', color: 'var(--ls-text, #102b46)' }}>
                        <h3 style={{ margin: '0 0 10px', color: '#183b5b' }}>Linge</h3>
                        <div className="ls-muted">Dernier fichier : <strong>{latestImportRecord(lastImportBatch, lastLingePdfImport)?.file_name || latestImportRecord(lastImportBatch, lastLingePdfImport)?.filename || 'Aucun fichier importé'}</strong></div>
                        <div className="ls-muted" style={{ marginTop: 6 }}>Date : <strong>{displayImportDate(latestImportRecord(lastImportBatch, lastLingePdfImport))}</strong></div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                          <button type="button" style={styles.button} onClick={() => document.getElementById('linge-csv-upload')?.click()}>Importer CSV</button>
                          <input id="linge-csv-upload" type="file" accept=".csv,text/csv" onChange={handleCsvFile} style={{display:'none'}} />
                          <button type="button" style={styles.secondary} onClick={() => document.getElementById('linge-pdf-upload')?.click()}>Importer PDF</button>
                          <input id="linge-pdf-upload" type="file" accept=".pdf,application/pdf" onChange={handlePdfFile} style={{display:'none'}} />
                        </div>
                      </div>
                      <div className="ls-import-card" style={{ border: '1px solid var(--ls-border, #dbe3ec)', borderRadius: 14, padding: 16, background: 'var(--ls-card-soft, #f8fafc)', color: 'var(--ls-text, #102b46)' }}>
                        <h3 style={{ margin: '0 0 10px', color: '#183b5b' }}>Tapis</h3>
                        <div className="ls-muted">Dernier fichier : <strong>{latestImportRecord(lastTapisImportBatch, lastTapisPdfImport)?.file_name || latestImportRecord(lastTapisImportBatch, lastTapisPdfImport)?.filename || 'Aucun fichier importé'}</strong></div>
                        <div className="ls-muted" style={{ marginTop: 6 }}>Date : <strong>{displayImportDate(latestImportRecord(lastTapisImportBatch, lastTapisPdfImport))}</strong></div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                          <button type="button" style={styles.button} onClick={() => document.getElementById('tapis-csv-upload')?.click()}>Importer CSV</button>
                          <input id="tapis-csv-upload" type="file" accept=".csv,text/csv" onChange={handleTapisCsvFile} style={{display:'none'}} />
                          <button type="button" style={styles.secondary} onClick={() => document.getElementById('tapis-pdf-upload')?.click()}>Importer PDF</button>
                          <input id="tapis-pdf-upload" type="file" accept=".pdf,application/pdf" onChange={handleTapisPdfFile} style={{display:'none'}} />
                        </div>
                      </div>
                    </div>
                    <p className="ls-muted" style={{ marginBottom: 0, marginTop: 12 }}>Chaque bouton ouvre directement le sélecteur du fichier correspondant. Les aperçus et confirmations restent dans leurs sections respectives ci-dessous.</p>
                  </section>
                )}
                {isAdmin && (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
                      gap: 16,
                      alignItems: 'stretch',
                    }}
                  >
                    <section
                      className="ls-panel"
                      style={{
                        height: '100%',
                        boxSizing: 'border-box',
                        borderColor: urgentNewRequests.length ? '#f2b84b' : '#e2e8f0',
                        borderWidth: urgentNewRequests.length ? 2 : 1,
                      }}
                    >
                      <h2 style={{ marginTop: 0, color: urgentNewRequests.length ? '#9a4b00' : '#102b46' }}>
                        🚨 Demandes urgentes — Matelas Europ Arina ({urgentNewRequests.length})
                      </h2>
                      {urgentNewRequests.length === 0 ? (
                        <p className="ls-muted">Aucune demande urgente pour le moment.</p>
                      ) : (
                        urgentNewRequests.map((request) => (
                          <div
                            key={request.id}
                            style={{
                              padding: '10px 0',
                              borderTop: '1px solid #f3d5a0',
                              display: 'flex',
                              justifyContent: 'space-between',
                              gap: 10,
                              flexWrap: 'wrap',
                            }}
                          >
                            <div>
                              <strong>{request.products?.name || 'Matelas Europ Arina'}</strong>
                              <div className="ls-muted">
                                {request.trader_name || 'Client'} · {new Date(request.created_at).toLocaleString('fr-FR')}
                              </div>
                            </div>
                            <strong>Quantité : {request.requested_quantity ?? 'À confirmer'}</strong>
                            <button style={styles.secondary} onClick={() => navigateTo('requests')}>Ouvrir</button>
                          </div>
                        ))
                      )}
                    </section>
                    <section className="ls-panel" style={{ height: '100%', boxSizing: 'border-box' }}>
                      <h2 style={{ marginTop: 0 }}>🔔 Demandes de réapprovisionnement</h2>
                      <p className="ls-muted">Les nouvelles demandes sont affichées en premier.</p>
                      {newRequests.length === 0 ? (
                        <p>Aucune nouvelle demande.</p>
                      ) : (
                        <>
                          <p><strong>{newRequests.length} nouvelle(s) demande(s)</strong></p>
                          {newRequests.slice(0, 3).map((request) => (
                            <div
                              key={request.id}
                              style={{
                                padding: '9px 0',
                                borderTop: '1px solid #edf1f5',
                                display: 'flex',
                                justifyContent: 'space-between',
                                gap: 10,
                                flexWrap: 'wrap',
                              }}
                            >
                              <span>
                                {request.products?.name || 'Produit'}{' '}
                                <span className="ls-muted">— {request.trader_name || 'Trader'}</span>
                              </span>
                              <strong>
                                {request.request_type === 'need_item' || request.requested_quantity == null
                                  ? 'Quantité à confirmer'
                                  : `Qté : ${request.requested_quantity}`}
                              </strong>
                            </div>
                          ))}
                          <button style={styles.button} onClick={() => navigateTo('requests')}>Ouvrir les demandes</button>
                          <button style={{ ...styles.secondary, marginLeft: 8 }} onClick={copyNewRequests}>
                            Copier toutes les nouvelles demandes
                          </button>
                        </>
                      )}
                    </section>
                  </div>
                )}
                {isAdmin && (csvFileName || csvPreview.length > 0) && (
                  <section className="ls-panel">
                    {csvFileName && (
                      <p>
                        <strong>Fichier :</strong> {csvFileName}
                      </p>
                    )}
                    {csvPreview.length > 0 && (
                      <>
                        <p>{csvPreview.length} lignes détectées.</p>
                        <div className="ls-table-wrap">
                          <table className="ls-table">
                            <thead>
                              <tr>
                                {Object.keys(csvPreview[0]).map((header) => (
                                  <th style={styles.th} key={header}>
                                    {header}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {csvPreview.slice(0, 5).map((row, index) => (
                                <tr key={index}>
                                  {Object.keys(csvPreview[0]).map((header) => (
                                    <td style={styles.td} key={header}>
                                      {String(row[header] ?? '')}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <div className="ls-toolbar">
                          <button
                            style={styles.button}
                            onClick={() => importCsvToSupabase()}
                          >
                            Importer CSV — prix + historique
                          </button>
                          <button
                            style={styles.secondary}
                            onClick={() => {
                              setCsvPreview([]);
                              setCsvFileName('');
                              setMessage('Aperçu annulé.');
                            }}
                          >
                            Annuler
                          </button>
                        </div>
                      </>
                    )}
                  </section>
                )}
                    {isAdmin && (tapisCsvFileName || tapisCsvPreview.length > 0) && (
                      <section className="ls-panel" style={{ marginTop: 18 }}>
                        {tapisCsvFileName && <p><strong>Fichier Tapis :</strong> {tapisCsvFileName}</p>}
                        {tapisCsvPreview.length > 0 && <>
                          <p><strong>{tapisCsvPreview.length} lignes détectées.</strong> Aperçu des 5 premières lignes :</p>
                          <div className="ls-table-wrap">
                            <table className="ls-table">
                              <thead><tr>{Object.keys(tapisCsvPreview[0]).map((header) => <th style={styles.th} key={header}>{header}</th>)}</tr></thead>
                              <tbody>{tapisCsvPreview.slice(0, 5).map((row, index) => (
                                <tr key={index}>{Object.keys(tapisCsvPreview[0]).map((header) => <td style={styles.td} key={header}>{String(row[header] ?? '')}</td>)}</tr>
                              ))}</tbody>
                            </table>
                          </div>
                          <div className="ls-toolbar">
                            <button style={styles.button} onClick={importTapisCsvToSupabase}>
                              Importer CSV Tapis — prix + historique
                            </button>
                            <button style={styles.secondary} onClick={() => {
                              setTapisCsvPreview([]);
                              setTapisCsvFileName('');
                              setMessage('Aperçu CSV Tapis annulé.');
                            }}>Annuler</button>
                          </div>
                        </>}
                      </section>
                    )}
                    {(pdfFileName || pdfPreview.length > 0) && (
                    <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid #d7dee7' }}>
                      {pdfFileName && <p><strong>Fichier PDF :</strong> {pdfFileName}</p>}
                      {pdfPreview.length > 0 && <>
                        <p><strong>{pdfPreview.length} lignes reconnues.</strong> Recherchez une référence ou une désignation pour vérifier la quantité avant confirmation.</p>
                        <ClearableSearchInput
                          type="search"
                          value={pdfSearch}
                          onChange={(event) => setPdfSearch(event.target.value)}
                          placeholder="Rechercher par référence ou désignation…"
                          aria-label="Rechercher dans l’aperçu PDF"
                          style={{...styles.input, width: '100%', marginBottom: 12}}
                        />
                        {(() => {
                          const query = pdfSearch.trim().toLocaleLowerCase();
                          const filteredRows = pdfPreview.filter((row) =>
                            !query || String(row.product_ref || '').toLocaleLowerCase().includes(query) ||
                            String(row.name || '').toLocaleLowerCase().includes(query)
                          );
                          const visibleRows = filteredRows.slice(0, 10);
                          return <>
                            <p>Affichage de {visibleRows.length} produit(s) sur {filteredRows.length} résultat(s) filtré(s), parmi {pdfPreview.length} références reconnues. L’aperçu est limité à 10 produits.</p>
                            <div className="ls-table-wrap"><table className="ls-table">
                              <thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>Quantité PDF</th></tr></thead>
                              <tbody>{visibleRows.map((row, index) => <tr key={row.product_ref + index}><td style={styles.td}>{row.name}</td><td style={{...styles.td, color: Number(row.quantity) < 0 ? '#b42318' : undefined}}>{row.quantity}</td></tr>)}</tbody>
                            </table></div>
                            {filteredRows.length === 0 && <p className="ls-muted">Aucun résultat. Vérifiez l’orthographe ou la référence.</p>}
                          </>;
                        })()}
                      </>}
                      {pdfPreview.length > 0 && (
                        <div className="ls-toolbar" style={{ marginTop: 12 }}>
                          <button style={styles.button} onClick={importPdfCurrentStock}>
                            Confirmer l’import PDF — quantités uniquement
                          </button>
                          <button style={styles.secondary} onClick={() => { setPdfPreview([]); setPdfSearch(''); setPdfFileName(''); setMessage('Aperçu PDF annulé.'); }}>
                            Annuler
                          </button>
                        </div>
                      )}
                    </div>
                    )}
                    {(tapisPdfFileName || tapisPdfPreview.length > 0) && (
                    <section className="ls-panel" style={{ marginTop: 18 }}>
                      {tapisPdfFileName && <p><strong>Fichier Tapis :</strong> {tapisPdfFileName}</p>}
                      {tapisPdfPreview.length > 0 && <>
                        <p><strong>{tapisPdfPreview.length} références reconnues.</strong> Vérifiez le code, la désignation et la quantité avant confirmation.</p>
                        <ClearableSearchInput
                          type="search"
                          value={tapisPdfSearch}
                          onChange={(event) => setTapisPdfSearch(event.target.value)}
                          placeholder="Rechercher une référence ou une désignation Tapis…"
                          aria-label="Rechercher dans l’aperçu PDF Tapis"
                          style={{ ...styles.input, width: '100%', marginBottom: 12 }}
                        />
                        {(() => {
                          const query = tapisPdfSearch.trim().toLocaleLowerCase();
                          const filteredRows = tapisPdfPreview.filter((row) =>
                            !query ||
                            String(row.product_ref || '').toLocaleLowerCase().includes(query) ||
                            String(row.name || '').toLocaleLowerCase().includes(query)
                          );
                          const visibleRows = filteredRows.slice(0, 10);
                          return <>
                            <p>Affichage de {visibleRows.length} produit(s) sur {filteredRows.length} résultat(s). L’aperçu est limité à 10 produits.</p>
                            <div className="ls-table-wrap">
                              <table className="ls-table">
                                <thead><tr>
                                  
                                  <th style={styles.th}>Désignation</th>
                                  <th style={styles.th}>Quantité PDF</th>
                                </tr></thead>
                                <tbody>{visibleRows.map((row, index) => (
                                  <tr key={row.product_ref + index}>
                                    
                                    <td style={styles.td}>{row.name}</td>
                                    <td style={{ ...styles.td, color: Number(row.quantity) < 0 ? '#b42318' : undefined }}>{row.quantity}</td>
                                  </tr>
                                ))}</tbody>
                              </table>
                            </div>
                            {filteredRows.length === 0 && <p className="ls-muted">Aucun résultat pour cette recherche.</p>}
                          </>;
                        })()}
                      </>}
                      {tapisPdfPreview.length > 0 && (
                        <div className="ls-toolbar" style={{ marginTop: 12 }}>
                          <button style={styles.button} onClick={importTapisPdfCurrentStock}>
                            Confirmer l’import PDF Tapis
                          </button>
                          <button
                            style={styles.secondary}
                            onClick={() => {
                              setTapisPdfPreview([]);
                              setTapisPdfSearch('');
                              setTapisPdfFileName('');
                              setMessage('Aperçu PDF Tapis annulé.');
                            }}
                          >Annuler</button>
                        </div>
                      )}
                    </section>
                    )}
                {negativeProducts.filter((product)=>matchesTableSearch(tableSearch, product.name, product.product_ref)).length > 0 && (
                  <section className="ls-panel">
                    <div className="ls-alert">
                      ⚠️ {negativeProducts.length} produit(s) ont une quantité
                      négative. Les quantités sont conservées telles
                      qu’importées et doivent être vérifiées.
                    </div>
                    <div className="ls-table-wrap ls-force-table">
                      <table className="ls-table">
                        <thead>
                          <tr>
                            
                            <th style={styles.th}>Désignation</th>
                            <th style={styles.th}>Quantité</th>
                            <th style={styles.th}>Prix de gros</th>
                            <th style={styles.th}>Prix de détail</th>
                          </tr>
                        </thead>
                        <tbody>
                          {negativeProducts.filter((product)=>matchesTableSearch(tableSearch, product.name, product.product_ref)).map((product) => (
                            <tr key={product.id}>
                              
                              <td style={styles.td}>{product.name}</td>
                              <td
                                style={{
                                  ...styles.td,
                                  color: '#b42318',
                                  fontWeight: 800,
                                }}
                              >
                                {product.current_quantity}
                              </td>
                              <td style={styles.td}>
                                {product.wholesale_price ?? '—'} DA
                              </td>
                              <td style={styles.td}>
                                {product.retail_price ?? '—'} DA
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <button
                      style={{ ...styles.secondary, marginTop: 12 }}
                      onClick={() => navigateTo('products')}
                    >
                      Afficher tous les produits
                    </button>
                  </section>
                )}
                {negativeTapisProducts.filter((product)=>matchesTableSearch(tableSearch, product.name, product.product_ref)).length > 0 && (
                  <section className="ls-panel" style={{ marginTop: 16 }}>
                    <div className="ls-alert">
                      ⚠️ {negativeTapisProducts.length} produit(s) Tapis ont une quantité négative. Les quantités sont conservées telles qu’importées et doivent être vérifiées.
                    </div>
                    <div className="ls-table-wrap ls-force-table">
                      <table className="ls-table">
                        <thead><tr>
                          
                          <th style={styles.th}>Désignation</th>
                          <th style={styles.th}>Quantité</th>
                          <th style={styles.th}>Prix de gros</th>
                          <th style={styles.th}>Prix de détail</th>
                        </tr></thead>
                        <tbody>
                          {negativeTapisProducts.filter((product)=>matchesTableSearch(tableSearch, product.name, product.product_ref)).map((product) => (
                            <tr key={product.id}>
                              
                              <td style={styles.td}>{product.name}</td>
                              <td style={{...styles.td,color:'#b42318',fontWeight:800}}>{product.current_quantity}</td>
                              <td style={styles.td}>{product.wholesale_price ?? '—'} DA</td>
                              <td style={styles.td}>{product.retail_price ?? '—'} DA</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}
              </>
            )}

            {activePage === 'chora-matelas' && (() => {
              const canShowMatelasZero = showArinaZeroStock && (isAdmin || Boolean(user?.profile?.can_view_zero_negative_products));
              const isArinaProduct = (product) => {
                const name = normalizeName(product.name);
                return name.includes('EUROPARINA') || (name.includes('EUROP') && name.includes('ARINA'));
              };
              const isAfrichaProduct = (product) => {
                const name = normalizeName(product.name);
                return name.includes('AFRICHASHOP') || (name.includes('AFRICHA') && name.includes('SHOP'));
              };
              const canShowProduct = (product, allowZero = false) =>
                product.is_active !== false &&
                (Number(product.current_quantity) > 0 || (allowZero ? canShowMatelasZero : isAdmin)) &&
                matchesTableSearch(searchTerm, product.name, product.product_ref);
              const sortItems = (items) => [...items].sort((a, b) => {
                const av = a[sortKey], bv = b[sortKey];
                const numeric = ['current_quantity', 'wholesale_price', 'retail_price'].includes(sortKey);
                const comparison = numeric
                  ? Number(av ?? 0) - Number(bv ?? 0)
                  : String(av ?? '').localeCompare(String(bv ?? ''), 'fr', { numeric: true, sensitivity: 'base' });
                return sortDirection === 'asc' ? comparison : -comparison;
              });
              const choraItems = sortItems(products.filter((product) => {
                const name = normalizeName(product.name);
                return (name.includes('CHORA') || name.includes('VOILAGE') || (name.includes('RIDEAU') && !name.includes('CUISINE'))) && canShowProduct(product);
              }));
              const arinaItems = sortItems(products.filter((product) => isArinaProduct(product) && canShowProduct(product, true)));
              const africhaItems = sortItems(products.filter((product) => isAfrichaProduct(product) && canShowProduct(product, true)));
              const renderCatalogTable = (items) => {
                const total = Math.max(1, Math.ceil(items.length / pageSize));
                const page = Math.min(currentPage, total);
                const visible = items.slice((page - 1) * pageSize, page * pageSize);
                return (
                  <>
                    <div className="ls-muted" style={{margin:'8px 0 12px'}}>{items.length.toLocaleString('fr-FR')} produit(s)</div>
                    <div className="ls-toolbar">
                      <ClearableSearchInput className="ls-search" style={styles.field} value={searchTerm} onChange={(event)=>{setSearchTerm(event.target.value);setCurrentPage(1);}} placeholder="Rechercher par désignation…" />
                      <label className="ls-muted">Lignes par page{' '}
                        <select style={{...styles.field,width:'auto'}} value={pageSize} onChange={(event)=>{setPageSize(Number(event.target.value));setCurrentPage(1);}}>
                          {[10,20,100].map((size)=><option key={size} value={size}>{size}</option>)}
                        </select>
                      </label>
                    </div>
                    <div className="ls-table-wrap"><table className="ls-table">
                      <thead><tr>
                        
                        <th style={styles.th}><button onClick={()=>changeSort('name')}>{sortLabel('name','Désignation')}</button></th>
                        <th style={styles.th}><button onClick={()=>changeSort('current_quantity')}>{sortLabel('current_quantity','Quantité')}</button></th>
                        <th style={styles.th}><button onClick={()=>changeSort('wholesale_price')}>{sortLabel('wholesale_price','Prix de gros')}</button></th>
                        <th style={styles.th}><button onClick={()=>changeSort('retail_price')}>{sortLabel('retail_price','Prix de détail')}</button></th>
                        <th style={styles.th}>Action</th>
                      </tr></thead>
                      <tbody>
                        {visible.length ? visible.map((product)=><tr key={product.id}>
                          
                          <td style={styles.td}><span style={{display:'inline-flex',alignItems:'center',gap:8}}>
                            {photoFor(product.id) && <img src={photoFor(product.id)} alt="" onClick={()=>setPhotoPreview({url:photoFor(product.id),name:product.name})} style={{width:38,height:38,objectFit:'cover',borderRadius:6,cursor:'zoom-in'}}/>}
                            {product.name}
                          </span></td>
                          <td style={{...styles.td,color:Number(product.current_quantity)<0?'#b42318':'#102b46',fontWeight:800}}>{isAdmin||showTraderQuantities?product.current_quantity:Number(product.current_quantity)<=0?'Rupture':'Disponible'}</td>
                          <td style={styles.td}>{product.wholesale_price??'—'} DA</td>
                          <td style={styles.td}>{product.retail_price??'—'} DA</td>
                          <td style={styles.td}>{productActions(product)}</td>
                        </tr>) : <tr><td colSpan={5} style={{...styles.td,textAlign:'center'}}>Aucun produit trouvé.</td></tr>}
                      </tbody>
                    </table></div>
                    <div className="ls-pagination"><span className="ls-muted">Page {page} sur {total}</span><div className="ls-toolbar" style={{margin:0}}>
                      <button style={styles.secondary} disabled={page<=1} onClick={()=>setCurrentPage((n)=>Math.max(1,n-1))}>← Précédent</button>
                      <button style={styles.secondary} disabled={page>=total} onClick={()=>setCurrentPage((n)=>Math.min(total,n+1))}>Suivant →</button>
                    </div></div>
                  </>
                );
              };
              return (
                <section className="ls-panel">
                  <h2 style={{marginTop:0}}>Chora & Matelas</h2>
                  <p className="ls-muted">Ouvrez la rubrique souhaitée pour afficher son tableau.</p>
                  <details style={{border:'1px solid #e2e8f0',borderRadius:12,padding:14,marginBottom:14}}>
                    <summary style={{cursor:'pointer',fontWeight:800,fontSize:16}}>Chora / Voilage / Rideau <span className="ls-muted">({choraItems.length})</span></summary>
                    {renderCatalogTable(choraItems)}
                  </details>
                  <details style={{border:'1px solid #e2e8f0',borderRadius:12,padding:14}}>
                    <summary style={{cursor:'pointer',fontWeight:800,fontSize:16}}>Matelas Europ Arina & Africha Shop <span className="ls-muted">({arinaItems.length + africhaItems.length})</span></summary>
                    {isAdmin || user?.profile?.can_view_zero_negative_products ? (
                      <label className="ls-muted" style={{display:'flex',alignItems:'center',gap:6,marginTop:12}}>
                        <input type="checkbox" checked={showArinaZeroStock} onChange={(event)=>{setShowArinaZeroStock(event.target.checked);setCurrentPage(1);}} />
                        Afficher les Matelas à quantité 0 ou négative
                      </label>
                    ) : null}
                    <h3 style={{marginTop:18}}>Europ Arina</h3>
                    {renderCatalogTable(arinaItems)}
                    <h3 style={{marginTop:22}}>Africha Shop</h3>
                    {renderCatalogTable(africhaItems)}
                  </details>
                </section>
              );
            })()}

            {['products'].includes(activePage) && (
              <section className="ls-panel">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <h2 style={{ margin: 0 }}>
                      {language === 'ar'
                        ? activePage === 'products'
                          ? 'المنتجات المتوفرة'
                          : activePage === 'arina'
                          ? 'Europ Arina'
                          : 'Chora / Voilage / Rideau'
                        : activePage === 'products'
                        ? 'Produits en stock'
                        : activePage === 'arina'
                        ? 'Europ Arina + Africha Shop'
                        : 'Chora / Voilage / Rideau'}
                    </h2>
                    <div className="ls-muted" style={{ marginTop: 5 }}>
                      {sortedProducts.length.toLocaleString('fr-FR')} produit(s)
                    </div>
                  </div>
                  {!isAdmin && (
                    <span className="ls-muted">
                      {showTraderQuantities
                        ? 'Quantités exactes affichées'
                        : 'Disponibilité affichée par indicateur'}
                    </span>
                  )}
                </div>
                <div className="ls-toolbar">
                  {activePage === 'products' && <button type="button" style={styles.secondary} onClick={() => { setScannerStatus(''); setScannerTarget('products'); }}>Scanner QR</button>}
                  {activePage === 'arina' && (
                    <label className="ls-muted" style={{display:'flex',alignItems:'center',gap:6,fontWeight:700}}>
                      <input
                        type="checkbox"
                        checked={showArinaZeroStock && (isAdmin || Boolean(user?.profile?.can_view_zero_negative_products))}
                        disabled={!isAdmin && !user?.profile?.can_view_zero_negative_products}
                        onChange={(event) => { setShowArinaZeroStock(event.target.checked); setCurrentPage(1); }}
                      />
                      Afficher les Matelas à quantité 0 ou négative
                    </label>
                  )}
                  {scannerTarget === 'products' && <div className="ls-panel" style={{flexBasis:'100%',border:'1px solid #94a3b8'}}><div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10}}><strong>Scanner QR — Tous les produits</strong><button type="button" style={styles.secondary} onClick={() => setScannerTarget(null)}>Fermer</button></div><video ref={scannerVideoRef} playsInline muted style={{display:'block',width:'100%',maxWidth:420,maxHeight:300,objectFit:'cover',margin:'12px auto',background:'#111827',borderRadius:10}}/><p className="ls-muted">{scannerStatus || 'Démarrage de la caméra…'}</p></div>}
                  <ClearableSearchInput
                    className="ls-search"
                    style={styles.field}
                    value={searchTerm}
                    onChange={(event) => {
                      setSearchTerm(event.target.value);
                      setCurrentPage(1);
                    }}
                    placeholder={
                      language === 'ar'
                        ? 'ابحث باسم المنتج (Désignation)…'
                        : 'Rechercher par désignation…'
                    }
                  />
                                    <div style={{display:'flex',alignItems:'center',gap:14,flexWrap:'wrap'}}>
                    <label className="ls-muted">
                      {language === 'ar' ? 'عدد الأسطر' : 'Lignes par page'}{' '}
                      <select
                        style={{ ...styles.field, width: 'auto', marginLeft: 6 }}
                        value={pageSize}
                        onChange={(event) => {
                          setPageSize(Number(event.target.value));
                          setCurrentPage(1);
                        }}
                      >
                        {[10, 20, 100].map((size) => (
                          <option key={size} value={size}>
                            {size}
                          </option>
                        ))}
                      </select>
                    </label>
                    {activePage === 'products' && <label className="ls-muted" style={{display:'inline-flex',alignItems:'center',gap:6}}><input type="checkbox" checked={showProductReference} onChange={(event)=>setShowProductReference(event.target.checked)} /> Afficher référence</label>}
                  </div>
                </div>
                <div className="ls-table-wrap">
                  <table className={`ls-table ${activePage === 'products' && ['trader', 'viewer'].includes(String(user?.profile?.role || '').trim().toLowerCase()) ? 'ls-products-readonly-table' : ''}`} style={activePage === 'products' && ['trader', 'viewer'].includes(String(user?.profile?.role || '').trim().toLowerCase()) ? { tableLayout: 'fixed', minWidth: 0, fontSize: 14 } : undefined}>
                    {activePage === 'products' && ['trader', 'viewer'].includes(String(user?.profile?.role || '').trim().toLowerCase()) && <colgroup><col style={{width:'52%'}}/><col style={{width:'10%'}}/><col style={{width:'19%'}}/><col style={{width:'19%'}}/></colgroup>}
                    <thead>
                      <tr>
                        
                        {activePage === 'products' && showProductReference && <th style={styles.th}><button onClick={() => changeSort('reference_1')}>{sortLabel('reference_1','Référence 1')}</button></th>}
                        <th style={styles.th}>
                          <button onClick={() => changeSort('name')}>
                            {sortLabel(
                              'name',
                              language === 'ar' ? 'اسم المنتج' : 'Désignation'
                            )}
                          </button>
                        </th>
                        <th style={styles.th}>
                          <button
                            onClick={() => changeSort('current_quantity')}
                          >
                            {sortLabel(
                              'current_quantity',
                              language === 'ar' ? 'الكمية' : 'Quantité'
                            )}
                          </button>
                        </th>
                        <th style={styles.th}>
                          <button onClick={() => changeSort('wholesale_price')}>
                            {sortLabel(
                              'wholesale_price',
                              language === 'ar' ? 'سعر الجملة' : 'Prix de gros'
                            )}
                          </button>
                        </th>
                        <th style={styles.th}>
                          <button onClick={() => changeSort('retail_price')}>
                            {sortLabel(
                              'retail_price',
                              language === 'ar'
                                ? 'سعر التجزئة'
                                : 'Prix de détail'
                            )}
                          </button>
                        </th>
                        {!(activePage === 'products' && ['trader', 'viewer'].includes(String(user?.profile?.role || '').trim().toLowerCase())) && <th style={styles.th}>
                          {language === 'ar' ? 'إجراء' : 'Action'}
                        </th>}
                      </tr>
                    </thead>
                    <tbody>{productTableRows()}</tbody>
                  </table>
                </div>
                {activePage === 'arina' && <section style={{marginTop:24}}>
                  <h2 style={{marginTop:0}}>Africha Shop</h2>
                  <div className="ls-muted" style={{marginBottom:10}}>{africhaSortedProducts.length} produit(s)</div>
                  <div className="ls-table-wrap"><table className="ls-table"><thead><tr><th style={styles.th}><button onClick={()=>changeSort('name')}>Désignation</button></th><th style={styles.th}><button onClick={()=>changeSort('current_quantity')}>Quantité</button></th><th style={styles.th}><button onClick={()=>changeSort('wholesale_price')}>Prix de gros</button></th><th style={styles.th}><button onClick={()=>changeSort('retail_price')}>Prix de détail</button></th><th style={styles.th}>Action</th></tr></thead><tbody>{africhaPageProducts.length ? africhaPageProducts.map((product)=><tr key={product.id}><td style={styles.td}><span style={{display:'inline-flex',alignItems:'center',gap:8}}>{product.name}</span></td><td style={styles.td}>{isAdmin||showTraderQuantities?product.current_quantity:Number(product.current_quantity)<=0?'Rupture':'Disponible'}</td><td style={styles.td}>{product.wholesale_price??'—'} DA</td><td style={styles.td}>{product.retail_price??'—'} DA</td><td style={styles.td}>{productActions(product)}</td></tr>):<tr><td colSpan={5} style={styles.td}>Aucun produit Africha Shop trouvé.</td></tr>}</tbody></table></div>
                  <div className="ls-pagination"><span className="ls-muted">Page {Math.min(currentPage,africhaTotalPages)} sur {africhaTotalPages}</span><div className="ls-toolbar" style={{margin:0}}><button style={styles.secondary} disabled={currentPage<=1} onClick={()=>setCurrentPage((n)=>Math.max(1,n-1))}>← Précédent</button><button style={styles.secondary} disabled={currentPage>=africhaTotalPages} onClick={()=>setCurrentPage((n)=>Math.min(africhaTotalPages,n+1))}>Suivant →</button></div></div>
                </section>}
                {productCards()}
                <div className="ls-pagination">
                  <span className="ls-muted">
                    Page {safeCurrentPage} sur {totalPages}
                  </span>
                  <div className="ls-toolbar" style={{ margin: 0 }}>
                    <button
                      style={styles.secondary}
                      disabled={safeCurrentPage <= 1}
                      onClick={() =>
                        setCurrentPage((page) => Math.max(1, page - 1))
                      }
                    >
                      {language === 'ar' ? 'السابق ←' : '← Précédent'}
                    </button>
                    <button
                      style={styles.secondary}
                      disabled={safeCurrentPage >= totalPages}
                      onClick={() =>
                        setCurrentPage((page) => Math.min(totalPages, page + 1))
                      }
                    >
                      {language === 'ar' ? '→ التالي' : 'Suivant →'}
                    </button>
                  </div>
                </div>
                {activePage === 'products' &&
                  (isAdmin || user?.profile?.can_view_negative_stock) &&
                  negativeProducts.length > 0 && (
                    <section style={{ marginTop: 22 }}>
                      <h3>
                        ⚠️ Produits à quantité négative (
                        {negativeProducts.length})
                      </h3>
                      <div className="ls-toolbar"><ClearableSearchInput className="ls-search" style={styles.field} value={tableSearch} onChange={(event)=>setTableSearch(event.target.value)} placeholder="Rechercher un produit négatif…" /></div>
                      <div className="ls-alert">
                        Les quantités négatives sont conservées telles
                        qu’importées. Vérifiez ces produits.
                      </div>
                      <div className="ls-table-wrap ls-force-table">
                        <table className="ls-table">
                          <thead>
                            <tr>
                              
                              <th style={styles.th}>Désignation</th>
                              <th style={styles.th}>Quantité</th>
                              <th style={styles.th}>Prix de gros</th>
                              <th style={styles.th}>Prix de détail</th>
                            </tr>
                          </thead>
                          <tbody>
                            {negativeProducts.map((product) => (
                              <tr key={product.id}>
                                
                                <td style={styles.td}>{product.name}</td>
                                <td
                                  style={{
                                    ...styles.td,
                                    color: '#b42318',
                                    fontWeight: 800,
                                  }}
                                >
                                  {product.current_quantity}
                                </td>
                                <td style={styles.td}>
                                  {product.wholesale_price ?? '—'} DA
                                </td>
                                <td style={styles.td}>
                                  {product.retail_price ?? '—'} DA
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}
              </section>
            )}

            {activePage === 'photos' && (
              <section className="ls-panel">
                <h2 style={{ marginTop: 0 }}>Photos des produits</h2>
                <p className="ls-muted">
                  Les photos sont compressées en JPEG, avec un objectif
                  inférieur à 1 Mo. Elles restent liées au produit même après un
                  nouvel import CSV.
                </p>
                {isAdmin ? (
                  <div className="ls-input-row" style={{ margin: '18px 0' }}>
                    <div>
                      <label
                        style={{
                          display: 'block',
                          fontWeight: 700,
                          marginBottom: 6,
                        }}
                      >
                        Rechercher un produit à photographier
                      </label>
                      <ClearableSearchInput
                        style={styles.field}
                        value={photoProductSearch}
                        onChange={(event) => {
                          setPhotoProductSearch(event.target.value);
                          setPhotoProductId('');
                        }}
                        placeholder="Tapez le nom ou la référence du produit…"
                      />
                      {photoProductSearch.trim() && (
                        <div style={{ marginTop: 8, maxHeight: 220, overflowY: 'auto', border: '1px solid #dbe3ec', borderRadius: 8, background: 'white' }}>
                          {products
                            .filter((product) => productMatchesSearch(product, photoProductSearch))
                            .slice(0, 30)
                            .map((product) => (
                              <button
                                key={product.id}
                                type="button"
                                onClick={() => {
                                  setPhotoProductId(product.id);
                                  setPhotoProductSearch(`${product.product_ref || ''} — ${product.name || ''}`);
                                }}
                                style={{ display: 'block', width: '100%', padding: '10px 12px', border: 0, borderBottom: '1px solid #edf1f5', background: photoProductId === product.id ? '#eaf2ff' : 'white', color: '#102b46', textAlign: 'left', cursor: 'pointer' }}
                              >
                                <strong>{product.name}</strong>
                                <div className="ls-muted">{product.product_ref || 'Sans référence'}</div>
                              </button>
                            ))}
                          {products.filter((product) => productMatchesSearch(product, photoProductSearch)).length === 0 && (
                            <p className="ls-muted" style={{ padding: 10, margin: 0 }}>Aucun produit trouvé.</p>
                          )}
                        </div>
                      )}
                      {photoProductId && (
                        <p className="ls-muted" style={{ margin: '8px 0 0' }}>Produit sélectionné : {products.find((product) => product.id === photoProductId)?.name || ''}</p>
                      )}
                    </div>
                    <div>
                      <label
                        style={{
                          display: 'block',
                          fontWeight: 700,
                          marginBottom: 6,
                        }}
                      >
                        Photo (JPEG, PNG ou WebP)
                      </label>
                      <input
                        id="product-photo-input"
                        style={styles.field}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={(event) =>
                          setPhotoFile(event.target.files?.[0] || null)
                        }
                      />
                    </div>
                    <button
                      style={styles.button}
                      disabled={photoUploading}
                      onClick={saveProductPhoto}
                    >
                      {photoUploading
                        ? 'Compression…'
                        : 'Ajouter / remplacer la photo'}
                    </button>
                  </div>
                ) : (
                  <p className="ls-muted">
                    Seul l’administrateur peut ajouter ou remplacer les photos.
                  </p>
                )}
                <ClearableSearchInput style={{...styles.field,margin:'14px 0'}} value={photoSearch} onChange={(event)=>setPhotoSearch(event.target.value)} placeholder="Rechercher par désignation ou référence… (mots dans n’importe quel ordre)" />
                <div className="ls-photo-grid">
                  {productPhotos.filter((photo)=>{const product=products.find((item)=>item.id===photo.product_id)||hiddenProducts.find((item)=>item.id===photo.product_id);return product && productMatchesSearch(product,photoSearch);}).map((photo) => {
                    const product =
                      products.find((item) => item.id === photo.product_id) ||
                      hiddenProducts.find(
                        (item) => item.id === photo.product_id
                      );
                    return (
                      <article
                        style={styles.card}
                        key={photo.id || photo.product_id}
                      >
                        <img
                          src={photo.photo_url}
                          alt={product?.name || 'Photo produit'}
                          onClick={() => setPhotoPreview({url:photo.photo_url,name:product?.name || 'Produit'})}
                         
                          style={{cursor:'zoom-in'}}
                        />
                        <strong>{product?.name || 'Produit'}</strong>
                        <div className="ls-muted">
                          
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            gap: 8,
                            marginTop: 10,
                          }}
                        >
                          <span>
                            Gros : {product?.wholesale_price ?? '—'} DA
                          </span>
                          <span>
                            Détail : {product?.retail_price ?? '—'} DA
                          </span>
                        </div>
                        <div style={{ marginTop: 7 }}>
                          Quantité :{' '}
                          <strong>{product?.current_quantity ?? '—'}</strong>
                        </div>
                        {isAdmin && <div className="ls-toolbar"><label style={styles.secondary}>Changer la photo<input type="file" accept="image/*" style={{display:'none'}} onChange={(event)=>{const f=event.target.files?.[0];if(f && product) uploadProductPhoto(f,product);event.target.value='';}} /></label><button style={styles.secondary} onClick={()=>deleteProductPhoto(photo)}>Supprimer la photo</button></div>}
                      </article>
                    );
                  })}
                </div>
                {productPhotos.length === 0 && (
                  <p className="ls-muted">
                    Aucune photo enregistrée pour le moment.
                  </p>
                )}
                {productPhotos.length > 0 && !productPhotos.some((photo)=>{const product=products.find((item)=>item.id===photo.product_id)||hiddenProducts.find((item)=>item.id===photo.product_id);return product && productMatchesSearch(product,photoSearch);}) && (
                  <p className="ls-muted">Aucun produit ne correspond à cette recherche.</p>
                )}
                {isAdmin && <section className="ls-panel" style={{marginTop:20}}>
                  <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}><h3 style={{margin:0}}>Corbeille des photos ({deletedProductPhotos.length})</h3><button type="button" style={styles.secondary} onClick={loadDeletedProductPhotos}>Actualiser</button></div>
                  <p className="ls-muted">Les photos supprimées restent stockées ici. Restaurez-les ou confirmez leur suppression définitive en deux étapes.</p>
                  {deletedProductPhotos.length===0 ? <p className="ls-muted">La corbeille est vide.</p> : <div className="ls-table-wrap"><table className="ls-table"><thead><tr><th style={styles.th}>Photo</th><th style={styles.th}>Produit</th><th style={styles.th}>Date de suppression</th><th style={styles.th}>Actions</th></tr></thead><tbody>{deletedProductPhotos.map(photo=>{const product=products.find(item=>item.id===photo.product_id)||hiddenProducts.find(item=>item.id===photo.product_id);return <tr key={photo.id}><td style={styles.td}><img src={photo.photo_url} alt="Photo supprimée" style={{width:54,height:54,objectFit:'cover',borderRadius:8}}/></td><td style={styles.td}>{product?.name || 'Produit'}</td><td style={styles.td}>{photo.deleted_at ? new Date(photo.deleted_at).toLocaleString('fr-FR') : '—'}</td><td style={styles.td}><div className="ls-toolbar"><button type="button" style={styles.button} onClick={()=>restoreProductPhoto(photo)}>Restaurer</button><button type="button" style={styles.secondary} onClick={()=>permanentlyDeleteProductPhoto(photo)}>Supprimer définitivement</button></div></td></tr>;})}</tbody></table></div>}
                </section>}
              </section>
            )}

            {activePage === 'requests' && canViewPage('requests') && (
              <section className="ls-panel">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 10,
                    alignItems: 'center',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <h2 style={{ margin: 0 }}>Demandes clients</h2>
                    <p className="ls-muted">
                      Délai indicatif de livraison : 1 à 3 jours. Les demandes
                      urgentes apparaissent en premier.
                    </p>
                  </div>
                  <div className="ls-toolbar">
                    <button
                      style={styles.secondary}
                      onClick={loadReplenishmentRequests}
                    >
                      Actualiser
                    </button>
                    <button style={styles.button} onClick={copyNewRequests}>
                      Copier toutes les nouvelles demandes
                    </button>
                  </div>
                </div>
                {requestsLoading ? (
                  <p>Chargement des demandes…</p>
                ) : activeRequests.length === 0 ? (
                  <p>Aucune demande active.</p>
                ) : (
                  <div className="ls-table-wrap ls-force-table">
                    <table className="ls-table">
                      <thead>
                        <tr>
                          <th style={styles.th}>Priorité</th>
                          <th style={styles.th}>Désignation</th>
                          <th style={styles.th}>Client</th>
                          <th style={styles.th}>Date</th>
                          <th style={styles.th}>Quantité</th>
                          <th style={styles.th}>Statut</th>
                          <th style={styles.th}>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...activeRequests]
                          .sort(
                            (a, b) =>
                              Number(Boolean(b.is_urgent)) -
                                Number(Boolean(a.is_urgent)) ||
                              new Date(b.created_at) - new Date(a.created_at)
                          )
                          .map((request) => (
                            <tr key={request.id}>
                              <td style={styles.td}>
                                {request.is_urgent ? (
                                  <strong style={{ color: '#9a4b00' }}>
                                    🚨 URGENT
                                  </strong>
                                ) : (
                                  'Normale'
                                )}
                              </td>
                              <td style={styles.td}>
                                <strong>
                                  {request.products?.name || 'Produit inconnu'}
                                </strong>
                                <div className="ls-muted">
                                  Réf. {request.products?.product_ref || '—'}
                                </div>
                              </td>
                              <td style={styles.td}>
                                {request.trader_name || 'Trader'}
                              </td>
                              <td style={styles.td}>
                                {new Date(request.created_at).toLocaleString(
                                  'fr-FR'
                                )}
                              </td>
                              <td style={styles.td}>
                                {request.request_type === 'need_item' ||
                                request.requested_quantity == null
                                  ? 'À confirmer'
                                  : request.requested_quantity}
                              </td>
                              <td style={styles.td}>
                                <select
                                  style={{ ...styles.field, minWidth: 120 }}
                                  value={request.status}
                                  onChange={(event) =>
                                    updateRequestStatus(
                                      request.id,
                                      event.target.value
                                    )
                                  }
                                >
                                  <option value="new">Nouvelle</option>
                                  <option value="in_progress">En cours</option>
                                  <option value="treated">Traitée</option>
                                </select>
                              </td>
                              <td style={styles.td}>
                                <button
                                  style={styles.secondary}
                                  onClick={() => archiveRequest(request.id)}
                                >
                                  Archiver
                                </button>
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <details
                  style={{
                    marginTop: 20,
                    border: '1px solid #e2e8f0',
                    borderRadius: 12,
                    padding: 14,
                  }}
                >
                  <summary style={{ cursor: 'pointer', fontWeight: 800 }}>
                    Archives des demandes ({archivedRequests.length})
                  </summary>
                  {archivedRequests.length === 0 ? (
                    <p className="ls-muted">Aucune demande archivée.</p>
                  ) : (
                    <div
                      className="ls-table-wrap ls-force-table"
                      style={{ marginTop: 12 }}
                    >
                      <table className="ls-table">
                        <thead>
                          <tr>
                            <th style={styles.th}>Priorité</th>
                            <th style={styles.th}>Désignation</th>
                            <th style={styles.th}>Client</th>
                            <th style={styles.th}>Date</th>
                            <th style={styles.th}>Quantité</th>
                            <th style={styles.th}>Statut</th>
                            <th style={styles.th}>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {archivedRequests.map((request) => (
                            <tr key={request.id}>
                              <td style={styles.td}>
                                {request.is_urgent ? (
                                  <strong style={{ color: '#9a4b00' }}>
                                    🚨 URGENT
                                  </strong>
                                ) : (
                                  'Normale'
                                )}
                              </td>
                              <td style={styles.td}>
                                <strong>
                                  {request.products?.name || 'Produit inconnu'}
                                </strong>
                                <div className="ls-muted">
                                  Réf. {request.products?.product_ref || '—'}
                                </div>
                              </td>
                              <td style={styles.td}>
                                {request.trader_name || 'Trader'}
                              </td>
                              <td style={styles.td}>
                                {new Date(request.created_at).toLocaleString(
                                  'fr-FR'
                                )}
                              </td>
                              <td style={styles.td}>
                                {request.request_type === 'need_item' ||
                                request.requested_quantity == null
                                  ? 'À confirmer'
                                  : request.requested_quantity}
                              </td>
                              <td style={styles.td}>
                                {request.status === 'new'
                                  ? 'Nouvelle'
                                  : request.status === 'in_progress'
                                  ? 'En cours'
                                  : 'Traitée'}
                              </td>
                              <td style={styles.td}>
                                <button
                                  style={styles.secondary}
                                  onClick={() => unarchiveRequest(request.id)}
                                >
                                  Restaurer
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </details>
              </section>
            )}

            {activePage === 'notes' && (
              <section className="ls-panel">
                <h2 style={{ marginTop: 0 }}>
                  {isAdmin
                    ? 'Notes reçues des clients'
                    : 'Envoyer une note à l’administrateur'}
                </h2>
                <p className="ls-muted">
                  Vous pouvez envoyer plusieurs notes sur différents produits.
                  L’administrateur les traite depuis cette page.
                </p>
                {true && (
                  <form
                    onSubmit={submitProductNote}
                    style={{
                      background: '#f5f8fb',
                      padding: 14,
                      borderRadius: 12,
                      margin: '16px 0',
                    }}
                  >
                    <div style={{ marginBottom: 12 }}>
                      <label
                        style={{
                          display: 'block',
                          fontWeight: 700,
                          marginBottom: 6,
                        }}
                      >
                        Produit concerné
                      </label>
                      <select
                        style={styles.field}
                        value={noteProductId}
                        onChange={(event) =>
                          setNoteProductId(event.target.value)
                        }
                        required
                      >
                        <option value="">Sélectionner un produit…</option>
                        {products.map((product) => (
                          <option key={product.id} value={product.id}>
                            {product.product_ref} — {product.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div style={{ marginBottom: 12 }}>
                      <label
                        style={{
                          display: 'block',
                          fontWeight: 700,
                          marginBottom: 6,
                        }}
                      >
                        Votre note
                      </label>
                      <textarea
                        style={{
                          ...styles.field,
                          minHeight: 100,
                          resize: 'vertical',
                        }}
                        value={noteText}
                        onChange={(event) => setNoteText(event.target.value)}
                        placeholder="Écrivez votre remarque sur ce produit…"
                        required
                        maxLength={2000}
                      />
                    </div>
                    <button style={styles.button} type="submit">
                      {isAdmin ? 'Ajouter une note' : 'Envoyer la note'}
                    </button>
                  </form>
                )}
                {notesLoading ? (
                  <p>Chargement des notes…</p>
                ) : productNotes.length === 0 ? (
                  <p>Aucune note pour le moment.</p>
                ) : (
                  productNotes.map((note) => (
                    <article
                      key={note.id}
                      style={{
                        padding: 14,
                        border: '1px solid #e2e8f0',
                        borderRadius: 12,
                        marginTop: 10,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: 12,
                          flexWrap: 'wrap',
                        }}
                      >
                        <strong>
                          {note.products?.name || 'Produit inconnu'}
                        </strong>
                        <span className="ls-muted">
                          {new Date(note.created_at).toLocaleString('fr-FR')}
                        </span>
                      </div>
                      <div className="ls-muted" style={{ marginTop: 4 }}>
                        Réf. {note.products?.product_ref || '—'}
                        {isAdmin
                          ? ` · Auteur : ${note.author_name || 'Utilisateur'}`
                          : ''}
                      </div>
                      <p
                        style={{
                          whiteSpace: 'pre-wrap',
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {note.note}
                      </p>
                      <div
                        style={{
                          display: 'flex',
                          gap: 10,
                          alignItems: 'center',
                          flexWrap: 'wrap',
                        }}
                      >
                        <span className="ls-muted">
                          Statut :{' '}
                          <strong>
                            {note.status === 'new'
                              ? 'Nouvelle'
                              : note.status === 'in_progress'
                              ? 'En cours'
                              : 'Traitée'}
                          </strong>
                        </span>
                        {isAdmin && (
                          <select
                            style={{ ...styles.field, width: 170 }}
                            value={note.status}
                            onChange={(event) =>
                              updateProductNoteStatus(
                                note.id,
                                event.target.value
                              )
                            }
                          >
                            <option value="new">Nouvelle</option>
                            <option value="in_progress">En cours</option>
                            <option value="treated">Traitée</option>
                          </select>
                        )}
                      </div>
                    </article>
                  ))
                )}
              </section>
            )}

            {activePage === 'tapis' && isAdmin && (
              <section className="ls-panel">
                <h2 style={{marginTop:0}}>Catalogue des tickets Tapis</h2>
                <p className="ls-muted">Choisissez le modèle une seule fois, puis scannez ses tickets à la suite. Le modèle reste sélectionné après chaque enregistrement.</p>
                <label style={{display:'grid',gap:5,fontWeight:600,maxWidth:420,marginBottom:12}}>Nom du modèle / المودال
                  <input style={styles.field} value={ticketModel} onChange={e=>setTicketModel(e.target.value)} placeholder="مثال: NOMADE" />
                </label>
                <div style={{border:'1px solid var(--ls-border,#ddd)',borderRadius:12,padding:12,margin:'14px 0'}}>
                  <h3 style={{marginTop:0}}>رفع عدة تيكيات دفعة واحدة</h3>
                  <p className="ls-muted">اختر عدة صور؛ تُرفع إلى تخزين خاص ويبدأ تحليل Gemini تلقائياً صورة بعد صورة، حتى عند مغادرة الصفحة. عند ضغط Gemini تنتظر الصورة 15 دقيقة قبل إعادة المحاولة، دون حذفها.</p>
                  <input ref={ticketBatchRef} type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={e=>uploadTapisTicketBatch(e.target.files)} disabled={ticketQueueUploading} style={{display:'block',maxWidth:'100%',marginBottom:8}}/>
                  {ticketQueueUploading&&<p className="ls-muted">جاري رفع الصور بالتتابع… لا تغلق التطبيق حتى يكتمل الرفع.</p>}
                  <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}><strong>طابور الصور ({ticketQueue.filter(row=>!['saved','deleting'].includes(row.status)).length})</strong><button type="button" style={styles.secondary} onClick={loadTapisTicketQueue} disabled={ticketQueueBusy}>{ticketQueueBusy?'تحميل…':'تحديث الطابور'}</button>{ticketQueue.some(row=>row.status==='failed')&&<button type="button" style={styles.secondary} onClick={retryAllFailedTapisTickets} disabled={ticketQueueBusy}>↻ إعادة كل الصور الفاشلة ({ticketQueue.filter(row=>row.status==='failed').length})</button>}</div>
                  {ticketQueue.filter(row=>!['saved','deleting'].includes(row.status)).map(row=><div key={row.id} style={{border:'1px solid var(--ls-border,#ddd)',borderRadius:10,padding:12,marginTop:10}}>
                    <div style={{display:'flex',gap:12,alignItems:'flex-start',flexWrap:'wrap'}}>
                      {row.preview_url&&<div style={{position:'relative',width:110,height:110,flex:'0 0 110px'}}>
                        <img src={row.preview_url} alt="صورة التيكي" style={{width:'100%',height:'100%',objectFit:'contain',borderRadius:8}}/>
                        <button type="button" aria-label="حذف الصورة من الطابور" title={row.status==='processing'?'لا يمكن الحذف أثناء التحليل':'حذف الصورة'} onClick={()=>deleteQueuedTapisTicket(row)} disabled={!!ticketQueueDeleting[row.id]||row.status==='processing'||!['pending','ready','failed','cleanup_pending','deleting'].includes(row.status)} style={{position:'absolute',top:3,right:3,width:25,height:25,padding:0,border:0,borderRadius:'50%',background:'#dc2626',color:'#fff',fontSize:19,fontWeight:800,lineHeight:'22px',cursor:'pointer',opacity:(ticketQueueDeleting[row.id]||row.status==='processing')?0.55:1,boxShadow:'0 1px 5px rgba(0,0,0,.25)'}}>×</button>
                      </div>}
                      <div style={{flex:1,minWidth:180}}><strong>{row.model_hint||'تيكي'}</strong><div className="ls-muted">الحالة: {({pending:'في انتظار التحليل',processing:'Gemini يحلل الصورة…',ready:'جاهز للمراجعة',failed:'فشل التحليل — الصورة محفوظة',cleanup_pending:'تم الحفظ — حذف الصورة قيد المحاولة',deleting:'جاري حذف الصورة…',saved:'تم الحفظ وحذف الصورة'})[row.status]||row.status}</div><div className="ls-muted">الخانات المقروءة: {['type','denomination','dimension','dessin','couleur','reference','code_barres'].filter(k=>String((row.extracted_fields||{})[k]||'').trim()).length}/7</div>{row.error_message&&<div style={{color:'#b45309',fontSize:13}}>{row.error_message}</div>}{row.review?.length>0&&<div className="ls-muted">راجع: {row.review.join('، ')}</div>}</div>
                    </div>
                    {row.status==='ready'&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:9,marginTop:12}}>
                      { [['type','Type'],['denomination','Dénomination'],['dimension','Dimension'],['dessin','Dessin'],['couleur','Couleur'],['reference','Référence'],['code_barres','N° بجانب QR']].map(([k,label])=><label key={k} style={{display:'grid',gap:4,fontWeight:600}}>{label}<input style={styles.field} value={ticketQueueDrafts[row.id]?.[k]??row.extracted_fields?.[k]??''} onChange={e=>setTicketQueueDrafts(old=>({...old,[row.id]:{...(old[row.id]||row.extracted_fields),[k]:e.target.value}}))}/></label>)}
                    </div>}
                    {row.status==='ready'&&<button type="button" style={{...styles.button,marginTop:10}} onClick={()=>saveQueuedTapisTicket(row)}>مراجعة وحفظ التيكي</button>}
                    {((['failed','ready'].includes(row.status)&&(row.status==='failed'||['type','denomination','dimension','dessin','couleur','reference','code_barres'].some(k=>!String((ticketQueueDrafts[row.id]||row.extracted_fields||{})[k]||'').trim())))||(row.status==='pending'&&/الحصة اليومية/i.test(String(row.error_message||''))))&&<button type="button" style={{...styles.secondary,marginTop:10}} onClick={()=>retryQueuedTapisTicket(row)} disabled={!!ticketQueueDeleting[row.id]}>{ticketQueueDeleting[row.id]?'جاري الإرسال…':row.status==='pending'?'↻ إعادة المحاولة الآن':'↻ إعادة قراءة البيانات'}</button>}
                    {row.status==='processing'&&<span className="ls-muted" style={{display:'inline-block',marginTop:10}}>لا يمكن حذفها أثناء تحليل Gemini.</span>}
                    {row.status==='pending'&&/الحصة اليومية/i.test(String(row.error_message||''))&&<span className="ls-muted" style={{display:'inline-block',marginTop:10}}>الصورة محفوظة. ستُعاد تلقائياً بعد 24 ساعة، أو اضغط إعادة المحاولة بعد تجدد الحصة.</span>}
                  </div>)}
                </div>
                <div style={{display:'flex',gap:10,flexWrap:'wrap',marginBottom:10}}>
                  <button type="button" style={styles.button} onClick={()=>ticketCameraFileRef.current?.click()} disabled={ticketBusy}>📷 التقاط صورة</button>
                  <button type="button" style={styles.secondary} onClick={()=>ticketFileRef.current?.click()} disabled={ticketBusy}>🖼️ رفع صورة</button>
                </div>
                <input ref={ticketCameraFileRef} type="file" accept="image/*" capture="environment" style={{display:'none'}} onChange={e=>{const file=e.target.files?.[0];if(file)readTapisTicket(file);e.target.value='';}}/>
                <input ref={ticketFileRef} type="file" accept="image/jpeg,image/png,image/webp,image/*" style={{display:'none'}} onChange={e=>{const file=e.target.files?.[0];if(file)readTapisTicket(file);e.target.value='';}}/>
                {ticketPhoto && <img src={ticketPhoto} alt="Ticket photographié" style={{display:'block',width:'100%',maxWidth:340,maxHeight:260,objectFit:'contain',marginTop:12,borderRadius:10}}/>}
                <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12,marginTop:14}}>
                  { [['type','Type'],['denomination','Dénomination'],['dimension','Dimension'],['dessin','Dessin'],['couleur','Couleur'],['reference','Référence'],['code_barres','N° imprimé بجانب QR']].map(([k,label])=><label key={k} style={{display:'grid',gap:5,fontWeight:600}}>{label}<input style={styles.field} value={ticketDraft[k]} onChange={e=>setTicketDraft(v=>({...v,[k]:e.target.value}))}/></label>)}
                </div>
                <div style={{display:'flex',gap:10,marginTop:14,flexWrap:'wrap'}}><button type="button" style={styles.button} onClick={saveTapisTicket}>Valider et enregistrer</button><button type="button" style={styles.secondary} onClick={()=>{if(ticketPhoto && ticketPhoto.startsWith('blob:')) URL.revokeObjectURL(ticketPhoto);setTicketDraft({type:'',denomination:'',dimension:'',dessin:'',couleur:'',reference:'',code_barres:''});setTicketPhoto('');setTicketMessage('');if(ticketFileRef.current)ticketFileRef.current.value='';if(ticketCameraFileRef.current)ticketCameraFileRef.current.value='';}}>Effacer</button></div>
                <h3 style={{marginTop:24}}>Tickets enregistrés ({tapisTickets.length})</h3>
                <div style={{overflowX:'auto'}}><table className="ls-table"><thead><tr>{['Type','Dénomination','Dimension','Dessin','Couleur','Référence','N° vertical'].map(x=><th style={styles.th} key={x}>{x}</th>)}</tr></thead><tbody>{tapisTickets.map(x=><tr key={x.id}>{[x.type,x.denomination,x.dimension,x.dessin,x.couleur,x.reference,x.code_barres].map((v,i)=><td style={styles.td} key={i}>{v}</td>)}</tr>)}</tbody></table></div>
              </section>
            )}

            {activePage === 'mosque-simulation' && canViewPage('mosque-simulation') && (<MosqueSimulation tapisProducts={[...new Map([...catalogProducts.filter(p => p.catalog_source === 'tapis_products'), ...mosqueTapisProducts].filter(p => [p.name, p.product_ref, p.reference_1].some(value => String(value || '').toUpperCase().includes('MOSQ'))).map(p => [`${p.catalog_source || 'products'}:${p.id}`, p])).values()]} />)}

            {activePage === 'analysis' && canViewPage('analysis') && <section className="ls-panel" style={{paddingBottom:12}}>
              <h2 style={{marginTop:0}}>Analyse Marchandise</h2>
              <div className="ls-toolbar" style={{marginBottom:0}}>
                <button type="button" style={analysisTab==='linge'?styles.button:styles.secondary} onClick={()=>setAnalysisTab('linge')}>Analyse Linge</button>
                <button type="button" style={analysisTab==='tapis'?styles.button:styles.secondary} onClick={()=>setAnalysisTab('tapis')}>Analyse Tapis</button>
              </div>
            </section>}
            {activePage === 'analysis' && analysisTab === 'tapis' && canViewPage('analysis') && (
              <section className="ls-panel analysis-layout">
                 <div className="analysis-suggestions">
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}>
                  <div>
                    <h2 style={{marginTop:0,marginBottom:6}}>Suggestions de réapprovisionnement Tapis</h2>
                    <p className="ls-muted" style={{marginTop:0}}>
                      Analyse indépendante basée sur le stock du dernier PDF Tapis et l’historique mensuel Tapis. Les stocks négatifs, les stocks nuls avec sorties et les produits estimés à moins de 2 jours sont affichés.
                    </p>
                  </div>
                </div>
                {(() => {
                  const negativeCount = tapisSuggestedProducts.filter(p => Number(p.current_quantity) < 0).length;
                  const zeroCount = tapisSuggestedProducts.filter(p => Number(p.current_quantity) === 0).length;
                  const positiveCount = tapisSuggestedProducts.filter(p => Number(p.current_quantity) > 0).length;
                  return (
                    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:12,margin:'12px 0 18px'}}>
                      <div style={{padding:14,border:'1px solid #e2e8f0',borderRadius:12,background:'var(--ls-card, #fff)'}}><div className="ls-muted">Total suggestions</div><strong style={{fontSize:28}}>{tapisSuggestedProducts.length}</strong></div>
                      <div style={{padding:14,border:'1px solid #e2e8f0',borderRadius:12,background:'var(--ls-card, #fff)'}}><div className="ls-muted">Stock négatif</div><strong style={{fontSize:28,color:'#b42318'}}>{negativeCount}</strong></div>
                      <div style={{padding:14,border:'1px solid #e2e8f0',borderRadius:12,background:'var(--ls-card, #fff)'}}><div className="ls-muted">Stock zéro avec mouvement</div><strong style={{fontSize:28}}>{zeroCount}</strong></div>
                      <div style={{padding:14,border:'1px solid #e2e8f0',borderRadius:12,background:'var(--ls-card, #fff)'}}><div className="ls-muted">Stock positif urgent</div><strong style={{fontSize:28}}>{positiveCount}</strong></div>
                    </div>
                  );
                })()}
                <div className="ls-toolbar" style={{flexWrap:'wrap',gap:8}}>
                  <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={loadTapisSuggestedProducts} disabled={tapisSuggestionsLoading}>Actualiser</button>
                  <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={hideSelectedTapisSuggestions}>Masquer</button>
                  <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={async()=>{const names=tapisSuggestedProducts.filter(p=>selectedTapisSuggestions.includes(p.id)).map(p=>p.name).filter(Boolean);if(!names.length){window.alert('Sélectionnez au moins un produit.');return;}const copied=names.join('\n');try{await navigator.clipboard.writeText(copied);window.alert(names.length+' désignation(s) copiée(s).');}catch(error){window.prompt('Copiez les désignations :',copied);}}}>Copier ({selectedTapisSuggestions.length})</button>
                  <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={()=>setSelectedTapisSuggestions([])}>Désélectionner</button>
                  <label className="ls-muted">Lignes par page <select style={styles.field} value={tapisAnalysisPageSize} onChange={event=>{setTapisAnalysisPageSize(Number(event.target.value));setTapisAnalysisPage(1);}}>{[10,20,100].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
                </div>
                <div className="ls-toolbar" style={{marginTop:6}}><ClearableSearchInput className="ls-search" style={styles.field} value={tapisAnalysisSearch} onChange={event=>{setTapisAnalysisSearch(event.target.value);setTapisAnalysisPage(1);}} placeholder="Rechercher une référence ou désignation Tapis…" /></div>
                {(() => {
                  const filtered=tapisSuggestedProducts.filter(p=>matchesTableSearch(tapisAnalysisSearch,p.name,p.product_ref));
                  const numericKeys=['current_quantity','average_daily_decrease','days_remaining','suggested_order_quantity'];
                  const sorted=[...filtered].sort((a,b)=>{
                    const av=a[tapisAnalysisSortKey],bv=b[tapisAnalysisSortKey];
                    const c=numericKeys.includes(tapisAnalysisSortKey)
                      ? (av==null?Number.POSITIVE_INFINITY:Number(av))-(bv==null?Number.POSITIVE_INFINITY:Number(bv))
                      : String(av??'').localeCompare(String(bv??''),'fr',{numeric:true,sensitivity:'base'});
                    return tapisAnalysisSortDirection==='asc'?c:-c;
                  });
                  const pages=Math.max(1,Math.ceil(sorted.length/tapisAnalysisPageSize));
                  const safe=Math.min(tapisAnalysisPage,pages);
                  const rows=sorted.slice((safe-1)*tapisAnalysisPageSize,safe*tapisAnalysisPageSize);
                  return <>
                    {tapisSuggestionsLoading ? <p>Chargement des suggestions Tapis…</p> : filtered.length===0 ? (
                      <p>Aucune suggestion Tapis à afficher. Cliquez sur Actualiser.</p>
                    ) : (
                      <div className="ls-table-wrap">
                        <table className="ls-table">
                          <thead><tr>
                            <th style={styles.th}>Sélection</th>
                            
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisAnalysisSortKey('name');setTapisAnalysisSortDirection(d=>tapisAnalysisSortKey==='name'?(d==='asc'?'desc':'asc'):'asc');setTapisAnalysisPage(1);}}>Désignation {tapisAnalysisSortKey==='name'?(tapisAnalysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisAnalysisSortKey('current_quantity');setTapisAnalysisSortDirection(d=>tapisAnalysisSortKey==='current_quantity'?(d==='asc'?'desc':'asc'):'asc');setTapisAnalysisPage(1);}}>Quantité PDF actuelle {tapisAnalysisSortKey==='current_quantity'?(tapisAnalysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisAnalysisSortKey('average_daily_decrease');setTapisAnalysisSortDirection(d=>tapisAnalysisSortKey==='average_daily_decrease'?(d==='asc'?'desc':'asc'):'asc');setTapisAnalysisPage(1);}}>Sortie moyenne / jour {tapisAnalysisSortKey==='average_daily_decrease'?(tapisAnalysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisAnalysisSortKey('days_remaining');setTapisAnalysisSortDirection(d=>tapisAnalysisSortKey==='days_remaining'?(d==='asc'?'desc':'asc'):'asc');setTapisAnalysisPage(1);}}>Jours restants estimés {tapisAnalysisSortKey==='days_remaining'?(tapisAnalysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisAnalysisSortKey('suggested_order_quantity');setTapisAnalysisSortDirection(d=>tapisAnalysisSortKey==='suggested_order_quantity'?(d==='asc'?'desc':'asc'):'asc');setTapisAnalysisPage(1);}}>Quantité à commander {tapisAnalysisSortKey==='suggested_order_quantity'?(tapisAnalysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisAnalysisSortKey('last_snapshot_date');setTapisAnalysisSortDirection(d=>tapisAnalysisSortKey==='last_snapshot_date'?(d==='asc'?'desc':'asc'):'asc');setTapisAnalysisPage(1);}}>Date du dernier relevé {tapisAnalysisSortKey==='last_snapshot_date'?(tapisAnalysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                          </tr></thead>
                          <tbody>{rows.map(product=>(
                            <tr key={product.id || product.product_ref}>
                              <td style={styles.td}><input type="checkbox" checked={selectedTapisSuggestions.includes(product.id)} onChange={event=>setSelectedTapisSuggestions(current=>event.target.checked?[...current,product.id]:current.filter(id=>id!==product.id))}/></td>
                              
                              <td style={styles.td}>{product.name || '—'}</td>
                              <td style={{...styles.td,fontWeight:700,color:Number(product.current_quantity)<0?'#b42318':undefined}}>{product.current_quantity ?? '—'}</td>
                              <td style={styles.td}>{product.average_daily_decrease ?? '—'}</td>
                              <td style={{...styles.td,color:Number(product.current_quantity)<=0?'#b42318':undefined}}>{Number(product.current_quantity)<=0?'Stock négatif / nul':product.days_remaining==null?'Non estimé':product.days_remaining+' jours'}</td>
                              <td style={styles.td}>{product.suggested_order_quantity ?? '—'}</td>
                              <td style={styles.td}>{product.last_snapshot_date || '—'}</td>
                            </tr>
                          ))}</tbody>
                        </table>
                      </div>
                    )}
                    <div className="ls-pagination">
                      <span className="ls-muted">Page {safe} sur {pages} · {filtered.length} produit(s)</span>
                      <div className="ls-toolbar" style={{margin:0}}>
                        <button style={styles.secondary} disabled={safe<=1} onClick={()=>setTapisAnalysisPage(p=>Math.max(1,p-1))}>← Précédent</button>
                        <button style={styles.secondary} disabled={safe>=pages} onClick={()=>setTapisAnalysisPage(p=>Math.min(pages,p+1))}>Suivant →</button>
                      </div>
                    </div>
                  </>;
                })()}
                </div>
                 <div className="analysis-decrease"
                  style={{
                    marginTop: 28,
                    paddingTop: 22,
                    borderTop: '2px solid #e2e8f0',
                  }}
                >
                  <h2 style={{ marginTop: 0 }}>
                    Produits Tapis dont le stock a diminué
                  </h2>
                  <p className="ls-muted">
                    Comparaison du dernier PDF Tapis importé avec le PDF de référence
                    selon la période choisie. Seuls les produits dont la quantité a baissé sont affichés.
                  </p>
                  <div className="ls-toolbar" style={{flexWrap:'wrap',gap:8}}>
                    <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={loadTapisStockDecreaseAnalysis} disabled={tapisStockDecreaseLoading}>Actualiser</button>
                    <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={hideSelectedTapisStockDecrease}>Masquer</button>
                    <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={async()=>{const names=tapisStockDecreaseProducts.filter(p=>selectedTapisStockDecrease.includes(p.product_id)).map(p=>p.product_name).filter(Boolean);if(!names.length){window.alert('Sélectionnez au moins un produit.');return;}const copied=names.join('\n');try{await navigator.clipboard.writeText(copied);window.alert(names.length+' désignation(s) copiée(s).');}catch(error){window.prompt('Copiez les désignations :',copied);}}}>Copier ({selectedTapisStockDecrease.length})</button>
                    <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={()=>setSelectedTapisStockDecrease([])}>Désélectionner</button>
                    <label className="ls-muted">Lignes par page <select style={styles.field} value={tapisDecreasePageSize} onChange={event=>{setTapisDecreasePageSize(Number(event.target.value));setTapisDecreasePage(1);}}>{[10,20,100].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
                    <label className="ls-muted">Comparer avec le PDF d’il y a (jours) <input type="number" min="1" max="3650" step="1" value={tapisDecreaseDays} onChange={event=>{setTapisDecreaseDays(Math.max(1,Math.min(3650,Number(event.target.value)||1)));setTapisDecreasePage(1);}} style={{...styles.field,width:90,marginLeft:6}} /></label>
                    <span className="ls-muted">{tapisStockDecreaseProducts.length} produit(s) en baisse</span>
                  </div>
                  <div className="ls-toolbar" style={{marginTop:6}}><ClearableSearchInput className="ls-search" style={styles.field} value={tapisDecreaseSearch} onChange={event=>{setTapisDecreaseSearch(event.target.value);setTapisDecreasePage(1);}} placeholder="Rechercher référence ou désignation…" /></div>
                  {tapisStockDecreaseLoading ? (
                    <p>Chargement de l’analyse des baisses Tapis…</p>
                  ) : tapisStockDecreaseProducts.length === 0 ? (
                    <p>
                      Aucune baisse trouvée entre le dernier PDF Tapis et le PDF de référence choisi, ou cliquez sur « Actualiser les baisses PDF Tapis ».
                    </p>
                  ) : (
                    <>
                    {(() => { const filtered=tapisStockDecreaseProducts.filter(product=>matchesTableSearch(tapisDecreaseSearch,product.product_name,product.product_ref)); const sorted=[...filtered].sort((a,b)=>{const av=a[tapisDecreaseSortKey],bv=b[tapisDecreaseSortKey];const numeric=['previous_quantity','current_quantity','quantity_decreased','days_between'].includes(tapisDecreaseSortKey);const c=numeric?(Number(av)||0)-(Number(bv)||0):String(av??'').localeCompare(String(bv??''),'fr',{numeric:true,sensitivity:'base'});return tapisDecreaseSortDirection==='asc'?c:-c;});const pages=Math.max(1,Math.ceil(sorted.length/tapisDecreasePageSize));const safePage=Math.min(tapisDecreasePage,pages);const rows=sorted.slice((safePage-1)*tapisDecreasePageSize,safePage*tapisDecreasePageSize);return <>
                    <div className="ls-table-wrap">
                      <table className="ls-table">
                        <thead>
                          <tr>
                            <th style={styles.th}>Sélection</th>
                            
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisDecreaseSortKey('product_name');setTapisDecreaseSortDirection(d=>tapisDecreaseSortKey==='product_name'?(d==='asc'?'desc':'asc'):'asc');setTapisDecreasePage(1);}}>Désignation {tapisDecreaseSortKey==='product_name'?(tapisDecreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisDecreaseSortKey('previous_quantity');setTapisDecreaseSortDirection(d=>tapisDecreaseSortKey==='previous_quantity'?(d==='asc'?'desc':'asc'):'asc');setTapisDecreasePage(1);}}>Quantité précédente {tapisDecreaseSortKey==='previous_quantity'?(tapisDecreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisDecreaseSortKey('current_quantity');setTapisDecreaseSortDirection(d=>tapisDecreaseSortKey==='current_quantity'?(d==='asc'?'desc':'asc'):'asc');setTapisDecreasePage(1);}}>Quantité actuelle {tapisDecreaseSortKey==='current_quantity'?(tapisDecreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisDecreaseSortKey('quantity_decreased');setTapisDecreaseSortDirection(d=>tapisDecreaseSortKey==='quantity_decreased'?(d==='asc'?'desc':'asc'):'asc');setTapisDecreasePage(1);}}>Baisse de quantité {tapisDecreaseSortKey==='quantity_decreased'?(tapisDecreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisDecreaseSortKey('previous_date');setTapisDecreaseSortDirection(d=>tapisDecreaseSortKey==='previous_date'?(d==='asc'?'desc':'asc'):'asc');setTapisDecreasePage(1);}}>Date précédente {tapisDecreaseSortKey==='previous_date'?(tapisDecreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisDecreaseSortKey('latest_snapshot_date');setTapisDecreaseSortDirection(d=>tapisDecreaseSortKey==='latest_snapshot_date'?(d==='asc'?'desc':'asc'):'asc');setTapisDecreasePage(1);}}>Dernière date {tapisDecreaseSortKey==='latest_snapshot_date'?(tapisDecreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button style={tableSortButtonStyle} onClick={()=>{setTapisDecreaseSortKey('days_between');setTapisDecreaseSortDirection(d=>tapisDecreaseSortKey==='days_between'?(d==='asc'?'desc':'asc'):'asc');setTapisDecreasePage(1);}}>Jours entre les fichiers {tapisDecreaseSortKey==='days_between'?(tapisDecreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((product) => (
                            <tr
                              key={`${product.product_id}-${product.previous_date}-${product.latest_snapshot_date}`}
                            >
                              <td style={styles.td}>
                                <input
                                  type="checkbox"
                                  checked={selectedTapisStockDecrease.includes(product.product_id)}
                                  onChange={(event) =>
                                    setSelectedTapisStockDecrease((current) =>
                                      event.target.checked
                                        ? [...current, product.product_id]
                                        : current.filter((id) => id !== product.product_id)
                                    )
                                  }
                                />
                              </td>
                              
                              <td className="stock-decrease-designation" style={styles.td}>{product.product_name || '—'}</td>
                              <td style={styles.td}>
                                {product.previous_quantity ?? '—'}
                              </td>
                              <td style={styles.td}>
                                {product.current_quantity ?? '—'}
                              </td>
                              <td
                                style={{
                                  ...styles.td,
                                  color: '#b42318',
                                  fontWeight: 800,
                                }}
                              >
                                −{product.quantity_decreased}
                              </td>
                              <td style={styles.td}>
                                {product.previous_date || '—'}
                              </td>
                              <td style={styles.td}>
                                {product.latest_snapshot_date || '—'}
                              </td>
                              <td style={styles.td}>
                                {product.days_between ?? '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="ls-pagination"><span className="ls-muted">Page {safePage} sur {pages} · {filtered.length} produit(s)</span><div className="ls-toolbar" style={{margin:0}}><button style={styles.secondary} disabled={safePage<=1} onClick={()=>setTapisDecreasePage(p=>Math.max(1,p-1))}>← Précédent</button><button style={styles.secondary} disabled={safePage>=pages} onClick={()=>setTapisDecreasePage(p=>Math.min(pages,p+1))}>Suivant →</button></div></div>
                    </>; })()}
                    </>
                  )}
                </div>
              </section>
            )}

            {activePage === 'analysis' && analysisTab === 'linge' && canViewPage('analysis') && (
              <section className="ls-panel analysis-layout">
                 <div className="analysis-suggestions">
                <h2 style={{ marginTop: 0 }}>
                  Suggestions de réapprovisionnement urgent
                </h2>
                <div className="ls-toolbar" style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                  <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={loadSuggestedProducts}>Actualiser</button>
                  <button style={{...styles.button,padding:'6px 11px',fontSize:12}} onClick={hideSelectedSuggestions}>Masquer</button>
                  <button
                    style={{...styles.secondary,padding:'6px 11px',fontSize:12}}
                    onClick={async () => {
                      const names = suggestedProducts
                        .filter((product) => selectedSuggestions.includes(product.id))
                        .map((product) => product.name)
                        .filter(Boolean);
                      if (!names.length) {
                        window.alert('Sélectionnez au moins un produit.');
                        return;
                      }
                      const textToCopy = names.join('\n');
                      try {
                        await navigator.clipboard.writeText(textToCopy);
                        window.alert(`${names.length} désignation(s) copiée(s).`);
                      } catch (error) {
                        window.prompt('Copiez les désignations :', textToCopy);
                      }
                    }}
                  >Copier ({selectedSuggestions.length})</button>
                  <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={() => setSelectedSuggestions([])}>Désélectionner</button>
                  <label className="ls-muted" style={{display:'flex',alignItems:'center',gap:6}}>
                    Lignes par page
                    <select style={{...styles.field,width:'auto'}} value={analysisPageSize} onChange={(event)=>{setAnalysisPageSize(Number(event.target.value));setAnalysisPage(1);}}>
                      {[10,20,100].map(n=><option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                </div>
                <div className="ls-toolbar" style={{flexWrap:'wrap'}}>
                  <ClearableSearchInput className="ls-search" style={styles.field} value={analysisSearch} onChange={(event)=>{setAnalysisSearch(event.target.value);setAnalysisPage(1);}} placeholder="Rechercher dans les suggestions…" />
                </div>
                {(() => { const filtered = suggestedProducts.filter(p=>matchesTableSearch(analysisSearch,p.name,p.product_ref)); const sorted = [...filtered].sort((a,b)=>{const av=a[analysisSortKey],bv=b[analysisSortKey]; const numeric=['current_quantity','average_daily_decrease','days_remaining','suggested_order_quantity'].includes(analysisSortKey); let c=numeric?(av==null?Number.POSITIVE_INFINITY:Number(av))-(bv==null?Number.POSITIVE_INFINITY:Number(bv)):String(av??'').localeCompare(String(bv??''),'fr',{numeric:true,sensitivity:'base'}); return analysisSortDirection==='asc'?c:-c;}); const pages=Math.max(1,Math.ceil(sorted.length/analysisPageSize)); const safe=Math.min(analysisPage,pages); const rows=sorted.slice((safe-1)*analysisPageSize,safe*analysisPageSize); return <>
                {filtered.length === 0 ? (
                  <p>
                    Aucune suggestion à afficher. Cliquez sur Actualiser les
                    suggestions.
                  </p>
                ) : (
                  <div className="ls-table-wrap">
                    <table className="ls-table">
                      <thead>
                        <tr>
                          <th style={styles.th}>Sélection</th>
                          
                          <th style={styles.th}><button onClick={()=>{setAnalysisSortDirection(analysisSortKey==='name'&&analysisSortDirection==='asc'?'desc':'asc');setAnalysisSortKey('name');setAnalysisPage(1);}}>Désignation {analysisSortKey==='name'?(analysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                          <th style={styles.th}><button onClick={()=>{setAnalysisSortDirection(analysisSortKey==='current_quantity'&&analysisSortDirection==='asc'?'desc':'asc');setAnalysisSortKey('current_quantity');setAnalysisPage(1);}}>Dernière quantité CSV {analysisSortKey==='current_quantity'?(analysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                          <th style={styles.th}><button onClick={()=>{setAnalysisSortDirection(analysisSortKey==='average_daily_decrease'&&analysisSortDirection==='asc'?'desc':'asc');setAnalysisSortKey('average_daily_decrease');setAnalysisPage(1);}}>Baisse moyenne / jour {analysisSortKey==='average_daily_decrease'?(analysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                          <th style={styles.th}><button onClick={()=>{setAnalysisSortDirection(analysisSortKey==='days_remaining'&&analysisSortDirection==='asc'?'desc':'asc');setAnalysisSortKey('days_remaining');setAnalysisPage(1);}}>Jours restants estimés {analysisSortKey==='days_remaining'?(analysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                          <th style={styles.th}><button onClick={()=>{setAnalysisSortDirection(analysisSortKey==='suggested_order_quantity'&&analysisSortDirection==='asc'?'desc':'asc');setAnalysisSortKey('suggested_order_quantity');setAnalysisPage(1);}}>Quantité à commander {analysisSortKey==='suggested_order_quantity'?(analysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                          <th style={styles.th}><button onClick={()=>{setAnalysisSortDirection(analysisSortKey==='last_snapshot_date'&&analysisSortDirection==='asc'?'desc':'asc');setAnalysisSortKey('last_snapshot_date');setAnalysisPage(1);}}>Date du dernier relevé {analysisSortKey==='last_snapshot_date'?(analysisSortDirection==='asc'?'▲':'▼'):''}</button></th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((product) => (
                          <tr key={product.id || product.product_ref}>
                            <td style={styles.td}>
                              <input
                                type="checkbox"
                                checked={selectedSuggestions.includes(
                                  product.id
                                )}
                                onChange={(event) =>
                                  setSelectedSuggestions((current) =>
                                    event.target.checked
                                      ? [...current, product.id]
                                      : current.filter(
                                          (id) => id !== product.id
                                        )
                                  )
                                }
                              />
                            </td>
                            
                            <td style={styles.td}>{product.name || '—'}</td>
                            <td style={styles.td}>
                              {product.current_quantity ?? '—'}
                            </td>
                            <td style={styles.td}>
                              {product.average_daily_decrease ?? '—'}
                            </td>
                            <td style={styles.td}>
                              {product.days_remaining == null
                                ? 'Non estimé'
                                : `${product.days_remaining} jours`}
                            </td>
                            <td style={styles.td}>
                              {product.suggested_order_quantity ?? '—'}
                            </td>
                            <td style={styles.td}>
                              {product.last_snapshot_date || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="ls-pagination"><span className="ls-muted">Page {Math.min(analysisPage, Math.max(1, Math.ceil(suggestedProducts.filter(p=>matchesTableSearch(analysisSearch,p.name,p.product_ref)).length/analysisPageSize)))} sur {Math.max(1, Math.ceil(suggestedProducts.filter(p=>matchesTableSearch(analysisSearch,p.name,p.product_ref)).length/analysisPageSize))}</span><div className="ls-toolbar" style={{margin:0}}><button style={styles.secondary} disabled={analysisPage<=1} onClick={()=>setAnalysisPage(p=>Math.max(1,p-1))}>← Précédent</button><button style={styles.secondary} disabled={analysisPage>=Math.max(1,Math.ceil(suggestedProducts.filter(p=>matchesTableSearch(analysisSearch,p.name,p.product_ref)).length/analysisPageSize))} onClick={()=>setAnalysisPage(p=>Math.min(Math.max(1,Math.ceil(suggestedProducts.filter(p=>matchesTableSearch(analysisSearch,p.name,p.product_ref)).length/analysisPageSize)),p+1))}>Suivant →</button></div></div>
                </>; })()}

                </div>
                 <div className="analysis-decrease"
                  style={{
                    marginTop: 28,
                    paddingTop: 22,
                    borderTop: '2px solid #e2e8f0',
                  }}
                >
                  <h2 style={{ marginTop: 0 }}>
                    Produits dont le stock a diminué
                  </h2>
                  <p className="ls-muted">
                    Comparaison du dernier PDF importé avec le PDF de référence
                    selon la période choisie. Seuls les produits dont la quantité a baissé sont affichés.
                  </p>
                  <div className="ls-toolbar" style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                    <label className="ls-muted">Comparer avec le PDF d’il y a (jours)
                      <input type="number" min="1" max="3650" step="1" value={decreaseDays}
                        onChange={(event)=>{setDecreaseDays(Math.max(1, Math.min(3650, Number(event.target.value) || 1)));setDecreasePage(1);}}
                        style={{...styles.field,width:90,marginLeft:6}} />
                    </label>
                    <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={loadStockDecreaseAnalysis} disabled={stockDecreaseLoading}>
                      {stockDecreaseLoading ? 'Actualisation…' : 'Actualiser'}
                    </button>
                    <button style={{...styles.button,padding:'6px 11px',fontSize:12}} onClick={hideSelectedStockDecrease}>Masquer</button>
                    <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={async () => {
                      const names = stockDecreaseProducts
                        .filter((product) => selectedStockDecrease.includes(product.product_id))
                        .map((product) => product.product_name).filter(Boolean);
                      if (!names.length) { window.alert('Sélectionnez au moins un produit.'); return; }
                      const textToCopy = names.join('\n');
                      try { await navigator.clipboard.writeText(textToCopy); window.alert(`${names.length} désignation(s) copiée(s).`); }
                      catch (error) { window.prompt('Copiez les désignations :', textToCopy); }
                    }}>Copier ({selectedStockDecrease.length})</button>
                    <button style={{...styles.secondary,padding:'6px 11px',fontSize:12}} onClick={() => setSelectedStockDecrease([])}>Désélectionner</button>
                    <label className="ls-muted" style={{display:'flex',alignItems:'center',gap:6}}>
                      Lignes par page
                      <select style={{...styles.field,width:'auto'}} value={decreasePageSize} onChange={(event)=>{setDecreasePageSize(Number(event.target.value));setDecreasePage(1);}}>
                        {[10,20,100].map(n=><option key={n} value={n}>{n}</option>)}
                      </select>
                    </label>
                    <span className="ls-muted">
                      {stockDecreaseProducts.length} produit(s) en baisse
                      {stockDecreaseProducts.length > 0 ? ` — période : ${stockDecreaseProducts[0].previous_date} → ${stockDecreaseProducts[0].latest_snapshot_date} (${stockDecreaseProducts[0].days_between} jour(s))` : ''}
                    </span>
                  </div>
                  <div className="ls-toolbar" style={{flexWrap:'wrap'}}>
                    <ClearableSearchInput className="ls-search" style={styles.field} value={decreaseSearch} onChange={(event)=>{setDecreaseSearch(event.target.value);setDecreasePage(1);}} placeholder="Rechercher référence ou désignation…" />
                  </div>

                  {stockDecreaseLoading ? (
                    <p>Chargement de l’analyse des baisses…</p>
                  ) : stockDecreaseProducts.length === 0 ? (
                    <p>
                      Aucune baisse trouvée entre le dernier PDF et le PDF de référence choisi, ou cliquez sur « Actualiser les baisses PDF ».
                    </p>
                  ) : (
                    <>
                    {(() => { const filtered=stockDecreaseProducts.filter(product=>matchesTableSearch(decreaseSearch,product.product_name,product.product_ref)); const sorted=[...filtered].sort((a,b)=>{const av=a[decreaseSortKey],bv=b[decreaseSortKey];const numeric=['previous_quantity','current_quantity','quantity_decreased','days_between'].includes(decreaseSortKey);const c=numeric?(Number(av)||0)-(Number(bv)||0):String(av??'').localeCompare(String(bv??''),'fr',{numeric:true,sensitivity:'base'});return decreaseSortDirection==='asc'?c:-c;});const pages=Math.max(1,Math.ceil(sorted.length/decreasePageSize));const safePage=Math.min(decreasePage,pages);const rows=sorted.slice((safePage-1)*decreasePageSize,safePage*decreasePageSize);return <>
                    <div className="ls-table-wrap">
                      <table className="ls-table stock-decrease-table">
                        <thead>
                          <tr>
                            <th style={styles.th}>Sélection</th>
                            
                            <th style={styles.th}><button onClick={()=>{setDecreaseSortDirection(decreaseSortKey==='product_name'&&decreaseSortDirection==='asc'?'desc':'asc');setDecreaseSortKey('product_name');setDecreasePage(1);}}>Désignation {decreaseSortKey==='product_name'?(decreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button onClick={()=>{setDecreaseSortDirection(decreaseSortKey==='previous_quantity'&&decreaseSortDirection==='asc'?'desc':'asc');setDecreaseSortKey('previous_quantity');setDecreasePage(1);}}>Quantité précédente {decreaseSortKey==='previous_quantity'?(decreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button onClick={()=>{setDecreaseSortDirection(decreaseSortKey==='current_quantity'&&decreaseSortDirection==='asc'?'desc':'asc');setDecreaseSortKey('current_quantity');setDecreasePage(1);}}>Quantité actuelle {decreaseSortKey==='current_quantity'?(decreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button onClick={()=>{setDecreaseSortDirection(decreaseSortKey==='quantity_decreased'&&decreaseSortDirection==='asc'?'desc':'asc');setDecreaseSortKey('quantity_decreased');setDecreasePage(1);}}>Baisse de quantité {decreaseSortKey==='quantity_decreased'?(decreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button onClick={()=>{setDecreaseSortDirection(decreaseSortKey==='previous_date'&&decreaseSortDirection==='asc'?'desc':'asc');setDecreaseSortKey('previous_date');setDecreasePage(1);}}>Date précédente {decreaseSortKey==='previous_date'?(decreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button onClick={()=>{setDecreaseSortDirection(decreaseSortKey==='latest_snapshot_date'&&decreaseSortDirection==='asc'?'desc':'asc');setDecreaseSortKey('latest_snapshot_date');setDecreasePage(1);}}>Dernière date {decreaseSortKey==='latest_snapshot_date'?(decreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                            <th style={styles.th}><button onClick={()=>{setDecreaseSortDirection(decreaseSortKey==='days_between'&&decreaseSortDirection==='asc'?'desc':'asc');setDecreaseSortKey('days_between');setDecreasePage(1);}}>Jours entre les fichiers {decreaseSortKey==='days_between'?(decreaseSortDirection==='asc'?'▲':'▼'):''}</button></th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((product) => (
                            <tr
                              key={`${product.product_id}-${product.previous_date}-${product.latest_snapshot_date}`}
                            >
                              <td style={styles.td}>
                                <input
                                  type="checkbox"
                                  checked={selectedStockDecrease.includes(product.product_id)}
                                  onChange={(event) =>
                                    setSelectedStockDecrease((current) =>
                                      event.target.checked
                                        ? [...current, product.product_id]
                                        : current.filter((id) => id !== product.product_id)
                                    )
                                  }
                                />
                              </td>
                              
                              <td style={styles.td}>{product.product_name || '—'}</td>
                              <td style={styles.td}>
                                {product.previous_quantity ?? '—'}
                              </td>
                              <td style={styles.td}>
                                {product.current_quantity ?? '—'}
                              </td>
                              <td
                                style={{
                                  ...styles.td,
                                  color: '#b42318',
                                  fontWeight: 800,
                                }}
                              >
                                −{product.quantity_decreased}
                              </td>
                              <td style={styles.td}>
                                {product.previous_date || '—'}
                              </td>
                              <td style={styles.td}>
                                {product.latest_snapshot_date || '—'}
                              </td>
                              <td style={styles.td}>
                                {product.days_between ?? '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="ls-pagination"><span className="ls-muted">Page {safePage} sur {pages} · {filtered.length} produit(s)</span><div className="ls-toolbar" style={{margin:0}}><button style={styles.secondary} disabled={safePage<=1} onClick={()=>setDecreasePage(p=>Math.max(1,p-1))}>← Précédent</button><button style={styles.secondary} disabled={safePage>=pages} onClick={()=>setDecreasePage(p=>Math.min(pages,p+1))}>Suivant →</button></div></div>
                    </>; })()}
                    </>
                  )}
                </div>
              </section>
            )}

            {activePage === 'sales' && canViewPage('sales') && (
              <section className="ls-panel">
                <h2>Bon de vente</h2>
                <div className="ls-toolbar"><button type="button" style={styles.secondary} onClick={() => { setScannerStatus(''); setScannerTarget('sales'); }}>Scanner QR pour ajouter un produit</button></div>
                {scannerTarget === 'sales' && <div className="ls-panel" style={{marginTop:10,border:'1px solid #94a3b8'}}><div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10}}><strong>Scanner QR — Bon de vente</strong><button type="button" style={styles.secondary} onClick={() => setScannerTarget(null)}>Fermer</button></div><video ref={scannerVideoRef} playsInline muted style={{display:'block',width:'100%',maxWidth:420,maxHeight:300,objectFit:'cover',margin:'12px auto',background:'#111827',borderRadius:10}}/><p className="ls-muted">{scannerStatus || 'Démarrage de la caméra…'}</p></div>}
                <label style={{display:'block',fontWeight:700,marginBottom:6}}>Nom du client</label>
                <input style={styles.field} value={salesCustomer} onChange={(e)=>setSalesCustomer(e.target.value)} placeholder="Nom du client" />
                <div style={{marginTop:14}}>
                  <ClearableSearchInput style={styles.field} value={salesSearch} onChange={(e)=>setSalesSearch(e.target.value)} onKeyDown={(e)=>{if(e.key==='Enter'){e.preventDefault();const first=catalogProducts.find(p=>productMatchesSearch(p,salesSearch));if(first)addSalesLine(first,salesAddQuantities[`${first.catalog_source}:${first.id}`] ?? 1);}}} placeholder="Rechercher par désignation ou référence… (Entrée pour ajouter le premier résultat)" />
                  {salesSearch.trim() && <div className="ls-table-wrap ls-force-table" style={{marginTop:10}}>
                    <table className="ls-table label-picker-table sales-search-table">
                      <colgroup><col style={{width:"38%"}}/><col style={{width:"24%"}}/><col style={{width:"22%"}}/><col style={{width:"16%"}}/></colgroup>
                      <thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>Prix de gros</th><th style={styles.th}>Quantité</th><th style={styles.th}>Action</th></tr></thead>
                      <tbody>{catalogProducts.filter(p=>productMatchesSearch(p,salesSearch)).slice(0,20).map(p=><tr key={`${p.catalog_source}:${p.id}`}>
                        <td style={styles.td}><strong>{p.name}</strong>{p.catalog_source==='tapis_products' ? <small style={{display:"block",color:"#64748b"}}>Tapis</small> : null}</td>
                        <td style={styles.td}>{Number(p.wholesale_price||0).toFixed(2)} DA</td>
                        <td style={styles.td}><div className="label-qty-control"><input type="number" min="0.01" step="any" aria-label={`Quantité à ajouter pour ${p.name}`} style={{...styles.field,width:82}} value={salesAddQuantities[`${p.catalog_source}:${p.id}`] ?? '1'} onChange={e=>setSalesAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:e.target.value}))}/><button type="button" className="label-qty-plus" aria-label="Augmenter la quantité" onClick={()=>setSalesAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:String((Number(current[`${p.catalog_source}:${p.id}`]||1)||1)+1)}))}>+</button></div></td>
                        <td style={styles.td}><button type="button" style={styles.button} onClick={()=>addSalesLine(p,salesAddQuantities[`${p.catalog_source}:${p.id}`] ?? 1)}>Ajouter</button></td>
                      </tr>)}
                      {catalogProducts.filter(p=>productMatchesSearch(p,salesSearch)).length===0 && <tr><td style={styles.td} colSpan={4}>Aucun produit trouvé.</td></tr>}</tbody>
                    </table>
                  </div>}
                </div>
                {salesLines.length > 0 ? <div className="ls-table-wrap ls-force-table" style={{marginTop:16}}><table className="ls-table sales-lines-table"><colgroup><col style={{width:"34%"}}/><col style={{width:"16%"}}/><col style={{width:"18%"}}/><col style={{width:"18%"}}/><col style={{width:"14%"}}/></colgroup><thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>Quantité</th><th style={styles.th}>Prix de gros</th><th style={styles.th}>Total</th><th style={styles.th}>Action</th></tr></thead><tbody>{salesLines.map(line=><tr key={`${line.catalog_source}:${line.id}`}><td style={styles.td}><div style={{display:'flex',alignItems:'center',gap:8}}>{line.catalog_source !== 'tapis_products' && photoFor(line.id) ? <img src={photoFor(line.id)} alt="" style={{width:38,height:38,objectFit:'cover',borderRadius:6,flexShrink:0}} /> : null}<span>{line.name}{line.catalog_source === 'tapis_products' ? <small style={{marginInlineStart:7,color:'#64748b'}}>Tapis</small> : null}</span></div></td><td style={styles.td}><div className="label-qty-control"><input type="number" min="0.01" step="any" style={{...styles.field,width:100}} value={line.quantity} onChange={(e)=>setSalesLines(cur=>cur.map(x=>x.id===line.id && x.catalog_source===line.catalog_source?{...x,quantity:Math.max(0,Number(e.target.value)||0)}:x))}/><button type="button" className="label-qty-plus" aria-label="Augmenter la quantité" onClick={()=>setSalesLines(cur=>cur.map(x=>x.id===line.id && x.catalog_source===line.catalog_source?{...x,quantity:(Number(x.quantity)||0)+1}:x))}>+</button></div></td><td style={styles.td}>{Number(line.wholesale_price||0).toFixed(2)} DA</td><td style={styles.td}>{(Number(line.quantity||0)*Number(line.wholesale_price||0)).toFixed(2)} DA</td><td style={styles.td}><button style={styles.secondary} onClick={()=>setSalesLines(cur=>cur.filter(x=>!(x.id===line.id && x.catalog_source===line.catalog_source)))}>Retirer</button></td></tr>)}</tbody></table></div> : <p className="ls-muted">Aucun produit ajouté.</p>}
                <h3 style={{textAlign:'right'}}>Total : {salesTotal.toFixed(2)} DA</h3>
                <button style={styles.button} disabled={pdfBusy || salesLines.length===0} onClick={()=>makePdf('invoice','download')}>{pdfBusy?'Enregistrement…':'Enregistrer et télécharger PDF'}</button>
                <button style={{...styles.secondary,marginLeft:8}} disabled={pdfBusy || salesLines.length===0} onClick={()=>makePdf('invoice','share')}>{pdfBusy?'Préparation…':'Enregistrer et partager PDF'}</button>
                <button style={{...styles.secondary,marginLeft:8,marginTop:8}} onClick={()=>{setSalesCustomer('');setSalesLines([]);setSalesSearch('');setSalesAddQuantities({});}}>Nouveau bon</button>
                <h3 style={{marginTop:28}}>Mes bons de vente / Historique</h3>
                {documentsLoading ? <p className="ls-muted">Chargement de l’historique…</p> : savedPdfDocuments.filter(d=>d.doc_type==='invoice').length===0 ? <p className="ls-muted">Aucun bon enregistré.</p> : <><div className="ls-toolbar" style={{marginBottom:10}}><label style={{display:'inline-flex',alignItems:'center',gap:6}}><input type="checkbox" checked={savedPdfDocuments.filter(d=>d.doc_type==='invoice').length>0 && selectedInvoiceDocuments.length===savedPdfDocuments.filter(d=>d.doc_type==='invoice').length} onChange={e=>setSelectedInvoiceDocuments(e.target.checked?savedPdfDocuments.filter(d=>d.doc_type==='invoice').map(d=>d.id):[])} /> Tout sélectionner</label><button type="button" style={styles.secondary} disabled={!selectedInvoiceDocuments.length} onClick={()=>deleteSelectedPdfDocuments('invoice',selectedInvoiceDocuments,setSelectedInvoiceDocuments)}>Supprimer la sélection ({selectedInvoiceDocuments.length})</button></div><div className="ls-table-wrap"><table className="ls-table"><thead><tr><th style={styles.th}>Choix</th><th style={styles.th}>Date</th><th style={styles.th}>Client</th><th style={styles.th}>Total</th><th style={styles.th}>Produits</th><th style={styles.th}>Consulter</th><th style={styles.th}>Action</th></tr></thead><tbody>{savedPdfDocuments.filter(d=>d.doc_type==='invoice').map(d=><tr key={d.id}><td style={styles.td}><input type="checkbox" checked={selectedInvoiceDocuments.includes(d.id)} onChange={e=>setSelectedInvoiceDocuments(current=>e.target.checked?[...current,d.id]:current.filter(id=>id!==d.id))} /></td><td style={styles.td}>{d.document_date}</td><td style={styles.td}>{d.customer_name || '—'}</td><td style={styles.td}>{Number(d.total||0).toFixed(2)} DA</td><td style={styles.td}>{Array.isArray(d.items)?d.items.length:0}</td><td style={styles.td}><details><summary style={{cursor:'pointer',fontWeight:700}}>Voir le bon</summary><div style={{minWidth:220,paddingTop:8}}><div>Client : {d.customer_name || '—'}</div>{(Array.isArray(d.items)?d.items:[]).map((item,index)=><div key={item.product_id || index} style={{padding:'6px 0',borderBottom:'1px solid #e5eaf0'}}><strong>{item.name}</strong><div className="ls-muted">{item.quantity} × {Number(item.unit_price||0).toFixed(2)} DA = {Number(item.line_total||0).toFixed(2)} DA</div></div>)}<strong>Total : {Number(d.total||0).toFixed(2)} DA</strong></div></details></td><td style={styles.td}><button type="button" style={styles.secondary} onClick={()=>deleteSavedPdfDocument(d.id)}>Supprimer</button></td></tr>)}</tbody></table></div></>}
              </section>
            )}


            {activePage === 'barcode' && canViewPage('barcode') && (
              <section className="ls-panel">
                <h2>Code à barre — Étiquettes QR</h2>
                <p className="ls-muted">Le QR contient le numéro Logicom de REFERENCE 1. Linge et Tapis sont recherchés ensemble sans fusionner leurs tables.</p>
                <h3 style={{marginTop:20}}>1. Ajouter des produits</h3>
                <ClearableSearchInput style={{...styles.field,marginTop:4}} value={barcodeSearch} onChange={(e)=>setBarcodeSearch(e.target.value)} onKeyDown={(e)=>{if(e.key==='Enter'){e.preventDefault();const first=catalogProducts.find(p=>productMatchesSearch(p,barcodeSearch)&&String(p.reference_1||'').trim());if(first)addBarcodeLine(first,barcodeAddQuantities[`${first.catalog_source}:${first.id}`] ?? 1);}}} placeholder="Rechercher par désignation, référence ou numéro Logicom…" />
                {barcodeSearch.trim() && <div className="ls-table-wrap" style={{marginTop:10}}><table className="ls-table barcode-picker-table"><colgroup><col style={{width:"43%"}}/><col style={{width:"24%"}}/><col style={{width:"19%"}}/><col style={{width:"14%"}}/></colgroup><thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>Famille</th><th style={styles.th}>Nombre</th><th style={styles.th}>Action</th></tr></thead><tbody>
                  {catalogProducts.filter(p=>productMatchesSearch(p,barcodeSearch)).slice(0,30).map(p=><tr key={`${p.catalog_source}:${p.id}`}><td style={styles.td}><strong>{p.name}</strong></td><td style={styles.td}>{p.catalog_source==='tapis_products'?'Tapis':'Catalogue principal'}</td><td style={styles.td}><div className="label-qty-control"><input type="number" min="1" max="500" step="1" style={{...styles.field,width:90}} value={barcodeAddQuantities[`${p.catalog_source}:${p.id}`] ?? '1'} onChange={e=>setBarcodeAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:e.target.value}))}/><button type="button" className="label-qty-plus" aria-label="Augmenter le nombre" onClick={()=>setBarcodeAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:String(Math.min(500,Math.max(1,Number(current[`${p.catalog_source}:${p.id}`]||1))+1))}))}>+</button></div></td><td style={styles.td}><button type="button" style={styles.button} disabled={!p.reference_1} onClick={()=>addBarcodeLine(p,barcodeAddQuantities[`${p.catalog_source}:${p.id}`] ?? 1)}>Ajouter</button></td></tr>)}
                  {catalogProducts.filter(p=>productMatchesSearch(p,barcodeSearch)).length===0 && <tr><td style={styles.td} colSpan={4}>Aucun produit trouvé.</td></tr>}
                </tbody></table></div>}
                <h3 style={{marginTop:24}}>2. Produits choisis ({barcodeLines.length})</h3>
                {barcodeLines.length===0 ? <p className="ls-muted">Aucun produit ajouté.</p> : <div className="ls-table-wrap"><table className="ls-table barcode-picker-table"><colgroup><col style={{width:"48%"}}/><col style={{width:"32%"}}/><col style={{width:"20%"}}/></colgroup><thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>Nombre d’étiquettes</th><th style={styles.th}>Action</th></tr></thead><tbody>{barcodeLines.map(line=><tr key={`${line.catalog_source}:${line.id}`}><td style={styles.td}>{line.name}</td><td style={styles.td}><div className="label-qty-control"><input type="number" min="1" max="500" step="1" style={{...styles.field,width:110}} value={line.quantity} onChange={e=>updateBarcodeLineQuantity(line,e.target.value)}/><button type="button" className="label-qty-plus" aria-label="Augmenter le nombre d’étiquettes" onClick={()=>updateBarcodeLineQuantity(line,Math.min(500,Math.max(1,Number(line.quantity)||1)+1))}>+</button></div></td><td style={styles.td}><button type="button" style={styles.secondary} onClick={()=>setBarcodeLines(current=>current.filter(item=>!(String(item.id)===String(line.id)&&item.catalog_source===line.catalog_source)))}>Retirer</button></td></tr>)}</tbody></table></div>}
                <p className="ls-muted">Dimensions selon Paramètres → Dimensions des documents PDF. QR à gauche, désignation à droite. Limite : 500 étiquettes par PDF.</p>
                <div className="ls-toolbar"><button type="button" style={styles.button} disabled={pdfBusy||barcodeLines.length===0||barcodeLines.reduce((sum,line)=>sum+Math.max(0,Number(line.quantity)||0),0)>500} onClick={makeBarcodePdf}>{pdfBusy?'Préparation…':'Générer et télécharger le PDF QR'}</button><button type="button" style={styles.secondary} onClick={()=>{setBarcodeLines([]);setBarcodeSearch('');setBarcodeAddQuantities({});}}>Vider la sélection</button></div>
              </section>
            )}

            {activePage === 'labels' && canViewPage('labels') && (
              <section className="ls-panel">
                <h2>Étiquettes &amp; Prix</h2>
                <div className="ls-toolbar" style={{flexWrap:'wrap',marginBottom:18}}>
                  {[['etiquette','Étiquette prix'],['couloir','Prix couloir'],['moquette','Prix moquette mosquée'],['solde','Ticket Solde'],['solde-tapis','Ticket Solde Tapis'],['documents','Documents']].map(([id,label])=><button key={id} type="button" style={labelTab===id?styles.button:styles.secondary} onClick={()=>setLabelTab(id)}>{label}</button>)}
                </div>
                {labelTab==='etiquette' && <div className="label-tab-content"><h3 style={{marginTop:22}}>1. Ajouter des produits</h3>
                <label style={{display:'inline-flex',alignItems:'center',gap:7,margin:'8px 0 10px',fontWeight:600}}><input type="checkbox" checked={hideLabelPrice} onChange={(e)=>setHideLabelPrice(e.target.checked)} /> Masquer prix</label>
                <ClearableSearchInput style={{...styles.field,marginTop:4}} value={labelSearch} onChange={(e)=>setLabelSearch(e.target.value)} onKeyDown={(e)=>{if(e.key==='Enter'){e.preventDefault();const first=catalogProducts.find(p=>productMatchesSearch(p,labelSearch));if(first)addLabelLine(first,labelAddQuantities[`${first.catalog_source}:${first.id}`] ?? 1);}}} placeholder="Rechercher par désignation ou référence… (Entrée pour ajouter le premier résultat)" />
                {labelSearch.trim() && (
                  <div className="ls-table-wrap ls-force-table" style={{marginTop:10}}>
                    <table className="ls-table label-picker-table">
                      <colgroup>{hideLabelPrice ? <><col style={{width:'34%'}}/><col style={{width:'33%'}}/><col style={{width:'33%'}}/></> : <><col style={{width:'34%'}}/><col style={{width:'19%'}}/><col style={{width:'27%'}}/><col style={{width:'20%'}}/></>}</colgroup>
                      <thead><tr><th style={styles.th}>Désignation</th>{!hideLabelPrice && <th style={styles.th}>Prix détail</th>}<th style={styles.th}>Quantité</th><th style={styles.th}>Action</th></tr></thead>
                      <tbody>
                        {catalogProducts.filter(p=>productMatchesSearch(p, labelSearch)).slice(0,30).map(p=>(
                          <tr key={`${p.catalog_source}:${p.id}`}>
                            <td style={styles.td}><strong>{p.name}{p.catalog_source === 'tapis_products' ? <small style={{marginInlineStart:7,color:'#64748b'}}>Tapis</small> : null}</strong></td>
                            {!hideLabelPrice && <td style={styles.td}>{Number(p.retail_price||0).toFixed(2)} DA</td>}
                            <td style={styles.td}><div className="label-qty-control"><input type="number" min="1" max="500" step="1" aria-label={`Nombre d’étiquettes à ajouter pour ${p.name}`} style={{...styles.field,width:90}} value={labelAddQuantities[`${p.catalog_source}:${p.id}`] ?? '1'} onChange={(e)=>setLabelAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:e.target.value}))} /><button type="button" className="label-qty-plus" aria-label={`Augmenter la quantité pour ${p.name}`} onClick={()=>setLabelAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:String(Math.min(500,Math.max(1,Number(current[`${p.catalog_source}:${p.id}`]||1))+1))}))}>+</button></div></td>
                            <td style={styles.td}><button type="button" style={styles.button} onClick={()=>addLabelLine(p,labelAddQuantities[`${p.catalog_source}:${p.id}`] ?? 1)}>Ajouter</button></td>
                          </tr>
                        ))}
                        {catalogProducts.filter(p=>productMatchesSearch(p, labelSearch)).length===0 && <tr><td style={styles.td} colSpan={hideLabelPrice ? 3 : 4}>Aucun produit trouvé.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                )}
                {labelLines.length > 0 && (
                  <div className="ls-table-wrap ls-force-table" style={{marginTop:16}}>
                    <table className="ls-table label-picker-table">
                      <colgroup>{hideLabelPrice ? <><col style={{width:'34%'}}/><col style={{width:'33%'}}/><col style={{width:'33%'}}/></> : <><col style={{width:'34%'}}/><col style={{width:'19%'}}/><col style={{width:'27%'}}/><col style={{width:'20%'}}/></>}</colgroup>
                      <thead><tr><th style={styles.th}>Désignation</th>{!hideLabelPrice && <th style={styles.th}>Prix détail</th>}<th style={styles.th}>Quantité</th><th style={styles.th}>Action</th></tr></thead>
                      <tbody>
                        {labelLines.map(line=>(
                          <tr key={`${line.catalog_source}:${line.id}`}>
                            <td style={styles.td}><strong>{line.name}</strong></td>
                            {!hideLabelPrice && <td style={styles.td}>{Number(line.retail_price||0).toFixed(2)} DA</td>}
                            <td style={styles.td}><div className="label-qty-control"><input type="number" min="1" max="500" step="1" aria-label={`Nombre d’étiquettes pour ${line.name}`} style={{...styles.field,width:90}} value={line.quantity} onChange={e=>updateLabelLineQuantity(line,e.target.value)} /><button type="button" className="label-qty-plus" aria-label={`Augmenter la quantité pour ${line.name}`} onClick={()=>updateLabelLineQuantity(line,Math.min(500,Number(line.quantity||0)+1))}>+</button></div></td>
                            <td style={styles.td}><button type="button" style={styles.secondary} onClick={()=>setLabelLines(current=>current.filter(item=>!(String(item.id)===String(line.id)&&item.catalog_source===line.catalog_source)))}>Retirer</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="ls-toolbar">
                  <button style={styles.button} disabled={pdfBusy || labelLines.length===0 || labelLines.reduce((sum,line)=>sum+Math.max(0,Number(line.quantity)||0),0)>500} onClick={()=>makePdf('labels','download')}>{pdfBusy?'Enregistrement…':'Enregistrer et télécharger PDF'}</button>
                  <button style={styles.secondary} disabled={pdfBusy || labelLines.length===0 || labelLines.reduce((sum,line)=>sum+Math.max(0,Number(line.quantity)||0),0)>500} onClick={()=>makePdf('labels','share')}>{pdfBusy?'Préparation…':'Enregistrer et partager PDF'}</button>
                  <button type="button" style={styles.secondary} disabled={pdfBusy || (labelLines.length===0 && !labelDocumentTitle && !labelSearch)} onClick={()=>{setLabelLines([]);setLabelSearch('');setLabelDocumentTitle('');setLabelAddQuantities({});}}>Nouveau document</button>
                </div>
                </div>}{labelTab==='couloir' && <div className="label-tab-content"><div style={{marginTop:30,paddingTop:20,borderTop:'1px solid #dbe3ec'}}>
                  <h2>Prix couloir</h2>
                  <div style={{display:'flex',gap:10,flexWrap:'wrap',alignItems:'end',margin:'10px 0 14px'}}>
                    <button type="button" style={{...styles.button,background:couloirPrinterConnected?'#176b45':styles.button.background}} onClick={connectCouloirPrinter} disabled={couloirPrinterBusy}>
                      {couloirPrinterBusy?'Connexion…':couloirPrinterConnected?'Reconnecter imprimante':'Connecter imprimante Bluetooth'}
                    </button>
                    <span style={{fontSize:13,fontWeight:700,color:couloirPrinterConnected?'#176b45':'#64748b'}}>{couloirPrinterConnected?'Connectée':'Non connectée'}</span>
                    <label style={{fontSize:13,fontWeight:600}}>Largeur papier (mm)<input type="number" min="20" max="200" value={couloirPaperWidth} onChange={e=>setCouloirPaperWidth(e.target.value)} style={{...styles.field,width:110,display:'block',marginTop:4}}/></label>
                    <label style={{fontSize:13,fontWeight:600}}>Hauteur papier (mm)<input type="number" min="20" max="200" value={couloirPaperHeight} onChange={e=>setCouloirPaperHeight(e.target.value)} style={{...styles.field,width:110,display:'block',marginTop:4}}/></label>
                  </div>
                  <ClearableSearchInput style={{...styles.field,marginTop:4}} value={couloirSearch} onChange={(e)=>setCouloirSearch(e.target.value)} onKeyDown={(e)=>{if(e.key==='Enter'){e.preventDefault();const first=catalogProducts.find(p=>productMatchesSearch(p,couloirSearch));if(first)addCouloirLine(first,1);}}} placeholder="Rechercher un produit couloir…"/>
                  {couloirSearch.trim() && <div className="ls-table-wrap ls-force-table" style={{marginTop:10}}><table className="ls-table"><colgroup><col style={{width:'48%'}}/><col style={{width:'32%'}}/><col style={{width:'20%'}}/></colgroup><thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>Quantité</th><th style={styles.th}>Action</th></tr></thead><tbody>
                    {/* Prix couloir search table: Désignation, Quantité, Action */}
                  {catalogProducts.filter(p=>productMatchesSearch(p,couloirSearch)).slice(0,30).map(p=><tr key={`${p.catalog_source}:${p.id}`}><td style={styles.td}><strong>{p.name}{p.catalog_source==='tapis_products'?<small style={{marginInlineStart:7,color:'#64748b'}}>Tapis</small>:null}</strong></td><td style={styles.td}><div className="label-qty-control"><input type="number" min="1" max="500" step="1" aria-label={`Quantité à ajouter pour ${p.name}`} style={{...styles.field,width:90}} value={couloirAddQuantities[`${p.catalog_source}:${p.id}`] ?? '1'} onChange={e=>setCouloirAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:e.target.value}))}/><button type="button" className="label-qty-plus" aria-label={`Augmenter la quantité pour ${p.name}`} onClick={()=>setCouloirAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:String(Math.min(500,Math.max(1,Number(current[`${p.catalog_source}:${p.id}`]||1))+1))}))}>+</button></div></td><td style={styles.td}><button type="button" style={styles.button} disabled={couloirPrintBusyKey===`${p.catalog_source || 'products'}:${p.id}`} onClick={()=>printCouloirProduct(p,couloirAddQuantities[`${p.catalog_source}:${p.id}`] ?? 1)}>{couloirPrintBusyKey===`${p.catalog_source || 'products'}:${p.id}`?'Impression…':'Imprimer'}</button></td></tr>)}
                    {catalogProducts.filter(p=>productMatchesSearch(p,couloirSearch)).length===0 && <tr><td style={styles.td} colSpan={3}>Aucun produit trouvé.</td></tr>}
                  </tbody></table></div>}
                  {couloirLines.length>0 && <div className="ls-table-wrap" style={{marginTop:14}}><table className="ls-table"><thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>LARGEUR</th><th style={styles.th}>PRIX</th><th style={styles.th}>Nombre</th><th style={styles.th}>Action</th></tr></thead><tbody>
                    {couloirLines.map(line=>{const data=getCouloirLabelData(line);return <tr key={`${line.catalog_source}:${line.id}`}><td style={styles.td}>{line.name}</td><td style={styles.td}>{data.width||'—'}</td><td style={styles.td}>{data.price||'—'}</td><td style={styles.td}><input type="number" min="1" max="500" style={{...styles.field,width:78}} value={line.quantity} onChange={e=>updateCouloirLineQuantity(line,e.target.value)}/></td><td style={styles.td}><button type="button" style={styles.secondary} onClick={()=>setCouloirLines(current=>current.filter(item=>!(String(item.id)===String(line.id)&&item.catalog_source===line.catalog_source)))}>Retirer</button></td></tr>})}
                  </tbody></table></div>}
                  <div className="ls-toolbar" style={{marginTop:12}}>
                    <button type="button" style={styles.button} disabled={pdfBusy||couloirLines.length===0||couloirLines.reduce((sum,line)=>sum+Math.max(0,Number(line.quantity)||0),0)>500} onClick={makeCouloirPdf}>{pdfBusy?'Préparation…':'Générer PDF Prix couloir'}</button>
                    <button type="button" style={styles.secondary} onClick={()=>{setCouloirLines([]);setCouloirSearch('');}}>Vider la sélection</button>
                  </div>
                </div>
                </div>}{labelTab==='moquette' && <div className="label-tab-content"><div style={{marginTop:30,paddingTop:20,borderTop:'1px solid #dbe3ec'}}>
                  <h2>Prix moquette mosquée</h2>
                  
                  <ClearableSearchInput style={{...styles.field,marginTop:4}} value={moquetteSearch} onChange={(e)=>setMoquetteSearch(e.target.value)} onKeyDown={(e)=>{if(e.key==='Enter'){e.preventDefault();const first=catalogProducts.find(p=>productMatchesSearch(p,moquetteSearch));if(first)addMoquetteLine(first,1);}}} placeholder="Rechercher un produit moquette…"/>
                  {moquetteSearch.trim() && <div className="ls-table-wrap ls-force-table" style={{marginTop:10}}><table className="ls-table"><colgroup><col style={{width:'48%'}}/><col style={{width:'32%'}}/><col style={{width:'20%'}}/></colgroup><thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>Quantité</th><th style={styles.th}>Action</th></tr></thead><tbody>
                    {/* Prix moquette mosquée search table: Désignation, Quantité, Action */}
                  {catalogProducts.filter(p=>productMatchesSearch(p,moquetteSearch)).slice(0,30).map(p=><tr key={`${p.catalog_source}:${p.id}`}><td style={styles.td}><strong>{p.name}{p.catalog_source==='tapis_products'?<small style={{marginInlineStart:7,color:'#64748b'}}>Tapis</small>:null}</strong></td><td style={styles.td}><div className="label-qty-control"><input type="number" min="1" max="500" step="1" aria-label={`Quantité à ajouter pour ${p.name}`} style={{...styles.field,width:90}} value={moquetteAddQuantities[`${p.catalog_source}:${p.id}`] ?? '1'} onChange={e=>setMoquetteAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:e.target.value}))}/><button type="button" className="label-qty-plus" aria-label={`Augmenter la quantité pour ${p.name}`} onClick={()=>setMoquetteAddQuantities(current=>({...current,[`${p.catalog_source}:${p.id}`]:String(Math.min(500,Math.max(1,Number(current[`${p.catalog_source}:${p.id}`]||1))+1))}))}>+</button></div></td><td style={styles.td}><button type="button" style={styles.button} onClick={()=>addMoquetteLine(p,moquetteAddQuantities[`${p.catalog_source}:${p.id}`] ?? 1)}>Ajouter</button></td></tr>)}
                    {catalogProducts.filter(p=>productMatchesSearch(p,moquetteSearch)).length===0 && <tr><td style={styles.td} colSpan={3}>Aucun produit trouvé.</td></tr>}
                  </tbody></table></div>}
                  {moquetteLines.length>0 && <div className="ls-table-wrap" style={{marginTop:14}}><table className="ls-table"><thead><tr><th style={styles.th}>Désignation</th><th style={styles.th}>LARGEUR</th><th style={styles.th}>PRIX</th><th style={styles.th}>Nombre</th><th style={styles.th}>Action</th></tr></thead><tbody>
                    {moquetteLines.map(line=>{const data=getMoquetteLabelData(line);return <tr key={`${line.catalog_source}:${line.id}`}><td style={styles.td}>{line.name}</td><td style={styles.td}>{data.width||'—'}</td><td style={styles.td}>{data.price||'—'}</td><td style={styles.td}><input type="number" min="1" max="500" style={{...styles.field,width:78}} value={line.quantity} onChange={e=>updateMoquetteLineQuantity(line,e.target.value)}/></td><td style={styles.td}><button type="button" style={styles.secondary} onClick={()=>setMoquetteLines(current=>current.filter(item=>!(String(item.id)===String(line.id)&&item.catalog_source===line.catalog_source)))}>Retirer</button></td></tr>})}
                  </tbody></table></div>}
                  <div className="ls-toolbar" style={{marginTop:12}}>
                    <button type="button" style={styles.button} disabled={pdfBusy||moquetteLines.length===0||moquetteLines.reduce((sum,line)=>sum+Math.max(0,Number(line.quantity)||0),0)>500} onClick={makeMoquettePdf}>{pdfBusy?'Préparation…':'Générer PDF Prix moquette mosquée'}</button>
                    <button type="button" style={styles.secondary} onClick={()=>{setMoquetteLines([]);setMoquetteSearch('');}}>Vider la sélection</button>
                  </div>
                </div>

                </div>}{labelTab==='solde' && <div className="label-tab-content"><div style={{marginTop:30,paddingTop:20,borderTop:'1px solid #dbe3ec'}}>
                  <h2>Ticket Solde</h2>
                  
                  <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:10,marginBottom:10}}>
                    <label>Largeur (mm)<input type="number" min="20" max="500" style={styles.field} value={soldeWidth} onChange={e=>setSoldeWidth(e.target.value)}/></label>
                    <label>Hauteur (mm)<input type="number" min="20" max="500" style={styles.field} value={soldeHeight} onChange={e=>setSoldeHeight(e.target.value)}/></label>
                  </div>
                  <ClearableSearchInput style={{...styles.field,marginTop:4}} value={soldeSearch} onChange={e=>setSoldeSearch(e.target.value)} placeholder="Rechercher un produit…"/>
                  {soldeSearch.trim() && <div className="ls-table-wrap" style={{marginTop:8}}><table className="ls-table"><thead><tr><th style={styles.th}>Produit</th><th style={styles.th}>Prix détail</th><th style={styles.th}>Action</th></tr></thead><tbody>
                    {catalogProducts.filter(p=>productMatchesSearch(p,soldeSearch)).slice(0,25).map(p=><tr key={p.catalog_source+':'+p.id}><td style={styles.td}>{p.name}</td><td style={styles.td}>{Number(p.retail_price||0).toLocaleString('fr-FR')} DA</td><td style={styles.td}><button type="button" style={styles.button} onClick={()=>addSoldeLine(p)}>Ajouter</button></td></tr>)}
                    {catalogProducts.filter(p=>productMatchesSearch(p,soldeSearch)).length===0 && <tr><td style={styles.td} colSpan={3}>Aucun produit trouvé.</td></tr>}
                  </tbody></table></div>}
                  {soldeLines.length>0 && <div className="ls-table-wrap" style={{marginTop:10}}><table className="ls-table"><thead><tr><th style={styles.th}>Produit</th><th style={styles.th}>Ancien prix</th><th style={styles.th}>Prix de solde</th><th style={styles.th}>Remise %</th><th style={styles.th}>Nombre</th><th style={styles.th}>Action</th></tr></thead><tbody>
                    {soldeLines.map(line=>{const old=Number(line.retail_price)||0;const sale=Number(line.sale_price);const entered=String(line.sale_price??'').trim()!=='';const discount=entered&&old>0&&Number.isFinite(sale)?Math.max(0,(old-sale)/old*100):null;return <tr key={line.catalog_source+':'+line.id}><td style={styles.td}>{line.name}</td><td style={styles.td}>{old.toLocaleString('fr-FR')} DA</td><td style={styles.td}><input type="number" min="0" style={{...styles.field,width:110}} value={line.sale_price} onChange={e=>setSoldeLines(current=>current.map(x=>x.id===line.id&&x.catalog_source===line.catalog_source?{...x,sale_price:e.target.value}:x))}/></td><td style={styles.td}><strong>{discount===null?'—':discount.toFixed(1)+' %'}</strong></td><td style={styles.td}><div className="label-qty-control"><input type="number" min="1" max="500" step="1" style={{...styles.field,width:58}} value={line.quantity??1} onChange={e=>setSoldeLines(current=>current.map(x=>x.id===line.id&&x.catalog_source===line.catalog_source?{...x,quantity:e.target.value}:x))}/><button type="button" aria-label="Augmenter le nombre de tickets" className="label-qty-plus" disabled={Number(line.quantity??1)>=500} onClick={()=>setSoldeLines(current=>current.map(x=>x.id===line.id&&x.catalog_source===line.catalog_source?{...x,quantity:Math.min(500,Math.max(1,Number(x.quantity)||1)+1)}:x))}>+</button></div></td><td style={styles.td}><button type="button" style={styles.secondary} onClick={()=>setSoldeLines(current=>current.filter(x=>!(x.id===line.id&&x.catalog_source===line.catalog_source)))}>Retirer</button></td></tr>})}
                  </tbody></table></div>}
                  <div className="ls-toolbar" style={{marginTop:10}}><button type="button" style={styles.button} disabled={pdfBusy||!soldeLines.length} onClick={()=>makeSoldePdf('standard')}>{pdfBusy?'Préparation…':'Générer PDF Ticket Solde'}</button><button type="button" style={styles.secondary} onClick={()=>{setSoldeLines([]);setSoldeSearch('');}}>Vider</button></div>
                </div>
                </div>}{labelTab==='solde-tapis' && <div className="label-tab-content"><div style={{marginTop:30,paddingTop:20,borderTop:'1px solid #dbe3ec'}}>
                  <h2>Ticket Solde Tapis Moquette</h2>
                  
                  <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:10,marginBottom:10}}>
                    <label>Largeur ticket (mm)<input type="number" min="20" max="500" style={styles.field} value={soldeTapisWidth} onChange={e=>setSoldeTapisWidth(e.target.value)}/></label>
                    <label>Hauteur ticket (mm)<input type="number" min="20" max="500" style={styles.field} value={soldeTapisHeight} onChange={e=>setSoldeTapisHeight(e.target.value)}/></label>
                  </div>
                  <ClearableSearchInput style={{...styles.field,marginTop:4}} value={soldeTapisSearch} onChange={e=>setSoldeTapisSearch(e.target.value)} placeholder="Rechercher une moquette…"/>
                  {soldeTapisSearch.trim() && <div className="ls-table-wrap" style={{marginTop:8}}><table className="ls-table"><thead><tr><th style={styles.th}>Produit</th><th style={styles.th}>Prix détail / m</th><th style={styles.th}>Action</th></tr></thead><tbody>
                    {catalogProducts.filter(p=>productMatchesSearch(p,soldeTapisSearch)).slice(0,25).map(p=><tr key={p.catalog_source+':'+p.id}><td style={styles.td}>{p.name}</td><td style={styles.td}>{Number(p.retail_price||0).toLocaleString('fr-FR')} DA</td><td style={styles.td}><button type="button" style={styles.button} onClick={()=>addSoldeTapisLine(p)}>Ajouter</button></td></tr>)}
                    {catalogProducts.filter(p=>productMatchesSearch(p,soldeTapisSearch)).length===0 && <tr><td style={styles.td} colSpan={3}>Aucun produit trouvé.</td></tr>}
                  </tbody></table></div>}
                  {soldeTapisLines.length>0 && <div className="ls-table-wrap" style={{marginTop:10}}><table className="ls-table"><thead><tr><th style={styles.th}>Produit</th><th style={styles.th}>Largeur</th><th style={styles.th}>Longueur</th><th style={styles.th}>Ancien prix</th><th style={styles.th}>Prix de solde</th><th style={styles.th}>Remise %</th><th style={styles.th}>Nombre</th><th style={styles.th}>Action</th></tr></thead><tbody>
                    {soldeTapisLines.map(line=>{const widthText=String(line.name||'').trim().split(/\s+/).find(word=>/^\d+(?:[.,]\d+)?$/.test(word))||'—';const length=Number(line.sale_length);const old=length*(Number(line.retail_price)||0);const sale=length*(Number(line.sale_unit_price)||0);const entered=String(line.sale_length??'').trim()!==''&&String(line.sale_unit_price??'').trim()!=='';const discount=entered&&old>0?Math.max(0,(old-sale)/old*100):null;return <tr key={line.catalog_source+':'+line.id}><td style={styles.td}>{line.name}</td><td style={styles.td}>{widthText}</td><td style={styles.td}><input type="number" min="0.01" step="0.01" style={{...styles.field,width:85}} value={line.sale_length} onChange={e=>setSoldeTapisLines(current=>current.map(x=>x.id===line.id&&x.catalog_source===line.catalog_source?{...x,sale_length:e.target.value}:x))}/></td><td style={styles.td}>{old.toLocaleString('fr-FR',{maximumFractionDigits:2})} DA</td><td style={styles.td}><input type="number" min="0" step="0.01" style={{...styles.field,width:100}} value={line.sale_unit_price} onChange={e=>setSoldeTapisLines(current=>current.map(x=>x.id===line.id&&x.catalog_source===line.catalog_source?{...x,sale_unit_price:e.target.value}:x))}/></td><td style={styles.td}><strong>{discount===null?'—':discount.toFixed(1)+' %'}</strong></td><td style={styles.td}><div className="label-qty-control"><input type="number" min="1" max="500" step="1" style={{...styles.field,width:58}} value={line.quantity??1} onChange={e=>setSoldeTapisLines(current=>current.map(x=>x.id===line.id&&x.catalog_source===line.catalog_source?{...x,quantity:e.target.value}:x))}/><button type="button" aria-label="Augmenter le nombre de tickets" className="label-qty-plus" disabled={Number(line.quantity??1)>=500} onClick={()=>setSoldeTapisLines(current=>current.map(x=>x.id===line.id&&x.catalog_source===line.catalog_source?{...x,quantity:Math.min(500,Math.max(1,Number(x.quantity)||1)+1)}:x))}>+</button></div></td><td style={styles.td}><button type="button" style={styles.secondary} onClick={()=>setSoldeTapisLines(current=>current.filter(x=>!(x.id===line.id&&x.catalog_source===line.catalog_source)))}>Retirer</button></td></tr>})}
                  </tbody></table></div>}
                  <div className="ls-toolbar" style={{marginTop:10}}><button type="button" style={styles.button} disabled={pdfBusy||!soldeTapisLines.length} onClick={()=>makeSoldePdf('tapis')}>{pdfBusy?'Préparation…':'Générer PDF Ticket Solde Tapis'}</button><button type="button" style={styles.secondary} onClick={()=>{setSoldeTapisLines([]);setSoldeTapisSearch('');}}>Vider</button></div>
                </div>
                </div>}{labelTab==='documents' && <div><h3 style={{marginTop:28}}>Mes documents d’étiquettes / Historique</h3>
                {documentsLoading ? <p className="ls-muted">Chargement de l’historique…</p> : savedPdfDocuments.filter(d=>d.doc_type==='labels').length===0 ? <p className="ls-muted">Aucun document enregistré.</p> : <><div className="ls-toolbar" style={{marginBottom:10}}><label style={{display:'inline-flex',alignItems:'center',gap:6}}><input type="checkbox" checked={savedPdfDocuments.filter(d=>d.doc_type==='labels').length>0 && selectedLabelDocuments.length===savedPdfDocuments.filter(d=>d.doc_type==='labels').length} onChange={e=>setSelectedLabelDocuments(e.target.checked?savedPdfDocuments.filter(d=>d.doc_type==='labels').map(d=>d.id):[])} /> Tout sélectionner</label><button type="button" style={styles.secondary} disabled={!selectedLabelDocuments.length} onClick={()=>deleteSelectedPdfDocuments('labels',selectedLabelDocuments,setSelectedLabelDocuments)}>Supprimer la sélection ({selectedLabelDocuments.length})</button></div><div className="ls-table-wrap"><table className="ls-table"><thead><tr><th style={styles.th}>Choix</th><th style={styles.th}>Date</th><th style={styles.th}>Document</th><th style={styles.th}>Nombre d’étiquettes</th><th style={styles.th}>Consulter</th><th style={styles.th}>Action</th></tr></thead><tbody>{savedPdfDocuments.filter(d=>d.doc_type==='labels').map(d=><tr key={d.id}><td style={styles.td}><input type="checkbox" checked={selectedLabelDocuments.includes(d.id)} onChange={e=>setSelectedLabelDocuments(current=>e.target.checked?[...current,d.id]:current.filter(id=>id!==d.id))} /></td><td style={styles.td}>{d.document_date}</td><td style={styles.td}>{d.title || 'Étiquettes prix'}</td><td style={styles.td}>{Number(d.total||0)}</td><td style={styles.td}><details><summary style={{cursor:'pointer',fontWeight:700}}>Voir les étiquettes</summary><div style={{minWidth:220,paddingTop:8}}>{(Array.isArray(d.items)?d.items:[]).map((item,index)=><div key={item.product_id || index} style={{padding:'6px 0',borderBottom:'1px solid #e5eaf0'}}><strong>{item.name}</strong><div className="ls-muted">{item.quantity} étiquette(s) · {Number(item.retail_price||0).toFixed(2)} DA</div></div>)}</div></details></td><td style={styles.td}><button type="button" style={styles.secondary} onClick={()=>deleteSavedPdfDocument(d.id)}>Supprimer</button></td></tr>)}</tbody></table></div></>}
              </div>}
                </section>
            )}

            {activePage === 'settings' && (
              <section className="ls-panel">
                <h2 style={{ marginTop: 0 }}>
                  {language === 'ar' ? 'الإعدادات' : 'Paramètres'}
                </h2>
                <div
                  style={{
                    padding: 16,
                    background: '#f5f8fb',
                    borderRadius: 12,
                    marginBottom: 16,
                  }}
                >
                  <label
                    style={{
                      display: 'block',
                      fontWeight: 800,
                      marginBottom: 8,
                    }}
                  >
                    {language === 'ar'
                      ? 'لغة التطبيق'
                      : 'Langue de l’application'}
                  </label>
                  <select
                    style={{ ...styles.field, maxWidth: 320 }}
                    value={language}
                    onChange={(event) =>
                      saveLanguageSetting(event.target.value)
                    }
                  >
                    <option value="fr">Français</option>
                    <option value="ar">العربية</option>
                  </select>
                  <p className="ls-muted" style={{ marginBottom: 0 }}>
                    {language === 'ar'
                      ? 'يتم حفظ اختيار اللغة في حسابك. بعض النصوص المتخصصة قد تبقى بالفرنسية في هذه النسخة.'
                      : 'Votre préférence est enregistrée sur votre compte. Certains textes spécialisés peuvent rester en français dans cette version.'}
                  </p>
                </div>
                <div
                  style={{
                    padding: 16,
                    background: '#f5f8fb',
                    borderRadius: 12,
                    marginBottom: 16,
                  }}
                >
                  <label
                    style={{
                      display: 'block',
                      fontWeight: 800,
                      marginBottom: 8,
                    }}
                  >
                    Thème de l’application
                  </label>
                  <select
                    style={{ ...styles.field, maxWidth: 320 }}
                    value={theme}
                    onChange={(event) => saveThemeSetting(event.target.value)}
                  >
                    <option value="light">Clair</option>
                    <option value="dark">Sombre</option>
                    <option value="system">Système (selon l’appareil)</option>
                  </select>
                </div>
                <section className="ls-panel" style={{marginTop:16}}>
                  <h3 style={{marginTop:0}}>Couleur de l’application / لون التطبيق</h3>
                  <p className="ls-muted">Chaque compte conserve sa propre couleur.</p>
                  <div style={{display:'flex',gap:10,flexWrap:'wrap',alignItems:'center'}}>
                    {[['Bleu','#607A9B'],['Vert','#25835A'],['Doré','#B28A32'],['Bordeaux','#8E4D63'],['Violet','#7656A8'],['Turquoise','#268C91']].map(([label,color])=><button key={color} type="button" title={label} aria-label={label} onClick={()=>saveAccentColor(color)} style={{width:38,height:38,borderRadius:10,border:accentColor.toLowerCase()===color.toLowerCase()?'3px solid var(--ls-text)':'1px solid #cbd5e1',background:color,cursor:'pointer'}}/>)}
                    <label style={{display:'inline-flex',alignItems:'center',gap:8,fontWeight:700}}>Couleur personnalisée <input type="color" value={accentColor} onChange={e=>saveAccentColor(e.target.value)} style={{width:48,height:38,padding:2,border:0,background:'transparent'}}/></label>
                  </div>
                </section>
                <section className="ls-panel" style={{marginTop:16}}>
                  <h3 style={{marginTop:0}}>Personnaliser le tableau de bord</h3>
                  <p className="ls-muted">Choisissez les pages qui apparaissent dans la zone Accès rapide.</p>
                  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(190px,1fr))',gap:8}}>
                    {navItems.filter(item=>!['dashboard','settings'].includes(item.id) && visibleNavItems.some(nav=>nav.id===item.id)).map(item=><label key={item.id} style={{display:'flex',gap:8,alignItems:'center',padding:8,border:'1px solid var(--ls-border)',borderRadius:9}}><input type="checkbox" checked={dashboardPages.includes(item.id)} onChange={e=>saveDashboardPages(e.target.checked?[...dashboardPages,item.id]:dashboardPages.filter(id=>id!==item.id))}/>{item.label}</label>)}
                  </div>
                </section>

                {isAdmin && (
                  <section className="ls-panel" style={{marginBottom:18}}>
                    <h3 style={{marginTop:0}}>Dimensions des documents PDF (cm)</h3>
                    <p className="ls-muted">Seul l’administrateur peut modifier les dimensions. Les étiquettes sont réglées par défaut à 5 × 3 cm.</p>
                    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
                      <label>Bon de vente — largeur (cm)<input type="number" min="0.1" max="100" step="0.1" style={styles.field} value={printSettings.invoice_width_cm} onChange={(e)=>setPrintSettings(s=>({...s,invoice_width_cm:e.target.value}))}/></label>
                      <label>Bon de vente — hauteur (cm)<input type="number" min="0.1" max="100" step="0.1" style={styles.field} value={printSettings.invoice_height_cm} onChange={(e)=>setPrintSettings(s=>({...s,invoice_height_cm:e.target.value}))}/></label>
                      <label>Étiquette — longueur / largeur (cm)<input type="number" min="0.1" max="100" step="0.1" style={styles.field} value={printSettings.label_width_cm} onChange={(e)=>setPrintSettings(s=>({...s,label_width_cm:e.target.value}))}/></label>
                      <label>Étiquette — hauteur (cm)<input type="number" min="0.1" max="100" step="0.1" style={styles.field} value={printSettings.label_height_cm} onChange={(e)=>setPrintSettings(s=>({...s,label_height_cm:e.target.value}))}/></label>
                    </div>
                    <div className="ls-toolbar" style={{marginTop:12}}><button style={styles.button} onClick={savePrintSettings}>Enregistrer les dimensions</button><button style={styles.secondary} onClick={loadPrintSettings}>Recharger</button></div>
                  </section>
                )}
                <section className="ls-panel" style={{marginTop:16}}>
                  <h3 style={{marginTop:0}}>Personnaliser mes pages</h3>
                  <p className="ls-muted">Masquez les pages inutiles ou changez leur ordre. Le réglage est propre à votre compte.</p>
                  {(() => {
                    const availableItems = navItems.filter((item)=>(!item.adminOnly || isAdmin) && (!item.admin || isAdmin));
                    const baseOrder = pageOrder.length ? [...pageOrder, ...navItems.map(x=>x.id).filter(id=>!pageOrder.includes(id))] : navItems.map(x=>x.id);
                    const visibleOrder = pageDragId ? pageDragOrder : baseOrder;
                    const orderedItems = visibleOrder.map(id=>availableItems.find(item=>item.id===id)).filter(Boolean);
                    return orderedItems.map((item,index)=>{
                      const visible = !hiddenPages.includes(item.id);
                      const stopDrag = () => {
                        if (pageDragTimer.current) clearTimeout(pageDragTimer.current);
                        pageDragTimer.current = null;
                        if (pageDragId) {
                          const finalOrder = pageDragOrder.length ? pageDragOrder : baseOrder;
                          setPageDragId(null);
                          setPageDragOrder([]);
                          if (pageDragMoved.current) savePagePreferences(finalOrder,hiddenPages);
                        }
                        pageDragMoved.current = false;
                      };
                      const startHandleDrag = (event) => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (pageDragTimer.current) clearTimeout(pageDragTimer.current);
                        const handle = event.currentTarget;
                        const pointerId = event.pointerId;
                        const startOrder = [...baseOrder];
                        pageDragMoved.current = false;
                        pageDragTimer.current = setTimeout(() => {
                          setPageDragId(item.id);
                          setPageDragOrder(startOrder);
                          try { handle.setPointerCapture(pointerId); } catch {}
                          if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(30);
                        },450);
                      };
                      const moveHandleDrag = (event) => {
                        if (pageDragId !== item.id) return;
                        event.preventDefault();
                        const target = document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-page-order-id]');
                        const targetId = target?.getAttribute('data-page-order-id');
                        if (!targetId || targetId === item.id) return;
                        setPageDragOrder(current=>{
                          const next=[...current], from=next.indexOf(item.id), to=next.indexOf(targetId);
                          if(from<0||to<0||from===to)return current;
                          next.splice(from,1);next.splice(to,0,item.id);
                          pageDragMoved.current = true;
                          return next;
                        });
                      };
                      return <div
                        key={item.id}
                        data-page-order-id={item.id}
                        style={{
                          display:'flex',gap:10,alignItems:'center',padding:'10px 8px',
                          borderBottom:'1px solid #e2e8f0',flexWrap:'wrap',
                          borderRadius:pageDragId===item.id?8:0,
                          background:pageDragId===item.id?'#eaf1f8':'transparent',
                          outline:pageDragId===item.id?'2px dashed var(--ls-accent, #607A9B)':'none',
                          cursor:pageDragId?'grabbing':'default',
                          touchAction:'auto',userSelect:'auto',
                          opacity:pageDragId && pageDragId!==item.id ? 0.72 : 1
                        }}
                      >
                        <span
                          aria-label="Maintenir puis déplacer pour réorganiser"
                          title="Maintenir puis glisser pour déplacer"
                          onPointerDown={startHandleDrag}
                          onPointerMove={moveHandleDrag}
                          onPointerUp={stopDrag}
                          onPointerCancel={stopDrag}
                          onLostPointerCapture={stopDrag}
                          onContextMenu={(event)=>event.preventDefault()}
                          style={{
                            color:'var(--ls-accent, #607A9B)',fontSize:22,fontWeight:800,
                            cursor:pageDragId===item.id?'grabbing':'grab',
                            touchAction:'none',userSelect:'none',WebkitUserSelect:'none',
                            padding:'4px 7px',borderRadius:7,background:'#eef3f8',
                            display:'inline-flex',alignItems:'center',justifyContent:'center'
                          }}
                        >⠿</span>
                        <strong style={{flex:1}}>{item.label}</strong>
                        <label style={{display:'flex',gap:5,alignItems:'center'}} onPointerDown={(e)=>e.stopPropagation()}><input type="checkbox" checked={visible} onChange={(e)=>savePagePreferences(baseOrder,e.target.checked?hiddenPages.filter(x=>x!==item.id):[...hiddenPages,item.id])}/>Afficher</label>
                        <button style={styles.secondary} disabled={index===0} onPointerDown={(e)=>e.stopPropagation()} onClick={()=>{const order=[...baseOrder];const i=order.indexOf(item.id);if(i>0){[order[i-1],order[i]]=[order[i],order[i-1]];savePagePreferences(order,hiddenPages);}}}>↑</button>
                        <button style={styles.secondary} disabled={index===orderedItems.length-1} onPointerDown={(e)=>e.stopPropagation()} onClick={()=>{const order=[...baseOrder];const i=order.indexOf(item.id);if(i>=0&&i<order.length-1){[order[i+1],order[i]]=[order[i],order[i+1]];savePagePreferences(order,hiddenPages);}}}>↓</button>
                      </div>;
                    });
                  })()}
                </section>
                <section
                  style={{
                    padding: 16,
                    background: '#f5f8fb',
                    borderRadius: 12,
                    marginBottom: 16,
                  }}
                >
                  <h3 style={{ marginTop: 0 }}>Suggestions d’amélioration</h3>
                  {!isAdmin && (
                    <form onSubmit={submitSuggestion}>
                      <label
                        style={{
                          display: 'block',
                          fontWeight: 700,
                          marginBottom: 6,
                        }}
                      >
                        Titre
                      </label>
                      <input
                        style={{ ...styles.field, marginBottom: 10 }}
                        value={suggestionTitle}
                        onChange={(event) =>
                          setSuggestionTitle(event.target.value)
                        }
                        maxLength={160}
                        required
                        placeholder="Ex. Ajouter un filtre"
                      />
                      <label
                        style={{
                          display: 'block',
                          fontWeight: 700,
                          marginBottom: 6,
                        }}
                      >
                        Votre suggestion
                      </label>
                      <textarea
                        style={{
                          ...styles.field,
                          minHeight: 100,
                          resize: 'vertical',
                          marginBottom: 10,
                        }}
                        value={suggestionBody}
                        onChange={(event) =>
                          setSuggestionBody(event.target.value)
                        }
                        maxLength={4000}
                        required
                        placeholder="Décrivez votre idée…"
                      />
                      <button style={styles.button} type="submit">
                        Envoyer à l’administrateur
                      </button>
                      <p className="ls-muted">
                        Votre suggestion est privée : seul l’administrateur peut
                        la consulter.
                      </p>
                    </form>
                  )}
                  {isAdmin && (
                    <>
                      <p className="ls-muted">
                        Seul l’administrateur voit ces suggestions. Cette
                        section permet uniquement de consulter et supprimer.
                      </p>
                      {suggestionsLoading ? (
                        <p>Chargement…</p>
                      ) : suggestions.length === 0 ? (
                        <p>Aucune suggestion reçue.</p>
                      ) : (
                        suggestions.map((item) => (
                          <article
                            key={item.id}
                            style={{
                              background: 'white',
                              border: '1px solid #e2e8f0',
                              borderRadius: 10,
                              padding: 12,
                              marginTop: 10,
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                gap: 10,
                                flexWrap: 'wrap',
                              }}
                            >
                              <strong>{item.title}</strong>
                              <span className="ls-muted">
                                {new Date(item.created_at).toLocaleString(
                                  'fr-FR'
                                )}
                              </span>
                            </div>
                            <p className="ls-muted">
                              Auteur : {item.author_name}
                            </p>
                            <p style={{ whiteSpace: 'pre-wrap' }}>
                              {item.body}
                            </p>
                            <button
                              style={styles.secondary}
                              onClick={() => deleteSuggestion(item.id)}
                            >
                              Supprimer
                            </button>
                          </article>
                        ))
                      )}
                    </>
                  )}
                </section>
                {isAdmin && (
                  <>
                    <section className="ls-panel" style={{marginTop:18}}>
                    <h3 style={{marginTop:0}}>Gestion centralisée des permissions des comptes</h3>
                    <p className="ls-muted">Les réglages généraux et les autorisations individuelles sont regroupés ici et enregistrés dans Supabase.</p>
                    <h4>Réglage général des quantités</h4>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 16,
                        padding: 16,
                        background: '#f5f8fb',
                        borderRadius: 12,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <strong>
                          Afficher les quantités exactes aux traders
                        </strong>
                        <div className="ls-muted" style={{ marginTop: 5 }}>
                          {showTraderQuantities
                            ? 'Les traders voient le nombre exact en stock.'
                            : 'Les traders voient « Disponible », « Proche rupture » ou « Rupture ».'}
                        </div>
                      </div>
                      <label
                        style={{
                          display: 'flex',
                          gap: 9,
                          alignItems: 'center',
                          fontWeight: 700,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={showTraderQuantities}
                          onChange={(event) =>
                            saveQuantitySetting(event.target.checked)
                          }
                        />{' '}
                        Quantités exactes
                      </label>
                    </div>
                    <section style={{ marginTop: 22 }}>
                      <h4>Autorisations par compte</h4>
                      <p className="ls-muted">Choisissez les sections accessibles à chaque compte, l’accès au tableau des stocks négatifs et l’affichage des produits à quantité zéro ou négative dans Matelas Europ Arina.</p>
                      <div className="ls-toolbar">
                        <button
                          style={styles.secondary}
                          onClick={loadAccountPermissions}
                          disabled={permissionsLoading}
                        >
                          {permissionsLoading
                            ? 'Chargement…'
                            : 'Actualiser les comptes'}
                        </button>
                      </div>
                      {permissionsLoading ? (
                        <p>Chargement des comptes…</p>
                      ) : accountPermissions.filter(
                          (account) =>
                            String(account.role || '')
                              .trim()
                              .toLowerCase() !== 'admin'
                        ).length === 0 ? (
                        <p>Aucun compte trader ou viewer à afficher.</p>
                      ) : (
                        <div
                          className="ls-table-wrap"
                          style={{
                            display: 'block',
                            width: '100%',
                            minWidth: 0,
                            overflowX: 'auto',
                            visibility: 'visible',
                            opacity: 1,
                          }}
                        >
                          {' '}
                          <table className="ls-table">
                            <thead>
                              <tr>
                                <th style={styles.th}>Compte</th>
                                <th style={styles.th}>Rôle</th>
                                <th style={styles.th}>Accès aux sections</th>
                              </tr>
                            </thead>
                            <tbody>
                              {accountPermissions
                                .filter(
                                  (account) =>
                                    String(account.role || '')
                                      .trim()
                                      .toLowerCase() !== 'admin'
                                )
                                .map((account) => (
                                  <tr key={account.id}>
                                    <td style={styles.td}>
                                      <strong>
                                        {account.full_name || 'Utilisateur'}
                                      </strong>
                                      <div className="ls-muted">
                                        {account.is_active
                                          ? 'Compte actif'
                                          : 'Compte inactif'}
                                      </div>
                                    </td>
                                    <td style={styles.td}>
                                      <select style={styles.field} value={account.role || 'trader'} disabled={permissionSavingId === account.id + ':role'} onChange={(event)=>updateAccountRole(account.id,event.target.value)}>
                                        <option value="trader">Trader</option>
                                        <option value="viewer">Viewer</option>
                                        <option value="sous-admin">Sous-admin</option>
                                      </select>
                                    </td>
                                    <td style={styles.td}>
                                      <details><summary>Sections et autorisations</summary>
                                        {navItems.filter((item)=>(!item.adminOnly || isAdmin) && (!item.admin || isAdmin)).map((item)=><label key={item.id} style={{display:'flex',gap:6,alignItems:'center',margin:'6px 0'}}><input type="checkbox" checked={(item.admin || item.adminOnly || ['sales','labels','barcode'].includes(item.id)) ? account.page_permissions?.[item.id] === true : account.page_permissions?.[item.id] !== false} onChange={(e)=>savePagePermission(account.id,item.id,e.target.checked)}/>{item.label}</label>)}
                                        <label style={{display:'flex',gap:6,alignItems:'center',margin:'8px 0'}}><input type="checkbox" checked={Boolean(account.can_view_negative_stock)} disabled={permissionSavingId === account.id + ':can_view_negative_stock'} onChange={(event)=>updateAccountPermission(account.id,'can_view_negative_stock',event.target.checked)}/>Tableau des stocks négatifs</label>
                                        <label style={{display:'flex',gap:6,alignItems:'center',margin:'8px 0'}}><input type="checkbox" checked={Boolean(account.can_view_zero_negative_products)} disabled={permissionSavingId === account.id + ':can_view_zero_negative_products'} onChange={(event)=>updateAccountPermission(account.id,'can_view_zero_negative_products',event.target.checked)}/>Europ Arina : afficher quantité 0 ou négative</label>
                                      </details>
                                    </td>
                                  </tr>
                                ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </section>
                    </section>
                  </>
                )}
              </section>
            )}

            {!visibleNavItems.some((item) => item.id === activePage) && (
              <section className="ls-panel">
                <p>Cette page n’est pas disponible pour ce compte.</p>
                <button
                  style={styles.button}
                  onClick={() => navigateTo(isAdmin ? 'dashboard' : 'products')}
                >
                  Retour aux produits
                </button>
              </section>
            )}
            {photoPreview && <div onClick={()=>setPhotoPreview(null)} style={{position:'fixed',inset:0,zIndex:1000,background:'rgba(0,0,0,.84)',display:'grid',placeItems:'center',padding:20,cursor:'zoom-out'}}><button onClick={()=>setPhotoPreview(null)} style={{position:'absolute',top:16,right:16,fontSize:24,padding:'8px 14px'}}>×</button><div onClick={(e)=>e.stopPropagation()} style={{maxWidth:'95vw',maxHeight:'90vh',textAlign:'center',color:'#fff'}}><img src={photoPreview.url} alt={photoPreview.name} style={{maxWidth:'90vw',maxHeight:'78vh',objectFit:'contain',borderRadius:10}}/><div style={{marginTop:10,fontWeight:700}}>{photoPreview.name}</div></div></div>}
            <div
              className="ls-muted"
              style={{ textAlign: 'center', marginTop: 24 }}
            >
              Africha Hamiz Assistant · Les données restent synchronisées avec Supabase.
            </div>
          </main>
        </div>
      )}
      <FloatingToast toast={toast} onDismiss={() => { if (toastTimerRef.current) clearTimeout(toastTimerRef.current); setToast(null); }} />
    </div>
  );
}
