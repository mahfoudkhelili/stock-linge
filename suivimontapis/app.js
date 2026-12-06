const overlay = document.getElementById("scanner-overlay");
const video = document.getElementById("camera-video");
const placeholder = document.getElementById("camera-placeholder");
const statusText = document.getElementById("scanner-status");
const toast = document.getElementById("toast");
let stream = null;
let scanActive = false;
let detector = null;
let toastTimer = null;

document.getElementById("year").textContent = new Date().getFullYear();

function notify(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3600);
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

document.getElementById("phone-form").addEventListener("submit", event => {
  event.preventDefault();
  const phone = document.getElementById("phone-number").value.trim();
  if (phone.replace(/\D/g, "").length < 9) {
    notify("Veuillez saisir un numéro de téléphone valide.");
    return;
  }
  notify("La recherche par téléphone sera activée lors du raccordement à la base de suivi.");
});

const routeMatch = window.location.pathname.match(/^\/t\/([^/]+)/);
if (routeMatch) {
  document.querySelector("main").innerHTML = `
    <section class="tracking-card route-placeholder">
      <div class="card-heading"><div class="heading-icon">⌕</div><div><span class="section-kicker">SUIVI DE COMMANDE</span><h2>Votre suivi Africha Shop</h2></div></div>
      <p>Votre lien de suivi a bien été ouvert. Les informations de votre commande apparaîtront ici dès que le service de suivi sera connecté.</p>
      <a class="secondary-button route-home" href="/">Retour à l'accueil</a>
    </section>`;
  stopCamera();
}