import { useEffect, useMemo, useState } from 'react';
import Papa from 'papaparse';
import { supabase } from './supabase';

const WAREHOUSES = [
  { id: 'salle_de_bain', label: 'Salle de bain' },
  { id: 'ortum', label: 'Ortum' },
  { id: 'fouad', label: 'Fouad' },
  { id: 'tapis', label: 'Tapis' },
  { id: 'mag_1er_etage', label: 'Mag 1er étage' },
  { id: 'mag_rdc', label: 'Mag rdc' },
];
const SETTINGS_KEY = 'inventaire_ticket_settings';
const DEFAULT_STAGE = { paperWidth: 100, paperHeight: 100, gap: 2, qrX: 280, qrY: 65, qrScale: 8, textX: 65, textY: 390, fontSize: 2, lineSpacing: 48, maxLines: 3, showReference: true, showDesignation: true, showQuantity: true };
const DEFAULT_SETTINGS = { ticket: { ...DEFAULT_STAGE }, final: { ...DEFAULT_STAGE, qrY: 45, textY: 360 } };
const FIELD_ALIASES = {
  // PRODUCT_REF (CODE) and REFERENCE 1 are distinct identifiers.
  code: ['product ref', 'product_ref', 'code', 'reference', 'ref', 'code produit'],
  reference_1: ['reference 1', 'reference_1', 'référence 1', 'ref1', 'ref 1'],
  product_name: ['name', 'designation', 'désignation', 'product name', 'nom', 'libelle', 'libellé'],
  retail_price: ['retail price', 'retail_price', 'prix detail', 'prix de detail', 'prix détail'],
  wholesale_price: ['wholesale price', 'wholesale_price', 'prix gros', 'prix de gros'],
  pmp: ['pmp'],
  current_quantity: ['current quantity', 'current_quantity', 'quantite actuelle', 'quantité actuelle', 'quantity', 'quantite', 'quantité'],
};

function normalizeHeader(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function downloadCsv(rows, filename) {
  const csv = '\uFEFF' + Papa.unparse(rows, { delimiter: ';', newline: '\r\n' });
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
  URL.revokeObjectURL(url);
}
async function fetchAll(table, warehouseId, filterWarehouse = true) {
  const all = []; const pageSize = 1000; let from = 0;
  while (true) {
    let query = supabase.from(table).select('*').order('created_at', { ascending: true });
    if (filterWarehouse) query = query.eq('warehouse_id', warehouseId);
    const { data, error } = await query.range(from, from + pageSize - 1);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

export default function InventaireSettings({ user }) {
  const [warehouse, setWarehouse] = useState(WAREHOUSES[0].id);
  const [file, setFile] = useState(null);
  const [headers, setHeaders] = useState([]);
  const [rows, setRows] = useState([]);
  const [mapping, setMapping] = useState({ code: '', reference_1: '', product_name: '', retail_price: '', wholesale_price: '', pmp: '', current_quantity: '' });
  const [parseError, setParseError] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [catalogCounts, setCatalogCounts] = useState({});
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [activeStage, setActiveStage] = useState('ticket');
  const [exportBusy, setExportBusy] = useState('');
  const [exportType, setExportType] = useState('both');

  const selectedWarehouse = WAREHOUSES.find(item => item.id === warehouse);
  const previewRows = rows.slice(0, 8);
  const validRows = useMemo(() => rows.map((row, index) => ({
    code: mapping.code ? String(row[mapping.code] ?? '').trim() : '',
    reference_1: mapping.reference_1 ? String(row[mapping.reference_1] ?? '').trim() : '',
    product_name: mapping.product_name ? String(row[mapping.product_name] ?? '').trim() : '',
    // Preserve the original row and normalize the seven Gemini fields for Inventaire.jsx.
    raw_data: {
      ...row,
      reference_1: mapping.reference_1 ? String(row[mapping.reference_1] ?? '').trim() : '',
      product_ref: mapping.code ? String(row[mapping.code] ?? '').trim() : '',
      name: mapping.product_name ? String(row[mapping.product_name] ?? '').trim() : '',
      retail_price: mapping.retail_price ? String(row[mapping.retail_price] ?? '').trim() : '',
      wholesale_price: mapping.wholesale_price ? String(row[mapping.wholesale_price] ?? '').trim() : '',
      pmp: mapping.pmp ? String(row[mapping.pmp] ?? '').trim() : '',
      current_quantity: mapping.current_quantity ? String(row[mapping.current_quantity] ?? '').trim() : '',
    },
    row_number: index + 2,
  })).filter(row => row.product_name), [rows, mapping]);
  const productRefValidation = useMemo(() => {
    const counts = new Map();
    let missing = 0;
    validRows.forEach(row => {
      const key = String(row.code || '').trim().toLocaleUpperCase('fr');
      if (!key) missing += 1;
      else counts.set(key, (counts.get(key) || 0) + 1);
    });
    return {
      missing,
      duplicates: [...counts.entries()].filter(([, count]) => count > 1).map(([code]) => code),
    };
  }, [validRows]);

  useEffect(() => {
    let active = true;
    async function load() {
      const [{ data: settingRow, error: settingError }, ...countResults] = await Promise.all([
        supabase.from('app_settings').select('value').eq('key', SETTINGS_KEY).maybeSingle(),
        ...WAREHOUSES.map(item => supabase.from('inventaire_catalogue').select('id', { count: 'exact', head: true }).eq('warehouse_id', item.id)),
      ]);
      if (!active) return;
      if (!settingError && settingRow?.value && typeof settingRow.value === 'object') setSettings({ ticket: { ...DEFAULT_STAGE, ...(settingRow.value.ticket || {}) }, final: { ...DEFAULT_STAGE, ...(settingRow.value.final || {}) } });
      const next = {};
      WAREHOUSES.forEach((item, index) => { next[item.id] = countResults[index]?.error ? null : countResults[index]?.count ?? 0; });
      setCatalogCounts(next);
    }
    load();
    return () => { active = false; };
  }, []);

  function chooseFile(nextFile) {
    setFile(nextFile || null); setHeaders([]); setRows([]); setParseError(''); setMessage('');
    if (!nextFile) return;
    Papa.parse(nextFile, {
      header: true, skipEmptyLines: 'greedy', dynamicTyping: false, delimiter: '',
      transformHeader: value => String(value || '').replace(/^\uFEFF/, '').trim(),
      complete: result => {
        const data = (result.data || []).filter(row => Object.values(row || {}).some(value => String(value ?? '').trim() !== ''));
        const nextHeaders = result.meta?.fields || [];
        setHeaders(nextHeaders); setRows(data);
        const auto = {};
        for (const field of Object.keys(FIELD_ALIASES)) {
          auto[field] = nextHeaders.find(header => FIELD_ALIASES[field].includes(normalizeHeader(header))) || '';
        }
        setMapping(current => ({ ...current, ...auto }));
        if (result.errors?.length) setParseError(result.errors.slice(0, 3).map(error => error.message).join(' · '));
        if (!data.length) setParseError('Le fichier ne contient aucune ligne exploitable.');
      },
      error: error => setParseError(error.message || 'Lecture CSV impossible.'),
    });
  }

  async function importCsv() {
    if (!validRows.length) { setMessage('Aucune ligne valide : vérifiez les données du fichier CSV.'); return; }
    const requiredFields = ['reference_1', 'code', 'product_name', 'retail_price', 'wholesale_price', 'pmp', 'current_quantity'];
    const missingFields = requiredFields.filter(field => !mapping[field]);
    if (missingFields.length) {
      setMessage('Associez les 7 colonnes obligatoires du fichier Gemini avant de continuer : ' + missingFields.join(', ') + '.');
      return;
    }
    if (productRefValidation.missing) {
      setMessage('Import bloqué : ' + productRefValidation.missing + ' ligne(s) sans PRODUCT_REF. Chaque produit doit avoir un CODE.');
      return;
    }
    if (productRefValidation.duplicates.length) {
      setMessage('Import bloqué : PRODUCT_REF en double (' + productRefValidation.duplicates.slice(0, 8).join(', ') + '). Chaque produit doit apparaître une seule fois.');
      return;
    }
    const missingRef = validRows.filter(row => !row.reference_1).length;
    if (!window.confirm('Cette opération va remplacer intégralement le catalogue Inventaire de « ' + selectedWarehouse.label + ' » par ' + validRows.length + ' lignes du fichier « ' + file.name + ' ». Les 5 autres dépôts, les catalogues normaux et les stocks ne seront pas modifiés. Continuer ?')) return;
    setBusy(true); setMessage('');
    try {
      const { data, error } = await supabase.rpc('replace_inventaire_catalogue', {
        p_warehouse_id: warehouse,
        p_source_file_name: file.name,
        p_rows: validRows,
      });
      if (error) throw error;
      setCatalogCounts(current => ({ ...current, [warehouse]: Number(data) || validRows.length }));
      setMessage('Import terminé : ' + data + ' produits. ' + missingRef + ' ligne(s) sans REFERENCE 1. CODE et REFERENCE 1 ont été conservés séparément.');
      setFile(null); setHeaders([]); setRows([]);
      const input = document.getElementById('inventaire-csv-file'); if (input) input.value = '';
    } catch (error) {
      setMessage('Échec de l’import : ' + (error.message || 'erreur inconnue'));
    } finally { setBusy(false); }
  }

  async function saveSettings() {
    setBusy(true); setMessage('');
    try {
      const { error } = await supabase.from('app_settings').upsert({ key: SETTINGS_KEY, value: settings, updated_at: new Date().toISOString() }, { onConflict: 'key' });
      if (error) throw error;
      setMessage('Paramètres des tickets enregistrés.');
    } catch (error) { setMessage('Enregistrement impossible : ' + error.message); }
    finally { setBusy(false); }
  }

  async function exportWarehouse(warehouseItem) {
    const taskKey = warehouseItem.id;
    setExportBusy(taskKey); setMessage('');
    try {
      const out = [];
      if (exportType === 'both' || exportType === 'tickets') {
        const data = await fetchAll('ticket_imprime_' + taskKey, taskKey, false);
        out.push(...data.map(row => ({ depot: warehouseItem.label, etape: 'Ticket Imprimé', ...row })));
      }
      if (exportType === 'both' || exportType === 'final') {
        const data = await fetchAll('tableau_inv_final_' + taskKey, taskKey, false);
        out.push(...data.map(row => ({ depot: warehouseItem.label, etape: 'Tableau Inv Final', ...row })));
      }
      downloadCsv(out, 'inventaire_' + taskKey + '_' + exportType + '.csv');
      setMessage('Export prêt pour ' + warehouseItem.label + ' (' + out.length + ' lignes).');
    } catch (error) { setMessage('Export impossible pour ' + warehouseItem.label + ' : ' + error.message); }
    finally { setExportBusy(''); }
  }

  async function exportCatalog(warehouseItem) {
    setExportBusy('catalog_' + warehouseItem.id); setMessage('');
    try {
      const data = await fetchAll('inventaire_catalogue', warehouseItem.id);
      downloadCsv(data.map(({ id, warehouse_id, code, reference_1, product_name, raw_data, source_file_name, imported_at, row_number }) => ({
        depot: warehouseItem.label, CODE: code || '', 'REFERENCE 1': reference_1 || '', designation: product_name, ...raw_data, fichier_source: source_file_name, importe_le: imported_at, ligne_csv: row_number,
      })), 'catalogue_inventaire_' + warehouseItem.id + '.csv');
      setMessage('Catalogue exporté : ' + data.length + ' lignes — ' + warehouseItem.label + '.');
    } catch (error) { setMessage('Export catalogue impossible : ' + error.message); }
    finally { setExportBusy(''); }
  }

  function updateStage(field, value) {
    setSettings(current => ({ ...current, [activeStage]: { ...current[activeStage], [field]: value } }));
  }

  const fieldStyle = { width: '100%', minWidth: 0, boxSizing: 'border-box', border: '1px solid var(--ls-border,#d7e0ea)', borderRadius: 9, padding: '10px 12px', background: 'var(--ls-card,#fff)', color: 'var(--ls-text,#172b43)', font: 'inherit' };
  const buttonStyle = { border: 0, borderRadius: 9, padding: '10px 14px', background: 'var(--ls-accent,#607A9B)', color: '#fff', fontWeight: 700, cursor: 'pointer' };
  const secondaryStyle = { border: '1px solid var(--ls-border,#d7e0ea)', borderRadius: 9, padding: '9px 12px', background: 'var(--ls-card,#fff)', color: 'var(--ls-text,#172b43)', fontWeight: 600, cursor: 'pointer' };
  const stage = settings[activeStage] || DEFAULT_STAGE;

  return <div style={{ display: 'grid', gap: 18 }}>
    <section className="ls-panel" style={{ padding: 18 }}>
      <h2 style={{ marginTop: 0 }}>1. Base de données indépendante — CSV</h2>
      <p className="ls-muted">Le catalogue Inventaire est séparé de « Tous les produits » et du stock réel. Chaque dépôt possède son propre jeu de données.</p>
      <label style={{ display: 'block', fontWeight: 700, marginBottom: 7 }}>Dépôt cible</label>
      <select value={warehouse} onChange={event => setWarehouse(event.target.value)} style={{ ...fieldStyle, maxWidth: 420 }}>
        {WAREHOUSES.map(item => <option key={item.id} value={item.id}>{item.label} · {catalogCounts[item.id] ?? '—'} produit(s)</option>)}
      </select>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14, alignItems: 'center' }}>
        <input id="inventaire-csv-file" type="file" accept=".csv,text/csv" onChange={event => chooseFile(event.target.files?.[0])} style={{ ...fieldStyle, maxWidth: 480 }} />
        {file && <span className="ls-muted">{file.name} · {rows.length} lignes</span>}
      </div>
      {headers.length > 0 && <div style={{ marginTop: 14 }}>
        <strong>Association des colonnes</strong>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 10, marginTop: 10 }}>
          {[['reference_1','REFERENCE 1 *'],['code','PRODUCT_REF / CODE *'],['product_name','NAME / Désignation *'],['retail_price','RETAIL_PRICE *'],['wholesale_price','WHOLESALE_PRICE *'],['pmp','PMP *'],['current_quantity','CURRENT_QUANTITY *']].map(([field,label]) => <label key={field} style={{ fontWeight: 650 }}>{label}
            <select value={mapping[field]} onChange={event => setMapping(current => ({ ...current, [field]: event.target.value }))} style={{ ...fieldStyle, marginTop: 6 }}>
              <option value="">— Non associée —</option>{headers.map(header => <option key={header} value={header}>{header}</option>)}
            </select>
          </label>)}
        </div>
        <div style={{ overflowX: 'auto', marginTop: 12 }}>
          <table className="ls-table" style={{ minWidth: 1050 }}><thead><tr><th>Ligne</th><th>REFERENCE 1</th><th>PRODUCT_REF / CODE</th><th>NAME</th><th>RETAIL_PRICE</th><th>WHOLESALE_PRICE</th><th>PMP</th><th>CURRENT_QUANTITY</th></tr></thead>
            <tbody>{previewRows.map((row,index) => <tr key={index}><td>{index+2}</td><td>{mapping.reference_1 ? row[mapping.reference_1] || '—' : '—'}</td><td>{mapping.code ? row[mapping.code] || '—' : '—'}</td><td>{mapping.product_name ? row[mapping.product_name] || '—' : '—'}</td><td>{mapping.retail_price ? row[mapping.retail_price] || '—' : '—'}</td><td>{mapping.wholesale_price ? row[mapping.wholesale_price] || '—' : '—'}</td><td>{mapping.pmp ? row[mapping.pmp] || '—' : '—'}</td><td>{mapping.current_quantity ? row[mapping.current_quantity] || '—' : '—'}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="ls-muted">{validRows.length} ligne(s) valides · {validRows.filter(row => !row.reference_1).length} sans REFERENCE 1 · {productRefValidation.missing} sans PRODUCT_REF · {productRefValidation.duplicates.length} CODE(s) dupliqué(s).</p>
        <p className="ls-muted" style={{ fontSize: 12 }}>Les 7 champs Gemini sont conservés : REFERENCE 1, PRODUCT_REF, NAME, RETAIL_PRICE, WHOLESALE_PRICE, PMP et CURRENT_QUANTITY. PRODUCT_REF reste distinct de REFERENCE 1.</p>
        {parseError && <p style={{ color: '#b45309' }}>{parseError}</p>}
        <button type="button" style={buttonStyle} disabled={busy || !validRows.length || productRefValidation.missing > 0 || productRefValidation.duplicates.length > 0 || ['reference_1','code','product_name','retail_price','wholesale_price','pmp','current_quantity'].some(field => !mapping[field])} onClick={importCsv}>{busy ? 'Import en cours…' : 'Remplacer le catalogue de ce dépôt'}</button>
        <p className="ls-muted" style={{ fontSize: 12 }}>Le remplacement est limité au dépôt sélectionné et exécuté dans une transaction. Les autres dépôts, les données de tickets et le stock normal restent intacts.</p>
      </div>}
    </section>

    <section className="ls-panel" style={{ padding: 18 }}>
      <h2 style={{ marginTop: 0 }}>2. Paramètres des tickets imprimés</h2>
      <p className="ls-muted">Réglages distincts par étape. Les valeurs sont enregistrées dans app_settings et pourront être appliquées par le module Inventaire.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <button type="button" style={activeStage === 'ticket' ? buttonStyle : secondaryStyle} onClick={() => setActiveStage('ticket')}>Étape 1 · Ticket Imprimé</button>
        <button type="button" style={activeStage === 'final' ? buttonStyle : secondaryStyle} onClick={() => setActiveStage('final')}>Étape 2 · Tableau Inv Final</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(145px,1fr))', gap: 10 }}>
        {[
          ['paperWidth','Largeur papier (mm)',1,200],['paperHeight','Hauteur papier (mm)',1,200],['gap','Espace (mm)',0,20],
          ['qrX','QR — position X',0,1000],['qrY','QR — position Y',0,1000],['qrScale','QR — taille',1,20],
          ['textX','Texte — position X',0,1000],['textY','Texte — position Y',0,1000],['fontSize','Taille du texte',1,8],
          ['lineSpacing','Espacement lignes',10,150],['maxLines','Lignes max désignation',1,8],
        ].map(([field,label,min,max]) => <label key={field} style={{ fontWeight: 650, fontSize: 13 }}>{label}
          <input type="number" min={min} max={max} value={stage[field]} onChange={event => updateStage(field, Number(event.target.value))} style={{ ...fieldStyle, marginTop: 5 }} />
        </label>)}
      </div>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 14 }}>
        {[['showReference','Afficher REFERENCE 1'],['showDesignation','Afficher désignation'],['showQuantity','Afficher quantité']].map(([field,label]) => <label key={field} style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><input type="checkbox" checked={!!stage[field]} onChange={event => updateStage(field,event.target.checked)} />{label}</label>)}
      </div>
      <div style={{ border: '1px dashed var(--ls-border,#9aabc0)', borderRadius: 10, padding: 14, marginTop: 14, maxWidth: 340 }}>
        <strong>Aperçu indicatif · {activeStage === 'ticket' ? 'Ticket Imprimé' : 'Tableau Inv Final'}</strong>
        <div style={{ minHeight: 125, marginTop: 10, border: '1px solid #94a3b8', padding: 10, color: '#172b43', background: '#fff', textAlign: 'center' }}>
          <div style={{ width: 64, height: 64, border: '2px solid #172b43', margin: '0 auto 8px', display: 'grid', placeItems: 'center', fontSize: 10 }}>QR</div>
          {stage.showReference && <div style={{ fontSize: 12 }}>REFERENCE 1 : 123456</div>}
          {stage.showDesignation && <div style={{ fontSize: 12, fontWeight: 700 }}>DÉSIGNATION DU PRODUIT</div>}
          {stage.showQuantity && <div style={{ fontSize: 12 }}>Qté : __________</div>}
          <div style={{ fontSize: 9, color: '#64748b' }}>{stage.paperWidth} × {stage.paperHeight} mm</div>
        </div>
      </div>
      <button type="button" style={{ ...buttonStyle, marginTop: 14 }} disabled={busy} onClick={saveSettings}>{busy ? 'Enregistrement…' : 'Enregistrer les paramètres'}</button>
    </section>

    <section className="ls-panel" style={{ padding: 18 }}>
      <h2 style={{ marginTop: 0 }}>3. Exporter les données des six dépôts</h2>
      <p className="ls-muted">Les exports sont en lecture seule. Les données ne sont ni supprimées ni modifiées.</p>
      <label style={{ display: 'block', fontWeight: 700, marginBottom: 7 }}>Données des étapes</label>
      <select value={exportType} onChange={event => setExportType(event.target.value)} style={{ ...fieldStyle, maxWidth: 360, marginBottom: 12 }}>
        <option value="both">Ticket Imprimé + Tableau Inv Final</option><option value="tickets">Ticket Imprimé uniquement</option><option value="final">Tableau Inv Final uniquement</option>
      </select>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 10 }}>
        {WAREHOUSES.map(item => <div key={item.id} style={{ border: '1px solid var(--ls-border,#dbe3ec)', borderRadius: 10, padding: 12 }}>
          <strong>{item.label}</strong>
          <div className="ls-muted" style={{ fontSize: 12, margin: '4px 0 10px' }}>Catalogue : {catalogCounts[item.id] ?? '—'} produit(s)</div>
          <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
            <button type="button" style={secondaryStyle} disabled={!!exportBusy} onClick={() => exportWarehouse(item)}>{exportBusy === item.id ? 'Export…' : 'Exporter les étapes CSV'}</button>
            <button type="button" style={secondaryStyle} disabled={!!exportBusy} onClick={() => exportCatalog(item)}>{exportBusy === 'catalog_' + item.id ? 'Export…' : 'Exporter le catalogue'}</button>
          </div>
        </div>)}
      </div>
    </section>
    {message && <div role="status" className="ls-panel" style={{ padding: 12, borderColor: 'var(--ls-accent,#607A9B)' }}>{message}</div>}
  </div>;
}
