const overlay = document.getElementById("scanner-overlay");
const video = document.getElementById("camera-video");
const placeholder = document.getElementById("camera-placeholder");
const statusText = document.getElementById("scanner-status");
const toast = document.getElementById("toast");
let stream = null;
let scanActive = false;
let detector = null;
let toastTimer = null;

const SUPABASE_URL = "https://qmflsdfkhlsmaezheoth.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_MQmq55r7-aGJC4HjLMZ5gQ_CPaodWBq";
const TRACKING_ENDPOINT = SUPABASE_URL + "/functions/v1/customer-track";

document.getElementById("year").textContent = new Date().getFullYear();

function notify(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3600);
}

async function trackingRequest(payload) {
  const response = await fetch(TRACKING_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", "apikey": SUPABASE_PUBLISHABLE_KEY },
    body: JSON.stringify(payload),
    cache: "no-store"
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) throw new Error(data.message || "Service momentanément indisponible.");
  return data.orders || [];
}

function renderTrackingResults(orders, title = "Résultat de votre recherche") {
  const container = document.getElementById("tracking-results");
  if (!container) return;
  container.replaceChildren();
  container.hidden = false;
  const heading = document.createElement("div");
  heading.className = "results-heading";
  heading.textContent = title;
  container.appendChild(heading);
  if (!orders.length) {
    const empty = document.createElement("p");
    empty.className = "results-empty";
    empty.textContent = "Aucune commande trouvée pour ces informations.";
    container.appendChild(empty);
    return;
  }
  orders.forEach(order => {
    const card = document.createElement("article");
    card.className = "result-order";
    const code = document.createElement("strong");
    code.className = "result-code";
    code.textContent = "Commande " + (order.order_code || "");
    const status = document.createElement("span");
    status.className = "result-status status-" + String(order.status_code || 1);
    status.textContent = order.status || "En cours";
    card.append(code, status);
    if (order.updated_at) {
      const updated = document.createElement("small");
      updated.className = "result-updated";
      const date = new Date(order.updated_at);
      if (!Number.isNaN(date.getTime())) {
        updated.textContent = "Dernière mise à jour : " + date.toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
        card.appendChild(updated);
      }
    }
    container.appendChild(card);
  });
}

function stopCamera() {
  scanActive = false;
  if (stream) stream.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
  video.classList.remove("active");
  placeholder.hidden = false;
}

function openScanner() {
  overlay.classList.add("open");
  overlay.setAttribute("aria-hidden", "false");
  statusText.textContent = "Prêt à scanner";
}
function closeScanner() {
  stopCamera();
  overlay.classList.remove("open");
  overlay.setAttribute("aria-hidden", "true");
}
document.getElementById("open-scanner").addEventListener("click", openScanner);
document.getElementById("close-scanner").addEventListener("click", closeScanner);
overlay.addEventListener("click", event => { if (event.target === overlay) closeScanner(); });
document.addEventListener("keydown", event => { if (event.key === "Escape") closeScanner(); });

async function handleQrValue(value) {
  let target = value.trim();
  try {
    if (target.startsWith("https://") || target.startsWith("http://")) {
      const url = new URL(target);
      if (url.pathname.startsWith("/t/") || url.searchParams.has("token")) {
        statusText.textContent = "QR code reconnu. Ouverture du suivi…";
        window.location.href = url.href;
        return;
      }
      notify("Ce QR code ne semble pas être un lien de suivi Africha Shop.");
      return;
    }
    const token = target.replace(/^\/+|\/+$/g, "");
    if (/^[a-zA-Z0-9_-]{20,}$/.test(token)) {
      window.location.href = "/t/" + encodeURIComponent(token);
      return;
    }
    notify("Ce QR code ne contient pas un lien de suivi reconnu.");
  } catch {
    notify("Impossible de lire ce QR code.");
  }
}

async function scanLoop() {
  if (!scanActive || !detector) return;
  try {
    const codes = await detector.detect(video);
    if (codes.length && codes[0].rawValue) {
      scanActive = false;
      await handleQrValue(codes[0].rawValue);
      return;
    }
  } catch (error) {
    statusText.textContent = "Lecture impossible. Essayez une image QR.";
    return;
  }
  if (scanActive) requestAnimationFrame(scanLoop);
}

document.getElementById("start-camera").addEventListener("click", async () => {
  if (!("BarcodeDetector" in window)) {
    statusText.textContent = "Votre navigateur ne prend pas en charge le scan direct. Choisissez une image QR ci-dessous.";
    return;
  }
  try {
    detector = new BarcodeDetector({ formats: ["qr_code"] });
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    video.srcObject = stream;
    await video.play();
    video.classList.add("active");
    placeholder.hidden = true;
    scanActive = true;
    statusText.textContent = "Caméra active — placez le QR dans le cadre";
    scanLoop();
  } catch (error) {
    statusText.textContent = "Accès caméra refusé ou indisponible. Vérifiez les autorisations du navigateur.";
  }
});

document.getElementById("qr-file").addEventListener("change", async event => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  if (!("BarcodeDetector" in window)) {
    notify("La lecture d'image QR n'est pas prise en charge par ce navigateur.");
    return;
  }
  try {
    detector = new BarcodeDetector({ formats: ["qr_code"] });
    const bitmap = await createImageBitmap(file);
    const codes = await detector.detect(bitmap);
    bitmap.close();
    if (codes.length && codes[0].rawValue) await handleQrValue(codes[0].rawValue);
    else notify("Aucun QR code détecté dans cette image.");
  } catch {
    notify("Impossible de lire cette image QR.");
  }
  event.target.value = "";
});

document.getElementById("phone-form").addEventListener("submit", async event => {
  event.preventDefault();
  const input = document.getElementById("phone-number");
  const phone = input.value.trim();
  if (phone.replace(/\D/g, "").length < 9) {
    notify("Veuillez saisir un numéro de téléphone valide.");
    return;
  }
  const button = event.currentTarget.querySelector("button[type='submit']");
  button.disabled = true;
  button.textContent = "Recherche en cours…";
  try {
    const orders = await trackingRequest({ phone: "+213" + phone });
    renderTrackingResults(orders, "Vos commandes");
  } catch (error) {
    notify(error.message || "Recherche impossible pour le moment.");
  } finally {
    button.disabled = false;
    button.innerHTML = 'Rechercher ma commande <span>→</span>';
  }
});


const routeMatch = window.location.pathname.match(/^\/t\/([^/]+)/);
if (routeMatch) {
  const token = decodeURIComponent(routeMatch[1]);
  const main = document.querySelector("main");
  main.replaceChildren();
  const section = document.createElement("section");
  section.className = "tracking-card route-placeholder";
  const heading = document.createElement("div");
  heading.className = "card-heading";
  const icon = document.createElement("div");
  icon.className = "heading-icon";
  icon.textContent = "⌕";
  const titleWrap = document.createElement("div");
  const kicker = document.createElement("span");
  kicker.className = "section-kicker";
  kicker.textContent = "SUIVI DE COMMANDE";
  const title = document.createElement("h2");
  title.textContent = "Votre suivi Africha Shop";
  titleWrap.append(kicker, title);
  heading.append(icon, titleWrap);
  const loading = document.createElement("p");
  loading.className = "results-empty";
  loading.textContent = "Chargement de votre suivi…";
  const results = document.createElement("div");
  results.id = "tracking-results";
  results.className = "tracking-results";
  const home = document.createElement("a");
  home.className = "secondary-button route-home";
  home.href = "/";
  home.textContent = "Retour à l'accueil";
  section.append(heading, loading, results, home);
  main.appendChild(section);
  stopCamera();
  trackingRequest({ token }).then(orders => {
    loading.remove();
    renderTrackingResults(orders, "État de votre commande");
  }).catch(error => {
    loading.textContent = error.message || "Lien de suivi invalide ou expiré.";
    results.remove();
  });
}
