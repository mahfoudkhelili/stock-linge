import { useMemo, useState } from 'react';
import Papa from 'papaparse';
import { supabase } from './supabase';

const field = (row, names) => {
  for (const name of names) {
    const key = Object.keys(row || {}).find(k => k.trim().replace(/^\uFEFF/, '').toLowerCase() === name.toLowerCase());
    if (key && String(row[key] ?? '').trim()) return String(row[key]).trim();
  }
  return '';
};

export default function MissingData() {
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState([]);
  const [missing, setMissing] = useState([]);
  const [matched, setMatched] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  async function readFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setRows([]);
    setMissing([]);
    setMatched([]);
    setMessage('');
    setLoading(true);
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      delimiter: '',
      transformHeader: h => h.trim().replace(/^\uFEFF/, ''),
      complete: async result => {
        try {
          if (result.errors?.length) throw new Error(result.errors[0].message);
          const parsed = (result.data || []).map(row => ({
            product_ref: field(row, ['Code', 'product_ref', 'Référence', 'Reference']),
            reference_1: field(row, ['REFERENCE 1', 'Reference 1', 'Référence 1', 'reference_1'])
          })).filter(row => row.product_ref && row.reference_1);
          if (!parsed.length) throw new Error('Aucune ligne avec Code et REFERENCE 1 non vide trouvée.');
          const byRef = new Map();
          parsed.forEach(row => {
            const key = row.product_ref.trim().toUpperCase();
            if (!byRef.has(key)) byRef.set(key, row);
          });
          const csvRows = [...byRef.values()];
          const dbMissing = [];
          for (let from = 0; ; from += 500) {
            const { data, error } = await supabase.from('products')
              .select('id,product_ref,name,reference_1')
              .or('reference_1.is.null,reference_1.eq.')
              .order('product_ref')
              .range(from, from + 499);
            if (error) throw error;
            dbMissing.push(...(data || []));
            if (!data || data.length < 500) break;
          }
          const csvMap = new Map(csvRows.map(row => [row.product_ref.trim().toUpperCase(), row]));
          const candidates = dbMissing.map(product => {
            const csv = csvMap.get(String(product.product_ref || '').trim().toUpperCase());
            return csv ? { ...product, csv_reference_1: csv.reference_1 } : null;
          }).filter(Boolean);
          setRows(csvRows);
          setMissing(dbMissing);
          setMatched(candidates);
          setMessage(`Fichier analysé : ${csvRows.length} références valides. ${dbMissing.length} produits sans REFERENCE 1 dans la base; ${candidates.length} correspondent au CSV.`);
        } catch (error) {
          setMessage('Erreur de diagnostic : ' + (error.message || 'lecture impossible'));
        } finally {
          setLoading(false);
        }
      },
      error: error => { setMessage('Erreur CSV : ' + error.message); setLoading(false); }
    });
  }

  async function importMissing() {
    if (!matched.length || saving) return;
    if (!window.confirm(`Importer REFERENCE 1 uniquement pour ${matched.length} produit(s) actuellement vides ?\n\nAucun PMP, prix, stock, désignation ou historique ne sera modifié.`)) return;
    setSaving(true);
    let updated = 0;
    let skipped = 0;
    try {
      for (const product of matched) {
        const { data, error } = await supabase.from('products')
          .update({ reference_1: product.csv_reference_1 })
          .eq('id', product.id)
          .or('reference_1.is.null,reference_1.eq.')
          .select('id')
          .maybeSingle();
        if (error) throw error;
        if (data?.id) updated += 1;
        else skipped += 1;
      }
      setMessage(`Terminé : ${updated} REFERENCE 1 ajoutées. ${skipped} ignorées (déjà modifiées ou non accessibles). Aucun autre champ n'a été modifié.`);
      setMatched([]);
      setMissing([]);
      setRows([]);
      setFileName('');
    } catch (error) {
      setMessage(`Arrêt après ${updated} mise(s) à jour : ${error.message}. Relancez le diagnostic pour vérifier les produits restants.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="ls-panel" style={{ display: 'grid', gap: 14 }}>
      <div>
        <h2 style={{ margin: '0 0 6px' }}>Missing Data</h2>
        <p className="ls-muted" style={{ margin: 0 }}>Diagnostic et récupération des REFERENCE 1 manquantes — Linge uniquement.</p>
      </div>
      <div style={{ border: '1px dashed var(--ls-border,#cbd5e1)', borderRadius: 12, padding: 16 }}>
        <label style={{ display: 'grid', gap: 8, fontWeight: 700 }}>
          Sélectionner le CSV Linge
          <input type="file" accept=".csv,text/csv" onChange={readFile} disabled={loading || saving} />
        </label>
        {fileName && <p className="ls-muted" style={{ marginBottom: 0 }}>Fichier : {fileName}</p>}
      </div>
      {loading && <p>Analyse du fichier et comparaison avec la base de données…</p>}
      {message && <div role="status" style={{ padding: 12, borderRadius: 9, background: 'var(--ls-card-soft,#f8fafc)', border: '1px solid var(--ls-border,#dbe3ec)' }}>{message}</div>}
      {!!rows.length && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10 }}>
            <div style={{padding:14,border:"1px solid var(--ls-border,#dbe3ec)",borderRadius:10}}><strong>{rows.length}</strong><div className="ls-muted">Références CSV avec REFERENCE 1</div></div>
            <div style={{padding:14,border:"1px solid var(--ls-border,#dbe3ec)",borderRadius:10}}><strong>{missing.length}</strong><div className="ls-muted">Produits vides dans la base</div></div>
            <div style={{padding:14,border:"1px solid var(--ls-border,#dbe3ec)",borderRadius:10}}><strong>{matched.length}</strong><div className="ls-muted">Références récupérables</div></div>
          </div>
          <div className="ls-table-wrap">
            <table className="ls-table">
              <thead><tr><th>Code produit</th><th>Désignation</th><th>REFERENCE 1 à importer</th></tr></thead>
              <tbody>
                {matched.slice(0, 100).map(product => <tr key={product.id}><td>{product.product_ref}</td><td>{product.name || '—'}</td><td><strong>{product.csv_reference_1}</strong></td></tr>)}
              </tbody>
            </table>
          </div>
          {matched.length > 100 && <p className="ls-muted">Affichage des 100 premières lignes sur {matched.length}.</p>}
          <div className="ls-toolbar">
            <button type="button" style={{padding:"10px 14px",border:0,borderRadius:9,background:"#607A9B",color:"#fff",fontWeight:700,cursor:"pointer"}} onClick={importMissing} disabled={!matched.length || saving}>{saving ? 'Importation…' : `Importer les ${matched.length} REFERENCE 1 manquantes`}</button>
            <button type="button" style={{padding:"10px 14px",border:"1px solid var(--ls-border,#cbd5e1)",borderRadius:9,background:"var(--ls-card,#fff)",color:"var(--ls-text,inherit)"}} onClick={() => { setRows([]); setMissing([]); setMatched([]); setFileName(''); setMessage('Diagnostic réinitialisé.'); }}>Réinitialiser</button>
          </div>
        </>
      )}
    </section>
  );
}
