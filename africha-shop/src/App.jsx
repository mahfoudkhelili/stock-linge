import { useEffect, useMemo, useState } from 'react';
import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = url && anon ? createClient(url, anon) : null;
const stages = [
  ['pending', 'بانتظار الموافقة', 'تم استلام طلبك ونراجع تفاصيله'],
  ['preparing', 'قيد التجهيز', 'نحضّر القطع لإرسالها إلى الورشة'],
  ['sent', 'تم الإرسال إلى الورشة', 'السجاد موجود حالياً في الورشة'],
  ['ready', 'الطلبية جاهزة', 'رجع السجاد إلى المحل وأصبح جاهزاً للاستلام'],
  ['delivered', 'تم تسليم الطلبية', 'تم تسليم جميع قطع الطلبية']
];
const fmt = (v) => v ? new Date(v).toLocaleString('ar-DZ') : '—';

function Brand() {
  return <div className="brand"><div className="brand-mark">A</div><div><b>AFRICHA SHOP</b><small>خدمة طلب ومتابعة السجاد</small></div></div>;
}
function Customer({ onTrack }) {
  const [form, setForm] = useState({name:'',phone:'',phone2:'',description:'',count:1,tagNumbers:[],tagModels:{},notes:''});
  const [tags,setTags] = useState([]);
  const [busy,setBusy] = useState(false);
  const [result,setResult] = useState(null);
  const [error,setError] = useState('');
  useEffect(() => {
    if (!supabase) return;
    supabase.rpc('shop_available_tags').then(({data,error}) => {
      if (error) setError('تعذر تحميل الطاغات المتاحة حالياً.');
      else setTags(data || []);
    });
  },[]);
  const available = useMemo(() => tags.map(x => Number(x.tag_number)),[tags]);
  const set = (k,v) => setForm(p => ({...p,[k]:v}));
  const count = Math.max(1,Math.min(20,Number(form.count)||1));
  const chooseCount = (v) => setForm(p => { const tagNumbers=p.tagNumbers.slice(0,Number(v)); const keep=new Set(tagNumbers.map(String)); return {...p,count:Number(v),tagNumbers,tagModels:Object.fromEntries(Object.entries(p.tagModels||{}).filter(([key])=>keep.has(key)))}; });
  const toggleTag = (n) => setForm(p => { const exists=p.tagNumbers.includes(n); if(exists)return {...p,tagNumbers:p.tagNumbers.filter(x=>x!==n)}; if(p.tagNumbers.length>=count)return p; return {...p,tagNumbers:p.tagNumbers.concat(n)}; });
  const setTagModel = (n,value) => setForm(p=>({...p,tagModels:{...(p.tagModels||{}),[n]:value}}));
  async function submit(e) {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      if (!supabase) throw new Error('الموقع لم يتم ربطه بقاعدة البيانات بعد.');
      if (form.tagNumbers.length !== count) throw new Error('اختَر رقم طاغ لكل قطعة.');
      const {data,error} = await supabase.rpc('shop_create_order', {
        p_client_name:form.name.trim(), p_phone:form.phone.trim() || '', p_phone2:form.phone2.trim() || null,
        p_description:form.description.trim(), p_notes:form.notes.trim() || null, p_tag_numbers:form.tagNumbers,
        p_tag_details:form.tagNumbers.map(tag_number=>({tag_number,model:String(form.tagModels?.[tag_number]||'').trim()}))
      });
      if (error) throw error;
      setResult(data);
    } catch(e) { setError(e.message || 'لم نتمكن من تسجيل الطلبية.'); }
    finally { setBusy(false); }
  }
  if (result) { const link = window.location.origin + '/?track=' + result.tracking_token; return <section className="success-panel"><div className="success-icon">✓</div><h2>تم إرسال طلبك بنجاح</h2><p>احتفظ بهذا الرابط للعودة إلى حالة الطلبية في أي وقت.</p><div className="tracking-code">{result.order_code}</div><button className="primary" onClick={()=>onTrack(result.tracking_token)}>متابعة الطلبية</button><button className="quiet" onClick={()=>navigator.clipboard?.writeText(link)}>نسخ رابط التتبع</button><button className="quiet" onClick={()=>{setResult(null);setForm({name:'',phone:'',phone2:'',description:'',count:1,tagNumbers:[],tagModels:{},notes:''})}}>تسجيل طلبية أخرى</button></section>; }
  return <form className="panel form-panel" onSubmit={submit}>
    <div className="section-heading"><div><span className="eyebrow">طلب جديد</span><h1>سجّل طلبية السجاد</h1><p>عمّر المعلومات واختَر أرقام الطاغات المتاحة.</p></div><div className="step-pill">01 / 03</div></div>
    <div className="form-grid">
      <label>اسم ولقب الزبون<input required value={form.name} onChange={e=>set('name',e.target.value)} placeholder="الاسم الكامل"/></label>
      <label>رقم الهاتف <small>اختياري</small><input inputMode="tel" value={form.phone} onChange={e=>set('phone',e.target.value)} placeholder="05xxxxxxxx"/></label>
      <label>رقم هاتف إضافي <small>اختياري</small><input inputMode="tel" value={form.phone2} onChange={e=>set('phone2',e.target.value)} placeholder="رقم آخر للتواصل"/></label>
      <label>وصف الطلبية<input required value={form.description} onChange={e=>set('description',e.target.value)} placeholder="مثال: 3 زرابي"/></label>
      <label>عدد قطع السجاد<select value={form.count} onChange={e=>chooseCount(e.target.value)}>{Array.from({length:20},(_,i)=><option key={i+1} value={i+1}>{i+1} {i===0?'قطعة':'قطع'}</option>)}</select></label>
      <label className="full">ملاحظات إضافية <small>اختياري</small><textarea rows="2" value={form.notes} onChange={e=>set('notes',e.target.value)} placeholder="أي تفاصيل نحتاج نعرفوها..."/></label>
    </div>
    <div className="tag-section"><div className="tag-title"><div><b>اختيار الطاغات</b><p>اختَر {count} أرقام — كل رقم يخص قطعة واحدة.</p></div><span>{form.tagNumbers.length} / {count}</span></div>
      <div className="tag-grid">{available.length ? available.map(n=><button type="button" key={n} onClick={()=>toggleTag(n)} className={form.tagNumbers.includes(n)?'tag selected':'tag'}>#{n}{form.tagNumbers.includes(n)&&<i>✓</i>}</button>) : <div className="empty-tags">{supabase?'لا توجد طاغات متاحة حالياً.':'بانتظار ربط قاعدة البيانات لعرض الطاغات المتاحة.'}</div>}</div>
      {form.tagNumbers.length>0&&<div className="tag-details">{form.tagNumbers.map(n=><label className="tag-detail" key={n}><b>تفاصيل القطعة — Tag #{n}</b><input value={form.tagModels?.[n]||''} onChange={e=>setTagModel(n,e.target.value)} placeholder="مثال: Nomade 1.5 أو 2.5 × 4"/><small>اختياري — اكتب موديل أو قياسات هذه القطعة</small></label>)}</div>}
    </div>
    {error&&<div className="error">{error}</div>}
    <button className="primary wide" disabled={busy}>{busy?'جارٍ تسجيل الطلبية...':'تأكيد وإرسال الطلبية'}</button>
    <p className="privacy-note">أرقام الطاغات المختارة تُحجز عند نجاح التسجيل ولا تظهر لزبون آخر.</p>
  </form>;
}
function Tracking({token,onBack}) {
  const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
  useEffect(()=>{let live=true; async function load(){if(!supabase){setError('التتبع غير متاح قبل ربط قاعدة البيانات.');setLoading(false);return;} const {data,error}=await supabase.rpc('shop_track_order',{p_tracking_token:token}); if(!live)return; if(error||!data){setError('رابط التتبع غير صحيح أو لم يعد متاحاً.');}else setData(data);setLoading(false);}load();return()=>{live=false}},[token]);
  return <section className="panel tracking-panel"><button className="back" onClick={onBack}>← رجوع</button>{loading?<p>جارٍ تحميل معلومات الطلبية...</p>:error?<div className="error">{error}</div>:<><span className="eyebrow">تتبع الطلبية</span><h1>{data.description || data.order_code}</h1><p className="muted">رقم الطلبية: {data.order_code} · {data.items_count} قطع</p><div className="timeline">{stages.map(([key,title,desc],i)=>{const current=stages.findIndex(s=>s[0]===data.status);const done=i<=current;return <div className={'timeline-row '+(done?'done':'')} key={key}><div className="timeline-dot">{done?'✓':i+1}</div><div><b>{title}</b><p>{desc}</p>{data.stage_dates?.[key]&&<small>{fmt(data.stage_dates[key])}</small>}</div></div>})}</div><p className="updated">آخر تحديث: {fmt(data.updated_at)}</p></>}</section>;
}
function Admin() {
  const [session,setSession]=useState(null),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[orders,setOrders]=useState([]),[tab,setTab]=useState('all'),[error,setError]=useState('');
  useEffect(()=>{if(!supabase)return;supabase.auth.getSession().then(({data})=>setSession(data.session));const {data:{subscription}}=supabase.auth.onAuthStateChange((_e,s)=>setSession(s));return()=>subscription.unsubscribe()},[]);
  async function load(){if(!supabase||!session)return;const {data,error}=await supabase.rpc('shop_admin_orders');if(error)setError(error.message);else setOrders(data||[])}
  useEffect(()=>{load()},[session]);
  async function login(e){e.preventDefault();setError('');const {data,error}=await supabase.auth.signInWithPassword({email,password});if(error)setError(error.message);else setSession(data.session)}
  async function changeStatus(id,status){const {error}=await supabase.rpc('shop_admin_set_status',{p_order_id:id,p_status:status});if(error)setError(error.message);else load()}
  async function markDelivered(id,tag){const {error}=await supabase.rpc('shop_admin_mark_tag_delivered',{p_order_id:id,p_tag_number:tag});if(error)setError(error.message);else load()}
  if(!session)return <form className="panel login-panel" onSubmit={login}><span className="eyebrow">دخول آمن</span><h1>لوحة الإدارة</h1><p>الدخول مخصص لفريق Africha Shop.</p><label>البريد الإلكتروني<input type="email" required value={email} onChange={e=>setEmail(e.target.value)}/></label><label>كلمة المرور<input type="password" required value={password} onChange={e=>setPassword(e.target.value)}/></label>{error&&<div className="error">{error}</div>}<button className="primary wide">تسجيل الدخول</button></form>;
  const counts=stages.map(([s,t])=>({status:s,title:t,count:orders.filter(o=>o.status===s).length}));
  const filtered=tab==='all'?orders:orders.filter(o=>o.status===tab);
  return <div className="admin"><div className="admin-head"><div><span className="eyebrow">مركز التسيير</span><h1>لوحة تحكم الطلبات</h1></div><button className="quiet" onClick={()=>supabase.auth.signOut()}>خروج</button></div>
    <div className="stats">{[{label:'إجمالي الطلبيات',value:orders.length},...counts.map(x=>({label:x.title,value:x.count}))].map(x=><div className="stat" key={x.label}><small>{x.label}</small><b>{x.value}</b></div>)}</div>
    <div className="panel"><div className="tabs"><button className={tab==='all'?'active':''} onClick={()=>setTab('all')}>الكل</button>{stages.map(([s,t])=><button className={tab===s?'active':''} key={s} onClick={()=>setTab(s)}>{t}</button>)}</div>
      <div className="orders">{filtered.map(o=><article className="order" key={o.id}><div><b>{o.description||o.order_code}</b><p>{o.client_name} · {o.phone}</p><small>{o.order_code} · {o.items_count} قطع · تم تسليم {o.delivered_count||0} · {fmt(o.created_at)}</small><div className="order-tags">{(o.tags||[]).map(t=><span key={t.tag_number} className={t.delivered?'tag-state delivered':'tag-state'}>طاغ #{t.tag_number} {t.delivered?'✓':<button onClick={()=>markDelivered(o.id,t.tag_number)}>تأكيد التسليم</button>}</span>)}</div></div><select value={o.status} onChange={e=>changeStatus(o.id,e.target.value)}>{stages.map(([s,t])=><option key={s} value={s}>{t}</option>)}</select></article>)}{!filtered.length&&<p className="muted">لا توجد طلبيات في هذا القسم.</p>}</div>
    </div>{error&&<div className="error">{error}</div>}</div>;
}
export default function App(){
 const [mode,setMode]=useState('customer'),[tracking,setTracking]=useState(null);
 const initialToken = new URLSearchParams(window.location.search).get('track');
 useEffect(()=>{if(initialToken){setTracking(initialToken);setMode('track')}},[]);
 const isAdmin=window.location.pathname.startsWith('/admin');
 return <div className="app-shell"><header><Brand/><nav>{!isAdmin&&<><button className={mode==='customer'?'nav-active':''} onClick={()=>{setMode('customer');setTracking(null)}}>طلب جديد</button><button className={mode==='track'?'nav-active':''} onClick={()=>{setMode('track');setTracking('')}}>تتبع طلبية</button></>}</nav></header><main>{isAdmin?<Admin/>:tracking?<Tracking token={tracking} onBack={()=>setTracking(null)}/>:mode==='track'?<TrackLookup onTrack={setTracking}/>:<Customer onTrack={setTracking}/>}</main><footer>© AFRICHA SHOP <span>نعتنيو بسجادكم</span></footer></div>;
}
function TrackLookup({onTrack}){
 const [phone,setPhone]=useState(''),[token,setToken]=useState(''),[orders,setOrders]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function find(e){e.preventDefault();setBusy(true);setError('');setOrders([]);try{if(!supabase)throw new Error('التتبع غير متاح حالياً.');const {data,error}=await supabase.rpc('shop_find_orders_by_phone',{p_phone:phone.trim()});if(error)throw error;if(!data?.length)setError('ما لقيناش طلبيات بهذا الرقم.');else setOrders(data);}catch(e){setError(e.message||'تعذر البحث.')}finally{setBusy(false)}}
 return <div className="panel login-panel"><span className="eyebrow">متابعة الطلب</span><h1>ابحث عن طلبيتك</h1><p>أدخل رقم الهاتف الذي سجلت به الطلبية، أو استعمل رمز التتبع.</p>
 <form onSubmit={find}><label>رقم الهاتف<input required inputMode="tel" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="رقم الهاتف المستعمل في الطلب"/></label><button className="primary wide" disabled={busy}>{busy?'جارٍ البحث...':'البحث عن طلبياتي'}</button></form>
 <div className="lookup-divider">أو</div><form onSubmit={e=>{e.preventDefault();onTrack(token.trim())}}><label>رمز التتبع<input value={token} onChange={e=>setToken(e.target.value)} placeholder="أدخل رمز التتبع"/></label><button className="quiet wide" disabled={!token.trim()}>فتح رابط التتبع</button></form>
 {error&&<div className="error">{error}</div>}
 {orders.length>0&&<div className="lookup-results"><b>الطلبيات المرتبطة بهذا الرقم</b>{orders.map(o=><article className="lookup-order" key={o.order_code}><div><b>{o.description||o.order_code}</b><small>{o.order_code} · {o.items_count} قطع · {stages.find(x=>x[0]===o.status)?.[1]||o.status}</small></div><button className="primary" onClick={()=>onTrack(o.tracking_token)}>تتبع</button></article>)}</div>}
 </div>;
}
