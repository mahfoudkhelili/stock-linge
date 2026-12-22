import { useEffect, useRef, useState } from 'react';
import Papa from 'papaparse';
import { supabase } from './supabase';

const WAREHOUSES = [
  { id: 'salle_de_bain', label: 'Salle de bain' },
  { id: 'ortum', label: 'Ortum' },
  { id: 'fouad', label: 'Fouad' },
  { id: 'tapis', label: 'Tapis' },
  { id: 'mag_1er_etage', label: 'Mag 1er etage' },
  { id: 'mag_rdc', label: 'Mag rdc' },
];

const BLE_SERVICE = '0000fff0-0000-1000-8000-00805f9b34fb';
const BLE_WRITE = '0000fff2-0000-1000-8000-00805f9b34fb';

function printerText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function wrapDesignation(value, maxLength = 34, maxLines = 3) {
  const words = printerText(value).split(' ').filter(Boolean);
  const lines = [];
  let current = '';
  for (const word of words) {
    const next = current ? current + ' ' + word : word;
    if (next.length > maxLength && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

function makeTicketTspl(product, settings = {}) {
  const reference = String(product.reference_1 || '').trim();
  if (!/^\\d{1,41}$/.test(reference)) {
    throw new Error('REFERENCE 1 doit contenir uniquement des chiffres (1 à 41).');
  }
  const config = {
    paperWidth: 100, paperHeight: 100, gap: 2, qrX: 280, qrY: 65, qrScale: 8,
    textX: 65, textY: 390, fontSize: 2, lineSpacing: 48, maxLines: 3,
    showReference: true, showDesignation: true, showQuantity: true, ...settings,
  };
  const commands = [
    `SIZE ${config.paperWidth} mm,${config.paperHeight} mm`,
    `GAP ${config.gap} mm,0 mm`,
    'DIRECTION 1',
    'CODEPAGE 850',
    'CLS',
    `QRCODE ${config.qrX},${config.qrY},L,${config.qrScale},A,0,M2,S7,"${reference}"`,
  ];
  let textY = Number(config.textY) || 390;
  if (config.showReference) {
    commands.push(`TEXT ${config.textX},${textY},"3",0,${config.fontSize},${config.fontSize},"REF : ${reference}"`);
    textY += config.lineSpacing;
  }
  if (config.showDesignation) {
    wrapDesignation(product.name, 34, config.maxLines).forEach(line => {
      commands.push(`TEXT ${config.textX},${textY},"3",0,${config.fontSize},${config.fontSize},"${line}"`);
      textY += config.lineSpacing;
    });
  }
  if (config.showQuantity) {
    commands.push(`TEXT ${config.textX},${textY},"3",0,${config.fontSize},${config.fontSize},"Qte : ${product.ticket_quantity ?? '________________'}"`);
  }
  commands.push('PRINT 1,1');
  return new TextEncoder().encode(commands.join('\\r\\n') + '\\r\\n');
}

async function sendToPrinter(characteristic, bytes) {
  const chunkSize = 20;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.slice(offset, offset + chunkSize);
    if (characteristic.properties.write && characteristic.writeValueWithResponse) {
      await characteristic.writeValueWithResponse(chunk);
    } else if (characteristic.properties.writeWithoutResponse && characteristic.writeValueWithoutResponse) {
      await characteristic.writeValueWithoutResponse(chunk);
      await new Promise((resolve) => setTimeout(resolve, 35));
    } else {
      throw new Error('Le canal Bluetooth ne permet pas l’écriture TSPL.');
    }
  }
}

function productKey(product) {
  return `${product.catalog_source || 'products'}:${product.id}`;
}

export default function Inventaire({ catalogProducts = [], productMatchesSearch, user }) {
  const [warehouse, setWarehouse] = useState('salle_de_bain');
  const [search, setSearch] = useState('');
  const [inventoryProducts, setInventoryProducts] = useState([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [ticketSettings, setTicketSettings] = useState({ ticket: {}, final: {} });
  const [printerConnected, setPrinterConnected] = useState(false);
  const [printerBusy, setPrinterBusy] = useState(false);
  const [printBusyKey, setPrintBusyKey] = useState('');
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState('info');
  const [counts, setCounts] = useState({ ticket: null, final: null });
  const [scanInput, setScanInput] = useState('');
  const [scanMessage, setScanMessage] = useState('');
  const [scanCandidates, setScanCandidates] = useState([]);
  const [selectedFinalProduct, setSelectedFinalProduct] = useState(null);
  const [quantity, setQuantity] = useState('1');
  const [finalBusy, setFinalBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [csvFileName, setCsvFileName] = useState('');
  const [csvRows, setCsvRows] = useState([]);
  const [csvStats, setCsvStats] = useState(null);
  const [csvError, setCsvError] = useState('');
  const [csvBusy, setCsvBusy] = useState(false);
  const [csvTarget, setCsvTarget] = useState('all');
  const [warehouseCounts, setWarehouseCounts] = useState({});
  const videoRef = useRef(null);
  const printerDeviceRef = useRef(null);
  const printerCharacteristicRef = useRef(null);

  const products = inventoryProducts;
  const normalizeCode = value => String(value || '').trim().toLocaleUpperCase('fr');
  const requiredCsvColumns = ['reference_1','product_ref','name','retail_price','wholesale_price','pmp','current_quantity'];
  const ticketTable = `ticket_imprime_${warehouse}`;
  const finalTable = `tableau_inv_final_${warehouse}`;
  const searchResults = search.trim()
    ? products.filter((product) => productMatchesSearch?.(product, search)).slice(0, 30)
    : [];

  useEffect(() => {
    let cancelled = false;
    loadWarehouseCounts().catch(error => showMessage('Comptage des dépôts impossible : ' + error.message, 'error'));
    async function loadCatalogueAndSettings() {
      setCatalogLoading(true);
      const [{ data, error }, { data: settingRow }] = await Promise.all([
        supabase.from('inventaire_catalogue').select('id,warehouse_id,code,reference_1,product_name').eq('warehouse_id', warehouse).order('product_name').range(0, 9999),
        supabase.from('app_settings').select('value').eq('key', 'inventaire_ticket_settings').maybeSingle(),
      ]);
      if (cancelled) return;
      if (error) showMessage('Chargement du catalogue Inventaire impossible : ' + error.message, 'error');
      else setInventoryProducts((data || []).map(row => ({ id: row.id, product_ref: row.code || null, reference_1: row.reference_1 || '', name: row.product_name, retail_price: row.raw_data?.retail_price ?? '', wholesale_price: row.raw_data?.wholesale_price ?? '', pmp: row.raw_data?.pmp ?? '', current_quantity: row.raw_data?.current_quantity ?? '', raw_data: row.raw_data || {}, catalog_source: 'inventaire_catalogue' })));
      if (settingRow?.value) setTicketSettings({ ticket: settingRow.value.ticket || {}, final: settingRow.value.final || {} });
      setCatalogLoading(false);
    }
    loadCatalogueAndSettings();
    return () => { cancelled = true; };
  }, [warehouse]);

  useEffect(() => {
    let cancelled = false;
    async function loadCounts() {
      const [ticketResult, finalResult] = await Promise.all([
        supabase.from(ticketTable).select('id', { count: 'exact', head: true }),
        supabase.from(finalTable).select('id', { count: 'exact', head: true }),
      ]);
      if (cancelled) return;
      setCounts({
        ticket: ticketResult.error ? null : ticketResult.count,
        final: finalResult.error ? null : finalResult.count,
      });
    }
    loadCounts();
    return () => { cancelled = true; };
  }, [ticketTable, finalTable]);

  useEffect(() => () => {
    try {
      if (printerDeviceRef.current?.gatt?.connected) printerDeviceRef.current.gatt.disconnect();
    } catch {}
  }, []);

  useEffect(() => {
    if (!cameraOpen) return undefined;
    let stream = null;
    let timeoutId = null;
    let stopped = false;

    const stopCamera = () => {
      stopped = true;
      if (timeoutId) clearTimeout(timeoutId);
      if (stream) stream.getTracks().forEach((track) => track.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };

    const runCamera = async () => {
      if (!('BarcodeDetector' in window)) {
        setCameraError('La lecture caméra QR n’est pas prise en charge par ce navigateur. Utilisez le lecteur QR USB/Bluetooth ou saisissez/scannez la REF dans le champ.');
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('La caméra n’est pas accessible. Utilisez le champ de saisie REF.');
        return;
      }
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (stopped || !videoRef.current) return;
      videoRef.current.srcObject = stream;
      await videoRef.current.play();

      const detectLoop = async () => {
        if (stopped || !videoRef.current) return;
        try {
          const results = await detector.detect(videoRef.current);
          if (results?.length && results[0]?.rawValue) {
            const scannedReference = String(results[0].rawValue).trim();
            stopCamera();
            setCameraOpen(false);
            setScanInput(scannedReference);
            matchScannedReference(scannedReference);
            return;
          }
        } catch (error) {
          setCameraError('Erreur pendant la lecture QR : ' + (error?.message || 'lecture impossible'));
        }
        timeoutId = setTimeout(detectLoop, 250);
      };
      detectLoop();
    };

    runCamera().catch((error) => {
      setCameraError('Impossible d’ouvrir la caméra : ' + (error?.message || 'autorisation refusée'));
    });

    return stopCamera;
  }, [cameraOpen, products]);

  async function loadWarehouseCounts() {
    const results = await Promise.all(WAREHOUSES.map(async item => {
      const { count, error } = await supabase.from('inventaire_catalogue')
        .select('id', { count: 'exact', head: true }).eq('warehouse_id', item.id);
      if (error) throw error;
      return [item.id, count || 0];
    }));
    setWarehouseCounts(Object.fromEntries(results));
  }

  function parseCatalogueCsv(file) {
    setCsvFileName(file?.name || '');
    setCsvRows([]);
    setCsvStats(null);
    setCsvError('');
    if (!file) return;
    Papa.parse(file, {
      header: true, skipEmptyLines: 'greedy',
      transformHeader: value => String(value || '').replace(/^\\uFEFF/, '').trim().toLowerCase(),
      complete: result => {
        const headers = result.meta?.fields || [];
        const missing = requiredCsvColumns.filter(column => !headers.includes(column));
        if (missing.length) { setCsvError('Colonnes manquantes : ' + missing.join(', ')); return; }
        if (result.errors?.length) { setCsvError('Erreur CSV : ' + result.errors.slice(0, 3).map(e => e.message).join(' ; ')); return; }
        const rows = (result.data || []).map((raw, index) => {
          const row = {};
          requiredCsvColumns.forEach(key => { row[key] = String(raw[key] ?? '').trim(); });
          row.__row_number = index + 2;
          return row;
        }).filter(row => requiredCsvColumns.some(key => row[key] !== ''));
        const codeCounts = new Map();
        const refCounts = new Map();
        rows.forEach(row => {
          if (row.product_ref) codeCounts.set(normalizeCode(row.product_ref), (codeCounts.get(normalizeCode(row.product_ref)) || 0) + 1);
          if (row.reference_1) refCounts.set(row.reference_1, (refCounts.get(row.reference_1) || 0) + 1);
        });
        const stats = {
          rows: rows.length,
          emptyCodes: rows.filter(row => !row.product_ref).length,
          emptyNames: rows.filter(row => !row.name).length,
          duplicateCodes: [...codeCounts.values()].filter(n => n > 1).length,
          emptyRefs: rows.filter(row => !row.reference_1).length,
          duplicateRefs: [...refCounts.values()].filter(n => n > 1).length,
        };
        setCsvRows(rows); setCsvStats(stats);
        if (!rows.length) setCsvError('Le fichier ne contient aucun produit.');
        else if (stats.emptyCodes || stats.emptyNames || stats.duplicateCodes) setCsvError('Import bloqué : product_ref et name obligatoires, product_ref unique.');
      },
      error: error => setCsvError('Lecture CSV impossible : ' + error.message),
    });
  }

  async function importCatalogueCsv() {
    if (!csvRows.length || csvError || !user?.id) return;
    setCsvBusy(true);
    try {
      const targets = csvTarget === 'all' ? WAREHOUSES : WAREHOUSES.filter(item => item.id === csvTarget);
      let added = 0, changed = 0;
      for (const target of targets) {
        const existing = [];
        for (let from = 0; ; from += 1000) {
          const { data, error } = await supabase.from('inventaire_catalogue')
            .select('id,code,reference_1,product_name,raw_data').eq('warehouse_id', target.id).range(from, from + 999);
          if (error) throw error;
          existing.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
        const byCode = new Map();
        existing.forEach(row => {
          const key = normalizeCode(row.code);
          if (key && byCode.has(key)) throw new Error('Code dupliqué dans ' + target.label + ' : ' + key);
          if (key) byCode.set(key, row);
        });
        const now = new Date().toISOString();
        const payload = csvRows.map(row => {
          const old = byCode.get(normalizeCode(row.product_ref));
          const raw = { ...(old?.raw_data || {}) };
          requiredCsvColumns.forEach(key => { if (row[key] !== '') raw[key] = row[key]; });
          return {
            ...(old?.id ? { id: old.id } : {}),
            warehouse_id: target.id,
            code: old?.code || row.product_ref,
            reference_1: row.reference_1 || old?.reference_1 || null,
            product_name: row.name || old?.product_name || '',
            raw_data: raw,
            source_file_name: csvFileName,
            imported_at: now,
            imported_by: user.id,
            row_number: row.__row_number,
          };
        });
        for (let offset = 0; offset < payload.length; offset += 350) {
          const { error } = await supabase.from('inventaire_catalogue').upsert(payload.slice(offset, offset + 350), { onConflict: 'id' });
          if (error) throw error;
        }
        changed += payload.filter(row => row.id).length;
        added += payload.filter(row => !row.id).length;
      }
      if (targets.some(item => item.id === warehouse)) {
        const { data, error } = await supabase.from('inventaire_catalogue')
          .select('id,warehouse_id,code,reference_1,product_name,raw_data').eq('warehouse_id', warehouse).order('product_name').range(0, 9999);
        if (error) throw error;
        setInventoryProducts((data || []).map(row => ({
          id: row.id, product_ref: row.code || '', reference_1: row.reference_1 || '', name: row.product_name || '',
          retail_price: row.raw_data?.retail_price ?? '', wholesale_price: row.raw_data?.wholesale_price ?? '',
          pmp: row.raw_data?.pmp ?? '', current_quantity: row.raw_data?.current_quantity ?? '',
          raw_data: row.raw_data || {}, catalog_source: 'inventaire_catalogue'
        })));
      }
      await loadWarehouseCounts();
      setCsvRows([]); setCsvStats(null); setCsvFileName(''); setCsvError('');
      showMessage('Import terminé : ' + added + ' nouveaux produits et ' + changed + ' mises à jour dans ' + targets.length + ' dépôt(s). Les produits absents du CSV sont conservés.', 'success');
    } catch (error) {
      showMessage('Échec import CSV : ' + (error?.message || error), 'error');
    } finally { setCsvBusy(false); }
  }

  function showMessage(text, type = 'info') {
    setMessage(text);
    setMessageType(type);
  }

  async function connectPrinter() {
    if (!navigator.bluetooth) {
      showMessage('Web Bluetooth n’est pas disponible. Ouvrez le site HTTPS avec Chrome sur Android.', 'error');
      return;
    }
    setPrinterBusy(true);
    try {
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ namePrefix: '4B-2044PA' }],
        optionalServices: [BLE_SERVICE],
      });
      printerDeviceRef.current = device;
      device.addEventListener('gattserverdisconnected', () => {
        printerCharacteristicRef.current = null;
        setPrinterConnected(false);
        showMessage('Imprimante Bluetooth déconnectée.', 'error');
      });
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(BLE_SERVICE);
      const characteristic = await service.getCharacteristic(BLE_WRITE);
      if (!characteristic.properties.write && !characteristic.properties.writeWithoutResponse) {
        throw new Error('La caractéristique FFF2 ne permet pas l’écriture.');
      }
      printerCharacteristicRef.current = characteristic;
      setPrinterConnected(true);
      showMessage('Imprimante connectée : ' + (device.name || '4B-2044PA'), 'success');
    } catch (error) {
      printerCharacteristicRef.current = null;
      setPrinterConnected(false);
      showMessage('Connexion imprimante impossible : ' + (error?.message || 'erreur inconnue'), 'error');
    } finally {
      setPrinterBusy(false);
    }
  }

  async function printProduct(product, stage = 'ticket', ticketQuantity = null) {
    const key = productKey(product);
    if (!printerCharacteristicRef.current) {
      showMessage('Connectez d’abord l’imprimante Bluetooth.', 'error');
      return;
    }
    if (!/^\d{1,41}$/.test(String(product.reference_1 || '').trim())) {
      showMessage('Ce produit ne possède pas une REFERENCE 1 numérique valide : impossible de créer son QR.', 'error');
      return;
    }
    setPrintBusyKey(key);
    try {
      const bytes = makeTicketTspl({ ...product, ticket_quantity: ticketQuantity }, ticketSettings[stage] || {});
      await sendToPrinter(printerCharacteristicRef.current, bytes);
      const { error } = await supabase.from(ticketTable).insert({
        product_id: product.id,
        catalog_source: 'inventaire_catalogue',
        product_ref: product.product_ref || null,
        reference_1: String(product.reference_1).trim(),
        product_name: product.name,
        quantity: ticketQuantity,
        created_by: user?.id || null,
      });
      if (error) {
        showMessage('Le ticket a été envoyé à l’imprimante, mais son enregistrement a échoué : ' + error.message, 'error');
      } else {
        setCounts((current) => ({ ...current, ticket: current.ticket == null ? null : current.ticket + 1 }));
        showMessage('Ticket imprimé et enregistré dans « Ticket Imprimé » — ' + product.name, 'success');
      }
    } catch (error) {
      showMessage('Impression impossible : ' + (error?.message || 'erreur inconnue'), 'error');
    } finally {
      setPrintBusyKey('');
    }
  }

  function matchScannedReference(rawValue) {
    const reference = String(rawValue || '').trim();
    if (!reference) return;
    const matches = products.filter((product) => String(product.reference_1 || '').trim() === reference);
    if (!matches.length) {
      setSelectedFinalProduct(null);
      setScanCandidates([]);
      setScanMessage('Aucun produit trouvé avec cette REFERENCE 1 : ' + reference);
      return;
    }
    if (matches.length === 1) {
      setSelectedFinalProduct(matches[0]);
      setScanCandidates([]);
      setQuantity('1');
      setScanMessage('Produit reconnu : ' + matches[0].name);
      return;
    }
    setSelectedFinalProduct(null);
    setScanCandidates(matches);
    setScanMessage('Plusieurs produits possèdent cette REF. Choisissez le bon catalogue.');
  }

  async function saveFinalRow(printAfterSave = false) {
    if (!selectedFinalProduct) {
      setScanMessage('Scannez une REF et choisissez le produit.');
      return;
    }
    const enteredQuantity = Number(quantity);
    if (!Number.isFinite(enteredQuantity) || enteredQuantity <= 0) {
      setScanMessage('Saisissez une quantité supérieure à zéro.');
      return;
    }
    setFinalBusy(true);
    const product = selectedFinalProduct;
    const { error } = await supabase.from(finalTable).insert({
      product_id: product.id,
      catalog_source: 'inventaire_catalogue',
      product_ref: product.product_ref || null,
      reference_1: String(product.reference_1).trim(),
      product_name: product.name,
      quantity: enteredQuantity,
      created_by: user?.id || null,
    });
    setFinalBusy(false);
    if (error) {
      setScanMessage('Enregistrement impossible : ' + error.message);
      return;
    }
    setCounts((current) => ({ ...current, final: current.final == null ? null : current.final + 1 }));
    setScanMessage('Enregistré dans « Tableau Inv Final » : ' + product.name + ' — Qté ' + enteredQuantity + '. Scannez le produit suivant.');
    setSelectedFinalProduct(null);
    setScanCandidates([]);
    setScanInput('');
    setQuantity('1');
    if (printAfterSave) await printProduct(product, 'final', enteredQuantity);
  }

  const buttonStyle = {
    border: 0,
    borderRadius: 9,
    padding: '10px 14px',
    background: '#102b46',
    color: '#fff',
    fontWeight: 700,
    cursor: 'pointer',
  };
  const secondaryStyle = {
    border: '1px solid #d5dfeb',
    borderRadius: 9,
    padding: '9px 12px',
    background: '#fff',
    color: '#102b46',
    fontWeight: 600,
    cursor: 'pointer',
  };
  const fieldStyle = {
    width: '100%',
    boxSizing: 'border-box',
    border: '1px solid #d5dfeb',
    borderRadius: 9,
    padding: '11px 12px',
    background: '#fff',
    color: '#102b46',
    font: 'inherit',
  };
  const sectionStyle = {
    background: 'var(--ls-card, #fff)',
    border: '1px solid var(--ls-border, #e2e8f0)',
    borderRadius: 14,
    padding: 18,
    marginBottom: 18,
    minWidth: 0,
  };

  return (
    <div>
      <section style={sectionStyle}>
        <h2 style={{ marginTop: 0 }}>1. Choisir le dépôt</h2>
        <label style={{ display: 'block', fontWeight: 700, marginBottom: 7 }}>Dépôt d’inventaire</label>
        <select value={warehouse} onChange={(event) => setWarehouse(event.target.value)} style={{ ...fieldStyle, maxWidth: 420 }}>
          {WAREHOUSES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 14 }}>
          <div style={{ border: '1px solid #dbe3ec', borderRadius: 10, padding: '10px 14px' }}>
            <div style={{ color: '#64748b', fontSize: 12 }}>Ticket Imprimé</div>
            <strong>{counts.ticket == null ? '—' : counts.ticket}</strong>
          </div>
          <div style={{ border: '1px solid #dbe3ec', borderRadius: 10, padding: '10px 14px' }}>
            <div style={{ color: '#64748b', fontSize: 12 }}>Tableau Inv Final</div>
            <strong>{counts.final == null ? '—' : counts.final}</strong>
          </div>
        </div>
      </section>

      <section style={sectionStyle}>
        <h2 style={{ marginTop: 0 }}>2. Recherche et impression — Ticket Imprimé</h2>
        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
          <button type="button" style={printerConnected ? { ...buttonStyle, background: '#176b45' } : buttonStyle} onClick={connectPrinter} disabled={printerBusy}>
            {printerBusy ? 'Connexion…' : printerConnected ? 'Reconnecter l’imprimante' : 'Connecter imprimante Bluetooth'}
          </button>
          <span style={{ color: printerConnected ? '#176b45' : '#64748b', fontWeight: 700, fontSize: 13 }}>
            {printerConnected ? 'Connectée' : 'Non connectée'}
          </span>
        </div>
        <div style={{ color: '#64748b', fontSize: 13, marginBottom: 8 }}>{catalogLoading ? 'Chargement du catalogue indépendant…' : products.length + ' produit(s) dans le catalogue de ce dépôt'}</div>
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Rechercher par désignation, CODE ou REFERENCE 1…" style={fieldStyle} />
        {search.trim() && (
          <div className="ls-table-wrap" style={{ marginTop: 10 }}>
            <table className="ls-table" style={{ minWidth: 560 }}>
              <thead><tr><th>Désignation</th><th>REF</th><th>Catalogue</th><th>Action</th></tr></thead>
              <tbody>
                {searchResults.map((product) => {
                  const key = productKey(product);
                  const hasRef = /^\d{1,41}$/.test(String(product.reference_1 || '').trim());
                  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section style={sectionStyle}>
        <h2 style={{ marginTop: 0 }}>Base de données indépendante — CSV</h2>
        <p style={{ color: '#64748b', marginTop: 0 }}>Catalogue Inventaire séparé de « Tous les produits » et du stock commercial. Chaque dépôt possède son propre jeu de données.</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(145px,1fr))', gap: 9, marginBottom: 14 }}>
          {WAREHOUSES.map(item => <button key={item.id} type="button" onClick={() => setWarehouse(item.id)} style={{ ...secondaryStyle, textAlign: 'left', borderColor: warehouse === item.id ? '#607A9B' : '#d5dfeb' }}>
            <strong>{item.label}</strong><div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>{warehouseCounts[item.id] ?? 0} produit(s)</div>
          </button>)}
        </div>
        <h3>Importer ou mettre à jour le catalogue</h3>
        <p style={{ fontSize: 13, color: '#64748b' }}>Colonnes obligatoires : reference_1;product_ref;name;retail_price;wholesale_price;pmp;current_quantity. Correspondance par product_ref uniquement. Les produits absents du CSV ne sont pas supprimés.</p>
        <label style={{ display: 'block', fontWeight: 700, marginBottom: 6 }}>Dépôt cible</label>
        <select value={csvTarget} onChange={event => setCsvTarget(event.target.value)} style={{ ...fieldStyle, marginBottom: 10 }}>
          <option value="all">Les six dépôts (copie indépendante)</option>
          {WAREHOUSES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <label style={{ display: 'block', fontWeight: 700, marginBottom: 6 }}>Fichier CSV</label>
        <input type="file" accept=".csv,text/csv" onChange={event => parseCatalogueCsv(event.target.files?.[0] || null)} style={{ ...fieldStyle, marginBottom: 10 }} />
        {csvFileName && <p style={{ fontSize: 13 }}>Fichier : {csvFileName}</p>}
        {csvStats && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(115px,1fr))', gap: 8 }}>
          {Object.entries({ 'Lignes': csvStats.rows, 'Codes vides': csvStats.emptyCodes, 'Codes dupliqués': csvStats.duplicateCodes, 'REF vides': csvStats.emptyRefs, 'REF dupliquées': csvStats.duplicateRefs, 'Désignations vides': csvStats.emptyNames }).map(([label,value]) => <div key={label} style={{ border: '1px solid #d5dfeb', borderRadius: 9, padding: 9 }}><div style={{ fontSize: 11, color: '#64748b' }}>{label}</div><strong style={{ fontSize: 20 }}>{value}</strong></div>)}
        </div>}
        {csvError && <p role="alert" style={{ color: '#b42318' }}>{csvError}</p>}
        {csvRows.length > 0 && <p style={{ fontSize: 12, color: '#64748b' }}>Aperçu : {csvRows.slice(0,4).map(row => row.product_ref + ' — ' + row.name).join(' · ')}</p>}
        <button type="button" style={buttonStyle} disabled={csvBusy || !csvRows.length || Boolean(csvError)} onClick={importCatalogueCsv}>{csvBusy ? 'Importation…' : 'Importer / mettre à jour le catalogue'}</button>
      </section>

                    <tr key={key}>
                      <td style={{ padding: 10 }}>{product.name}</td>
                      <td style={{ padding: 10, whiteSpace: 'nowrap' }}>{product.reference_1 || '—'}</td>
                      <td style={{ padding: 10 }}>Catalogue Inventaire</td>
                      <td style={{ padding: 10 }}>
                        <button type="button" style={buttonStyle} disabled={!hasRef || printBusyKey === key || !printerConnected} onClick={() => printProduct(product)}>
                          {printBusyKey === key ? 'Impression…' : 'Imprimer'}
                        </button>
                        {!hasRef && <div style={{ color: '#b42318', fontSize: 11, marginTop: 4 }}>REF QR invalide</div>}
                      </td>
                    </tr>
                  );
                })}
                {!searchResults.length && <tr><td colSpan={4} style={{ padding: 12, textAlign: 'center' }}>Aucun produit trouvé.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        {message && <p role="status" style={{ color: messageType === 'error' ? '#b42318' : messageType === 'success' ? '#176b45' : '#526477', fontWeight: 600, marginBottom: 0 }}>{message}</p>}
      </section>

      <section style={sectionStyle}>
        <h2 style={{ marginTop: 0 }}>3. Scanner et saisir la quantité — Tableau Inv Final</h2>
        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap', marginBottom: 10 }}>
          <button type="button" style={buttonStyle} onClick={() => { setCameraError(''); setCameraOpen((value) => !value); }}>
            {cameraOpen ? 'Fermer la caméra' : 'Ouvrir le scanner QR'}
          </button>
        </div>
        {cameraOpen && (
          <div style={{ marginBottom: 12 }}>
            <video ref={videoRef} playsInline muted style={{ display: 'block', width: '100%', maxWidth: 440, maxHeight: 300, objectFit: 'cover', background: '#111827', borderRadius: 10 }} />
            {cameraError && <p style={{ color: '#b42318' }}>{cameraError}</p>}
          </div>
        )}
        <label style={{ display: 'block', fontWeight: 700, marginBottom: 6 }}>REF scannée</label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input value={scanInput} onChange={(event) => setScanInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); matchScannedReference(scanInput); } }} placeholder="Scannez ou saisissez la REFERENCE 1…" style={{ ...fieldStyle, flex: '1 1 240px' }} />
          <button type="button" style={secondaryStyle} onClick={() => matchScannedReference(scanInput)}>Valider REF</button>
        </div>
        {scanCandidates.length > 0 && (
          <div style={{ border: '1px solid #dbe3ec', borderRadius: 10, marginTop: 10, padding: 10 }}>
            <strong>Choisir le produit correspondant</strong>
            {scanCandidates.map((product) => (
              <button key={productKey(product)} type="button" style={{ ...secondaryStyle, display: 'block', width: '100%', textAlign: 'left', marginTop: 7 }} onClick={() => { setSelectedFinalProduct(product); setScanCandidates([]); setQuantity('1'); setScanMessage('Produit choisi : ' + product.name); }}>
                {product.name} — {product.catalog_source === 'tapis_products' ? 'Tapis' : 'Linge'} — {product.product_ref || 'Sans réf.'}
              </button>
            ))}
          </div>
        )}
        {selectedFinalProduct && (
          <div style={{ border: '1px solid #b8c9dc', borderRadius: 10, padding: 12, marginTop: 12 }}>
            <strong>{selectedFinalProduct.name}</strong>
            <div style={{ color: '#64748b', fontSize: 13, marginTop: 4 }}>REF : {selectedFinalProduct.reference_1} · {selectedFinalProduct.catalog_source === 'tapis_products' ? 'Tapis' : 'Linge'}</div>
            <label style={{ display: 'block', fontWeight: 700, marginTop: 12, marginBottom: 6 }}>Quantité</label>
            <input type="number" min="0.001" step="any" value={quantity} onChange={(event) => setQuantity(event.target.value)} style={{ ...fieldStyle, maxWidth: 220 }} />
            <div style={{ marginTop: 10 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" style={buttonStyle} disabled={finalBusy} onClick={() => saveFinalRow(false)}>{finalBusy ? 'Enregistrement…' : 'Enregistrer'}</button>
                <button type="button" style={secondaryStyle} disabled={finalBusy || !printerConnected} onClick={() => saveFinalRow(true)}>Enregistrer + imprimer ticket final</button>
              </div>
            </div>
          </div>
        )}
        {scanMessage && <p role="status" style={{ color: scanMessage.startsWith('Aucun') || scanMessage.startsWith('Enregistrement impossible') || scanMessage.startsWith('Saisissez') ? '#b42318' : '#176b45', fontWeight: 600 }}>{scanMessage}</p>}
      </section>
    </div>
  );
}
