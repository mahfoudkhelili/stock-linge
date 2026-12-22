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

const REQUIRED_CSV_COLUMNS = [
  'reference_1',
  'product_ref',
  'name',
  'retail_price',
  'wholesale_price',
  'pmp',
  'current_quantity',
];

const normalizeCode = value => String(value || '').trim().toLocaleUpperCase('fr');

const fieldStyle = {
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  padding: '11px 12px',
  border: '1px solid var(--ls-border, #cbd5e1)',
  borderRadius: 9,
  background: 'var(--ls-card, #fff)',
  color: 'var(--ls-text, inherit)',
  fontSize: 15,
};

const primaryStyle = {
  border: 0,
  borderRadius: 9,
  padding: '11px 16px',
  background: 'var(--ls-accent, #607A9B)',
  color: '#fff',
  fontWeight: 700,
  cursor: 'pointer',
};

const secondaryStyle = {
  border: '1px solid var(--ls-border, #cbd5e1)',
  borderRadius: 9,
  padding: '10px 14px',
  background: 'var(--ls-card, #fff)',
  color: 'var(--ls-text, inherit)',
  cursor: 'pointer',
};

function makeInventoryBarcode() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  const digits = (BigInt('0x' + hex) % 100000000000n).toString().padStart(11, '0');
  return '29' + digits;
}

function formatQuantity(value) {
  return Number(value || 0).toLocaleString('fr-FR', { maximumFractionDigits: 3 });
}

export default function InventairePreview({ user, makeQrDataUrl }) {
  const [warehouse, setWarehouse] = useState(WAREHOUSES[0].label);
  const [method, setMethod] = useState('method_1');
  const [warehouseProducts, setWarehouseProducts] = useState([]);
  const [warehouseCounts, setWarehouseCounts] = useState({});
  const [catalogueLoading, setCatalogueLoading] = useState(false);
  const [csvFileName, setCsvFileName] = useState('');
  const [csvPreview, setCsvPreview] = useState([]);
  const [csvStats, setCsvStats] = useState(null);
  const [csvError, setCsvError] = useState('');
  const [importTarget, setImportTarget] = useState('all');
  const [catalogueSaving, setCatalogueSaving] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [productKey, setProductKey] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [addQuantities, setAddQuantities] = useState({});
  const [draftItems, setDraftItems] = useState([]);
  const [prepareScanValue, setPrepareScanValue] = useState('');
  const [finalScanValue, setFinalScanValue] = useState('');
  const [preparedTicket, setPreparedTicket] = useState(null);
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [messageKind, setMessageKind] = useState('info');

  function getWarehouseId(label) {
    return WAREHOUSES.find(item => item.label === label)?.id || WAREHOUSES[0].id;
  }

  async function loadWarehouseCatalogue() {
    if (!user?.id) return;
    setCatalogueLoading(true);
    try {
      const warehouseId = getWarehouseId(warehouse);
      const allRows = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from('inventaire_catalogue')
          .select('id,warehouse_id,code,reference_1,product_name,raw_data,source_file_name,imported_at,row_number')
          .eq('warehouse_id', warehouseId)
          .order('product_name', { ascending: true })
          .range(from, from + 999);
        if (error) throw error;
        allRows.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
      setWarehouseProducts(allRows.map(row => ({
        id: row.id,
        catalog_source: 'inventaire_catalogue',
        product_ref: row.code || '',
        reference_1: row.reference_1 || '',
        name: row.product_name || '',
        retail_price: row.raw_data?.retail_price ?? '',
        wholesale_price: row.raw_data?.wholesale_price ?? '',
        pmp: row.raw_data?.pmp ?? '',
        current_quantity: row.raw_data?.current_quantity ?? '',
        raw_data: row.raw_data || {},
      })));
    } catch (error) {
      setMessage('Erreur de chargement du catalogue Inventaire : ' + (error?.message || error));
      setMessageKind('error');
      setWarehouseProducts([]);
    } finally {
      setCatalogueLoading(false);
    }
  }

  async function loadWarehouseCounts() {
    if (!user?.id) return;
    const results = await Promise.all(WAREHOUSES.map(async item => {
      const { count, error } = await supabase
        .from('inventaire_catalogue')
        .select('id', { count: 'exact', head: true })
        .eq('warehouse_id', item.id);
      if (error) throw error;
      return [item.id, count || 0];
    }));
    setWarehouseCounts(Object.fromEntries(results));
  }

  function handleCsvFile(file) {
    setCsvFileName(file?.name || '');
    setCsvPreview([]);
    setCsvStats(null);
    setCsvError('');
    if (!file) return;
    Papa.parse(file, {
      header: true,
      skipEmptyLines: 'greedy',
      delimiter: '',
      transformHeader: header => String(header || '').replace(/^\\uFEFF/, '').trim().toLowerCase(),
      complete: result => {
        const headers = result.meta?.fields || [];
        const missing = REQUIRED_CSV_COLUMNS.filter(column => !headers.includes(column));
        if (missing.length) {
          setCsvError('Colonnes manquantes : ' + missing.join(', '));
          return;
        }
        if (result.errors?.length) {
          setCsvError('Le CSV contient des erreurs de lecture : ' + result.errors.slice(0, 3).map(item => item.message).join(' ; '));
          return;
        }
        const rows = (result.data || []).map((raw, index) => {
          const clean = {};
          REQUIRED_CSV_COLUMNS.forEach(column => {
            clean[column] = String(raw[column] ?? '').trim();
          });
          clean.__row_number = index + 2;
          return clean;
        }).filter(row => REQUIRED_CSV_COLUMNS.some(column => row[column] !== ''));
        const emptyCodes = rows.filter(row => !row.product_ref).length;
        const emptyNames = rows.filter(row => !row.name).length;
        const codeCounts = new Map();
        const barcodeCounts = new Map();
        rows.forEach(row => {
          const code = normalizeCode(row.product_ref);
          if (code) codeCounts.set(code, (codeCounts.get(code) || 0) + 1);
          const barcode = String(row.reference_1 || '').trim();
          if (barcode) barcodeCounts.set(barcode, (barcodeCounts.get(barcode) || 0) + 1);
        });
        const duplicateCodes = [...codeCounts.values()].filter(count => count > 1).length;
        const duplicateBarcodes = [...barcodeCounts.values()].filter(count => count > 1).length;
        const missingBarcodes = rows.filter(row => !row.reference_1).length;
        setCsvPreview(rows);
        setCsvStats({
          rows: rows.length,
          emptyCodes,
          emptyNames,
          duplicateCodes,
          duplicateBarcodes,
          missingBarcodes,
        });
        if (!rows.length) setCsvError('Le fichier ne contient aucun produit.');
        else if (emptyCodes || emptyNames || duplicateCodes) {
          setCsvError('Import bloqué : chaque produit doit avoir un product_ref et un name, et chaque product_ref doit être unique.');
        }
      },
      error: error => setCsvError('Erreur de lecture du CSV : ' + (error?.message || error)),
    });
  }

  async function importCatalogueCsv() {
    if (!csvPreview.length || !csvStats || csvError || !user?.id) return;
    setCatalogueSaving(true);
    setMessage('');
    try {
      const targetWarehouses = importTarget === 'all'
        ? WAREHOUSES
        : WAREHOUSES.filter(item => item.id === importTarget);
      let inserted = 0;
      let updated = 0;
      for (const target of targetWarehouses) {
        const existingRows = [];
        for (let from = 0; ; from += 1000) {
          const { data, error } = await supabase
            .from('inventaire_catalogue')
            .select('id,code,reference_1,product_name,raw_data')
            .eq('warehouse_id', target.id)
            .range(from, from + 999);
          if (error) throw error;
          existingRows.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
        const existingByCode = new Map();
        const duplicatedDatabaseCodes = [];
        existingRows.forEach(row => {
          const key = normalizeCode(row.code);
          if (!key) return;
          if (existingByCode.has(key)) duplicatedDatabaseCodes.push(key);
          else existingByCode.set(key, row);
        });
        if (duplicatedDatabaseCodes.length) {
          throw new Error('Codes déjà dupliqués dans le catalogue de ' + target.label + ' : ' + [...new Set(duplicatedDatabaseCodes)].slice(0, 5).join(', '));
        }
        const now = new Date().toISOString();
        const payload = csvPreview.map(row => {
          const old = existingByCode.get(normalizeCode(row.product_ref));
          const previousRaw = old?.raw_data && typeof old.raw_data === 'object' ? old.raw_data : {};
          const nextRaw = { ...previousRaw };
          REQUIRED_CSV_COLUMNS.forEach(column => {
            if (row[column] !== '') nextRaw[column] = row[column];
          });
          const nextReference = row.reference_1 || old?.reference_1 || '';
          const nextName = row.name || old?.product_name || '';
          const record = {
            warehouse_id: target.id,
            code: old?.code || row.product_ref,
            reference_1: nextReference || null,
            product_name: nextName,
            raw_data: nextRaw,
            source_file_name: csvFileName,
            imported_at: now,
            imported_by: user.id,
            row_number: row.__row_number,
          };
          if (old?.id) record.id = old.id;
          return record;
        });
        for (let offset = 0; offset < payload.length; offset += 400) {
          const { error } = await supabase
            .from('inventaire_catalogue')
            .upsert(payload.slice(offset, offset + 400), { onConflict: 'id' });
          if (error) throw error;
        }
        const targetUpdated = payload.filter(row => Boolean(row.id)).length;
        updated += targetUpdated;
        inserted += payload.length - targetUpdated;
      }
      await loadWarehouseCatalogue();
      await loadWarehouseCounts();
      setCsvPreview([]);
      setCsvStats(null);
      setCsvFileName('');
      setCsvError('');
      setMessage('Import terminé : ' + inserted + ' nouveau(x) produit(s), ' + updated + ' mise(s) à jour dans ' + targetWarehouses.length + ' dépôt(s). Les produits absents du CSV ont été conservés.');
      setMessageKind('success');
    } catch (error) {
      setMessage('Échec de l’import : ' + (error?.message || error));
      setMessageKind('error');
    } finally {
      setCatalogueSaving(false);
    }
  }

  function normalizeInventorySearch(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('fr')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function productMatchesSearch(product, search) {
    const normalizedQuery = normalizeInventorySearch(search);
    if (!normalizedQuery) return true;
    const searchableText = normalizeInventorySearch(
      String(product?.name || '') + ' ' +
      String(product?.product_ref || '') + ' ' +
      String(product?.reference_1 || '')
    );
    const words = searchableText.split(/\s+/).filter(Boolean);
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    return tokens.every(token => words.some(word => word.startsWith(token) || word.includes(token)));
  }

  const filteredProducts = useMemo(() => warehouseProducts
    .filter(product => productMatchesSearch(product, productSearch))
    .slice(0, 20), [warehouseProducts, productSearch]);

  const selectedProduct = warehouseProducts.find(
    product => productKey === product.catalog_source + ':' + product.id
  ) || null;

  function addProductToList(product, requestedQuantity) {
    const key = product.catalog_source + ':' + product.id;
    const enteredQuantity = Number(typeof requestedQuantity === 'undefined' ? (addQuantities[key] ?? '1') : requestedQuantity);
    if (!Number.isFinite(enteredQuantity) || enteredQuantity <= 0) {
      setMessage('Saisissez une quantité supérieure à zéro.');
      setMessageKind('error');
      return;
    }
    setDraftItems(current => {
      const existing = current.find(item => item.key === key);
      if (existing) return current.map(item => item.key === key ? { ...item, quantity: item.quantity + enteredQuantity } : item);
      return [...current, { key, product, quantity: enteredQuantity }];
    });
    setAddQuantities(current => ({ ...current, [key]: '1' }));
    setQuantity('1');
    setProductKey('');
    setMessage('Produit ajouté à la liste.');
    setMessageKind('success');
  }

  function updateDraftQuantity(key, value) {
    const next = Number(value);
    setDraftItems(current => current.map(item => item.key === key ? { ...item, quantity: value === '' ? '' : (Number.isFinite(next) && next > 0 ? next : item.quantity) } : item));
  }

  function removeDraftProduct(key) {
    setDraftItems(current => current.filter(item => item.key !== key));
  }

  async function loadTickets() {
    if (!user?.id) return;
    setLoading(true);
    const { data, error } = await supabase
      .from('inventaire_test_tickets')
      .select('*')
      .eq('warehouse', warehouse)
      .order('created_at', { ascending: false })
      .limit(150);
    if (error) {
      setMessage('Erreur de chargement des tickets : ' + error.message);
      setMessageKind('error');
    } else {
      setTickets(data || []);
    }
    setLoading(false);
  }

  useEffect(() => {
    setPreparedTicket(null);
    setPrepareScanValue('');
    setFinalScanValue('');
    setProductSearch('');
    setDraftItems([]);
    loadTickets();
    loadWarehouseCatalogue();
    loadWarehouseCounts().catch(error => {
      setMessage('Erreur de comptage des catalogues : ' + (error?.message || error));
      setMessageKind('error');
    });
  }, [warehouse, user?.id]);

  async function downloadTicket(ticket, barcodeValue, isPreparation = false) {
    if (!makeQrDataUrl) throw new Error('Le générateur QR est indisponible.');
    const qr = makeQrDataUrl(barcodeValue);
    const { jsPDF } = await import('jspdf');
    const width = 70;
    const height = 40;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [width, height] });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text(String(ticket.warehouse || warehouse), 68, 4, { align: 'right' });
    doc.addImage(qr, 'PNG', 3, 7, 25, 25);
    const textX = 31;
    const textWidth = 36;
    doc.setFontSize(9);
    const nameLines = doc.splitTextToSize(String(ticket.product_name || ''), textWidth).slice(0, 3);
    doc.text(nameLines, textX, 13, { lineHeightFactor: 1.05 });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text('Réf. ' + String(ticket.product_ref || '—'), textX, 29);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(
      isPreparation ? 'Quantité à saisir après scan' : 'Quantité : ' + formatQuantity(ticket.quantity),
      textX,
      35
    );
    doc.save((isPreparation ? 'ticket-preparation-' : 'inventaire-') + String(ticket.id).slice(0, 8) + '.pdf');
  }

  async function createMethodOneTicket() {
    if (!draftItems.length) {
      setMessage('Ajoutez au moins un produit à la liste.');
      setMessageKind('error');
      return;
    }
    if (draftItems.some(item => !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0)) {
      setMessage('Vérifiez les quantités de tous les produits.');
      setMessageKind('error');
      return;
    }
    setSaving(true);
    try {
      for (const item of draftItems) {
        let saved = null;
        let lastError = null;
        for (let attempt = 0; attempt < 5 && !saved; attempt += 1) {
          const generatedBarcode = makeInventoryBarcode();
          const { data, error } = await supabase
            .from('inventaire_test_tickets')
            .insert({
              warehouse,
              method: 'method_1',
              product_id: item.product.id,
              catalog_source: item.product.catalog_source,
              product_ref: item.product.product_ref || '',
              product_name: item.product.name,
              quantity: Number(item.quantity),
              generated_barcode: generatedBarcode,
              status: 'generated',
              created_by: user.id,
              generated_at: new Date().toISOString(),
            })
            .select('*')
            .single();
          if (!error) saved = data;
          else {
            lastError = error;
            if (error.code !== '23505') throw error;
          }
        }
        if (!saved) throw lastError || new Error('Impossible de générer un code unique.');
        await downloadTicket(saved, saved.generated_barcode, false);
      }
      const count = draftItems.length;
      setDraftItems([]);
      setQuantity('1');
      setMessage(count + ' ticket(s) créé(s) et enregistré(s). Les QR codes sont prêts à imprimer.');
      setMessageKind('success');
      await loadTickets();
    } catch (error) {
      setMessage('Échec de création : ' + (error?.message || error));
      setMessageKind('error');
      await loadTickets();
    } finally {
      setSaving(false);
    }
  }

  async function prepareMethodTwoTicket() {
    if (!draftItems.length) {
      setMessage('Ajoutez au moins un produit à la liste.');
      setMessageKind('error');
      return;
    }
    const invalid = draftItems.find(item => !/^\\d{1,41}$/.test(String(item.product.reference_1 || '').trim()));
    if (invalid) {
      setMessage('Le produit « ' + invalid.product.name + ' » ne possède pas de REFERENCE 1 numérique valide.');
      setMessageKind('error');
      return;
    }
    setSaving(true);
    try {
      for (const item of draftItems) {
        const sourceBarcode = String(item.product.reference_1 || '').trim();
        const { data, error } = await supabase
          .from('inventaire_test_tickets')
          .insert({
            warehouse,
            method: 'method_2',
            product_id: item.product.id,
            catalog_source: item.product.catalog_source,
            product_ref: item.product.product_ref || '',
            product_name: item.product.name,
            source_barcode: sourceBarcode,
            quantity: null,
            status: 'prepared',
            created_by: user.id,
          })
          .select('*')
          .single();
        if (error) throw error;
        await downloadTicket(data, sourceBarcode, true);
      }
      const count = draftItems.length;
      setDraftItems([]);
      setMessage(count + ' ticket(s) préparatoire(s) créé(s) et prêt(s) à imprimer.');
      setMessageKind('success');
      await loadTickets();
    } catch (error) {
      setMessage('Échec de préparation : ' + (error?.message || error));
      setMessageKind('error');
      await loadTickets();
    } finally {
      setSaving(false);
    }
  }

  async function findPreparedTicket(value) {
    const scanned = String(value || '').trim();
    if (!scanned) return;
    setSaving(true);
    try {
      const { data, error } = await supabase
        .from('inventaire_test_tickets')
        .select('*')
        .eq('warehouse', warehouse)
        .eq('method', 'method_2')
        .eq('source_barcode', scanned)
        .eq('status', 'prepared')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        setPreparedTicket(null);
        setMessage('Aucun ticket préparatoire en attente ne correspond à ce code dans ce المستودع.');
        setMessageKind('error');
        return;
      }
      setPreparedTicket(data);
      setQuantity('');
      setMessage('Produit reconnu : ' + data.product_name + '. Saisissez maintenant la quantité réelle.');
      setMessageKind('success');
    } catch (error) {
      setMessage('Erreur de lecture : ' + (error?.message || error));
      setMessageKind('error');
    } finally {
      setSaving(false);
      setPrepareScanValue('');
    }
  }

  async function finalizeMethodTwoTicket() {
    if (!preparedTicket) return;
    const enteredQuantity = Number(quantity);
    if (!Number.isFinite(enteredQuantity) || enteredQuantity <= 0) {
      setMessage('Saisissez une quantité supérieure à zéro.');
      setMessageKind('error');
      return;
    }
    setSaving(true);
    try {
      let saved = null;
      let lastError = null;
      for (let attempt = 0; attempt < 5 && !saved; attempt += 1) {
        const generatedBarcode = makeInventoryBarcode();
        const { data, error } = await supabase
          .from('inventaire_test_tickets')
          .update({
            quantity: enteredQuantity,
            generated_barcode: generatedBarcode,
            status: 'generated',
            generated_at: new Date().toISOString(),
          })
          .eq('id', preparedTicket.id)
          .eq('status', 'prepared')
          .select('*')
          .maybeSingle();
        if (!error && data) saved = data;
        else if (error) {
          lastError = error;
          if (error.code !== '23505') throw error;
        } else {
          throw new Error('Ce ticket a déjà été traité. Rechargez la liste.');
        }
      }
      if (!saved) throw lastError || new Error('Impossible de générer un code unique.');
      await downloadTicket(saved, saved.generated_barcode, false);
      setPreparedTicket(null);
      setQuantity('');
      setMessage('Nouveau QR créé avec la quantité. Imprimez-le et collez-le sur le produit.');
      setMessageKind('success');
      await loadTickets();
    } catch (error) {
      setMessage('Échec de création du QR final : ' + (error?.message || error));
      setMessageKind('error');
    } finally {
      setSaving(false);
    }
  }

  async function scanFinalTicket(value) {
    const scanned = String(value || '').trim();
    if (!scanned) return;
    setSaving(true);
    try {
      const { data: ticket, error: lookupError } = await supabase
        .from('inventaire_test_tickets')
        .select('*')
        .eq('warehouse', warehouse)
        .eq('generated_barcode', scanned)
        .maybeSingle();
      if (lookupError) throw lookupError;
      if (!ticket) {
        setMessage('Code inconnu dans ce المستودع. Vérifiez le choix du المستودع et le ticket.');
        setMessageKind('error');
        return;
      }
      if (ticket.status === 'scanned') {
        setMessage('Ce ticket a déjà été scanné. Quantité enregistrée : ' + formatQuantity(ticket.quantity) + '. Aucun doublon ajouté.');
        setMessageKind('error');
        return;
      }
      if (ticket.status !== 'generated') {
        setMessage('Ce ticket n’est pas encore prêt pour le scan final.');
        setMessageKind('error');
        return;
      }
      const { data: updated, error: updateError } = await supabase
        .from('inventaire_test_tickets')
        .update({
          status: 'scanned',
          scanned_at: new Date().toISOString(),
          scanned_by: user.id,
          scan_count: 1,
        })
        .eq('id', ticket.id)
        .eq('status', 'generated')
        .select('*')
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated) {
        setMessage('Ce ticket vient d’être scanné dans une autre session. Aucun doublon ajouté.');
        setMessageKind('error');
        return;
      }
      setMessage('Inventaire enregistré : ' + updated.product_name + ' — ' + formatQuantity(updated.quantity) + '.');
      setMessageKind('success');
      await loadTickets();
    } catch (error) {
      setMessage('Erreur pendant le scan : ' + (error?.message || error));
      setMessageKind('error');
    } finally {
      setSaving(false);
      setFinalScanValue('');
    }
  }

  async function reprintTicket(ticket) {
    try {
      if (ticket.status === 'prepared') {
        await downloadTicket(ticket, ticket.source_barcode, true);
      } else if (ticket.generated_barcode) {
        await downloadTicket(ticket, ticket.generated_barcode, false);
      }
      setMessage('Le ticket a été régénéré.');
      setMessageKind('success');
    } catch (error) {
      setMessage('Erreur de réimpression : ' + (error?.message || error));
      setMessageKind('error');
    }
  }

  const generatedCount = tickets.filter(ticket => ticket.status === 'generated').length;
  const scannedCount = tickets.filter(ticket => ticket.status === 'scanned').length;
  const preparedCount = tickets.filter(ticket => ticket.status === 'prepared').length;

  return (
    <section style={{ display: 'grid', gap: 14 }}>
      <div className="ls-panel" style={{ padding: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0 }}>Base de données indépendante — CSV</h2>
            <div className="ls-muted" style={{ fontSize: 13, marginTop: 4 }}>
              Catalogue Inventaire séparé de « Tous les produits » et du stock réel. Chaque dépôt possède son propre jeu de données.
            </div>
          </div>
          <span style={{ border: '1px solid var(--ls-border)', borderRadius: 20, padding: '5px 10px', fontSize: 12, fontWeight: 700 }}>TEST</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(155px,1fr))', gap: 9, marginTop: 14 }}>
          {WAREHOUSES.map(item => (
            <button key={item.id} type="button" onClick={() => setWarehouse(item.label)} style={{
              textAlign: 'left', border: '1px solid ' + (warehouse === item.label ? 'var(--ls-accent,#607A9B)' : 'var(--ls-border)'),
              borderRadius: 10, padding: 11, background: warehouse === item.label ? 'var(--ls-panel-bg,rgba(96,122,155,.08))' : 'var(--ls-card,#fff)',
              color: 'var(--ls-text,inherit)', cursor: 'pointer'
            }}>
              <strong style={{ display: 'block' }}>{item.label}</strong>
              <span className="ls-muted" style={{ fontSize: 12 }}>{catalogueLoading && warehouse === item.label ? 'Chargement…' : (warehouseCounts[item.id] ?? 0) + ' produit(s)'}</span>
            </button>
          ))}
        </div>
        <div style={{ borderTop: '1px solid var(--ls-border)', marginTop: 14, paddingTop: 14, display: 'grid', gap: 10 }}>
          <strong>Importer ou mettre à jour le catalogue CSV</strong>
          <div className="ls-muted" style={{ fontSize: 13 }}>
            Colonnes attendues : reference_1, product_ref, name, retail_price, wholesale_price, pmp, current_quantity. La correspondance se fait par product_ref. Les produits absents du nouveau fichier ne sont jamais supprimés.
          </div>
          <label style={{ display: 'grid', gap: 6, fontWeight: 700 }}>
            Dépôt cible
            <select value={importTarget} onChange={event => setImportTarget(event.target.value)} style={fieldStyle}>
              <option value="all">Les six dépôts (copie indépendante dans chaque dépôt)</option>
              {WAREHOUSES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label style={{ display: 'grid', gap: 6, fontWeight: 700 }}>
            Fichier CSV
            <input type="file" accept=".csv,text/csv" style={fieldStyle} onChange={event => handleCsvFile(event.target.files?.[0] || null)} />
          </label>
          {csvFileName && <div className="ls-muted" style={{ fontSize: 13 }}>Fichier : <strong>{csvFileName}</strong></div>}
          {csvStats && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(135px,1fr))', gap: 8 }}>
              {[
                ['Lignes produits', csvStats.rows],
                ['Codes vides', csvStats.emptyCodes],
                ['Codes dupliqués', csvStats.duplicateCodes],
                ['Barcodes vides', csvStats.missingBarcodes],
                ['Barcodes dupliqués', csvStats.duplicateBarcodes],
                ['Désignations vides', csvStats.emptyNames],
              ].map(([label, value]) => (
                <div key={label} style={{ border: '1px solid var(--ls-border)', borderRadius: 9, padding: 9 }}>
                  <div className="ls-muted" style={{ fontSize: 11 }}>{label}</div>
                  <strong style={{ fontSize: 20 }}>{value}</strong>
                </div>
              ))}
            </div>
          )}
          {csvError && <div role="alert" style={{ color: '#b42318', fontSize: 13 }}>{csvError}</div>}
          {csvPreview.length > 0 && (
            <div className="ls-muted" style={{ fontSize: 12 }}>
              Aperçu : {csvPreview.slice(0, 4).map(row => row.product_ref + ' — ' + row.name).join(' · ')}
            </div>
          )}
          <button type="button" style={primaryStyle} disabled={catalogueSaving || !csvPreview.length || Boolean(csvError)} onClick={importCatalogueCsv}>
            {catalogueSaving ? 'Importation…' : 'Importer / mettre à jour le catalogue'}
          </button>
        </div>
      </div>

      <div className="ls-panel" style={{ padding: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0 }}>Inventaire — Tickets de test</h2>
            <div className="ls-muted" style={{ fontSize: 13, marginTop: 4 }}>
              Les tickets et scans restent isolés de la base commerciale réelle.
            </div>
          </div>
          <span style={{ border: '1px solid var(--ls-border)', borderRadius: 20, padding: '5px 10px', fontSize: 12, fontWeight: 700 }}>TEST</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10, marginTop: 16 }}>
          <label style={{ display: 'grid', gap: 6, fontWeight: 700 }}>
            Entrepôt actif
            <select value={warehouse} onChange={event => { setWarehouse(event.target.value); setProductKey(''); setProductSearch(''); setDraftItems([]); setAddQuantities({}); }} style={fieldStyle}>
              {WAREHOUSES.map(item => <option key={item.id} value={item.label}>{item.label}</option>)}
            </select>
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: 8 }}>
            <div style={{ border: '1px solid var(--ls-border)', borderRadius: 10, padding: 9 }}>
              <div className="ls-muted" style={{ fontSize: 11 }}>Préparés</div>
              <strong style={{ fontSize: 22 }}>{preparedCount}</strong>
            </div>
            <div style={{ border: '1px solid var(--ls-border)', borderRadius: 10, padding: 9 }}>
              <div className="ls-muted" style={{ fontSize: 11 }}>À scanner</div>
              <strong style={{ fontSize: 22 }}>{generatedCount}</strong>
            </div>
            <div style={{ border: '1px solid var(--ls-border)', borderRadius: 10, padding: 9 }}>
              <div className="ls-muted" style={{ fontSize: 11 }}>Scannés</div>
              <strong style={{ fontSize: 22 }}>{scannedCount}</strong>
            </div>
          </div>
        </div>
      </div>

      <div className="ls-panel" style={{ padding: 14 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
          <button type="button" style={method === 'method_1' ? primaryStyle : secondaryStyle} onClick={() => { setMethod('method_1'); setMessage(''); }}>
            Version test 1 — Nouveau QR
          </button>
          <button type="button" style={method === 'method_2' ? primaryStyle : secondaryStyle} onClick={() => { setMethod('method_2'); setPreparedTicket(null); setMessage(''); }}>
            Version test 2 — QR existant
          </button>
        </div>

        <div style={{ display: 'grid', gap: 12 }}>
          <div>
            <h3 style={{ margin: '0 0 6px' }}>{method === 'method_1' ? '1. Créer un ticket avec un nouveau code' : '1. Préparer un ticket avec le code actuel'}</h3>
            <div className="ls-muted" style={{ fontSize: 13 }}>
              Catalogue unifié du site : produits Linge et Tapis. Le choix du dépôt détermine uniquement où le ticket est enregistré.
            </div>
          </div>
          <div style={{ marginTop: 14 }}>
            <input
              className="ls-search"
              style={{ ...fieldStyle, marginTop: 4 }}
              value={productSearch}
              onChange={event => setProductSearch(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  const first = filteredProducts[0];
                  if (first) addProductToList(first, addQuantities[first.catalog_source + ':' + first.id] ?? 1);
                }
              }}
              placeholder="Rechercher par désignation ou référence… (Entrée pour ajouter le premier résultat)"
            />
            {productSearch.trim() && (
              <div className="ls-table-wrap ls-force-table" style={{ marginTop: 10 }}>
                <table className="ls-table label-picker-table sales-search-table">
                  <colgroup><col style={{ width: '58%' }} /><col style={{ width: '24%' }} /><col style={{ width: '18%' }} /></colgroup>
                  <thead><tr><th>Désignation</th><th>Quantité</th><th>Action</th></tr></thead>
                  <tbody>
                    {filteredProducts.map(product => {
                      const key = product.catalog_source + ':' + product.id;
                      return (
                        <tr key={key}>
                          <td><strong>{product.name}</strong>{product.catalog_source === 'tapis_products' ? <small style={{ display: 'block', color: '#64748b' }}>Tapis</small> : null}</td>
                          <td>
                            <div className="label-qty-control">
                              <input type="number" min="0.01" step="any" aria-label={'Quantité à ajouter pour ' + product.name} style={{ ...fieldStyle, width: 82 }} value={addQuantities[key] ?? '1'} onChange={event => setAddQuantities(current => ({ ...current, [key]: event.target.value }))} />
                              <button type="button" className="label-qty-plus" aria-label={'Augmenter la quantité pour ' + product.name} onClick={() => setAddQuantities(current => ({ ...current, [key]: String(Math.max(0.01, Number(current[key] ?? 1) + 1)) }))}>+</button>
                            </div>
                          </td>
                          <td><button type="button" style={primaryStyle} disabled={saving} onClick={() => addProductToList(product, addQuantities[key] ?? 1)}>Ajouter</button></td>
                        </tr>
                      );
                    })}
                    {filteredProducts.length === 0 && <tr><td colSpan={3}>Aucun produit trouvé.</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div style={{ border: '1px solid var(--ls-border)', borderRadius: 10, padding: 12, display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong>Liste des produits à inventorier</strong>
              <span className="ls-muted" style={{ fontSize: 12 }}>{draftItems.length} produit(s)</span>
            </div>
            {draftItems.length ? (
              <div className="ls-table-wrap ls-force-table" style={{ marginTop: 4 }}>
                <table className="ls-table sales-lines-table" style={{ width: '100%', minWidth: 430 }}>
                  <colgroup>
                    <col style={{ width: '62%' }} />
                    <col style={{ width: '23%' }} />
                    <col style={{ width: '15%' }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>Désignation</th>
                      <th>Quantité</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {draftItems.map(item => (
                      <tr key={item.key}>
                        <td style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.35 }}>
                          <strong>{item.product.name}</strong>
                          {item.product.catalog_source === 'tapis_products' ? <small style={{ marginInlineStart: 7, color: '#64748b' }}>Tapis</small> : null}
                        </td>
                        <td>
                          <div className="label-qty-control">
                            <input aria-label={'Quantité pour ' + item.product.name} type="number" min="0.001" step="0.001" value={item.quantity} onChange={event => updateDraftQuantity(item.key, event.target.value)} style={{ ...fieldStyle, width: 82 }} />
                            <button type="button" className="label-qty-plus" aria-label={'Augmenter la quantité pour ' + item.product.name} disabled={saving} onClick={() => updateDraftQuantity(item.key, String(Number(item.quantity || 0) + 1))}>+</button>
                          </div>
                        </td>
                        <td>
                          <button type="button" style={secondaryStyle} disabled={saving} onClick={() => removeDraftProduct(item.key)}>Retirer</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <div className="ls-muted" style={{ fontSize: 13 }}>Aucun produit ajouté pour le moment.</div>}
          </div>
          {method === 'method_1' ? (
            <button type="button" style={primaryStyle} disabled={saving || !draftItems.length} onClick={createMethodOneTicket}>
              {saving ? 'Enregistrement…' : 'Valider et imprimer les tickets'}
            </button>
          ) : (
            <button type="button" style={primaryStyle} disabled={saving || !draftItems.length} onClick={prepareMethodTwoTicket}>
              {saving ? 'Préparation…' : 'Créer et imprimer les tickets préparatoires'}
            </button>
          )}
          {method === 'method_2' && (
            <div style={{ borderTop: '1px solid var(--ls-border)', paddingTop: 14, display: 'grid', gap: 10 }}>
              <div>
                <h3 style={{ margin: 0 }}>2. Scanner le ticket préparatoire et saisir la quantité</h3>
                <div className="ls-muted" style={{ fontSize: 13, marginTop: 4 }}>
                  La douchette fonctionne comme un clavier : cliquez dans le champ, scannez le QR, puis validez avec Entrée.
                </div>
              </div>
              <input
                value={prepareScanValue}
                onChange={event => setPrepareScanValue(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); findPreparedTicket(prepareScanValue); } }}
                placeholder="Scanner ici le code actuel du ticket…"
                style={fieldStyle}
                autoComplete="off"
              />
              {preparedTicket && (
                <div style={{ border: '1px solid var(--ls-border)', borderRadius: 10, padding: 12, display: 'grid', gap: 8 }}>
                  <strong>{preparedTicket.product_name}</strong>
                  <span className="ls-muted" style={{ fontSize: 12 }}>Ticket préparé le {new Date(preparedTicket.created_at).toLocaleString('fr-FR')}</span>
                  <label style={{ display: 'grid', gap: 6, fontWeight: 700 }}>
                    Quantité réelle
                    <input type="number" min="0.001" step="0.001" value={quantity} onChange={event => setQuantity(event.target.value)} style={fieldStyle} />
                  </label>
                  <button type="button" style={primaryStyle} disabled={saving || !quantity} onClick={finalizeMethodTwoTicket}>
                    {saving ? 'Création…' : 'Créer et imprimer le nouveau QR'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="ls-panel" style={{ padding: 14 }}>
        <h3 style={{ margin: '0 0 6px' }}>3. Lecture finale par douchette</h3>
        <div className="ls-muted" style={{ fontSize: 13, marginBottom: 10 }}>
          Scannez le nouveau ticket collé sur le produit. Le système enregistre la quantité dans la base de test de {warehouse}.
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            value={finalScanValue}
            onChange={event => setFinalScanValue(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); scanFinalTicket(finalScanValue); } }}
            placeholder="Scanner le nouveau QR ici…"
            style={{ ...fieldStyle, flex: '1 1 260px' }}
            autoComplete="off"
          />
          <button type="button" style={secondaryStyle} disabled={saving || !finalScanValue.trim()} onClick={() => scanFinalTicket(finalScanValue)}>
            Enregistrer le scan
          </button>
        </div>
      </div>

      <div className="ls-panel" style={{ padding: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>Tickets enregistrés — {warehouse}</h3>
            <div className="ls-muted" style={{ fontSize: 12 }}>{tickets.length} ticket(s) dans cette version de test.</div>
          </div>
          <button type="button" style={secondaryStyle} onClick={loadTickets} disabled={loading}>{loading ? 'Chargement…' : 'Actualiser'}</button>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="ls-table" style={{ minWidth: 680, width: '100%' }}>
            <thead><tr><th>Produit</th><th>Méthode</th><th>Quantité</th><th>Code</th><th>État</th><th>Action</th></tr></thead>
            <tbody>
              {tickets.map(ticket => (
                <tr key={ticket.id}>
                  <td><strong>{ticket.product_name}</strong><div className="ls-muted" style={{ fontSize: 11 }}>{ticket.product_ref}</div></td>
                  <td>{ticket.method === 'method_1' ? 'Version 1' : 'Version 2'}</td>
                  <td>{ticket.quantity == null ? 'À saisir' : formatQuantity(ticket.quantity)}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{ticket.generated_barcode || ticket.source_barcode || '—'}</td>
                  <td>{ticket.status === 'prepared' ? 'Préparé' : ticket.status === 'generated' ? 'À scanner' : 'Scanné'}</td>
                  <td><button type="button" style={secondaryStyle} onClick={() => reprintTicket(ticket)}>Réimprimer</button></td>
                </tr>
              ))}
              {!tickets.length && <tr><td colSpan={6} style={{ textAlign: 'center', padding: 18 }}>{loading ? 'Chargement…' : 'Aucun ticket pour ce dépôt.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {message && (
        <div role="status" style={{
          padding: 12,
          borderRadius: 10,
          border: '1px solid var(--ls-border)',
          color: messageKind === 'error' ? '#b42318' : messageKind === 'success' ? '#16794b' : 'var(--ls-text)',
          background: 'var(--ls-panel-bg, transparent)',
        }}>
          {message}
        </div>
      )}
    </section>
  );
}
