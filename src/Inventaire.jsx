import { useEffect, useRef, useState } from 'react';
import qz from 'qz-tray';
import { supabase } from './supabase';
import { createInventoryWorkbookBlob } from './inventoryXlsxExport';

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

function makeTicketTspl(product, settings = {}, stage = 'ticket') {
  const reference = String(product.reference_1 || '').trim();
  if (!/^\d{1,41}$/.test(reference)) {
    throw new Error('REFERENCE 1 doit contenir uniquement des chiffres (1 à 41).');
  }
  const config = {
    paperWidth: 100, paperHeight: 60, gap: 2,
    qrScale: 8, fontSize: 1, lineSpacing: 44,
    showReference: true, showDesignation: true, showQuantity: true,
    ...settings,
  };
  const width = Math.max(1, Number(config.paperWidth) || 100) * 8;
  const height = Math.max(1, Number(config.paperHeight) || 60) * 8;
  const commands = [
    `SIZE ${config.paperWidth} mm,${config.paperHeight} mm`,
    `GAP ${config.gap} mm,0 mm`,
    'DIRECTION 1',
    'CODEPAGE 850',
    'CLS',
  ];

  if (stage === 'ticket' || stage === 'ticket_price') {
    // Agreed Step 1 layout: QR left, REFERENCE 1 below it,
    // two empty boxes above the designation on the right, all inside a frame.
    const qrX = 35;
    const qrY = Math.max(35, Math.round(height * 0.12));
    const qrScale = Math.max(1, Number(config.qrScale) || 8);
    const textX = 365;
    const textY = Math.round(height * 0.37);
    const lineSpacing = Math.max(30, Number(config.lineSpacing) || 48);
    // Font 4 is approximately 1.3–1.5x the previous font 3 at 1x scale.
    const designationFont = '4';
    const designationLineSpacing = 40;
    const quantityGapAfterDesignation = 40;
    const referenceY = Math.min(height - 82, qrY + 29 * qrScale + 22);
    const rightEdge = width - 24;
    const availableDots = Math.max(1, rightEdge - textX);
    // Font 4 is wider than font 3; reserve about 32 dots per character
    // so every printed line stays inside the right frame.
    const maxChars = Math.max(1, Math.floor(availableDots / 32));
    const designationLines = wrapDesignation(product.name, maxChars, 3);

    commands.push(`BOX 12,12,${width - 12},${height - 12},3`);
    commands.push(`QRCODE ${qrX},${qrY},L,${qrScale},A,0,M2,S7,"${reference}"`);
    if (config.showReference) {
      const refText = reference;
      const qrPrintedWidth = 29 * qrScale;
      const estimatedReferenceWidth = refText.length * 12;
      const refX = qrX;
      commands.push(`TEXT ${refX},${referenceY},"3",0,1,1,"${refText}"`);
    }

    const squareSize = 63;
    const squareY = Math.max(25, Math.round(height * 0.10));
    // Move the two upper boxes clearly farther right than the previous layout.
    const firstSquareX = Math.min(rightEdge - 2 * squareSize - 60, textX + 130);
    const secondSquareX = Math.min(rightEdge - squareSize, firstSquareX + squareSize + 60);
    commands.push(`BOX ${firstSquareX},${squareY},${firstSquareX + squareSize},${squareY + squareSize},3`);
    commands.push(`BOX ${secondSquareX},${squareY},${secondSquareX + squareSize},${squareY + squareSize},3`);

    let y = textY;
    if (config.showDesignation) {
      designationLines.forEach(line => {
        const safeLine = printerText(line);
        commands.push(`TEXT ${textX},${y},"${designationFont}",0,1,1,"${safeLine}"`);
        commands.push(`TEXT ${textX + 1},${y},"${designationFont}",0,1,1,"${safeLine}"`);
        y += designationLineSpacing;
      });
    }
    if (stage === 'ticket_price') {
      const priceBoxWidth = 290;
      const priceBoxHeight = 116;
      const priceY = Math.min(height - priceBoxHeight - 14, y + quantityGapAfterDesignation);
      const priceBoxX = Math.max(textX + 105, rightEdge - priceBoxWidth);
      const priceBoxY = priceY - 10;
      const price = String(product.retail_price ?? '').trim();
      commands.push(`TEXT ${textX},${priceY + 8},"3",0,1,1,"PRIX :"`);
      commands.push(`BOX ${priceBoxX},${priceBoxY},${priceBoxX + priceBoxWidth},${priceBoxY + priceBoxHeight},4`);
      const priceLabel = price ? printerText(price + ' DA') : '—';
      const priceTextWidth = priceLabel.length * 48;
      const priceTextX = priceBoxX + Math.max(8, Math.round((priceBoxWidth - priceTextWidth) / 2));
      commands.push(`TEXT ${priceTextX},${priceBoxY + 34},"3",0,2,2,"${priceLabel}"`);
    } else if (config.showQuantity) {
      const quantityBoxWidth = 290;
      const quantityBoxHeight = 116;
      const quantityY = Math.min(height - quantityBoxHeight - 14, y + quantityGapAfterDesignation);
      const quantityBoxX = Math.max(textX + 105, rightEdge - quantityBoxWidth);
      const quantityBoxY = quantityY - 10;
      const qty = String(product.ticket_quantity ?? '').trim();
      commands.push(`TEXT ${textX},${quantityY + 8},"3",0,1,1,"Qte :"`);
      commands.push(`BOX ${quantityBoxX},${quantityBoxY},${quantityBoxX + quantityBoxWidth},${quantityBoxY + quantityBoxHeight},4`);
      if (qty) {
        const qtyTextWidth = qty.length * 48;
        const qtyTextX = quantityBoxX + Math.max(8, Math.round((quantityBoxWidth - qtyTextWidth) / 2));
        commands.push(`TEXT ${qtyTextX},${quantityBoxY + 34},"3",0,2,2,"${printerText(qty)}"`);
      }
    }
  } else {
    const qrX = Number(config.qrX ?? 280);
    const qrY = Number(config.qrY ?? 45);
    const textX = Number(config.textX ?? 65);
    let textY = Number(config.textY ?? 360);
    commands.push(`QRCODE ${qrX},${qrY},L,${config.qrScale},A,0,M2,S7,"${reference}"`);
    if (config.showReference) {
      commands.push(`TEXT ${textX},${textY},"3",0,${config.fontSize},${config.fontSize},"REF : ${reference}"`);
      textY += config.lineSpacing;
    }
    if (config.showDesignation) {
      wrapDesignation(product.name, 34, config.maxLines).forEach(line => {
        commands.push(`TEXT ${textX},${textY},"3",0,${config.fontSize},${config.fontSize},"${printerText(line)}"`);
        textY += config.lineSpacing;
      });
    }
    if (config.showQuantity) {
      commands.push(`TEXT ${textX},${textY},"3",0,${config.fontSize},${config.fontSize},"Qte : ${product.ticket_quantity ?? ''}"`);
    }
  }
  commands.push('PRINT 1,1');
  return new TextEncoder().encode(commands.join('\r\n') + '\r\n');
}
function makeUsbTicketTspl(product, settings = {}, stage = 'ticket') {
  // USB uses a separate fixed 50 × 100 mm label. Build the existing 100 × 60
  // ticket first, then rotate the complete layout clockwise and scale it to fit.
  const baseBytes = makeTicketTspl(product, {
    ...settings,
    paperWidth: 100,
    paperHeight: 60,
  }, stage);
  const lines = new TextDecoder().decode(baseBytes).split(/\r?\n/);
  const sourceHeight = 480; // 60 mm at 8 dots/mm
  const scale = 400 / sourceHeight; // 50 mm print width
  const verticalOffset = (800 - (800 * scale)) / 2;
  const scaled = value => Math.round(Number(value) * scale);
  const point = (x, y) => ({
    x: scaled(sourceHeight - Number(y)),
    y: scaled(Number(x)) + verticalOffset,
  });

  const rotated = lines.map(line => {
    if (!line) return line;
    if (line.startsWith('SIZE ')) return 'SIZE 50 mm,100 mm';
    if (line.startsWith('DIRECTION ')) return 'DIRECTION 0';

    let match = line.match(/^BOX (\d+),(\d+),(\d+),(\d+),(\d+)$/);
    if (match) {
      const [, x1, y1, x2, y2, thickness] = match;
      const topLeft = point(x1, y2);
      const bottomRight = point(x2, y1);
      return `BOX ${topLeft.x},${topLeft.y},${bottomRight.x},${bottomRight.y},${Math.max(1, scaled(thickness))}`;
    }

    match = line.match(/^QRCODE (\d+),(\d+),([^,]+),(\d+),([^,]+),(\d+),([^,]+),([^,]+),(".*")$/);
    if (match) {
      const [, x, y, ecc, moduleSize, mode, , model, mask, data] = match;
      const nextModuleSize = Math.max(1, scaled(moduleSize));
      const qrSize = 29 * Number(moduleSize);
      const topLeft = point(x, Number(y) + qrSize);
      return `QRCODE ${topLeft.x},${topLeft.y},${ecc},${nextModuleSize},${mode},90,${model},${mask},${data}`;
    }

    match = line.match(/^TEXT (\d+),(\d+),("[^"]+"|\d+),(\d+),(\d+),(\d+),(".*")$/);
    if (match) {
      const [, x, y, font, , xmul, ymul, data] = match;
      const fontName = font.replace(/"/g, '');
      const fontHeight = ({ '1': 12, '2': 16, '3': 24, '4': 32, '5': 48 })[fontName] || 24;
      const topLeft = point(x, Number(y) + fontHeight * Number(ymul));
      return `TEXT ${topLeft.x},${topLeft.y},${font},90,${xmul},${ymul},${data}`;
    }
    return line;
  });
  return new TextEncoder().encode(rotated.join('\r\n'));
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
  const [warehouse, setWarehouse] = useState('');
  const [search, setSearch] = useState('');
  const [inventoryProducts, setInventoryProducts] = useState([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [ticketSettings, setTicketSettings] = useState({ ticket: {}, final: {} });
  const [printerConnected, setPrinterConnected] = useState(false);
  const [printerBusy, setPrinterBusy] = useState(false);
  const [printerMode, setPrinterMode] = useState('bluetooth');
  const [usbPrinterConnected, setUsbPrinterConnected] = useState(false);
  const [usbPrinterBusy, setUsbPrinterBusy] = useState(false);
  const [usbPrinters, setUsbPrinters] = useState([]);
  const [usbPrinterName, setUsbPrinterName] = useState('');
  const [printBusyKey, setPrintBusyKey] = useState('');
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState('info');
  const [counts, setCounts] = useState({ ticket: null, final: null });
  const [recordsModal, setRecordsModal] = useState('');
  const [recordsRows, setRecordsRows] = useState([]);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const [recordsSearch, setRecordsSearch] = useState('');
  const [recordsCameraOpen, setRecordsCameraOpen] = useState(false);
  const [recordsCameraError, setRecordsCameraError] = useState('');
  const [ticketLookupOpen, setTicketLookupOpen] = useState(false);
  const [ticketLookupError, setTicketLookupError] = useState('');
  const [ticketLookupResult, setTicketLookupResult] = useState(null);

  const [recordsPageSize, setRecordsPageSize] = useState(20);
  const [recordsPage, setRecordsPage] = useState(1);
  const [scanInput, setScanInput] = useState('');
  const [scanMessage, setScanMessage] = useState('');
  const [scanCandidates, setScanCandidates] = useState([]);
  const [selectedFinalProduct, setSelectedFinalProduct] = useState(null);
  const [quantity, setQuantity] = useState('1');
  const [ticketQuantities, setTicketQuantities] = useState({});
  const [ticketQuantityEdits, setTicketQuantityEdits] = useState({});
  const [finalQuantityEdits, setFinalQuantityEdits] = useState({});
  const [rowBusyId, setRowBusyId] = useState('');
  const [finalBusy, setFinalBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const videoRef = useRef(null);
  const recordsVideoRef = useRef(null);
  const ticketLookupVideoRef = useRef(null);

  const printerDeviceRef = useRef(null);
  const printerCharacteristicRef = useRef(null);
  const printerSessionIdRef = useRef(null);

  const products = inventoryProducts;
  const isAdmin = user?.profile?.role === 'admin';
  const pagePermissions = user?.profile?.page_permissions || {};
  const hasInventairePermission = permission => isAdmin || (
    pagePermissions.inventaire !== false && pagePermissions[permission] === true
  );
  const canViewTickets = hasInventairePermission('inventaire_view_tickets');
  const canScanTicketLookup = hasInventairePermission('inventaire_scan_ticket_lookup');
  const canPrintTickets = hasInventairePermission('inventaire_print_ticket');
  const canScanInventory = hasInventairePermission('inventaire_scan_inventory');
  const canRecordQuantity = hasInventairePermission('inventaire_record_quantity');
  const canViewFinalRecords = isAdmin || canScanInventory || canRecordQuantity;
  const selectedWarehouseTicketType = ticketSettings.warehouseTicketTypes?.[warehouse] || (warehouse === 'mag_rdc' || warehouse === 'mag_1er_etage' ? 'ticket_price' : 'ticket');
  const normalizeCode = value => String(value || '').trim().toLocaleUpperCase('fr');
  const requiredCsvColumns = ['reference_1','product_ref','name','retail_price','wholesale_price','pmp','current_quantity'];
  const ticketTable = `ticket_imprime_${warehouse}`;
  const finalTable = `tableau_inv_final_${warehouse}`;
  // Reuse the exact shared product-search matcher used by the main app.
  // It normalizes accents/case/separators and matches every query token against
  // product designation, CODE (product_ref), and REFERENCE 1.
  const searchResults = search.trim()
    ? products.filter(product => productMatchesSearch(product, search)).slice(0, 30)
    : [];

  useEffect(() => {
    let cancelled = false;
    if (!warehouse || !(canPrintTickets || canScanInventory || canRecordQuantity)) {
      setInventoryProducts([]);
      setCatalogLoading(false);
      setCounts({ ticket: null, final: null });
      return () => { cancelled = true; };
    }
    async function loadCatalogueAndSettings() {
      setCatalogLoading(true);
      const [{ data: settingRow }, firstPage] = await Promise.all([
        supabase.from('app_settings').select('value').eq('key', 'inventaire_ticket_settings').maybeSingle(),
        supabase.from('inventaire_catalogue').select('id,warehouse_id,code,reference_1,product_name,raw_data').eq('warehouse_id', 'global').order('product_name').order('id').range(0, 999),
      ]);
      let allRows = [];
      let page = 0;
      let pageResult = firstPage;
      while (!pageResult.error && pageResult.data?.length) {
        allRows = allRows.concat(pageResult.data);
        if (pageResult.data.length < 1000) break;
        page += 1;
        pageResult = await supabase.from('inventaire_catalogue').select('id,warehouse_id,code,reference_1,product_name,raw_data').eq('warehouse_id', 'global').order('product_name').order('id').range(page * 1000, page * 1000 + 999);
      }
      if (cancelled) return;
      if (pageResult.error) showMessage('Chargement du catalogue Inventaire impossible : ' + pageResult.error.message, 'error');
      else setInventoryProducts(allRows.map(row => ({ id: row.id, product_ref: row.code || null, reference_1: row.reference_1 || '', name: row.product_name, retail_price: row.raw_data?.retail_price ?? '', wholesale_price: row.raw_data?.wholesale_price ?? '', pmp: row.raw_data?.pmp ?? '', current_quantity: row.raw_data?.current_quantity ?? '', raw_data: row.raw_data || {}, catalog_source: 'inventaire_catalogue' })));
      if (settingRow?.value) setTicketSettings({ ...settingRow.value, ticket: settingRow.value.ticket || {}, ticketPrice: settingRow.value.ticketPrice || {}, final: settingRow.value.final || {}, warehouseTicketTypes: settingRow.value.warehouseTicketTypes || {} });
      setCatalogLoading(false);
    }
    loadCatalogueAndSettings();
    return () => { cancelled = true; };
  }, [warehouse, canPrintTickets, canScanInventory, canRecordQuantity]);

  useEffect(() => {
    let cancelled = false;
    if (!warehouse) {
      setCounts({ ticket: null, final: null });
      return () => { cancelled = true; };
    }
    async function loadCounts() {
      const ticketResult = canViewTickets ? await supabase.from(ticketTable).select('id', { count: 'exact', head: true }) : null;
      const finalResult = canViewFinalRecords ? await supabase.from(finalTable).select('id', { count: 'exact', head: true }) : null;
      if (cancelled) return;
      setCounts({
        ticket: !canViewTickets || ticketResult?.error ? null : ticketResult?.count,
        final: !canViewFinalRecords || finalResult?.error ? null : finalResult?.count,
      });
    }
    loadCounts();
    return () => { cancelled = true; };
  }, [ticketTable, finalTable, canViewTickets, canViewFinalRecords]);

  useEffect(() => () => {
    try {
      if (printerDeviceRef.current?.gatt?.connected) printerDeviceRef.current.gatt.disconnect();
    } catch {}
  }, []);

  useEffect(() => {
    if (!warehouse || isAdmin || !canPrintTickets || !printerConnected || !printerCharacteristicRef.current) return undefined;
    let stopped = false;
    let polling = false;
    let lastQueueError = '';
    let intervalId = null;
    if (!printerSessionIdRef.current) {
      printerSessionIdRef.current = window.crypto?.randomUUID?.()
        || ('ble-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    }
    const deviceId = printerSessionIdRef.current;

    const pollPrintQueue = async () => {
      if (stopped || polling || !printerCharacteristicRef.current) return;
      polling = true;
      let job = null;
      try {
        const { data, error } = await supabase.rpc('claim_next_inventaire_print', {
          p_warehouse_id: null,
          p_device_id: deviceId,
        });
        if (error) throw error;
        lastQueueError = '';
        job = Array.isArray(data) ? data[0] : data;
        if (!job) return;

        setPrintBusyKey('queue:' + job.id);
        let hardwarePrinted = false;
        try {
          const printStage = job.ticket_stage === 'ticket_price' ? 'ticket_price' : 'ticket';
          const settings = ticketSettings[printStage] || ticketSettings.ticket || {};
          const queuedProduct = {
            id: job.product_id,
            product_ref: job.product_ref || null,
            reference_1: job.reference_1,
            name: job.product_name,
            retail_price: job.retail_price,
            ticket_quantity: job.quantity,
          };
          const bytes = makeTicketTspl(queuedProduct, settings, printStage);
          const activeCharacteristic = printerCharacteristicRef.current;
          if (!activeCharacteristic) throw new Error('La connexion Bluetooth a été interrompue.');
          await sendToPrinter(activeCharacteristic, bytes);
          hardwarePrinted = true;
        } catch (printError) {
          const reason = printError?.message || 'Erreur inconnue';
          const { error: statusError } = await supabase.rpc('complete_inventaire_print', {
            p_job_id: job.id,
            p_success: false,
            p_error_message: reason,
          });
          showMessage(
            'Échec impression de ' + job.product_name + ' : ' + reason
              + (statusError ? ' — statut à vérifier dans la file.' : ''),
            'error'
          );
        }

        if (hardwarePrinted) {
          const { error: completeError } = await supabase.rpc('complete_inventaire_print', {
            p_job_id: job.id,
            p_success: true,
            p_error_message: null,
          });
          if (completeError) {
            const { data: currentJob, error: lookupError } = await supabase
              .from('inventaire_print_queue')
              .select('status')
              .eq('id', job.id)
              .maybeSingle();
            if (lookupError || currentJob?.status !== 'printed') {
              // Keep the job in "printing": never release the duplicate lock
              // after the printer may already have produced the label.
              showMessage('Le ticket a été envoyé à l’imprimante, mais la confirmation Supabase est en attente. Ne relancez pas ce ticket.', 'error');
            } else {
              if (warehouse === job.warehouse_id) setCounts(current => ({ ...current, ticket: current.ticket == null ? null : current.ticket + 1 }));
              showMessage('Ticket de ' + (job.requested_by_name || 'un collègue') + ' imprimé : ' + job.product_name + ' — ' + (WAREHOUSES.find(item => item.id === job.warehouse_id)?.label || job.warehouse_id), 'success');
            }
          } else {
            if (warehouse === job.warehouse_id) setCounts(current => ({ ...current, ticket: current.ticket == null ? null : current.ticket + 1 }));
            showMessage('Ticket de ' + (job.requested_by_name || 'un collègue') + ' imprimé : ' + job.product_name + ' — ' + (WAREHOUSES.find(item => item.id === job.warehouse_id)?.label || job.warehouse_id), 'success');
          }
        }
        setPrintBusyKey('');
      } catch (error) {
        const message = error?.message || 'erreur inconnue';
        if (!stopped && message !== lastQueueError) showMessage('File de tickets indisponible : ' + message, 'error');
        lastQueueError = message;
      } finally {
        polling = false;
      }
    };

    pollPrintQueue();
    intervalId = window.setInterval(pollPrintQueue, 2500);
    return () => {
      stopped = true;
      if (intervalId) window.clearInterval(intervalId);
    };
  }, [warehouse, isAdmin, canPrintTickets, printerConnected, ticketSettings]);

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

  useEffect(() => {
    if (!recordsCameraOpen || !recordsModal) return undefined;
    let stream = null;
    let timeoutId = null;
    let stopped = false;
    const stopCamera = () => {
      stopped = true;
      if (timeoutId) clearTimeout(timeoutId);
      if (stream) stream.getTracks().forEach(track => track.stop());
      if (recordsVideoRef.current) recordsVideoRef.current.srcObject = null;
    };
    const runCamera = async () => {
      if (!('BarcodeDetector' in window)) {
        setRecordsCameraError('La lecture QR par caméra n’est pas prise en charge par ce navigateur. Utilisez un lecteur QR ou saisissez la référence.');
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setRecordsCameraError('La caméra n’est pas accessible. Vérifiez les autorisations du navigateur.');
        return;
      }
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (stopped || !recordsVideoRef.current) return;
      recordsVideoRef.current.srcObject = stream;
      await recordsVideoRef.current.play();
      const detectLoop = async () => {
        if (stopped || !recordsVideoRef.current) return;
        try {
          const results = await detector.detect(recordsVideoRef.current);
          if (results?.length && results[0]?.rawValue) {
            const scannedValue = String(results[0].rawValue).trim();
            stopCamera();
            setRecordsSearch(scannedValue);
            setRecordsPage(1);
            setRecordsCameraOpen(false);
            setRecordsCameraError('');
            return;
          }
        } catch (error) {
          setRecordsCameraError('Erreur pendant la lecture QR : ' + (error?.message || 'lecture impossible'));
        }
        timeoutId = setTimeout(detectLoop, 250);
      };
      detectLoop();
    };
    runCamera().catch(error => setRecordsCameraError('Impossible d’ouvrir la caméra : ' + (error?.message || 'autorisation refusée')));
    return stopCamera;
  }, [recordsCameraOpen, recordsModal]);

  useEffect(() => {
    if (!ticketLookupOpen) return undefined;
    let stream = null;
    let timer = null;
    let stopped = false;
    let busy = false;
    const stop = () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (stream) stream.getTracks().forEach(track => track.stop());
      if (ticketLookupVideoRef.current) ticketLookupVideoRef.current.srcObject = null;
    };
    const run = async () => {
      if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
        setTicketLookupError('Scanner caméra non pris en charge. Fermez cette fenêtre et utilisez le lecteur QR externe.');
        return;
      }
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (stopped || !ticketLookupVideoRef.current) return;
      ticketLookupVideoRef.current.srcObject = stream;
      await ticketLookupVideoRef.current.play();
      const loop = async () => {
        if (stopped || !ticketLookupVideoRef.current || busy) return;
        try {
          const found = await detector.detect(ticketLookupVideoRef.current);
          if (found?.length && found[0]?.rawValue) {
            busy = true;
            await lookupTicketByReference(found[0].rawValue);
            setTicketLookupOpen(false);
            stop();
            return;
          }
        } catch (error) {
          setTicketLookupError('Erreur de lecture QR : ' + (error?.message || 'inconnue'));
        }
        timer = setTimeout(loop, 250);
      };
      loop();
    };
    run().catch(error => setTicketLookupError('Impossible d’ouvrir la caméra : ' + (error?.message || 'autorisation refusée')));
    return stop;
  }, [ticketLookupOpen, warehouse, canScanTicketLookup]);

  async function openRecords(stage) {
    if (!warehouse || (stage === 'ticket' && !canViewTickets) || (stage === 'final' && !canViewFinalRecords)) return;
    setRecordsModal(stage);
    setRecordsRows([]);
    setRecordsSearch('');
    setRecordsPage(1);
    setRecordsError('');
    setRecordsLoading(true);
    const tableName = stage === 'ticket' ? ticketTable : finalTable;
    try {
      let allRows = [];
      let from = 0;
      while (true) {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .order('created_at', { ascending: false })
          .range(from, from + 999);
        if (error) throw error;
        allRows = allRows.concat(data || []);
        if (!data || data.length < 1000) break;
        from += 1000;
      }
      setRecordsRows(allRows);
    } catch (error) {
      setRecordsError('Chargement impossible : ' + (error?.message || 'erreur inconnue'));
    } finally {
      setRecordsLoading(false);
    }
  }

  function exportFinalXlsx() {
    if (!recordsRows.length || recordsModal !== 'final') return;
    try {
      const blob = createInventoryWorkbookBlob(recordsRows);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Inventaire_final_' + warehouse + '.xlsx';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setRecordsError('');
    } catch (error) {
      setRecordsError('Export Excel impossible : ' + (error?.message || 'erreur inconnue'));
    }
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
      setPrinterMode('bluetooth');
      showMessage('Imprimante Bluetooth connectée : ' + (device.name || '4B-2044PA'), 'success');
    } catch (error) {
      printerCharacteristicRef.current = null;
      setPrinterConnected(false);
      showMessage('Connexion imprimante impossible : ' + (error?.message || 'erreur inconnue'), 'error');
    } finally {
      setPrinterBusy(false);
    }
  }

  async function connectUsbPrinter() {
    setUsbPrinterBusy(true);
    try {
      if (!qz.websocket.isActive()) {
        await qz.websocket.connect({ retries: 2, delay: 1 });
      }
      const printers = await qz.printers.find();
      const available = Array.isArray(printers) ? printers : [];
      setUsbPrinters(available);
      if (!available.length) {
        setUsbPrinterConnected(false);
        setUsbPrinterName('');
        showMessage('QZ Tray est connecté, mais aucune imprimante Windows n’est détectée. Vérifiez le câble USB et le pilote XP-350B.', 'error');
        return;
      }
      const preferred = available.find(name => /XP[\s-]?350B/i.test(name))
        || available.find(name => /Xprinter/i.test(name));
      const selected = preferred || (available.length === 1 ? available[0] : '');
      setUsbPrinterName(selected);
      setUsbPrinterConnected(true);
      if (selected) {
        setPrinterMode('usb');
        showMessage('Connexion USB prête : ' + selected, 'success');
      } else {
        showMessage('QZ Tray connecté. Sélectionnez la XP-350B dans la liste des imprimantes.', 'info');
      }
    } catch (error) {
      setUsbPrinterConnected(false);
      showMessage('Connexion QZ Tray impossible : ' + (error?.message || 'vérifiez que QZ Tray est installé et démarré sur Windows.'), 'error');
    } finally {
      setUsbPrinterBusy(false);
    }
  }

  async function printSearchProduct(product) {
    if (selectedWarehouseTicketType === 'ticket_price') {
      await printProduct(product, 'ticket', null);
      return;
    }
    const rawQuantity = String(ticketQuantities[productKey(product)] ?? '').trim();
    if (!rawQuantity) {
      await printProduct(product, 'ticket', null);
      return;
    }
    const parsedQuantity = Number(rawQuantity);
    if (!Number.isFinite(parsedQuantity) || parsedQuantity <= 0) {
      showMessage('La quantité doit être un nombre supérieur à zéro, ou rester vide.', 'error');
      return;
    }
    await printProduct(product, 'ticket', rawQuantity);
  }

  async function printProduct(product, stage = 'ticket', ticketQuantity = null) {
    if (stage === 'ticket' && !canPrintTickets) { showMessage('La permission Imprimer Ticket n’est pas activée pour ce compte.', 'error'); return; }
    if (stage !== 'ticket' && !isAdmin) {
      showMessage('Seul l’administrateur peut imprimer un ticket final.', 'error');
      return;
    }
    const key = productKey(product);
    if (!/^\d{1,41}$/.test(String(product.reference_1 || '').trim())) {
      showMessage('Ce produit ne possède pas une REFERENCE 1 numérique valide : impossible de créer son QR.', 'error');
      return;
    }

    const configuredType = selectedWarehouseTicketType;
    const printStage = stage === 'ticket' && configuredType === 'ticket_price' ? 'ticket_price' : stage;
    if (printStage === 'ticket_price' && (product.retail_price === '' || product.retail_price == null || !Number.isFinite(Number(String(product.retail_price).replace(',', '.'))))) {
      showMessage('Ce produit ne possède pas un RETAIL_PRICE valide : impression du ticket Prix détail impossible.', 'error');
      return;
    }

    setPrintBusyKey(key);
    try {
      const ticketProduct = { ...product, ticket_quantity: ticketQuantity };

      // Workers create a shared queue request. Any non-admin phone currently
      // connected to Bluetooth in the selected warehouse can claim and print it.
      if (!isAdmin) {
        const normalizedRetailPrice = product.retail_price === '' || product.retail_price == null
          ? null
          : Number(String(product.retail_price).replace(',', '.'));
        const { data: jobId, error } = await supabase.rpc('enqueue_inventaire_print', {
          p_warehouse_id: warehouse,
          p_product_id: product.id,
          p_product_ref: product.product_ref || null,
          p_reference_1: String(product.reference_1).trim(),
          p_product_name: product.name,
          p_quantity: ticketQuantity == null || ticketQuantity === '' ? null : Number(ticketQuantity),
          p_retail_price: normalizedRetailPrice,
          p_ticket_stage: printStage,
        });
        if (error) {
          if (String(error.message || '').includes('DUPLICATE_PENDING_REFERENCE') || error.code === '23505') {
            showMessage('ممنوع: هذا التيكي موجود بالفعل في طابور الطباعة أو قيد الطباعة في نفس المستودع.', 'error');
          } else {
            showMessage('تعذر إضافة طلب الطباعة: ' + (error.message || 'erreur inconnue'), 'error');
          }
          return;
        }
        showMessage('Demande ajoutée à la file commune. Elle sera imprimée par le premier téléphone connecté à Bluetooth.', 'success');
        return;
      }

      // Admin keeps the direct USB/Bluetooth path; no worker queue is involved.
      const useUsb = printerMode === 'usb';
      if (useUsb ? (!usbPrinterConnected || !usbPrinterName || !qz.websocket.isActive()) : !printerCharacteristicRef.current) {
        showMessage(useUsb ? 'Connectez QZ Tray et sélectionnez la XP-350B.' : 'Connectez d’abord l’imprimante Bluetooth.', 'error');
        return;
      }

      const { count: previousPrintCount, error: previousPrintError } = await supabase
        .from(ticketTable)
        .select('id', { count: 'exact', head: true })
        .eq('reference_1', String(product.reference_1).trim());
      if (previousPrintError) throw previousPrintError;
      if ((previousPrintCount || 0) > 0) {
        const proceed = window.confirm(
          'Attention : ce ticket a déjà été imprimé ' + previousPrintCount +
          ' fois dans ce dépôt.\n\nVoulez-vous quand même le réimprimer ? Une nouvelle ligne sera ajoutée à Ticket Imprimé.'
        );
        if (!proceed) return;
      }

      const settings = ticketSettings[printStage] || ticketSettings.ticket || {};
      if (useUsb) {
        const bytes = makeUsbTicketTspl(ticketProduct, settings, printStage);
        const rawTspl = new TextDecoder().decode(bytes);
        const config = qz.configs.create(usbPrinterName, { encoding: 'UTF-8', copies: 1 });
        await qz.print(config, [{ type: 'raw', format: 'command', flavor: 'plain', data: rawTspl }]);
      } else {
        const bytes = makeTicketTspl(ticketProduct, settings, printStage);
        await sendToPrinter(printerCharacteristicRef.current, bytes);
      }
      const { error } = await supabase.from(ticketTable).insert({
        product_id: product.id,
        catalog_source: 'inventaire_catalogue',
        product_ref: product.product_ref || null,
        reference_1: String(product.reference_1).trim(),
        product_name: product.name,
        quantity: ticketQuantity,
        created_by: user?.id || null,
        created_by_name: user?.profile?.full_name || user?.email || null,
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

  async function lookupTicketByReference(rawValue) {
    const reference = String(rawValue || '').trim();
    if (!reference || !canScanTicketLookup) return;
    setTicketLookupError('');
    setTicketLookupResult(null);
    const { data, error } = await supabase.rpc('lookup_inventaire_printed_ticket', {
      p_warehouse_id: warehouse,
      p_reference_1: reference,
    });
    if (error) {
      setTicketLookupError('Recherche impossible : ' + error.message);
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      setTicketLookupError('Aucun ticket imprimé trouvé pour la référence ' + reference + ' dans ce dépôt.');
      return;
    }
    setTicketLookupResult(row);
  }

  async function matchScannedReference(rawValue) {
    if (!canScanInventory && !canRecordQuantity) return;
    const reference = String(rawValue || '').trim();
    if (!reference) return;
    const { data: printedTicket, error: ticketLookupError } = await supabase.rpc('lookup_inventaire_printed_ticket', {
      p_warehouse_id: warehouse,
      p_reference_1: reference,
    });
    if (ticketLookupError) {
      setSelectedFinalProduct(null);
      setScanCandidates([]);
      setScanMessage('Vérification du ticket impossible : ' + ticketLookupError.message);
      return;
    }
    const hasPrintedTicket = Array.isArray(printedTicket) ? printedTicket.length > 0 : Boolean(printedTicket);
    if (!hasPrintedTicket) {
      setSelectedFinalProduct(null);
      setScanCandidates([]);
      setScanMessage('Refusé : ce ticket n’a pas été imprimé dans le dépôt sélectionné (' + (WAREHOUSES.find(item => item.id === warehouse)?.label || warehouse) + ').');
      return;
    }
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
    if (!canRecordQuantity) return;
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
      pmp: product.pmp === '' || product.pmp == null ? null : String(product.pmp),
      wholesale_price: product.wholesale_price === '' || product.wholesale_price == null ? null : String(product.wholesale_price),
      created_by: user?.id || null,
      created_by_name: user?.profile?.full_name || user?.email || null,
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

  async function deleteInventoryRecord(row) {
    if (!isAdmin || !row?.id || !warehouse) return;
    const stage = recordsModal;
    if (!['ticket', 'final'].includes(stage)) return;
    const label = stage === 'ticket' ? 'Ticket Imprimé' : 'Tableau Inv Final';
    if (!window.confirm(`Supprimer « ${row.product_name || 'ce produit'} » de ${label} uniquement ?`)) return;
    setRowBusyId(row.id);
    try {
      const tableName = stage === 'ticket' ? ticketTable : finalTable;
      const { error } = await supabase.from(tableName).delete().eq('id', row.id);
      if (error) throw error;
      setRecordsRows(current => current.filter(item => item.id !== row.id));
      setCounts(current => ({ ...current, [stage]: current[stage] == null ? null : Math.max(0, current[stage] - 1) }));
      setTicketQuantityEdits(current => { const next = { ...current }; delete next[row.id]; return next; });
      showMessage('تم حذف السجل من ' + label + ' فقط.', 'success');
    } catch (error) {
      setRecordsError('Suppression impossible : ' + (error?.message || 'erreur inconnue'));
    } finally {
      setRowBusyId('');
    }
  }

  async function updateFinalRecordQuantity(row) {
    if (!isAdmin || recordsModal !== 'final' || !row?.id || !warehouse) return;
    const raw = String(finalQuantityEdits[row.id] ?? '').trim();
    const nextQuantity = Number(raw);
    if (!raw || !Number.isFinite(nextQuantity) || nextQuantity <= 0) {
      setRecordsError('La quantité doit être un nombre supérieur à zéro.');
      return;
    }
    setRowBusyId(row.id);
    setRecordsError('');
    try {
      const { error } = await supabase.from(finalTable).update({ quantity: nextQuantity }).eq('id', row.id);
      if (error) throw error;
      setRecordsRows(current => current.map(item => item.id === row.id ? { ...item, quantity: nextQuantity } : item));
      setFinalQuantityEdits(current => { const next = { ...current }; delete next[row.id]; return next; });
      showMessage('Quantité du Tableau Inv Final mise à jour.', 'success');
    } catch (error) {
      setRecordsError('Modification impossible : ' + (error?.message || 'erreur inconnue'));
    } finally {
      setRowBusyId('');
    }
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
  const filteredRecordsRows = recordsRows.filter(row => {
    const q = recordsSearch.trim().toLocaleLowerCase('fr');
    if (!q) return true;
    return [row.product_name, row.reference_1, row.product_ref].some(value => String(value || '').toLocaleLowerCase('fr').includes(q));
  });
  const recordsPageCount = Math.max(1, Math.ceil(filteredRecordsRows.length / recordsPageSize));
  const visibleRecordsRows = filteredRecordsRows.slice((recordsPage - 1) * recordsPageSize, recordsPage * recordsPageSize);
  const activePrinterReady = printerMode === 'usb'
    ? usbPrinterConnected && Boolean(usbPrinterName) && qz.websocket.isActive()
    : printerConnected;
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
        {!warehouse ? (
          <>
            <label style={{ display: 'block', fontWeight: 700, marginBottom: 7 }}>Dépôt d’inventaire</label>
            <select
              aria-label="Dépôt d’inventaire"
              value={warehouse}
              onChange={(event) => setWarehouse(event.target.value)}
              style={{ ...fieldStyle, width: '100%', maxWidth: 420, minHeight: 44, cursor: 'pointer' }}
            >
              <option value="">— Sélectionner un dépôt —</option>
              {WAREHOUSES.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
          </>
        ) : (
          <div>
            <label style={{ display: 'block', fontWeight: 700, marginBottom: 7 }}>Dépôt sélectionné</label>
            <div style={{ ...fieldStyle, maxWidth: 420, background: 'var(--ls-soft, #f8fafc)', fontWeight: 700, cursor: 'default' }}>
              {WAREHOUSES.find((item) => item.id === warehouse)?.label || warehouse}
            </div>
            <p style={{ color: '#64748b', fontSize: 12, margin: '7px 0 0' }}>
              Pour choisir un autre dépôt, actualisez la page puis sélectionnez-le à nouveau.
            </p>
          </div>
        )}
        {warehouse && canScanTicketLookup && <div style={{ marginTop: 12 }}>
        <button type="button" style={secondaryStyle} onClick={() => { setTicketLookupError(''); setTicketLookupResult(null); setTicketLookupOpen(true); }}>Scanner QR — rechercher un ticket imprimé</button>
        {ticketLookupResult && <p role="status" style={{ color: '#176b45', fontWeight: 600, marginBottom: 0 }}>Ticket trouvé · REFERENCE 1 : {ticketLookupResult.reference_1} · Imprimé le : {ticketLookupResult.printed_at ? new Date(ticketLookupResult.printed_at).toLocaleString('fr-FR') : '—'}</p>}
        {ticketLookupError && <p role="alert" style={{ color: '#b42318', marginBottom: 0 }}>{ticketLookupError}</p>}
      </div>}
      {warehouse && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 14 }}>
          {canViewTickets && <button type="button" onClick={() => openRecords('ticket')} style={{ border: '1px solid #b8c9dc', borderRadius: 10, padding: '10px 14px', background: '#f8fbff', color: '#102b46', textAlign: 'left', cursor: 'pointer', minWidth: 145 }}>
            <div style={{ color: '#64748b', fontSize: 12 }}>Ticket Imprimé</div>
            <strong style={{ fontSize: 20 }}>{counts.ticket == null ? '—' : counts.ticket}</strong>
            <div style={{ fontSize: 11, marginTop: 3 }}>Voir les tickets ›</div>
          </button>}
          {canViewFinalRecords && <button type="button" onClick={() => openRecords('final')} style={{ border: '1px solid #b8c9dc', borderRadius: 10, padding: '10px 14px', background: '#f8fbff', color: '#102b46', textAlign: 'left', cursor: 'pointer', minWidth: 145 }}>
            <div style={{ color: '#64748b', fontSize: 12 }}>Tableau Inv Final</div>
            <strong style={{ fontSize: 20 }}>{counts.final == null ? '—' : counts.final}</strong>
            <div style={{ fontSize: 11, marginTop: 3 }}>Voir le tableau ›</div>
          </button>}
        </div>}
      </section>

      {!warehouse ? (
        <p style={{ color: '#64748b', textAlign: 'center', padding: 18 }}>Sélectionnez d’abord un dépôt pour accéder à la recherche et à l’impression.</p>
      ) : <>
      {canPrintTickets && <section style={sectionStyle}>
        <h2 style={{ marginTop: 0 }}>2. Recherche et impression — Ticket Imprimé</h2>
        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
          <button type="button" style={printerMode === 'bluetooth' && printerConnected ? { ...buttonStyle, background: '#176b45' } : buttonStyle} onClick={connectPrinter} disabled={printerBusy}>
            {printerBusy ? 'Connexion…' : printerConnected ? 'Utiliser Bluetooth' : 'Connecter Bluetooth'}
          </button>
          <span style={{ color: printerConnected ? '#176b45' : '#64748b', fontWeight: 700, fontSize: 13 }}>
            Bluetooth : {printerConnected ? 'Connectée' : 'Non connectée'}
          </span>
          <button type="button" style={printerMode === 'usb' && usbPrinterConnected ? { ...buttonStyle, background: '#176b45' } : secondaryStyle} onClick={connectUsbPrinter} disabled={usbPrinterBusy}>
            {usbPrinterBusy ? 'Connexion USB…' : usbPrinterConnected ? 'Actualiser USB' : 'Connecter USB (XP-350B)'}
          </button>
          <span style={{ color: usbPrinterConnected ? '#176b45' : '#64748b', fontWeight: 700, fontSize: 13 }}>
            USB : {usbPrinterConnected ? 'QZ Tray prêt' : 'Non connecté'}
          </span>
          {usbPrinters.length > 0 && <select
            aria-label="Choisir l’imprimante USB Windows"
            value={usbPrinterName}
            onChange={event => { setUsbPrinterName(event.target.value); if (event.target.value) setPrinterMode('usb'); }}
            style={{ ...fieldStyle, maxWidth: 320, width: '100%' }}
          >
            <option value="">— Choisir l’imprimante Windows —</option>
            {usbPrinters.map(name => <option key={name} value={name}>{name}</option>)}
          </select>}
        </div>
        <div style={{ color: '#64748b', fontSize: 13, marginBottom: 8 }}>{catalogLoading ? 'Chargement du catalogue central…' : products.length + ' produit(s) chargés dans le catalogue partagé'}</div>
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Rechercher par désignation…" style={fieldStyle} />
        {search.trim() && (
          <div className="ls-table-wrap" style={{ marginTop: 10 }}>
            <table className="ls-table" style={{ minWidth: 420 }}>
              <thead><tr><th>Désignation</th>{selectedWarehouseTicketType !== 'ticket_price' && <th>Quantité (facultative)</th>}<th>Action</th></tr></thead>
              <tbody>
                {searchResults.map((product) => {
                  const key = productKey(product);
                  return (
                    <tr key={key}>
                      <td style={{ padding: 10 }}>{product.name}</td>
                      {selectedWarehouseTicketType !== 'ticket_price' && <td style={{ padding: 10, minWidth: 130 }}>
                        <input type="number" min="0.001" step="any" value={ticketQuantities[key] ?? ''} placeholder="Vide" aria-label={'Quantité pour ' + product.name} onChange={event => setTicketQuantities(current => ({ ...current, [key]: event.target.value }))} style={{ ...fieldStyle, minWidth: 105, padding: '8px 9px' }} />
                      </td>}
                      <td style={{ padding: 10 }}>
                        <button type="button" style={buttonStyle} disabled={printBusyKey === key || (isAdmin && !activePrinterReady)} onClick={() => printSearchProduct(product)}>
                          {printBusyKey === key ? 'Impression…' : 'Imprimer'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {!searchResults.length && <tr><td colSpan={selectedWarehouseTicketType === 'ticket_price' ? 2 : 3} style={{ padding: 12, textAlign: 'center' }}>Aucun produit trouvé.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        {message && <p role="status" style={{ color: messageType === 'error' ? '#b42318' : messageType === 'success' ? '#176b45' : '#526477', fontWeight: 600, marginBottom: 0 }}>{message}</p>}
      </section>}

      {(canScanInventory || canRecordQuantity) && <section style={sectionStyle}>
        <h2 style={{ marginTop: 0 }}>3. Scanner et saisir la quantité — Tableau Inv Final</h2>
        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap', marginBottom: 10 }}>
          {canScanInventory && <button type="button" style={buttonStyle} onClick={() => { setCameraError(''); setCameraOpen((value) => !value); }}>
            {cameraOpen ? 'Fermer la caméra' : 'Ouvrir le scanner QR'}
          </button>}
        </div>
        {cameraOpen && (
          <div style={{ marginBottom: 12 }}>
            <video ref={videoRef} playsInline muted style={{ display: 'block', width: '100%', maxWidth: 440, maxHeight: 300, objectFit: 'cover', background: '#111827', borderRadius: 10 }} />
            {cameraError && <p style={{ color: '#b42318' }}>{cameraError}</p>}
          </div>
        )}
        {(canScanInventory || canRecordQuantity) && <label style={{ display: 'block', fontWeight: 700, marginBottom: 6 }}>REFERENCE 1 — scanner ou saisie manuelle</label>}
        {(canScanInventory || canRecordQuantity) && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input value={scanInput} onChange={(event) => setScanInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); matchScannedReference(scanInput); } }} placeholder="Scannez ou saisissez la REFERENCE 1…" style={{ ...fieldStyle, flex: '1 1 240px' }} />
          <button type="button" style={secondaryStyle} onClick={() => matchScannedReference(scanInput)}>Valider REF</button>
        </div>}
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
            {canRecordQuantity && <><label style={{ display: 'block', fontWeight: 700, marginTop: 12, marginBottom: 6 }}>Quantité</label>
            <input type="number" min="0.001" step="any" value={quantity} onChange={(event) => setQuantity(event.target.value)} style={{ ...fieldStyle, maxWidth: 220 }} /></>}
            <div style={{ marginTop: 10 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {canRecordQuantity && <button type="button" style={buttonStyle} disabled={finalBusy} onClick={() => saveFinalRow(false)}>{finalBusy ? 'Enregistrement…' : 'Enregistrer'}</button>}
                {isAdmin && <button type="button" style={secondaryStyle} disabled={finalBusy || !activePrinterReady} onClick={() => saveFinalRow(true)}>Enregistrer + imprimer ticket final</button>}
              </div>
            </div>
          </div>
        )}
        {scanMessage && <p role="status" style={{ color: scanMessage.startsWith('Aucun') || scanMessage.startsWith('Enregistrement impossible') || scanMessage.startsWith('Saisissez') ? '#b42318' : '#176b45', fontWeight: 600 }}>{scanMessage}</p>}
      </section>}
      </>}
      {ticketLookupOpen && <div role="dialog" aria-modal="true" aria-label="Scanner un ticket imprimé" style={{ position: 'fixed', inset: 0, zIndex: 10001, background: 'rgba(15,23,42,.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
        <div style={{ width: 'min(520px,100%)', background: 'var(--ls-card,#fff)', color: 'var(--ls-text,#102b46)', borderRadius: 14, padding: 16 }}>
          <h2 style={{ marginTop: 0 }}>Scanner un ticket imprimé</h2>
          <video ref={ticketLookupVideoRef} playsInline muted style={{ display: 'block', width: '100%', maxHeight: 320, objectFit: 'cover', background: '#111827', borderRadius: 10 }} />
          <p className="ls-muted">وجّه الكاميرا نحو QR الخاص بالتذكرة.</p>
          {ticketLookupError && <p role="alert" style={{ color: '#b42318' }}>{ticketLookupError}</p>}
          <button type="button" style={secondaryStyle} onClick={() => setTicketLookupOpen(false)}>إغلاق</button>
        </div>
      </div>}
      {recordsModal && (
        <div role="dialog" aria-modal="true" aria-label={recordsModal === 'ticket' ? 'Historique des tickets imprimés' : 'Tableau inventaire final'} onClick={(event) => { if (event.target === event.currentTarget) setRecordsModal(''); }} style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(15,23,42,.58)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
          <div style={{ width: 'min(1100px, 100%)', maxHeight: '92vh', overflow: 'auto', background: 'var(--ls-card, #fff)', color: 'var(--ls-text, #102b46)', borderRadius: 14, padding: 16, boxShadow: '0 18px 55px rgba(0,0,0,.25)' }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: 12 }}>
              <div>
                <h2 style={{ margin: 0 }}>{recordsModal === 'ticket' ? 'Tickets imprimés' : 'Tableau inventaire final'}</h2>
                <div style={{ color: '#64748b', fontSize: 13, marginTop: 4 }}>{WAREHOUSES.find(item => item.id === warehouse)?.label || warehouse} · {recordsLoading ? 'Chargement…' : recordsRows.length + ' ligne(s)'}</div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {recordsModal === 'final' && <button type="button" style={buttonStyle} onClick={exportFinalXlsx} disabled={recordsLoading || !recordsRows.length}>Exporter vers Excel (.xlsx)</button>}
                <button type="button" style={secondaryStyle} onClick={() => setRecordsModal('')}>Fermer</button>
              </div>
            </div>
            {recordsLoading && <p style={{ color: '#64748b' }}>Chargement des données du dépôt…</p>}
            {recordsError && <p role="alert" style={{ color: '#b42318', fontWeight: 600 }}>{recordsError}</p>}
            {!recordsLoading && !recordsError && recordsRows.length === 0 && <p style={{ color: '#64748b', textAlign: 'center', padding: 24 }}>Aucune donnée enregistrée pour ce dépôt.</p>}
            {!recordsLoading && !recordsError && recordsRows.length > 0 && (
              <>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '8px 0 12px' }}>
                <input value={recordsSearch} onChange={event => { setRecordsSearch(event.target.value); setRecordsPage(1); }} placeholder="Rechercher par nom ou référence…" style={{ ...fieldStyle, flex: '1 1 260px' }} />
                {canScanTicketLookup && recordsModal === 'ticket' && <button type="button" style={{ ...buttonStyle, whiteSpace: 'nowrap' }} onClick={() => { setRecordsCameraError(''); setRecordsCameraOpen(value => !value); }}>
                  {recordsCameraOpen ? 'Fermer scanner' : 'Scanner Référence'}
                </button>}
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, whiteSpace: 'nowrap', fontSize: 13 }}>Afficher
                  <select value={recordsPageSize} onChange={event => { setRecordsPageSize(Number(event.target.value)); setRecordsPage(1); }} style={{ ...fieldStyle, width: 88, padding: '8px 9px' }}>
                    <option value={20}>20</option><option value={50}>50</option><option value={100}>100</option>
                  </select> lignes
                </label>
              </div>
              {recordsCameraOpen && (
                <div style={{ margin: '0 0 12px', padding: 10, border: '1px solid #d5dfeb', borderRadius: 10 }}>
                  <video ref={recordsVideoRef} playsInline muted style={{ display: 'block', width: '100%', maxWidth: 440, maxHeight: 300, objectFit: 'cover', background: '#111827', borderRadius: 10 }} />
                  <div style={{ color: '#64748b', fontSize: 12, marginTop: 6 }}>Dirigez la caméra vers le QR code du ticket.</div>
                  {recordsCameraError && <p role="alert" style={{ color: '#b42318', marginBottom: 0 }}>{recordsCameraError}</p>}
                </div>
              )}
              {recordsCameraError && !recordsCameraOpen && <p role="alert" style={{ color: '#b42318', margin: '0 0 10px' }}>{recordsCameraError}</p>}
              <div className="ls-table-wrap" style={{ maxHeight: '65vh', overflow: 'auto' }}>
                <table className="ls-table inventaire-records-table" style={{ minWidth: 680, width: '100%' }}>
                  <thead><tr><th>Désignation</th>{recordsModal === 'final' && <th>Prix gros</th>}{recordsModal === 'final' && <th style={{ width: 86 }}>Quantité</th>}<th>{recordsModal === 'ticket' ? 'Imprimé par' : 'Scanné par'}</th>{isAdmin && <th>Action</th>}</tr></thead>
                  <tbody>
                    {visibleRecordsRows.map((row, index) => {
                      return <tr key={row.id || index}>
                        <td style={{ padding: 10 }}>{row.product_name || '—'}</td>
                        {recordsModal === 'final' && <td style={{ padding: '8px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>{row.wholesale_price ?? '—'}</td>}
                        {recordsModal === 'final' && <td style={{ padding: '6px 4px', width: 86, maxWidth: 86, textAlign: 'right' }}>
                          {row.quantity ?? '—'}
                        </td>}
                        <td style={{ padding: 10 }}>{row.created_by_name || '—'}</td>
                        {isAdmin && <td style={{ padding: 10 }}><button type="button" style={{ ...secondaryStyle, color: '#b42318', borderColor: '#f0b8b8' }} disabled={rowBusyId === row.id} onClick={() => deleteInventoryRecord(row)}>{rowBusyId === row.id ? '…' : 'Supprimer'}</button></td>}
                      </tr>;
                    })}
                  </tbody>
                </table>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
                <span style={{ color: '#64748b', fontSize: 12 }}>{filteredRecordsRows.length} résultat(s) · Page {Math.min(recordsPage, recordsPageCount)} / {recordsPageCount}</span>
                <div style={{ display: 'flex', gap: 7 }}>
                  <button type="button" style={secondaryStyle} disabled={recordsPage <= 1} onClick={() => setRecordsPage(page => Math.max(1, page - 1))}>Précédent</button>
                  <button type="button" style={secondaryStyle} disabled={recordsPage >= recordsPageCount} onClick={() => setRecordsPage(page => Math.min(recordsPageCount, page + 1))}>Suivant</button>
                </div>
              </div>
              </>
            )}
            {recordsModal === 'final' && <p style={{ color: '#64748b', fontSize: 12, marginBottom: 0, marginTop: 10 }}>Le fichier Excel conserve le modèle d’export actuel.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
