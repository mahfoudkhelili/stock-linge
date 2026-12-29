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
const INVENTAIRE_WORKER_PERMISSIONS = [
  { key: 'inventaire_view_tickets', label: 'Consulter et rechercher Ticket Imprimé' },
  { key: 'inventaire_scan_ticket_lookup', label: 'Scanner un QR pour retrouver un ticket' },
  { key: 'inventaire_print_ticket', label: 'Imprimer des tickets (file commune Bluetooth)' },
  { key: 'inventaire_scan_inventory', label: 'Scanner les QR dans Tableau Inv Final' },
  { key: 'inventaire_record_quantity', label: 'Enregistrer les quantités dans Tableau Inv Final' },
];
const SETTINGS_KEY = 'inventaire_ticket_settings';
const DEFAULT_STAGE = { paperWidth: 100, paperHeight: 100, gap: 2, qrX: 280, qrY: 65, qrScale: 8, textX: 65, textY: 390, fontSize: 2, lineSpacing: 48, maxLines: 3, showReference: true, showDesignation: true, showQuantity: true };
// Étape 1 uses the agreed default ticket format (100 × 60 mm).
// Étape 2 keeps its independent 100 × 100 mm default.
const DEFAULT_SETTINGS = {
  ticket: { ...DEFAULT_STAGE, paperWidth: 100, paperHeight: 60 },
  ticketPrice: { ...DEFAULT_STAGE, paperWidth: 100, paperHeight: 60 },
  final: { ...DEFAULT_STAGE, qrY: 45, textY: 360 },
  warehouseTicketTypes: { salle_de_bain: 'ticket', ortum: 'ticket', fouad: 'ticket', tapis: 'ticket', mag_1er_etage: 'ticket_price', mag_rdc: 'ticket_price' },
};
const FIELD_ALIASES = {
  // PRODUCT_REF (CODE) and REFERENCE 1 are distinct identifiers.
  code: ['product ref', 'product_ref', 'code', 'reference', 'ref', 'code produit'],
  reference_1: ['reference 1', 'reference_1', 'référence 1', 'ref1', 'ref 1'],
  product_name: ['name', 'designation', 'désignation', 'product name', 'nom', 'libelle', 'libellé'],
  retail_price: ['retail price', 'retail_price', 'prix detail', 'prix de detail', 'prix détail', 'detail'],
  wholesale_price: ['wholesale price', 'wholesale_price', 'prix gros', 'prix de gros', 'gros'],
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
  const [file, setFile] = useState(null);
  const [headers, setHeaders] = useState([]);
  const [rows, setRows] = useState([]);
  const [mapping, setMapping] = useState({ code: '', reference_1: '', product_name: '', retail_price: '', wholesale_price: '', pmp: '', current_quantity: '' });
  const [parseError, setParseError] = useState('');
  const [syncPreview, setSyncPreview] = useState(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [catalogueCount, setCatalogueCount] = useState(0);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [activeStage, setActiveStage] = useState('ticket');
  const [exportBusy, setExportBusy] = useState('');
  const [exportType, setExportType] = useState('both');
  const [manualProduct, setManualProduct] = useState({ code: '', reference_1: '', product_name: '', retail_price: '', wholesale_price: '', pmp: '', current_quantity: '' });
  const [manualBusy, setManualBusy] = useState(false);
  const [closureWarehouse, setClosureWarehouse] = useState(WAREHOUSES[0].id);
  const [closureRows, setClosureRows] = useState([]);
  const [closureBusy, setClosureBusy] = useState(false);
  const [closureError, setClosureError] = useState('');
  const [closureFilter, setClosureFilter] = useState('all');
  const [closureSearch, setClosureSearch] = useState('');
  const [closurePage, setClosurePage] = useState(0);
  const [closurePageSize, setClosurePageSize] = useState(50);
  const [finalClosureRows, setFinalClosureRows] = useState([]);
  const [finalClosureBusy, setFinalClosureBusy] = useState(false);
  const [finalClosureError, setFinalClosureError] = useState('');
  const [workerProfiles, setWorkerProfiles] = useState([]);
  const [workerPermissionsLoading, setWorkerPermissionsLoading] = useState(false);
  const [workerPermissionBusy, setWorkerPermissionBusy] = useState('');
  const [printQueueEnabled, setPrintQueueEnabled] = useState(true);
  const [printQueueJobs, setPrintQueueJobs] = useState([]);
  const [printQueueLoading, setPrintQueueLoading] = useState(false);
  const [printQueueBusy, setPrintQueueBusy] = useState('');
  const [printQueueError, setPrintQueueError] = useState('');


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
  })), [rows, mapping]);
  const productRefValidation = useMemo(() => {
    const counts = new Map();
    let missing = 0;
    let missingNames = 0;
    validRows.forEach(row => {
      const code = String(row.code || '').trim();
      if (!code) missing += 1;
      if (!String(row.product_name || '').trim()) missingNames += 1;
      const key = String(row.reference_1 || '').trim();
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    });
    const missingReferences = validRows.filter(row => !String(row.reference_1 || '').trim()).length;
    const invalidReferences = validRows.filter(row => {
      const reference = String(row.reference_1 || '').trim();
      return reference !== '' && !/^\d{1,41}$/.test(reference);
    }).map(row => ({ row_number: row.row_number, reference_1: row.reference_1 }));
    return {
      missing,
      missingNames,
      missingReferences,
      invalidReferences,
      duplicates: [...counts.entries()].filter(([, count]) => count > 1).map(([reference]) => reference),
    };
  }, [validRows]);

  useEffect(() => {
    let active = true;
    async function load() {
      const [{ data: settingRow, error: settingError }, { count, error: countError }] = await Promise.all([
        supabase.from('app_settings').select('value').eq('key', SETTINGS_KEY).maybeSingle(),
        supabase.from('inventaire_catalogue').select('id', { count: 'exact', head: true }).eq('warehouse_id', 'global'),
      ]);
      if (!active) return;
      if (!settingError && settingRow?.value && typeof settingRow.value === 'object') setSettings({
        ticket: { ...DEFAULT_SETTINGS.ticket, ...(settingRow.value.ticket || {}) },
        ticketPrice: { ...DEFAULT_SETTINGS.ticketPrice, ...(settingRow.value.ticketPrice || {}) },
        final: { ...DEFAULT_SETTINGS.final, ...(settingRow.value.final || {}) },
        warehouseTicketTypes: { ...DEFAULT_SETTINGS.warehouseTicketTypes, ...(settingRow.value.warehouseTicketTypes || {}) },
      });
      setCatalogueCount(countError ? 0 : count ?? 0);
    }
    load();
    return () => { active = false; };
  }, []);


  useEffect(() => {
    let active = true;
    if (user?.profile?.role !== 'admin') return undefined;
    async function loadWorkerPermissions() {
      setWorkerPermissionsLoading(true);
      const { data, error } = await supabase
        .from('profiles')
        .select('id,full_name,role,is_active,page_permissions')
        .neq('role', 'admin')
        .order('full_name', { ascending: true });
      if (!active) return;
      if (error) setMessage('Chargement des comptes impossible : ' + error.message);
      else setWorkerProfiles(data || []);
      setWorkerPermissionsLoading(false);
    }
    loadWorkerPermissions();
    return () => { active = false; };
  }, [user?.profile?.role]);

  async function refreshPrintQueue() {
    if (user?.profile?.role !== 'admin') return;
    setPrintQueueLoading(true);
    const { data, error } = await supabase
      .from('inventaire_print_queue')
      .select('id,warehouse_id,product_name,reference_1,requested_by_name,status,created_at,error_message')
      .in('status', ['queued', 'printing', 'error'])
      .order('created_at', { ascending: true })
      .limit(100);
    if (error) setPrintQueueError(error.message);
    else {
      setPrintQueueJobs(data || []);
      setPrintQueueError('');
    }
    setPrintQueueLoading(false);
  }

  useEffect(() => {
    let active = true;
    if (user?.profile?.role !== 'admin') return undefined;
    async function loadQueueControl() {
      const { data, error } = await supabase
        .from('app_settings')
        .select('value')
        .eq('key', 'inventaire_print_queue_control')
        .maybeSingle();
      if (!active) return;
      if (error) setPrintQueueError(error.message);
      else setPrintQueueEnabled(data?.value?.enabled !== false);
      await refreshPrintQueue();
    }
    loadQueueControl();
    const timer = window.setInterval(() => { if (active) refreshPrintQueue(); }, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [user?.profile?.role]);

  async function updatePrintQueueEnabled(enabled) {
    if (user?.profile?.role !== 'admin' || printQueueBusy) return;
    setPrintQueueBusy('toggle');
    const { error } = await supabase.from('app_settings').upsert({
      key: 'inventaire_print_queue_control',
      value: { enabled: Boolean(enabled) },
    });
    if (error) setMessage('تعذر تغيير حالة طابور الطباعة: ' + error.message);
    else {
      setPrintQueueEnabled(Boolean(enabled));
      setMessage(enabled
        ? 'تم السماح بالطباعة عبر الطابور المشترك. الهاتف المتصل يستأنف الطلبات المعلّقة.'
        : 'تم إيقاف الطابور المشترك. الطباعة المباشرة من الهاتف المتصل تبقى متاحة.');
    }
    setPrintQueueBusy('');
  }

  async function deletePrintQueueJob(jobId) {
    if (user?.profile?.role !== 'admin' || printQueueBusy) return;
    if (!window.confirm('حذف هذا الطلب من طابور الطباعة؟ لا يمكن التراجع عن الحذف.')) return;
    setPrintQueueBusy(jobId);
    const { data, error } = await supabase
      .from('inventaire_print_queue')
      .delete()
      .eq('id', jobId)
      .in('status', ['queued', 'error'])
      .select('id')
      .maybeSingle();
    if (error) setMessage('تعذر حذف الطلب: ' + error.message);
    else if (!data) setMessage('لم يُحذف الطلب لأنه قيد الطباعة أو لم يعد موجوداً.');
    else {
      setMessage('تم حذف الطلب من الطابور.');
      await refreshPrintQueue();
    }
    setPrintQueueBusy('');
  }

  async function clearPrintQueue() {
    if (user?.profile?.role !== 'admin' || printQueueBusy) return;
    if (!window.confirm('تأكيد تفريغ طابور الطباعة؟ سيتم حذف الطلبات المعلّقة والفاشلة فقط، ولن يتم حذف الطلبات قيد الطباعة أو سجل الطباعة المكتمل.')) return;
    setPrintQueueBusy('clear');
    const { data, error } = await supabase
      .from('inventaire_print_queue')
      .delete()
      .in('status', ['queued', 'error'])
      .select('id');
    if (error) setMessage('تعذر تفريغ الطابور: ' + error.message);
    else {
      setMessage('تم حذف ' + (data?.length || 0) + ' طلب(ات) من الطابور.');
      await refreshPrintQueue();
    }
    setPrintQueueBusy('');
  }

  async function setWorkerPermission(profileId, permissionKey, enabled) {
    if (user?.profile?.role !== 'admin' || workerPermissionBusy) return;
    const profile = workerProfiles.find(item => item.id === profileId);
    if (!profile) return;
    const nextPermissions = {
      ...(profile.page_permissions || {}),
      [permissionKey]: Boolean(enabled),
    };
    setWorkerPermissionBusy(profileId);
    setWorkerProfiles(current => current.map(item => item.id === profileId
      ? { ...item, page_permissions: nextPermissions }
      : item));
    const { error } = await supabase
      .from('profiles')
      .update({ page_permissions: nextPermissions })
      .eq('id', profileId);
    if (error) {
      setWorkerProfiles(current => current.map(item => item.id === profileId
        ? { ...item, page_permissions: profile.page_permissions || {} }
        : item));
      setMessage('تعذر حفظ صلاحية الحساب: ' + error.message);
    } else {
      setMessage('تم تحديث صلاحيات ' + (profile.full_name || 'الحساب') + ' بنجاح.');
    }
    setWorkerPermissionBusy('');
  }

  function chooseFile(nextFile) {
    setFile(nextFile || null); setHeaders([]); setRows([]); setParseError(''); setMessage(''); setSyncPreview(null);
    if (!nextFile) return;
    Papa.parse(nextFile, {
      header: true, skipEmptyLines: 'greedy', dynamicTyping: false, delimiter: '', encoding: 'windows-1252',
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

  async function buildSyncPreview() {
    if (!file || !validRows.length) {
      setMessage('Choisissez un fichier CSV valide avant de calculer la prévisualisation.');
      return;
    }
    const requiredFields = ['reference_1', 'code', 'product_name', 'retail_price', 'wholesale_price', 'pmp', 'current_quantity'];
    const missingFields = requiredFields.filter(field => !mapping[field]);
    if (missingFields.length) {
      setMessage('Associez les 7 colonnes obligatoires avant de continuer : ' + missingFields.join(', ') + '.');
      return;
    }
    if (productRefValidation.missingNames || productRefValidation.missing || productRefValidation.duplicates.length ||
        productRefValidation.missingReferences || productRefValidation.invalidReferences.length) {
      setMessage('Prévisualisation impossible : corrigez les lignes sans NAME (' + productRefValidation.missingNames +
        '), sans PRODUCT_REF (' + productRefValidation.missing + '), sans REFERENCE 1 (' + productRefValidation.missingReferences +
        '), les références non numériques (' + productRefValidation.invalidReferences.length + ') et les doublons (' +
        productRefValidation.duplicates.length + ').');
      return;
    }
    setPreviewBusy(true);
    setSyncPreview(null);
    setMessage('');
    try {
      const existingReferences = new Set();
      const pageSize = 1000;
      let from = 0;
      while (true) {
        const { data, error } = await supabase
          .from('inventaire_catalogue')
          .select('reference_1')
          .eq('warehouse_id', 'global')
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        (data || []).forEach(item => {
          const reference = String(item.reference_1 ?? '').trim();
          if (reference) existingReferences.add(reference);
        });
        if (!data || data.length < pageSize) break;
        from += pageSize;
      }
      const fileReferences = new Set(validRows.map(row => String(row.reference_1).trim()));
      let toUpdate = 0;
      let toInsert = 0;
      fileReferences.forEach(reference => {
        if (existingReferences.has(reference)) toUpdate += 1;
        else toInsert += 1;
      });
      let toPreserve = 0;
      existingReferences.forEach(reference => {
        if (!fileReferences.has(reference)) toPreserve += 1;
      });
      const fingerprint = JSON.stringify({ fileName: file?.name, rows: validRows });
      setSyncPreview({
        fingerprint,
        fileRows: validRows.length,
        existingCount: existingReferences.size,
        toUpdate,
        toInsert,
        toPreserve,
        deletions: 0,
      });
    } catch (error) {
      setMessage('Impossible de calculer la prévisualisation : ' + (error?.message || 'erreur inconnue'));
    } finally {
      setPreviewBusy(false);
    }
  }

  async function importCsv() {
    if (!validRows.length) { setMessage('Aucune ligne valide : vérifiez les données du fichier CSV.'); return; }
    const requiredFields = ['reference_1', 'code', 'product_name', 'retail_price', 'wholesale_price', 'pmp', 'current_quantity'];
    const missingFields = requiredFields.filter(field => !mapping[field]);
    if (missingFields.length) {
      setMessage('Associez les 7 colonnes obligatoires du fichier Gemini avant de continuer : ' + missingFields.join(', ') + '.');
      return;
    }
    if (productRefValidation.missingNames) {
      setMessage('Fichier refusé : ' + productRefValidation.missingNames + ' ligne(s) sans NAME / désignation. Aucune ligne ne sera ignorée silencieusement.');
      return;
    }
    if (productRefValidation.missing) {
      setMessage('Import bloqué : ' + productRefValidation.missing + ' ligne(s) sans PRODUCT_REF. Chaque produit doit avoir un CODE.');
      return;
    }
    if (productRefValidation.duplicates.length) {
      setMessage('Import bloqué : REFERENCE 1 en double (' + productRefValidation.duplicates.slice(0, 8).join(', ') + '). Chaque REFERENCE 1 doit identifier un seul produit.');
      return;
    }
    if (productRefValidation.missingReferences || productRefValidation.invalidReferences.length) {
      setMessage('Import bloqué : REFERENCE 1 doit être renseignée et contenir uniquement 1 à 41 chiffres. Lignes concernées : ' +
        [...validRows.filter(row => !String(row.reference_1 || '').trim()).map(row => row.row_number),
          ...productRefValidation.invalidReferences.map(row => row.row_number)].slice(0, 12).join(', ') + '.');
      return;
    }
    const fingerprint = JSON.stringify({ fileName: file?.name, rows: validRows });
    if (!syncPreview || syncPreview.fingerprint !== fingerprint) {
      setMessage('Calculez d’abord la prévisualisation de synchronisation, puis confirmez l’import.');
      return;
    }
    if (!window.confirm('Confirmer la synchronisation ?\\n\\nLignes du fichier : ' + syncPreview.fileRows + '\\nProduits existants à mettre à jour : ' + syncPreview.toUpdate + '\\nNouveaux produits à ajouter : ' + syncPreview.toInsert + '\\nProduits absents du fichier conservés : ' + syncPreview.toPreserve + '\\nProduits supprimés : 0\\n\\nAucune suppression ne sera effectuée. Continuer ?')) return;
    setBusy(true); setMessage('');
    try {
      const { data, error } = await supabase.rpc('replace_inventaire_catalogue', {
        p_warehouse_id: 'global',
        p_source_file_name: file.name,
        p_rows: validRows,
      });
      if (error) throw error;
      const { count: refreshedCount, error: countError } = await supabase
        .from('inventaire_catalogue')
        .select('id', { count: 'exact', head: true })
        .eq('warehouse_id', 'global');
      if (countError) throw countError;
      setCatalogueCount(refreshedCount ?? catalogueCount);
      setMessage('Synchronisation terminée : ' + data + ' ligne(s) traitée(s) par REFERENCE 1. Les produits existants ont été actualisés, les nouveaux ajoutés et les produits absents du fichier conservés. Total du catalogue : ' + (refreshedCount ?? catalogueCount) + '.');
      setFile(null); setHeaders([]); setRows([]); setSyncPreview(null);
      const input = document.getElementById('inventaire-csv-file'); if (input) input.value = '';
    } catch (error) {
      setMessage('Échec de l’import : ' + (error.message || 'erreur inconnue'));
    } finally { setBusy(false); }
  }

  async function addManualProduct() {
    if (user?.profile?.role !== 'admin') return;
    const product = Object.fromEntries(Object.entries(manualProduct).map(([key, value]) => [key, String(value ?? '').trim()]));
    const required = ['code', 'reference_1', 'product_name', 'retail_price', 'wholesale_price', 'pmp', 'current_quantity'];
    const missing = required.filter(key => !product[key]);
    if (missing.length) {
      setMessage('Remplissez tous les champs du produit : ' + missing.join(', ') + '.');
      return;
    }
    if (!/^\d{1,41}$/.test(product.reference_1)) {
      setMessage('REFERENCE 1 doit contenir uniquement des chiffres (1 à 41) pour permettre l’impression QR.');
      return;
    }
    const numericFields = ['retail_price', 'wholesale_price', 'pmp', 'current_quantity'];
    for (const field of numericFields) {
      const value = Number(product[field].replace(',', '.'));
      if (!Number.isFinite(value) || value < 0) {
        setMessage('Valeur numérique invalide pour ' + field + '.');
        return;
      }
    }
    setManualBusy(true);
    setMessage('');
    try {
      const { data: existingReference, error: referenceLookupError } = await supabase
        .from('inventaire_catalogue')
        .select('id')
        .eq('warehouse_id', 'global')
        .eq('reference_1', product.reference_1)
        .limit(1);
      if (referenceLookupError) throw referenceLookupError;
      if (existingReference?.length) {
        setMessage('Ajout refusé : cette REFERENCE 1 existe déjà dans le catalogue central. Chaque REFERENCE 1 doit être unique.');
        return;
      }
      const { data: existing, error: lookupError } = await supabase
        .from('inventaire_catalogue')
        .select('id')
        .eq('warehouse_id', 'global')
        .eq('code', product.code)
        .limit(1);
      if (lookupError) throw lookupError;
      if (existing?.length) {
        setMessage('Ce CODE existe déjà dans le catalogue central. Vérifiez le produit avant de l’ajouter.');
        return;
      }
      const rawData = {
        reference_1: product.reference_1,
        product_ref: product.code,
        name: product.product_name,
        retail_price: product.retail_price.replace(',', '.'),
        wholesale_price: product.wholesale_price.replace(',', '.'),
        pmp: product.pmp.replace(',', '.'),
        current_quantity: product.current_quantity.replace(',', '.'),
      };
      const { error } = await supabase.from('inventaire_catalogue').insert({
        warehouse_id: 'global',
        code: product.code,
        reference_1: product.reference_1,
        product_name: product.product_name,
        raw_data: rawData,
        source_file_name: 'Saisie manuelle',
        imported_by: user?.id || null,
      });
      if (error) throw error;
      setCatalogueCount(current => current + 1);
      setManualProduct({ code: '', reference_1: '', product_name: '', retail_price: '', wholesale_price: '', pmp: '', current_quantity: '' });
      setMessage('Produit ajouté au catalogue central avec succès. Il sera disponible dans les six dépôts.');
    } catch (error) {
      if (error?.code === '23505' || String(error?.message || '').includes('inventaire_catalogue_global_reference_1_uidx')) {
        setMessage('Ajout refusé : cette REFERENCE 1 existe déjà dans le catalogue central. Chaque REFERENCE 1 doit être unique.');
      } else {
        setMessage('Ajout manuel impossible : ' + (error?.message || 'erreur inconnue'));
      }
    } finally {
      setManualBusy(false);
    }
  }

  async function saveSettings() {
    if (user?.profile?.role !== 'admin') { setMessage('Seul l’administrateur peut modifier les paramètres Inventaire.'); return; }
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

  async function exportCatalog() {
    setExportBusy('catalog_global'); setMessage('');
    try {
      const data = await fetchAll('inventaire_catalogue', 'global');
      downloadCsv(data.map(({ id, warehouse_id, code, reference_1, product_name, raw_data, source_file_name, imported_at, row_number }) => ({
        CODE: code || '', 'REFERENCE 1': reference_1 || '', designation: product_name, ...raw_data, fichier_source: source_file_name, importe_le: imported_at, ligne_csv: row_number,
      })), 'catalogue_inventaire_GEMINI_partage.csv');
      setMessage('Catalogue central exporté : ' + data.length + ' lignes, partagé par les six dépôts.');
    } catch (error) { setMessage('Export du catalogue central impossible : ' + error.message); }
    finally { setExportBusy(''); }
  }

  async function runDepotClosure() {
    if (user?.profile?.role !== 'admin') return;
    setClosureBusy(true); setClosureError(''); setClosureRows([]); setClosurePage(0);
    try {
      const [printed, scanned] = await Promise.all([
        fetchAll('ticket_imprime_' + closureWarehouse, closureWarehouse, false),
        fetchAll('tableau_inv_final_' + closureWarehouse, closureWarehouse, false),
      ]);
      const grouped = new Map();
      const add = (row, field) => {
        const reference = String(row.reference_1 ?? '').trim();
        if (!reference) return;
        if (!grouped.has(reference)) grouped.set(reference, {
          reference_1: reference, product_name: row.product_name || '—', printed_count: 0, scanned_count: 0,
        });
        const item = grouped.get(reference);
        if (field === 'printed_count') item.printed_count += 1;
        else item.scanned_count += 1;
        if ((!item.product_name || item.product_name === '—') && row.product_name) item.product_name = row.product_name;
      };
      printed.forEach(row => add(row, 'printed_count'));
      scanned.forEach(row => add(row, 'scanned_count'));
      const result = [...grouped.values()].map(item => {
        const difference = item.printed_count - item.scanned_count;
        let status = 'CONFORME';
        if (difference > 0) status = 'TICKET(S) NON SCANNÉ(S) : ' + difference;
        else if (difference < 0) status = item.printed_count === 0
          ? 'SCAN SANS TICKET : ' + Math.abs(difference)
          : 'SCAN EN DOUBLE : ' + Math.abs(difference);
        return { ...item, difference, status };
      }).sort((a,b) => a.reference_1.localeCompare(b.reference_1, 'fr', { numeric: true }));
      setClosureRows(result); setClosurePage(0);
    } catch (error) {
      setClosureError('Comparaison impossible : ' + (error?.message || 'erreur inconnue'));
    } finally { setClosureBusy(false); }
  }

  async function runFinalClosure() {
    if (user?.profile?.role !== 'admin') return;
    setFinalClosureBusy(true); setFinalClosureError(''); setFinalClosureRows([]);
    try {
      const [catalogue, ...warehouseFinalRows] = await Promise.all([
        fetchAll('inventaire_catalogue', 'global', true),
        ...WAREHOUSES.map(item => fetchAll('tableau_inv_final_' + item.id, item.id, false)),
      ]);
      const scannedByReference = new Map();
      warehouseFinalRows.flat().forEach(row => {
        const reference = String(row.reference_1 ?? '').trim();
        if (!reference) return;
        const quantityValue = Number(String(row.quantity ?? 0).replace(',', '.'));
        const quantity = Number.isFinite(quantityValue) ? quantityValue : 0;
        const current = scannedByReference.get(reference) || { quantity: 0, product_name: row.product_name || '—' };
        current.quantity += quantity;
        if ((!current.product_name || current.product_name === '—') && row.product_name) current.product_name = row.product_name;
        scannedByReference.set(reference, current);
      });
      const catalogueByReference = new Map();
      catalogue.forEach(row => {
        const reference = String(row.reference_1 ?? '').trim();
        if (reference) catalogueByReference.set(reference, row);
      });
      const result = [];
      catalogueByReference.forEach((product, reference) => {
        const scanned = scannedByReference.get(reference);
        const rawCurrent = product.raw_data?.current_quantity;
        const databaseQuantity = Number(String(rawCurrent ?? '').replace(',', '.'));
        const scannedQuantity = scanned?.quantity ?? 0;
        let status = 'CONFORME';
        let difference = null;
        if (rawCurrent === '' || rawCurrent == null || !Number.isFinite(databaseQuantity)) {
          status = 'QUANTITÉ BASE INVALIDE';
        } else {
          difference = scannedQuantity - databaseQuantity;
          if (Math.abs(difference) > 0.000001) status = difference > 0 ? 'ÉCART POSITIF' : 'ÉCART NÉGATIF';
        }
        result.push({
          reference_1: reference, product_name: product.product_name || scanned?.product_name || '—',
          scanned_quantity: scannedQuantity, database_quantity: Number.isFinite(databaseQuantity) ? databaseQuantity : '',
          difference: difference == null ? '' : Number(difference.toFixed(3)), status,
        });
        scannedByReference.delete(reference);
      });
      scannedByReference.forEach((scanned, reference) => result.push({
        reference_1: reference, product_name: scanned.product_name || '—',
        scanned_quantity: scanned.quantity, database_quantity: '', difference: '',
        status: 'PRODUIT INTROUVABLE',
      }));
      result.sort((a,b) => a.reference_1.localeCompare(b.reference_1, 'fr', { numeric: true }));
      setFinalClosureRows(result);
    } catch (error) {
      setFinalClosureError('Clôture finale impossible : ' + (error?.message || 'erreur inconnue'));
    } finally { setFinalClosureBusy(false); }
  }

  function exportDepotClosure() {
    const rowsToExport = closureRows.filter(row => row.difference !== 0);
    if (!rowsToExport.length) return;
    downloadCsv(rowsToExport.map(row => ({
      'REFERENCE 1': row.reference_1, 'Désignation': row.product_name,
      'Tickets imprimés': row.printed_count, 'Scans enregistrés': row.scanned_count,
      'Différence (imprimés - scannés)': row.difference, 'Résultat': row.status,
    })), 'cloture_depot_' + closureWarehouse + '.csv');
  }

  function exportFinalClosure() {
    if (!finalClosureRows.length) return;
    downloadCsv(finalClosureRows.map(row => ({
      'REFERENCE 1': row.reference_1, 'Désignation': row.product_name,
      'Total scanné (6 dépôts)': row.scanned_quantity, 'CURRENT_QUANTITY': row.database_quantity,
      'Écart (scanné - base)': row.difference, 'Résultat': row.status,
    })), 'cloture_finale_six_depots.csv');
  }

  function updateStage(field, value) {
    setSettings(current => ({ ...current, [activeStage]: { ...current[activeStage], [field]: value } }));
  }

  const fieldStyle = { width: '100%', minWidth: 0, boxSizing: 'border-box', border: '1px solid var(--ls-border,#d7e0ea)', borderRadius: 9, padding: '10px 12px', background: 'var(--ls-card,#fff)', color: 'var(--ls-text,#172b43)', font: 'inherit' };
  const buttonStyle = { border: 0, borderRadius: 9, padding: '10px 14px', background: 'var(--ls-accent,#607A9B)', color: '#fff', fontWeight: 700, cursor: 'pointer' };
  const secondaryStyle = { border: '1px solid var(--ls-border,#d7e0ea)', borderRadius: 9, padding: '9px 12px', background: 'var(--ls-card,#fff)', color: 'var(--ls-text,#172b43)', fontWeight: 600, cursor: 'pointer' };
  const stage = settings[activeStage] || DEFAULT_STAGE;
  const closureAnomalyRows = closureRows.filter(row => row.difference !== 0);
  const closureFilteredRows = closureAnomalyRows.filter(row => {
    const matchesType = closureFilter === 'all' || (closureFilter === 'missing' ? row.difference > 0 : row.difference < 0);
    const query = closureSearch.trim().toLocaleLowerCase('fr');
    const matchesSearch = !query || row.reference_1.toLocaleLowerCase('fr').includes(query) || row.product_name.toLocaleLowerCase('fr').includes(query);
    return matchesType && matchesSearch;
  });
  const closurePageCount = Math.max(1, Math.ceil(closureFilteredRows.length / closurePageSize));
  const closurePageRows = closureFilteredRows.slice(closurePage * closurePageSize, (closurePage + 1) * closurePageSize);
  const setWarehouseTicketType = (warehouseId, value) => setSettings(current => ({
    ...current,
    warehouseTicketTypes: { ...DEFAULT_SETTINGS.warehouseTicketTypes, ...(current.warehouseTicketTypes || {}), [warehouseId]: value },
  }));

  return <div style={{ display: 'grid', gap: 18 }}>

    <details className="ls-panel" style={{ padding: 18, borderRadius: 12 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 800, fontSize: 18 }}>1. Base de données indépendante — CSV</summary>
      <p className="ls-muted">Le catalogue Inventaire est séparé de « Tous les produits » et du stock réel. Chaque dépôt possède son propre jeu de données.</p>
      <p className="ls-muted">Catalogue central partagé · {catalogueCount} produit(s) actuellement chargés · une seule importation Gemini alimente Salle de bain, Ortum, Fouad, Tapis, Mag 1er étage et Mag rdc.</p>
      <div style={{ border: '1px solid var(--ls-border,#d7e0ea)', borderRadius: 10, padding: 14, margin: '14px 0' }}>
        <h3 style={{ margin: '0 0 6px' }}>Ajouter un produit manuellement</h3>
        <p className="ls-muted" style={{ fontSize: 12, marginBottom: 12 }}>Ajout direct au catalogue central partagé par les six dépôts. CODE et REFERENCE 1 sont deux valeurs distinctes.</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 10 }}>
          {[[ 'code', 'CODE / PRODUCT_REF', 'text' ],[ 'reference_1', 'REFERENCE 1', 'text' ],[ 'product_name', 'NAME / Désignation', 'text' ],[ 'retail_price', 'RETAIL_PRICE', 'number' ],[ 'wholesale_price', 'WHOLESALE_PRICE', 'number' ],[ 'pmp', 'PMP', 'number' ],[ 'current_quantity', 'CURRENT_QUANTITY', 'number' ]].map(([field,label,type]) => <label key={field} style={{ fontWeight: 650, fontSize: 13 }}>{label} *
            <input type={type} min={type === 'number' ? '0' : undefined} step={type === 'number' ? 'any' : undefined} value={manualProduct[field]} onChange={event => setManualProduct(current => ({ ...current, [field]: event.target.value }))} style={{ ...fieldStyle, marginTop: 5 }} placeholder={field === 'reference_1' ? 'Chiffres uniquement' : label} />
          </label>)}
        </div>
        <button type="button" style={{ ...buttonStyle, marginTop: 12 }} disabled={manualBusy || busy} onClick={addManualProduct}>{manualBusy ? 'Ajout en cours…' : 'Ajouter au catalogue indépendant'}</button>
      </div>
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
        <p className="ls-muted">{validRows.length} ligne(s) · {productRefValidation.missingReferences} sans REFERENCE 1 · {productRefValidation.invalidReferences.length} REFERENCE 1 non numérique · {productRefValidation.missing} sans PRODUCT_REF · {productRefValidation.missingNames} sans NAME · {productRefValidation.duplicates.length} REFERENCE 1 en double.</p>
        <p className="ls-muted" style={{ fontSize: 12 }}>Les 7 champs Gemini sont conservés : REFERENCE 1, PRODUCT_REF, NAME, RETAIL_PRICE, WHOLESALE_PRICE, PMP et CURRENT_QUANTITY. PRODUCT_REF reste distinct de REFERENCE 1. Aucune ligne incomplète ne sera ignorée automatiquement.</p>
        {parseError && <p style={{ color: '#b45309' }}>{parseError}</p>}
        <button type="button" style={secondaryStyle} disabled={previewBusy || busy || !validRows.length || productRefValidation.missingNames > 0 || productRefValidation.missing > 0 || productRefValidation.missingReferences > 0 || productRefValidation.invalidReferences.length > 0 || productRefValidation.duplicates.length > 0 || ['reference_1','code','product_name','retail_price','wholesale_price','pmp','current_quantity'].some(field => !mapping[field])} onClick={buildSyncPreview}>{previewBusy ? 'Analyse du catalogue…' : 'Calculer la prévisualisation de synchronisation'}</button>
        {syncPreview && syncPreview.fingerprint === JSON.stringify({ fileName: file?.name, rows: validRows }) && <div style={{ marginTop: 12, padding: 14, border: '1px solid var(--ls-border,#d7e0ea)', borderRadius: 10 }}>
          <strong>Prévisualisation de synchronisation — sans modification de la base</strong>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(155px,1fr))', gap: 10, marginTop: 12 }}>
            <div><strong>{syncPreview.fileRows}</strong><div className="ls-muted">Lignes du fichier</div></div>
            <div><strong>{syncPreview.toUpdate}</strong><div className="ls-muted">Produits existants à mettre à jour</div></div>
            <div><strong>{syncPreview.toInsert}</strong><div className="ls-muted">Nouveaux produits à ajouter</div></div>
            <div><strong>{syncPreview.toPreserve}</strong><div className="ls-muted">Produits absents du fichier à conserver</div></div>
            <div><strong>0</strong><div className="ls-muted">Produits supprimés</div></div>
          </div>
          <p className="ls-muted" style={{ marginBottom: 0 }}>Catalogue actuel : {syncPreview.existingCount} références distinctes. Le calcul est en lecture seule ; rien ne sera modifié avant votre confirmation.</p>
        </div>}
        <button type="button" style={buttonStyle} disabled={busy || previewBusy || !syncPreview || syncPreview.fingerprint !== JSON.stringify({ fileName: file?.name, rows: validRows }) || !validRows.length || productRefValidation.missingNames > 0 || productRefValidation.missing > 0 || productRefValidation.missingReferences > 0 || productRefValidation.invalidReferences.length > 0 || productRefValidation.duplicates.length > 0 || ['reference_1','code','product_name','retail_price','wholesale_price','pmp','current_quantity'].some(field => !mapping[field])} onClick={importCsv}>{busy ? 'Synchronisation…' : 'Confirmer la synchronisation du catalogue'}</button>
        <p className="ls-muted" style={{ fontSize: 12 }}>La synchronisation met à jour les références existantes et ajoute les nouvelles. Les produits absents du fichier restent dans le catalogue. Aucune suppression. Les opérations d’inventaire, les tickets, « Tous les produits » et le stock réel restent séparés.</p>
      </div>}
    </details>

    <details className="ls-panel" style={{ padding: 18, borderRadius: 12 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 800, fontSize: 18 }}>2. Paramètres des tickets imprimés</summary>
      <p className="ls-muted">Réglages distincts par étape. Les valeurs sont enregistrées dans app_settings et pourront être appliquées par le module Inventaire.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <button type="button" style={activeStage === 'ticket' ? buttonStyle : secondaryStyle} onClick={() => setActiveStage('ticket')}>Ticket Quantité</button>
        <button type="button" style={activeStage === 'ticketPrice' ? buttonStyle : secondaryStyle} onClick={() => setActiveStage('ticketPrice')}>Ticket Prix détail</button>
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
      <div style={{ border: '1px dashed var(--ls-border,#9aabc0)', borderRadius: 10, padding: 14, marginTop: 14, maxWidth: 380 }}>
        <strong>Aperçu indicatif · {activeStage === 'ticket' ? 'Ticket Quantité' : activeStage === 'ticketPrice' ? 'Ticket Prix détail' : 'Tableau Inv Final'}</strong>
        <p className="ls-muted" style={{ fontSize: 11, margin: '5px 0 10px' }}>Déplacez QR et texte avec X/Y : l’aperçu se met à jour immédiatement.</p>
        {(() => {
          // TSPL coordinates are printer dots (203 dpi ≈ 8 dots/mm).
          // Keep the preview in the same physical coordinate system so each setting
          // produces an immediately visible and proportional change.
          const previewWidth = 320;
          const paperWidth = Math.max(1, Number(stage.paperWidth) || 100);
          const paperHeight = Math.max(1, Number(stage.paperHeight) || 100);
          const previewHeight = Math.max(80, previewWidth * paperHeight / paperWidth);
          const pxPerDotX = previewWidth / (paperWidth * 8);
          const pxPerDotY = previewHeight / (paperHeight * 8);
          const qrScale = Math.max(1, Number(stage.qrScale) || 1);
          const qrSize = Math.max(6, 29 * qrScale * pxPerDotX);
          const fontScale = Math.max(1, Number(stage.fontSize) || 1);
          const textSize = Math.max(5, 24 * fontScale * pxPerDotY);
          const lineGap = Math.max(0, Number(stage.lineSpacing) || 0) * pxPerDotY;
          const sampleLines = [];
          if (stage.showReference) sampleLines.push({ key: 'ref', text: 'REF : 123456789', weight: 400 });
          if (stage.showDesignation) sampleLines.push({ key: 'name', text: 'DÉSIGNATION DU PRODUIT', weight: 700 });
          if (stage.showQuantity) sampleLines.push({ key: 'qty', text: 'Qté : 12', weight: 400 });
          return <div style={{ width: '100%', overflowX: 'auto', paddingBottom: 4 }}>
            <div style={{ position: 'relative', width: previewWidth, height: previewHeight, maxWidth: '100%', boxSizing: 'border-box', border: '1px solid #64748b', background: '#fff', color: '#172b43', overflow: 'hidden', boxShadow: '0 1px 4px rgba(15,23,42,.12)' }}>
              <div title={`QR X: ${stage.qrX} · Y: ${stage.qrY} · taille: ${qrScale}`} style={{ position: 'absolute', left: Number(stage.qrX || 0) * pxPerDotX, top: Number(stage.qrY || 0) * pxPerDotY, width: qrSize, height: qrSize, boxSizing: 'border-box', border: '1px solid #172b43', backgroundColor: '#fff', backgroundImage: 'repeating-conic-gradient(#172b43 0% 25%, #fff 0% 50%)', backgroundSize: `${Math.max(3, qrSize / 12)}px ${Math.max(3, qrSize / 12)}px`, display: 'grid', placeItems: 'center', zIndex: 1 }}>
                <span style={{ background: '#fff', border: '1px solid #172b43', padding: '1px 3px', fontSize: Math.max(7, textSize * 0.65), fontWeight: 800 }}>QR</span>
              </div>
              <div style={{ position: 'absolute', left: Number(stage.textX || 0) * pxPerDotX, top: Number(stage.textY || 0) * pxPerDotY, right: 2, display: 'flex', flexDirection: 'column', gap: lineGap, textAlign: 'left', fontSize: textSize, lineHeight: 1.15, overflowWrap: 'anywhere', minWidth: 0 }}>
                {sampleLines.map(line => <div key={line.key} style={{ fontWeight: line.weight, lineHeight: 1.15 }}>{line.text}</div>)}
              </div>
            </div>
            <div style={{ fontSize: 10, color: '#64748b', marginTop: 5, textAlign: 'center' }}>{stage.paperWidth} × {stage.paperHeight} mm · QR {qrScale} · texte {fontScale} · aperçu proportionnel</div>
          </div>;
        })()}
      </div>
      <button type="button" style={{ ...buttonStyle, marginTop: 14 }} disabled={busy} onClick={saveSettings}>{busy ? 'Enregistrement…' : 'Enregistrer les paramètres'}</button>
    </details>

    <details className="ls-panel" style={{ padding: 18, borderRadius: 12 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 800, fontSize: 18 }}>3. TYPE DE TICKET</summary>
      <p className="ls-muted">Définissez le type par défaut de chaque dépôt. Ce réglage s’applique automatiquement à toutes les impressions ; les employés ne peuvent pas le modifier.</p>
      {user?.profile?.role === 'admin' ? <>
      <div style={{ margin: '0 0 16px', padding: 14, border: '1px solid var(--ls-border,#d7e0ea)', borderRadius: 10 }}>
        <strong>Type de ticket par dépôt — Admin uniquement</strong>
        <p className="ls-muted" style={{ fontSize: 12, margin: '5px 0 12px' }}>Le type choisi est appliqué automatiquement à toutes les impressions du dépôt. Les employés ne peuvent pas le modifier.</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 10 }}>
          {WAREHOUSES.map(item => <label key={item.id} style={{ fontWeight: 650, fontSize: 13 }}>{item.label}
            <select value={(settings.warehouseTicketTypes || DEFAULT_SETTINGS.warehouseTicketTypes)[item.id] || 'ticket'} onChange={event => setWarehouseTicketType(item.id, event.target.value)} style={{ ...fieldStyle, marginTop: 5 }}>
              <option value="ticket">Ticket Quantité</option>
              <option value="ticket_price">Ticket Prix détail</option>
            </select>
          </label>)}
        </div>
      </div>
      <button type="button" style={{ ...buttonStyle, marginTop: 4 }} disabled={busy} onClick={saveSettings}>{busy ? 'Enregistrement…' : 'Enregistrer les types de tickets'}</button>
      </> : <p className="ls-muted">Seul l’administrateur peut consulter et modifier ces paramètres.</p>}
    </details>

    <details className="ls-panel" style={{ padding: 18, borderRadius: 12 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 800, fontSize: 18 }}>4. Exporter les données des six dépôts</summary>
      <p className="ls-muted">Le catalogue Gemini est unique et partagé par les six dépôts. Les exports des étapes restent séparés par dépôt.</p>
      <label style={{ display: 'block', fontWeight: 700, marginBottom: 7 }}>Données des étapes</label>
      <select value={exportType} onChange={event => setExportType(event.target.value)} style={{ ...fieldStyle, maxWidth: 360, marginBottom: 12 }}>
        <option value="both">Ticket Imprimé + Tableau Inv Final</option><option value="tickets">Ticket Imprimé uniquement</option><option value="final">Tableau Inv Final uniquement</option>
      </select>
      <div style={{ marginBottom: 14, padding: 12, border: '1px solid var(--ls-border,#dbe3ec)', borderRadius: 10 }}><strong>Catalogue central Gemini · {catalogueCount} produit(s)</strong><div style={{ marginTop: 8 }}><button type="button" style={secondaryStyle} disabled={!!exportBusy} onClick={exportCatalog}>{exportBusy === 'catalog_global' ? 'Export…' : 'Exporter le catalogue partagé'}</button></div></div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 10 }}>
        {WAREHOUSES.map(item => <div key={item.id} style={{ border: '1px solid var(--ls-border,#dbe3ec)', borderRadius: 10, padding: 12 }}>
          <strong>{item.label}</strong>
          <div className="ls-muted" style={{ fontSize: 12, margin: '4px 0 10px' }}>Utilise le catalogue central Gemini partagé</div>
          <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
            <button type="button" style={secondaryStyle} disabled={!!exportBusy} onClick={() => exportWarehouse(item)}>{exportBusy === item.id ? 'Export…' : 'Exporter les étapes CSV'}</button>
          </div>
        </div>)}
      </div>
    </details>
    {user?.profile?.role === 'admin' && <>
      <details className="ls-panel" style={{ padding: 18, borderRadius: 12 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 800, fontSize: 18 }}>5. CLOTURER LE DEPOT</summary>
        <p className="ls-muted">Compare les tickets imprimés et les lignes scannées dans le dépôt choisi. Chaque impression répétée est comptée comme un ticket supplémentaire à rapprocher d’un scan.</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
          <label style={{ minWidth: 220, flex: '1 1 240px', fontWeight: 700 }}>Dépôt
            <select value={closureWarehouse} onChange={event => { setClosureWarehouse(event.target.value); setClosureRows([]); setClosureError(''); }} style={{ ...fieldStyle, marginTop: 5 }}>
              {WAREHOUSES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <button type="button" style={buttonStyle} disabled={closureBusy} onClick={runDepotClosure}>{closureBusy ? 'Comparaison…' : 'Lancer la comparaison'}</button>
          <button type="button" style={secondaryStyle} disabled={!closureRows.length} onClick={exportDepotClosure}>Exporter CSV</button>
        </div>
        {closureError && <p role="alert" style={{ color: '#b42318' }}>{closureError}</p>}
        {closureRows.length > 0 && <>
          <p className="ls-muted">
            {closureRows.length} référence(s) comparée(s) · {closureRows.filter(row => row.status === 'CONFORME').length} conforme(s) masquée(s) · {closureRows.filter(row => row.difference > 0).length} référence(s) avec ticket(s) non scanné(s) · {closureRows.filter(row => row.difference < 0).length} référence(s) avec scan(s) en trop/sans ticket.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '12px 0' }}>
            <button type="button" style={closureFilter === 'all' ? buttonStyle : secondaryStyle} onClick={() => { setClosureFilter('all'); setClosurePage(0); }}>Tous les écarts ({closureAnomalyRows.length})</button>
            <button type="button" style={closureFilter === 'missing' ? buttonStyle : secondaryStyle} onClick={() => { setClosureFilter('missing'); setClosurePage(0); }}>Tickets non scannés ({closureRows.filter(row => row.difference > 0).length})</button>
            <button type="button" style={closureFilter === 'extra' ? buttonStyle : secondaryStyle} onClick={() => { setClosureFilter('extra'); setClosurePage(0); }}>Scans en trop / sans ticket ({closureRows.filter(row => row.difference < 0).length})</button>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end', marginBottom: 12 }}>
            <label style={{ flex: '1 1 240px', fontWeight: 700 }}>Rechercher par REFERENCE 1 ou désignation
              <input value={closureSearch} onChange={event => { setClosureSearch(event.target.value); setClosurePage(0); }} placeholder="Saisir une référence ou un nom…" style={{ ...fieldStyle, marginTop: 5 }} />
            </label>
            <label style={{ minWidth: 130, fontWeight: 700 }}>Lignes par page
              <select value={closurePageSize} onChange={event => { setClosurePageSize(Number(event.target.value)); setClosurePage(0); }} style={{ ...fieldStyle, marginTop: 5 }}>
                <option value={25}>25</option><option value={50}>50</option><option value={100}>100</option><option value={200}>200</option>
              </select>
            </label>
          </div>
          {closureFilteredRows.length > 0 ? <>
            <p className="ls-muted">Affichage de {closurePage * closurePageSize + 1} à {Math.min((closurePage + 1) * closurePageSize, closureFilteredRows.length)} sur {closureFilteredRows.length} écart(s). Les lignes conformes ne sont pas affichées.</p>
            <div style={{ overflowX: 'auto' }}>
              <table className="ls-table" style={{ minWidth: 760 }}>
                <thead><tr><th>REFERENCE 1</th><th>Désignation</th><th>Imprimés</th><th>Scannés</th><th>Écart</th><th>Résultat</th></tr></thead>
                <tbody>{closurePageRows.map(row => <tr key={row.reference_1}>
                  <td>{row.reference_1}</td><td>{row.product_name}</td><td>{row.printed_count}</td><td>{row.scanned_count}</td><td>{row.difference > 0 ? '+' : ''}{row.difference}</td>
                  <td style={{ fontWeight: 700, color: '#b45309' }}>{row.status}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', marginTop: 12 }}>
              <button type="button" style={secondaryStyle} disabled={closurePage === 0} onClick={() => setClosurePage(page => Math.max(0, page - 1))}>Précédent</button>
              <span className="ls-muted">Page {closurePage + 1} / {closurePageCount}</span>
              <button type="button" style={secondaryStyle} disabled={closurePage + 1 >= closurePageCount} onClick={() => setClosurePage(page => Math.min(closurePageCount - 1, page + 1))}>Suivant</button>
            </div>
          </> : <p className="ls-muted">Aucun écart dans ce filtre. Tous les tickets correspondants sont conformes.</p>}
        </>}
      </details>

      <details className="ls-panel" style={{ padding: 18, borderRadius: 12 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 800, fontSize: 18 }}>6. CLOTURE FINALE — Les six dépôts</summary>
        <p className="ls-muted">Additionne les quantités du Tableau Inv Final des six dépôts pour chaque REFERENCE 1, puis compare le total à CURRENT_QUANTITY du catalogue central. Cette opération est en lecture seule : elle ne modifie jamais le stock réel.</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" style={buttonStyle} disabled={finalClosureBusy} onClick={runFinalClosure}>{finalClosureBusy ? 'Calcul des six dépôts…' : 'Lancer la clôture finale'}</button>
          <button type="button" style={secondaryStyle} disabled={!finalClosureRows.length} onClick={exportFinalClosure}>Exporter CSV</button>
        </div>
        {finalClosureError && <p role="alert" style={{ color: '#b42318' }}>{finalClosureError}</p>}
        {finalClosureRows.length > 0 && <>
          <p className="ls-muted">{finalClosureRows.length} référence(s) · {finalClosureRows.filter(row => row.status === 'CONFORME').length} conforme(s) · {finalClosureRows.filter(row => row.status === 'ÉCART POSITIF').length} écart(s) positif(s) · {finalClosureRows.filter(row => row.status === 'ÉCART NÉGATIF').length} écart(s) négatif(s) · {finalClosureRows.filter(row => row.status === 'PRODUIT INTROUVABLE').length} produit(s) introuvable(s).</p>
          <div style={{ overflowX: 'auto' }}>
            <table className="ls-table" style={{ minWidth: 850 }}>
              <thead><tr><th>REFERENCE 1</th><th>Désignation</th><th>Total scanné (6 dépôts)</th><th>CURRENT_QUANTITY</th><th>Écart</th><th>Résultat</th></tr></thead>
              <tbody>{finalClosureRows.map(row => <tr key={row.reference_1}>
                <td>{row.reference_1}</td><td>{row.product_name}</td><td>{row.scanned_quantity}</td><td>{row.database_quantity === '' ? '—' : row.database_quantity}</td>
                <td>{row.difference === '' ? '—' : (row.difference > 0 ? '+' : '') + row.difference}</td>
                <td style={{ fontWeight: 700, color: row.status === 'CONFORME' ? '#176b45' : '#b45309' }}>{row.status}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </>}
      </details>
    </>}
    {user?.profile?.role === 'admin' && <details className="ls-panel" style={{ padding: 18, borderRadius: 12 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 800, fontSize: 18 }}>7. Autorisation</summary>
      <p className="ls-muted">كل صلاحية مستقلة لكل حساب. الأدمن يحتفظ دائماً بجميع الصلاحيات. يجب أيضاً أن يكون دخول صفحة Inventaire مفعّلاً للحساب من إعدادات الصفحات العامة.</p>
      {workerPermissionsLoading ? <p className="ls-muted">Chargement des comptes…</p> : workerProfiles.length === 0
        ? <p className="ls-muted">لا توجد حسابات غير إدارية لعرضها.</p>
        : workerProfiles.map(profile => {
          const permissions = profile.page_permissions || {};
          const saving = workerPermissionBusy === profile.id;
          return <div key={profile.id} style={{ border: '1px solid var(--ls-border,#d7e0ea)', borderRadius: 10, padding: 13, marginTop: 10, opacity: profile.is_active ? 1 : 0.6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong>{profile.full_name || 'Compte sans nom'}</strong>
              <span className="ls-muted" style={{ fontSize: 12 }}>{profile.is_active ? 'Compte actif' : 'Compte désactivé'} · {profile.role || 'user'}</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(230px,1fr))', gap: 9, marginTop: 11 }}>
              {INVENTAIRE_WORKER_PERMISSIONS.map(permission => <label key={permission.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, cursor: saving || !profile.is_active ? 'not-allowed' : 'pointer' }}>
                <input type="checkbox" checked={permissions[permission.key] === true} disabled={saving || !profile.is_active} onChange={event => setWorkerPermission(profile.id, permission.key, event.target.checked)} />
                <span>{permission.label}</span>
              </label>)}
            </div>
            {saving && <p className="ls-muted" style={{ margin: '8px 0 0', fontSize: 12 }}>Enregistrement…</p>}
          </div>;
        })}
    </details>}

    {user?.profile?.role === 'admin' && <details className="ls-panel" style={{ padding: 18, borderRadius: 12 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 800, fontSize: 18 }}>8. CONTRÔLE DE LA FILE D’IMPRESSION</summary>
      <p className="ls-muted">هذا التحكم يخص الطلبات المرسلة عبر الطابور المشترك فقط. عند المنع، الحسابات الموجودة في هواتف أخرى لا تستطيع إضافة طلبات جديدة ولا تتم معالجة الطلبات المعلّقة. الطباعة المباشرة من الهاتف المتصل تبقى متاحة للأدمن.</p>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', border: '1px solid var(--ls-border,#d7e0ea)', borderRadius: 10, padding: 14, marginTop: 12 }}>
        <div>
          <strong>{printQueueEnabled ? 'الطابور المشترك مفعّل' : 'الطابور المشترك متوقف'}</strong>
          <div className="ls-muted" style={{ fontSize: 12, marginTop: 4 }}>{printQueueEnabled ? 'الطلبات الجديدة تُقبل ويمكن للهاتف المتصل طباعتها.' : 'لا تُقبل طلبات جديدة ولا تُطبع الطلبات المعلّقة.'}</div>
        </div>
        <button type="button" style={printQueueEnabled ? secondaryStyle : buttonStyle} disabled={printQueueBusy === 'toggle'} onClick={() => updatePrintQueueEnabled(!printQueueEnabled)}>
          {printQueueBusy === 'toggle' ? 'Enregistrement…' : printQueueEnabled ? 'Désactiver le partage' : 'Activer le partage'}
        </button>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 18 }}>
        <strong>Demandes en attente · {printQueueJobs.length}</strong>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={secondaryStyle} disabled={printQueueLoading || !!printQueueBusy} onClick={refreshPrintQueue}>Actualiser</button>
          <button type="button" style={{ ...secondaryStyle, borderColor: '#b42318', color: '#b42318' }} disabled={!printQueueJobs.some(job => job.status === 'queued' || job.status === 'error') || !!printQueueBusy} onClick={clearPrintQueue}>{printQueueBusy === 'clear' ? 'Suppression…' : 'Vider la file'}</button>
        </div>
      </div>
      {printQueueError && <p role="alert" style={{ color: '#b42318' }}>Erreur de lecture du الطابور: {printQueueError}</p>}
      {printQueueLoading && printQueueJobs.length === 0 ? <p className="ls-muted">Chargement de la file…</p> : printQueueJobs.length === 0 ? <p className="ls-muted">لا توجد طلبات معلّقة حالياً.</p> : <div style={{ overflowX: 'auto', marginTop: 10 }}>
        <table className="ls-table" style={{ minWidth: 720 }}>
          <thead><tr><th>Dépôt</th><th>Désignation</th><th>REFERENCE 1</th><th>Demandé par</th><th>État</th><th>Action</th></tr></thead>
          <tbody>{printQueueJobs.map(job => <tr key={job.id}>
            <td>{WAREHOUSES.find(item => item.id === job.warehouse_id)?.label || job.warehouse_id}</td>
            <td>{job.product_name}</td>
            <td>{job.reference_1}</td>
            <td>{job.requested_by_name || '—'}</td>
            <td>{job.status === 'queued' ? 'En attente' : job.status === 'printing' ? 'En cours' : 'Échec'}</td>
            <td>{job.status === 'printing' ? <span className="ls-muted">Impression en cours</span> : <button type="button" style={{ ...secondaryStyle, borderColor: '#b42318', color: '#b42318' }} disabled={!!printQueueBusy} onClick={() => deletePrintQueueJob(job.id)}>{printQueueBusy === job.id ? 'Suppression…' : 'Supprimer'}</button>}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      <p className="ls-muted" style={{ fontSize: 12, marginTop: 10 }}>ملاحظة: الطلب الذي دخل فعلياً في حالة «En cours» لا يمكن حذفه حتى لا نقطع تأكيد طباعة ربما بدأت على الطابعة. السجل المكتمل «Imprimé» لا يظهر هنا ولا يُحذف.</p>
    </details>}

    {message && <div role="status" className="ls-panel" style={{ padding: 12, borderColor: 'var(--ls-accent,#607A9B)' }}>{message}</div>}
  </div>;
}
