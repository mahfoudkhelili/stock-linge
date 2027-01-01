import React, { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from './supabase';

const initialRolls = [];
const nfcs = Array.from({length:9},(_,i)=>'A'+(i+1)).concat(Array.from({length:9},(_,i)=>'B'+(i+1)),Array.from({length:9},(_,i)=>'C'+(i+1)));
const css = {
  panel:{background:'var(--ls-card,#fff)',border:'1px solid var(--ls-border,#dbe3ec)',borderRadius:14,padding:14,marginBottom:14},
  button:{border:0,borderRadius:9,padding:'10px 14px',background:'var(--ls-accent,#607A9B)',color:'#fff',fontWeight:700,cursor:'pointer'},
  secondary:{border:'1px solid var(--ls-border,#d5dfeb)',borderRadius:9,padding:'9px 12px',background:'var(--ls-card,#fff)',color:'var(--ls-text,#18324d)',cursor:'pointer'},
  field:{width:'100%',boxSizing:'border-box',border:'1px solid var(--ls-border,#cbd5e1)',borderRadius:9,padding:'10px 11px',background:'var(--ls-card,#fff)',color:'var(--ls-text,#18324d)',font:'inherit'},
  muted:{color:'var(--ls-muted,#64748b)',fontSize:13}
};
const fmt=n=>Number(n||0).toLocaleString('fr-FR',{maximumFractionDigits:2});
const printerText=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^\x20-\x7E]/g,' ').replace(/"/g,"'").replace(/\s+/g,' ').trim();
function makeRollTicketTspl(roll,settings={}) {
  const paperWidth=Math.max(20,Math.min(200,Number(settings.paperWidth)||100));
  const paperHeight=Math.max(20,Math.min(200,Number(settings.paperHeight)||60));
  const width=Math.round(paperWidth*8),height=Math.round(paperHeight*8);
  const qr=String(roll.qr||'').trim();
  if(!/^\d{1,41}$/.test(qr))throw new Error('Le QR du rouleau doit être un code numérique valide.');
  const scale=Math.max(2,Math.min(12,Number(settings.qrScale)||8));
  const qrDots=29*scale;
  const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
  const qrX=clamp(Number(settings.qrX??35),12,width-qrDots-12);
  const qrY=clamp(Number(settings.qrY??55),12,height-qrDots-65);
  const textX=clamp(Number(settings.textX??365),12,width-120);
  const textY=clamp(Number(settings.textY??145),100,height-260);
  const lineGap=Math.max(30,Math.min(80,Number(settings.lineSpacing)||44));
  const fontScale=Number(settings.fontSize)>2?2:1;
  const commands=[
    'SIZE '+paperWidth+' mm,'+paperHeight+' mm',
    'GAP '+Math.max(0,Number(settings.gap)||2)+' mm,0 mm',
    'DIRECTION 1','CODEPAGE 850','CLS',
    'BOX 12,12,'+(width-12)+','+(height-12)+',3',
    'QRCODE '+qrX+','+qrY+',L,'+scale+',A,0,M2,S7,"'+qr+'"'
  ];
  commands.push('TEXT '+qrX+','+Math.min(height-48,qrY+qrDots+18)+',"3",0,1,1,"'+printerText(roll.nfc||'NFC NON ATTRIBUE')+'"');
  let y=textY;
  if(settings.showDesignation!==false){
    if(roll.model)commands.push('TEXT '+textX+','+y+',"4",0,'+fontScale+','+fontScale+',"'+printerText(roll.model)+'"');
    y+=lineGap;
    if(roll.color)commands.push('TEXT '+textX+','+y+',"4",0,'+fontScale+','+fontScale+',"'+printerText(roll.color)+'"');
  }
  const price=roll.kind==='MQT'?(roll.retailPrice??roll.price):(roll.wholesalePrice??roll.price);
  const priceLabel=roll.kind==='MQT'?'PRIX DETAIL':'PRIX DE GROS';
  const boxWidth=Math.max(100,Math.min(300,width-textX-24)),boxHeight=112;
  const boxX=Math.max(textX,width-boxWidth-24),boxY=Math.max(y+36,height-boxHeight-24);
  commands.push('TEXT '+textX+','+Math.max(y+18,boxY-34)+',"2",0,1,1,"'+priceLabel+'"');
  commands.push('BOX '+boxX+','+boxY+','+(boxX+boxWidth)+','+(boxY+boxHeight)+',4');
  const priceText=printerText(price==null||price===''?'—':fmt(price)+' DA');
  commands.push('TEXT '+(boxX+Math.max(8,Math.round((boxWidth-priceText.length*32)/2)))+','+(boxY+34)+',"3",0,2,2,"'+priceText+'"');
  commands.push('PRINT 1,1');
  return new TextEncoder().encode(commands.join('\r\n')+'\r\n');
}

const mapDbRoll = row => ({id:row.id,rollNumber:row.roll_number,rollCode:'R'+String(row.roll_number).padStart(4,'0'),qr:row.qr_code,kind:row.kind,model:row.model,color:row.color,width:Number(row.width_cm),length:Number(row.original_length_m),remaining:Number(row.remaining_length_m),dessin:row.dessin||'',reference:row.product_reference,retailPrice:row.retail_price==null?'':Number(row.retail_price),wholesalePrice:row.wholesale_price==null?'':Number(row.wholesale_price),price:row.kind==='MQT'?row.retail_price:row.wholesale_price,location:row.location,nfc:row.nfc_tag_number||'',nfcUid:row.nfc_uid||''});

export default function MoquetteGestionTest({makeQr,printerConnected=false,onConnectPrinter,printTspl,isAdmin=false}) {
  const [page,setPage]=useState('MQT');
  const [rolls,setRolls]=useState(initialRolls);
  const [search,setSearch]=useState('');
  const [message,setMessage]=useState('Chargement des données de la base officielle…');
  const [draft,setDraft]=useState({kind:'MQT',model:'',color:'',width:'200',length:'',dessin:'',reference:'',price:'',location:'warehouse'});
  const [sale,setSale]=useState({});
  const [actionOpen,setActionOpen]=useState('purchase');
  const [saleRollId,setSaleRollId]=useState('');
  const [saleAmount,setSaleAmount]=useState('');
  const [transferRollId,setTransferRollId]=useState('');
  const [transferLocation,setTransferLocation]=useState('shop');
  const [transferTag,setTransferTag]=useState('');
  const [transferUid,setTransferUid]=useState('');
  const [details,setDetails]=useState(null);
  const [nfcChoice,setNfcChoice]=useState({});
  const [nfcUidDraft,setNfcUidDraft]=useState({});
  const [syncRows,setSyncRows]=useState([]);
  const [syncLoading,setSyncLoading]=useState(false),[syncLastAt,setSyncLastAt]=useState('');
  const [ticketSettings,setTicketSettings]=useState({ticket:{},ticketPrice:{}});
  const [cameraOpen,setCameraOpen]=useState(false),[cameraError,setCameraError]=useState(''),[scanResult,setScanResult]=useState(null);
  const videoRef=useRef(null),cameraStreamRef=useRef(null),cameraTimerRef=useRef(null);
  const [loadingRolls,setLoadingRolls]=useState(true);
  useEffect(()=>{let active=true;(async()=>{setLoadingRolls(true);const {data,error}=await supabase.from('moquette_rolls').select('*').order('roll_number',{ascending:false});if(!active)return;if(error)setMessage('تعذر تحميل الرولات من قاعدة البيانات: '+error.message);else{setRolls((data||[]).map(mapDbRoll));setMessage('الرولات محفوظة في قاعدة البيانات الرسمية، ومستقلة عن مخزون Tous les produits.');}setLoadingRolls(false);})();return()=>{active=false;};},[]);
  useEffect(()=>{
    let active=true;
    supabase.from('app_settings').select('value').eq('key','inventaire_ticket_settings').maybeSingle().then(({data,error})=>{
      if(!active)return;
      if(!error&&data?.value&&typeof data.value==='object'){
        setTicketSettings({
          ticket:{paperWidth:100,paperHeight:60,gap:2,qrScale:8,lineSpacing:48,showReference:true,showDesignation:true,showQuantity:true,...(data.value.ticket||{})},
          ticketPrice:{paperWidth:100,paperHeight:60,gap:2,qrScale:8,lineSpacing:48,showReference:true,showDesignation:true,showQuantity:true,...(data.value.ticketPrice||{})}
        });
      }
    });
    return()=>{active=false;};
  },[]);
  useEffect(()=>{
    if(!cameraOpen)return undefined;
    let active=true;
    const stop=()=>{
      if(cameraTimerRef.current)window.clearTimeout(cameraTimerRef.current);
      cameraTimerRef.current=null;
      cameraStreamRef.current?.getTracks().forEach(track=>track.stop());
      cameraStreamRef.current=null;
      if(videoRef.current)videoRef.current.srcObject=null;
    };
    const scan=async()=>{
      if(!active||!videoRef.current)return;
      try{
        const detector=new window.BarcodeDetector({formats:['qr_code']});
        const codes=await detector.detect(videoRef.current),raw=String(codes?.[0]?.rawValue||'').trim();
        if(raw){
          const found=rolls.find(r=>String(r.qr)===raw||String(r.rollCode).toUpperCase()===raw.toUpperCase());
          if(found){setScanResult(found);setCameraOpen(false);return;}
          setCameraError('QR مقروء لكن الرولو غير موجود في قاعدة البيانات: '+raw);
        }
      }catch(error){setCameraError('تعذرت قراءة QR: '+(error?.message||'خطأ غير معروف'));}
      if(active)cameraTimerRef.current=window.setTimeout(scan,250);
    };
    (async()=>{
      try{
        if(!navigator.mediaDevices?.getUserMedia)throw new Error('الكاميرا غير متاحة.');
        if(!('BarcodeDetector' in window))throw new Error('قارئ QR غير مدعوم. استعمل Chrome حديثاً على Android.');
        const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
        if(!active){stream.getTracks().forEach(track=>track.stop());return;}
        cameraStreamRef.current=stream;
        if(videoRef.current){videoRef.current.srcObject=stream;await videoRef.current.play();}
        scan();
      }catch(error){setCameraError(error?.message||'تعذر تشغيل الكاميرا.');}
    })();
    return()=>{active=false;stop();};
  },[cameraOpen,rolls]);
  const normalizeSearch=value=>String(value??'').normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').toLocaleLowerCase().replace(/[^a-z0-9\\u0600-\\u06ff]+/g,' ').trim();
  const nearWord=(query,word)=>{
    if(word.includes(query)||query.includes(word))return true;
    if(Math.abs(query.length-word.length)>1||query.length<6)return false;
    let i=0,j=0,edits=0;
    while(i<query.length&&j<word.length){if(query[i]===word[j]){i++;j++;continue;}edits++;if(edits>1)return false;if(query.length>word.length)i++;else if(word.length>query.length)j++;else{i++;j++;}}
    return edits+(query.length-i)+(word.length-j)<=1;
  };
  const filtered=useMemo(()=>rolls.filter(r=>{
    if(r.kind!==page)return false;
    const words=normalizeSearch([r.id,r.rollCode,r.qr,r.model,r.color,r.width,r.length,r.remaining,r.dessin,r.reference,r.nfc,r.location].join(' ')).split(' ');
    const terms=normalizeSearch(search).split(' ').filter(Boolean);
    return terms.every(term=>words.some(word=>nearWord(term,word)));
  }),[rolls,page,search]);
  const totals=filtered.reduce((a,r)=>({qty:a.qty+Number(r.remaining||0),count:a.count+1,warehouse:a.warehouse+(r.location==='warehouse'?1:0),shop:a.shop+(r.location==='shop'?1:0)}),{qty:0,count:0,warehouse:0,shop:0});
  const updateRoll=async(id,patch)=>{
    const dbPatch={};
    if(patch.remaining!==undefined)dbPatch.remaining_length_m=Number(patch.remaining);
    if(patch.location!==undefined)dbPatch.location=patch.location;
    if(patch.nfc!==undefined)dbPatch.nfc_tag_number=patch.nfc||null;
    if(patch.nfcUid!==undefined)dbPatch.nfc_uid=patch.nfcUid||null;
    const {data,error}=await supabase.from('moquette_rolls').update(dbPatch).eq('id',id).select('*').single();
    if(error){setMessage('فشل حفظ التعديل في قاعدة البيانات: '+error.message);return null;}
    const saved=mapDbRoll(data);
    setRolls(prev=>prev.map(r=>r.id===id?saved:r));
    setDetails(prev=>prev?.id===id?saved:prev);
    setScanResult(prev=>prev?.id===id?saved:prev);
    return saved;
  };
  const addRoll=async()=>{
    if(!isAdmin){setMessage('الإضافة متاحة للأدمين فقط.');return;}
    if(!draft.model.trim()||!draft.length||Number(draft.length)<=0){setMessage('أدخل الموديل والطول الصحيح على الأقل.');return;}
    const payload={kind:page,model:draft.model.trim(),color:draft.color.trim(),width_cm:Number(draft.width)||200,original_length_m:Number(draft.length),remaining_length_m:Number(draft.length),dessin:draft.dessin.trim(),product_reference:draft.reference.trim()||null,retail_price:null,wholesale_price:null,location:'warehouse'};
    const {data,error}=await supabase.from('moquette_rolls').insert(payload).select('*').single();
    if(error){setMessage('تعذرت إضافة الرولو إلى قاعدة البيانات: '+error.message);return;}
    setRolls(prev=>[mapDbRoll(data),...prev]);
    setDraft({kind:page,model:'',color:'',width:'200',length:'',dessin:'',reference:'',price:'',location:'warehouse'});
    setMessage('تمت إضافة الرولو وحفظه في قاعدة البيانات الرسمية.');
  };
  const doSale=async(r)=>{
    const amount=Number(sale[r.id]);
    if(!Number.isFinite(amount)||amount<=0||amount>Number(r.remaining)){setMessage('تحقق من الكمية المباعة.');return;}
    const left=Number((Number(r.remaining)-amount).toFixed(2));
    const saved=await updateRoll(r.id,{remaining:left});if(!saved)return;
    if(left===0)setMessage('اكتمل الرولو؛ بقي سجله محفوظاً وتحرر رقم NFC تلقائياً.');else setMessage('تم حفظ الكمية المتبقية في قاعدة البيانات.');
    setSale(prev=>({...prev,[r.id]:''}));
  };
  const transfer=async(r)=>{
    const tag=nfcChoice[r.id]||nfcs.find(t=>!rolls.some(x=>x.nfc===t&&x.remaining>0));
    if(!tag){setMessage('لا يوجد NFC تجريبي متاح.');return;}
    if(rolls.some(x=>x.nfc===tag&&x.id!==r.id&&x.remaining>0)){setMessage('هذا NFC مستعمل.');return;}
    const saved=await updateRoll(r.id,{location:'shop',nfc:tag,nfcUid:nfcUidDraft[r.id]||''});if(saved)setMessage('تم حفظ نقل الرولو وربط NFC في قاعدة البيانات.');
  };
  const printLabel=async(r)=>{
    if(!printerConnected||!printTspl){setMessage('الطابعة غير متصلة. اربط طابعة Bluetooth ثم أعد الطباعة.');return;}
    try{const settings={...(ticketSettings.ticket||{}),...(ticketSettings.ticketPrice||{})};await printTspl(makeRollTicketTspl(r,settings));setMessage('تم إرسال تيكي '+(r.rollCode||r.id)+' مباشرة إلى طابعة Bluetooth.');}
    catch(error){setMessage('تعذرت طباعة التيكي: '+(error?.message||'خطأ غير معروف'));}
  };
  const runSync=async()=>{
    setSyncLoading(true);
    try{
      const allProducts=[];
      for(let from=0;;from+=1000){
        const {data,error}=await supabase.from('products').select('id,product_ref,reference_1,name,current_quantity').order('product_ref',{ascending:true}).range(from,from+999);
        if(error)throw error;
        allProducts.push(...(data||[]));
        if(!data||data.length<1000)break;
      }
      const norm=value=>String(value??'').trim().toLocaleUpperCase();
      const relevantProducts=allProducts.filter(p=>{
        const name=norm(p.name),ref=norm(p.product_ref);
        return name.includes('MOQUETTE')||name.includes('MOSQ')||name.startsWith('MQT')||name.startsWith('MSQ')||ref.startsWith('MQT')||ref.startsWith('MSQ')||ref.startsWith('MOQ')||ref.startsWith('MOS')||ref.startsWith('TAPMOS');
      });
      const cleanModel=value=>norm(value).replace(/^(MQT|MSQ|MOQUETTE|TAPIS MOSQUEE|TAPIS MOSQUE)\s*/,'').replace(/[^A-Z0-9]/g,'');
      const kindOf=product=>{const n=norm(product.name),r=norm(product.product_ref);return n.includes('MSQ')||n.includes('MOSQ')||n.includes('MOSQUE')||r.startsWith('MSQ')||r.startsWith('MOS')||r.startsWith('TAPMOS')?'MSQ':'MQT';};
      const grouped=new Map();
      (rolls||[]).filter(r=>Number(r.remaining)>0).forEach(r=>{
        const model=String(r.model||'موديل غير محدد').trim(),key=r.kind+'|'+cleanModel(model);
        const old=grouped.get(key)||{key,kind:r.kind,model,rollArea:0,rollCount:0,rolls:[]};
        old.rollArea+=Number(r.remaining||0)*(Number(r.width||0)/100);old.rollCount+=1;old.rolls.push(r.rollCode);grouped.set(key,old);
      });
      const rows=[],matchedProducts=new Set();
      for(const item of grouped.values()){
        const product=relevantProducts.find(p=>kindOf(p)===item.kind&&cleanModel(p.name).includes(cleanModel(item.model)))||null;
        if(product)matchedProducts.add(product.id);
        const stock=product?Number(product.current_quantity||0):null,difference=product?Number((item.rollArea-stock).toFixed(2)):null;
        rows.push({id:'roll:'+item.key,kind:item.kind,model:item.model,reference:product?.product_ref||'مطابقة باسم الموديل',rollArea:Number(item.rollArea.toFixed(2)),stockArea:stock,difference,rollCount:item.rollCount,status:!product?'لم يُعثر على نفس الموديل في Tous les produits':Math.abs(difference)<0.01?'مطابق':difference>0?'الرولات أكثر':'كمية Tous les produits أكثر'});
      }
      relevantProducts.forEach(product=>{
        if(matchedProducts.has(product.id))return;
        const kind=kindOf(product),model=String(product.name||'').trim();if(!model)return;
        const stock=Number(product.current_quantity||0);
        rows.push({id:'product:'+product.id,kind,model,reference:product.product_ref||'—',rollArea:0,stockArea:stock,difference:Number((-stock).toFixed(2)),rollCount:0,status:'لا توجد رولات مسجلة لهذا المنتج'});
      });
      rows.sort((a,b)=>a.kind.localeCompare(b.kind)||a.model.localeCompare(b.model,'fr'));
      setSyncRows(rows);
      setSyncLastAt(new Date().toLocaleString('fr-FR'));
      setMessage('تم تحديث مقارنة الرولات مع Tous les produits. المقارنة للقراءة فقط ولم يتم تعديل المخزون العام.');
    }catch(error){
      setMessage('تعذرت المزامنة: '+(error?.message||'خطأ غير معروف'));
    }finally{setSyncLoading(false);}
  };
  useEffect(()=>{
    if(loadingRolls)return;
    runSync();
  },[rolls,loadingRolls]);
  useEffect(()=>{
    const channel=supabase.channel('moquette-products-sync')
      .on('postgres_changes',{event:'*',schema:'public',table:'products'},()=>runSync())
      .subscribe();
    return()=>{supabase.removeChannel(channel);};
  },[rolls]);
  const nav=[['MQT','موكات MQT'],['MSQ','موكيت المساجد MSQ'],['diff','فروقات المزامنة'],['settings','الإعدادات']];
  const label=(r)=>r.kind==='MQT'?'موكات':'موكيت المساجد';
  return <section style={{paddingBottom:20,color:'var(--ls-text,inherit)'}}>
    <div style={{...css.panel,background:'rgba(245,158,11,.08)',borderColor:'#d6a64a'}}>
      <strong>إدارة رولات الموكيت MQT / MSQ</strong>
      <div style={css.muted}>قاعدة بيانات رسمية مستقلة للرولات والحركات؛ لا تعدّل كميات Tous les produits تلقائياً.</div>
      <div style={{marginTop:8,fontSize:13}}>{message}</div>
    </div>
    <div style={{display:'flex',gap:7,flexWrap:'wrap',marginBottom:14}}>
      {nav.map(([id,title])=><button key={id} type="button" onClick={()=>{setPage(id);setSearch('');setDetails(null);}} style={page===id?css.button:css.secondary}>{title}</button>)}
    </div>
    {(page==='MQT'||page==='MSQ')&&<>
      <div style={{...css.panel,padding:8,marginBottom:8}}>
        <div style={{display:'flex',alignItems:'center',gap:7,flexWrap:'nowrap',overflowX:'auto',whiteSpace:'nowrap',paddingBottom:2}}>
          <input style={{...css.field,minHeight:36,height:36,minWidth:190,flex:'1 1 230px',padding:'6px 9px'}} value={search} onChange={e=>setSearch(e.target.value)} placeholder="بحث بالموديل، اللون، المرجع، dessin، NFC..." />
          <button type="button" style={{...css.secondary,minHeight:36,height:36,padding:'6px 9px',flex:'0 0 auto'}} onClick={()=>{setCameraError('');setCameraOpen(true);}}>📷 سكان QR</button>
          <span style={{...css.muted,border:'1px solid var(--ls-border,#dbe3ec)',borderRadius:8,padding:'7px 9px',flex:'0 0 auto'}}>الرولات: <b>{totals.count}</b></span>
          <span style={{...css.muted,border:'1px solid var(--ls-border,#dbe3ec)',borderRadius:8,padding:'7px 9px',flex:'0 0 auto'}}>المتبقي: <b>{fmt(totals.qty)} م</b></span>
          <span style={{...css.muted,border:'1px solid var(--ls-border,#dbe3ec)',borderRadius:8,padding:'7px 9px',flex:'0 0 auto'}}>المخزن: <b>{totals.warehouse}</b></span>
          <span style={{...css.muted,border:'1px solid var(--ls-border,#dbe3ec)',borderRadius:8,padding:'7px 9px',flex:'0 0 auto'}}>المحل: <b>{totals.shop}</b></span>
          <span style={{...css.muted,border:'1px solid var(--ls-border,#dbe3ec)',borderRadius:8,padding:'7px 9px',flex:'0 0 auto'}}>الطابعة: <b>{printerConnected?'متصلة':'غير متصلة'}</b></span>
          {!printerConnected&&<button type="button" style={{...css.secondary,minHeight:36,height:36,padding:'6px 9px',flex:'0 0 auto'}} onClick={onConnectPrinter}>ربط</button>}
        </div>
      </div>
      {loadingRolls&&<div style={{...css.muted,padding:'4px 2px'}}>جاري تحميل الرولات من قاعدة البيانات…</div>}
      {cameraOpen&&<div style={css.panel}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8}}><strong>مسح QR الرولو بالكاميرا</strong><button type="button" style={css.secondary} onClick={()=>setCameraOpen(false)}>إغلاق</button></div>
        <video ref={videoRef} playsInline muted style={{width:'100%',maxHeight:300,marginTop:10,background:'#111',borderRadius:10}} />
        {cameraError&&<p style={{color:'#b42318'}}>{cameraError}</p>}
      </div>}
      {scanResult&&<div style={css.panel}>
        <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'center'}}><strong>الرولو المقروء: {scanResult.rollCode}</strong><button type="button" style={css.secondary} onClick={()=>setScanResult(null)}>إغلاق</button></div>
        <p><b>{scanResult.model}</b><br/>اللون: {scanResult.color}</p><p>الطول المتبقي: <b>{fmt(scanResult.remaining)} m</b></p>
        <p>الموقع: <b>{scanResult.location==='shop'?'المحل':'المخزن'}</b> · NFC: <b>{scanResult.nfc||'غير مربوط'}</b></p>
        <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button type="button" style={css.button} onClick={()=>printLabel(scanResult)} disabled={!printerConnected}>طباعة QR مباشرة عبر Bluetooth</button>{!printerConnected&&<button type="button" style={css.secondary} onClick={onConnectPrinter}>ربط طابعة Bluetooth</button>}</div>
      </div>}
      <div style={{...css.panel,overflowX:'auto'}}>
        <h3 style={{marginTop:0}}>قائمة الرولات</h3>
        <table className="ls-table" style={{width:'100%',minWidth:650,borderCollapse:'collapse'}}>
          <thead><tr>{['الموديل / اللون','الطول المتبقي','الموقع','رقم NFC','العمليات'].map(x=><th key={x} style={{textAlign:'right',padding:9,borderBottom:'1px solid var(--ls-border,#ddd)'}}>{x}</th>)}</tr></thead>
          <tbody>{(()=>{
            const ordered=[...filtered].sort((a,b)=>(a.model+'|'+a.color).localeCompare(b.model+'|'+b.color)||a.id.localeCompare(b.id));
            const counts=ordered.reduce((acc,r)=>{const key=(r.model||'').trim().toLocaleUpperCase()+'|'+(r.color||'').trim().toLocaleUpperCase();acc[key]=(acc[key]||0)+1;return acc;},{});
            const seen={};
            return ordered.map(r=>{
              const key=(r.model||'').trim().toLocaleUpperCase()+'|'+(r.color||'').trim().toLocaleUpperCase();
              const first=!seen[key];seen[key]=true;
              return <tr key={r.id}>
                {first&&<td rowSpan={counts[key]} style={{padding:10,verticalAlign:'middle',textAlign:'center',borderBottom:'1px solid var(--ls-border,#ddd)',borderLeft:'1px solid var(--ls-border,#ddd)'}}><b>{r.model}</b><br/><small>{r.color}</small></td>}
                <td style={{padding:9,borderBottom:'1px solid var(--ls-border,#ddd)'}}>{fmt(r.remaining)} m</td>
                <td style={{padding:9,borderBottom:'1px solid var(--ls-border,#ddd)'}}>{r.location==='shop'?'المحل':'المخزن'}</td>
                <td style={{padding:9,borderBottom:'1px solid var(--ls-border,#ddd)'}}>{r.nfc||'—'}</td>
                <td style={{padding:9,minWidth:180,borderBottom:'1px solid var(--ls-border,#ddd)'}}>
                  <div style={{display:'flex',gap:5,flexWrap:'wrap'}}>
                    <button style={css.secondary} onClick={()=>setDetails(r)}>تفاصيل / QR</button>
                    <button style={css.secondary} onClick={()=>printLabel(r)}>طباعة QR</button>
                  </div>
                </td>
              </tr>;
            });
          })()}</tbody>
        </table>
        {!filtered.length&&<p style={css.muted}>لا توجد رولات بعد. أضف أول رولو من القسم الموجود أسفل الجدول.</p>}
      </div>
      {isAdmin&&<div style={css.panel}>
        <h3 style={{marginTop:0}}>عمليات الرولات</h3>
        <div style={{display:'grid',gap:8}}>
          <div style={{border:'1px solid var(--ls-border,#dbe3ec)',borderRadius:10,overflow:'hidden'}}>
            <button type="button" style={{...css.secondary,width:'100%',textAlign:'right',fontWeight:800}} onClick={()=>setActionOpen(actionOpen==='purchase'?'':'purchase')}>＋ شراء رولو {actionOpen==='purchase'?'－':'＋'}</button>
            {actionOpen==='purchase'&&<div style={{padding:12,display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:8}}>
              <input style={css.field} placeholder="الموديل" value={draft.model} onChange={e=>setDraft({...draft,model:e.target.value})}/>
              <input style={css.field} placeholder="اللون" value={draft.color} onChange={e=>setDraft({...draft,color:e.target.value})}/>
              <input style={css.field} placeholder="العرض cm" type="number" value={draft.width} onChange={e=>setDraft({...draft,width:e.target.value})}/>
              <input style={css.field} placeholder="الطول m" type="number" value={draft.length} onChange={e=>setDraft({...draft,length:e.target.value})}/>
              <input style={css.field} placeholder="Dessin (اختياري)" value={draft.dessin} onChange={e=>setDraft({...draft,dessin:e.target.value})}/>
              <input style={css.field} placeholder="Référence (اختياري)" value={draft.reference} onChange={e=>setDraft({...draft,reference:e.target.value})}/>
              <button style={css.button} onClick={addRoll}>تأكيد شراء وإضافة الرولو</button>
            </div>}
          </div>
          <div style={{border:'1px solid var(--ls-border,#dbe3ec)',borderRadius:10,overflow:'hidden'}}>
            <button type="button" style={{...css.secondary,width:'100%',textAlign:'right',fontWeight:800}} onClick={()=>setActionOpen(actionOpen==='sale'?'':'sale')}>− بيع رولو {actionOpen==='sale'?'－':'＋'}</button>
            {actionOpen==='sale'&&<div style={{padding:12,display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:8}}>
              <select style={css.field} value={saleRollId} onChange={e=>setSaleRollId(e.target.value)}><option value="">اختر الرولو المراد بيعه</option>{rolls.filter(r=>r.kind===page&&r.remaining>0).map(r=><option key={r.id} value={r.id}>{r.rollCode} — {r.model} / {r.color} — {fmt(r.remaining)} م</option>)}</select>
              <input style={css.field} type="number" min="0.01" step="0.01" placeholder="الكمية المباعة بالمتر" value={saleAmount} onChange={e=>setSaleAmount(e.target.value)}/>
              <button style={css.button} onClick={async()=>{const r=rolls.find(x=>x.id===saleRollId);if(!r){setMessage('اختر الرولو أولاً.');return;}const amount=Number(saleAmount);if(!Number.isFinite(amount)||amount<=0||amount>r.remaining){setMessage('تحقق من الكمية المباعة.');return;}const left=Number((r.remaining-amount).toFixed(2));const saved=await updateRoll(r.id,{remaining:left});if(saved){setMessage(left===0?'تم بيع كامل الرولو وتحرير NFC تلقائياً.':'تم تسجيل البيع وتحديث الطول المتبقي.');setSaleAmount('');setSaleRollId('');}}}>تأكيد البيع</button>
            </div>}
          </div>
          <div style={{border:'1px solid var(--ls-border,#dbe3ec)',borderRadius:10,overflow:'hidden'}}>
            <button type="button" style={{...css.secondary,width:'100%',textAlign:'right',fontWeight:800}} onClick={()=>setActionOpen(actionOpen==='transfer'?'':'transfer')}>⇄ تحويل رولو {actionOpen==='transfer'?'－':'＋'}</button>
            {actionOpen==='transfer'&&<div style={{padding:12,display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:8}}>
              <select style={css.field} value={transferRollId} onChange={e=>setTransferRollId(e.target.value)}><option value="">اختر الرولو المراد تحويله</option>{rolls.filter(r=>r.kind===page&&r.remaining>0).map(r=><option key={r.id} value={r.id}>{r.rollCode} — {r.model} / {r.color} — {r.location==='shop'?'المحل':'المخزن'}</option>)}</select>
              <select style={css.field} value={transferLocation} onChange={e=>setTransferLocation(e.target.value)}><option value="shop">تحويل إلى المحل</option><option value="warehouse">تحويل إلى المخزن</option></select>
              {transferLocation==='shop'&&<><select style={css.field} value={transferTag} onChange={e=>setTransferTag(e.target.value)}><option value="">اختر رقم NFC</option>{nfcs.filter(t=>!rolls.some(r=>r.nfc===t&&r.id!==transferRollId&&r.remaining>0)).map(t=><option key={t} value={t}>{t}</option>)}</select><input style={css.field} placeholder="NFC UID (اختياري)" value={transferUid} onChange={e=>setTransferUid(e.target.value)}/></>}
              <button style={css.button} onClick={async()=>{const r=rolls.find(x=>x.id===transferRollId);if(!r){setMessage('اختر الرولو أولاً.');return;}if(transferLocation==='shop'&&!transferTag){setMessage('اختر رقم NFC لتحويل الرولو إلى المحل.');return;}const saved=await updateRoll(r.id,{location:transferLocation,nfc:transferLocation==='shop'?transferTag:'',nfcUid:transferLocation==='shop'?transferUid:''});if(saved){setMessage(transferLocation==='shop'?'تم تحويل الرولو إلى المحل وربط NFC.':'تم إرجاع الرولو إلى المخزن وتحرير NFC.');setTransferRollId('');setTransferTag('');setTransferUid('');}}}>تأكيد التحويل</button>
            </div>}
          </div>
        </div>
      </div>}
      {details&&<div style={css.panel}>
        <div style={{display:'flex',justifyContent:'space-between',gap:10}}><h3 style={{marginTop:0}}>تفاصيل الرولو {details.rollCode}</h3><button style={css.secondary} onClick={()=>setDetails(null)}>إغلاق</button></div>
        <div style={{display:'flex',gap:18,alignItems:'center',flexWrap:'wrap'}}>
          {makeQr&&<img alt="QR unique du rouleau" src={makeQr(details.qr)} style={{width:150,height:150,imageRendering:'pixelated'}}/>}
          <div><b>{details.model}</b><p>اللون: {details.color}</p><p>النوع: {label(details)} · العرض: {details.width} cm</p><p>الطول الأصلي: {details.length} m · المتبقي: {details.remaining} m</p><p>Dessin: {details.dessin} · المرجع: {details.reference}</p><p>الموقع: {details.location==='shop'?'المحل':'المخزن'} · NFC: {details.nfc||'غير مربوط'} · UID: {details.nfcUid||'—'}</p><p>السعر المطبق على التيكي: {fmt(details.kind==='MQT'?(details.retailPrice??details.price):(details.wholesalePrice??details.price))} DA</p><p>QR: {details.qr}</p></div>
        </div>
        <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center',marginTop:12}}>
          <button type="button" style={css.button} onClick={()=>printLabel(details)} disabled={!printerConnected}>طباعة QR مباشرة عبر Bluetooth</button>
          {!printerConnected&&<button type="button" style={css.secondary} onClick={onConnectPrinter}>ربط طابعة Bluetooth</button>}
          {isAdmin&&details.location==='warehouse'&&<><select style={{...css.field,width:110}} value={nfcChoice[details.id]||''} onChange={e=>setNfcChoice({...nfcChoice,[details.id]:e.target.value})}><option value="">اختر NFC</option>{nfcs.filter(t=>!rolls.some(x=>x.nfc===t&&x.id!==details.id&&x.remaining>0)).map(t=><option key={t}>{t}</option>)}</select><input style={{...css.field,width:160}} placeholder="NFC UID (اختياري)" value={nfcUidDraft[details.id]??details.nfcUid??''} onChange={e=>setNfcUidDraft({...nfcUidDraft,[details.id]:e.target.value})}/><button type="button" style={css.secondary} onClick={()=>transfer(details)}>نقل للمحل وربط NFC</button></>}
          {isAdmin&&<><input style={{...css.field,width:120}} type="number" min="0.01" step="0.01" placeholder="بيع بالمتر" value={sale[details.id]||''} onChange={e=>setSale({...sale,[details.id]:e.target.value})}/><button type="button" style={css.secondary} onClick={()=>doSale(details)}>تأكيد البيع</button></>}
        </div>
      </div>}
    </>}
    {page==='diff'&&<div style={css.panel}>
      <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'center',flexWrap:'wrap'}}><h2 style={{margin:0}}>مزامنة ومقارنة المخزون</h2><button type="button" style={css.button} onClick={runSync} disabled={syncLoading}>{syncLoading?'جاري التحديث…':'⟳ مزامنة الآن'}</button></div>
      <p style={css.muted}>المطابقة حسب اسم الموديل فقط، مع جمع كل الألوان والرسومات والرولات التابعة له. MQT وMSQ منفصلان. مساحة الرولات = مجموع (الطول المتبقي × العرض بالمتر). المزامنة للمقارنة وإظهار الفروقات فقط ولا تغيّر كميات Tous les produits.</p>
      {syncLastAt&&<p style={css.muted}>آخر تحديث: {syncLastAt}</p>}
      <div style={{overflowX:'auto'}}>
      <table style={{width:'100%',borderCollapse:'collapse',minWidth:700}}><thead><tr>{['النوع','المنتج / الموديل','المرجع','مساحة الرولات م²','كمية Tous les produits م²','الفرق م²','الحالة'].map(x=><th key={x} style={{textAlign:'right',padding:9,borderBottom:'1px solid var(--ls-border,#ddd)'}}>{x}</th>)}</tr></thead><tbody>{syncRows.map(row=><tr key={row.id}><td style={{padding:9}}>{row.kind}</td><td style={{padding:9}}>{row.model}</td><td style={{padding:9}}>{row.reference}</td><td style={{padding:9}}>{fmt(row.rollArea)}</td><td style={{padding:9}}>{row.stockArea==null?'—':fmt(row.stockArea)}</td><td style={{padding:9,color:row.difference>0?'#15803d':row.difference<0?'#dc2626':'inherit'}}>{row.difference==null?'—':(row.difference>0?'+':'')+fmt(row.difference)}</td><td style={{padding:9}}>{row.status}</td></tr>)}</tbody></table>
      </div>
      {!syncRows.length&&!syncLoading&&<p style={css.muted}>لا توجد نتائج للمقارنة حالياً. أضف الرولات الحقيقية واربط كل رولو بمرجع المنتج الموجود في Tous les produits.</p>}
    </div>}
    {page==='settings'&&<div style={css.panel}>
      <h2 style={{marginTop:0}}>إعدادات إدارة الرولات</h2>
      <h3>إعدادات التيكي المشتركة</h3><p style={css.muted}>تُقرأ إعدادات Ticket Imprimé المحفوظة في Inventaire فقط، دون تعديلها من هذه الصفحة.</p>
      <p><b>المقاس:</b> {ticketSettings.ticketPrice?.paperWidth||100} × {ticketSettings.ticketPrice?.paperHeight||60} mm</p>
      <p style={css.muted}>الطابعة: {printerConnected?'متصلة':'غير متصلة'}</p>{!printerConnected&&<button type="button" style={css.secondary} onClick={onConnectPrinter}>ربط طابعة Bluetooth</button>}
      <h3>سجل بطاقات NFC</h3>
      <p style={css.muted}>الأرقام A1 إلى C9 مشتركة بين MQT وMSQ. يظهر UID الحقيقي بعد ربط البطاقة برولو؛ ويُحرر الرقم تلقائياً عند نفاد الرولو.</p>
      <div style={{overflowX:'auto'}}>
        <table style={{width:'100%',borderCollapse:'collapse',minWidth:520}}>
          <thead><tr>{['رقم NFC','UID تجريبي','الرولو المرتبط','الموديل','الحالة'].map(x=><th style={{textAlign:'right',padding:9,borderBottom:'1px solid var(--ls-border,#ddd)'}}>{x}</th>)}</tr></thead>
          <tbody>{nfcs.map(tag=>{const linked=rolls.find(r=>r.nfc===tag&&r.remaining>0);return <tr key={tag}><td style={{padding:9,fontWeight:700}}>{tag}</td><td style={{padding:9,fontFamily:'monospace'}}>{linked?.nfcUid||'—'}</td><td style={{padding:9}}>{linked?.rollCode||'غير مربوط'}</td><td style={{padding:9}}>{linked?linked.model+' — '+linked.color:'—'}</td><td style={{padding:9}}>{linked?'مربوط':'متاح'}</td></tr>})}</tbody>
        </table>
      </div>
      <p style={css.muted}>العرض متاح للمستخدمين النشطين. إضافة الرولات وبيعها ونقلها وتعديل ربط NFC متاح للأدمين فقط.</p><p style={css.muted}>سجل الحركات محفوظ تلقائياً في قاعدة البيانات.</p>
    </div>}
  </section>;
}
