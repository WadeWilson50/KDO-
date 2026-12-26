import { initializeApp } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  query,
  where,
  onSnapshot,
  writeBatch,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
  deleteField
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js";

const COVER_PRESETS = [
  { key: "cadeaux", label: "Cadeaux & Rubans", gradient: "linear-gradient(135deg, #8e1537, #d93855)" },
  { key: "anniversaire", label: "Anniversaire", gradient: "linear-gradient(135deg, #b45309, #f59e0b)" },
  { key: "envies", label: "Mes envies", gradient: "linear-gradient(135deg, #0f766e, #14b8a6)" },
  { key: "sapin", label: "Chalet & Sapin", gradient: "linear-gradient(135deg, #0f4c3a, #2d8a68)" },
  { key: "etoiles", label: "Nuit Étoilée", gradient: "linear-gradient(135deg, #1e295b, #4f46e5)" },
  { key: "carnet", label: "Carnet d'Hiver", gradient: "linear-gradient(135deg, #334155, #64748b)" },
  { key: "ado", label: "Ado", gradient: "linear-gradient(135deg, #6d28d9, #ec4899)" },
  { key: "geek", label: "Geek", gradient: "linear-gradient(135deg, #0f172a, #0284c7)" },
  { key: "maman", label: "Maman", gradient: "linear-gradient(135deg, #9d174d, #fb7185)" },
  { key: "jeune_femme", label: "Jeune femme", gradient: "linear-gradient(135deg, #7c2d12, #ea580c)" }
];

const PRIORITY_MAP = {
  STAR_5: { stars: 5, label: "5★ Coup de cœur" },
  COUP_DE_COEUR: { stars: 5, label: "5★ Coup de cœur" },
  STAR_4: { stars: 4, label: "4★ Très envie" },
  STAR_3: { stars: 3, label: "3★ J'aimerais bien" },
  SOUHAIT: { stars: 3, label: "3★ J'aimerais bien" },
  STAR_2: { stars: 2, label: "2★ Idée sympa" },
  STAR_1: { stars: 1, label: "1★ Petite idée" },
  IDEE: { stars: 1, label: "1★ Petite idée" }
};

const STORAGE_CONFIG_KEY = "kdoplus_firebase_web_config_v1";
const STORAGE_THEME_KEY = "kdoplus_theme_v1";

const state = {
  app: null,
  auth: null,
  db: null,
  user: null,
  activeTab: "home",
  homeFilter: "ALL", // ALL | NOEL | ANNIVERSAIRE
  sharedFilter: "ALL",
  sharedAvailableOnly: false,
  mySort: "PRIORITY",
  sharedSort: "PRIORITY",
  selectedMyWishlistId: null,
  selectedSharedWishlistId: null,
  myWishlists: [],
  sharedWishlists: [],
  pendingInvites: [],
  notifications: [],
  myItems: [],
  sharedItems: [],
  sharedReservations: {},
  unsubCore: [],
  unsubMyItems: null,
  unsubSharedDetail: [],
  pendingBookmarkletItem: null
};

// --- Helpers ---
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHttpUrl(url) {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return "";
}

function safeCoverUrl(url) {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed) && trimmed.length <= 200000) {
    return trimmed;
  }
  return "";
}

function compressImageToDataUrl(file, maxDim = 800, maxChars = 200000) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Impossible de lire le fichier image."));
    reader.onload = (ev) => {
      const img = new Image();
      img.onerror = () => reject(new Error("Format d'image non reconnu."));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);

        let quality = 0.82;
        let dataUrl = canvas.toDataURL("image/jpeg", quality);
        while (dataUrl.length > maxChars && quality > 0.35) {
          quality -= 0.1;
          dataUrl = canvas.toDataURL("image/jpeg", quality);
        }
        if (dataUrl.length > maxChars) {
          reject(new Error("L'image est trop lourde même après compression (max ~150 Ko)."));
        } else {
          resolve(dataUrl);
        }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}


function stripMagentoCacheSegment(url) {
  if (!url || typeof url !== "string") return "";
  return url.replace(/(\/media\/catalog\/product)\/cache\/[a-f0-9]+\//i, "$1/");
}

function getGiftImageUrls(rawUrl) {
  const safe = safeHttpUrl(rawUrl);
  if (!safe) return { primary: "", fallback: "" };
  const stripped = stripMagentoCacheSegment(safe);
  if (stripped && stripped !== safe) {
    return { primary: stripped, fallback: safe };
  }
  return { primary: safe, fallback: "" };
}


function extractUrlsFromText(rawText, maxUrls = 25) {
  if (!rawText) return [];
  const regex = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
  const seen = new Set();
  const out = [];
  for (const m of rawText.matchAll(regex)) {
    let url = m[0].replace(/[.,;:!?)\]}"']+$/, "");
    if (!url) continue;
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    try {
      const parsed = new URL(url);
      if (!parsed.hostname.includes(".")) continue;
      if (!seen.has(url)) {
        seen.add(url);
        out.push(url);
        if (out.length >= maxUrls) break;
      }
    } catch {
      // Ignore malformed URL
    }
  }
  return out;
}

function titleFromUrl(url) {
  try {
    const u = new URL(url);
    const ignored = new Set(["p", "dp", "gp", "product", "products", "produit", "produits", "article", "item", "shop", "fr", "en"]);
    const segments = u.pathname.split("/").map(s => s.trim()).filter(Boolean);
    const best = segments.filter(s => !ignored.has(s.toLowerCase())).sort((a, b) => b.length - a.length)[0];
    if (best) {
      const cleaned = best
        .replace(/\.(html?|php|aspx?)$/i, "")
        .replace(/[-_][A-Za-z]?\d{4,}$/, "")
        .replace(/[-_]+/g, " ")
        .trim();
      if (cleaned.length >= 4 && !/^\d+$/.test(cleaned)) {
        return cleaned.charAt(0).toUpperCase() + cleaned.slice(1, 120);
      }
    }
    const shop = u.hostname.replace(/^www\./, "").split(".")[0];
    return shop ? `Article ${shop.charAt(0).toUpperCase() + shop.slice(1)}` : "Idée cadeau";
  } catch {
    return "Idée cadeau";
  }
}

function sortItems(items, mode) {
  const arr = [...items];
  if (mode === "PRICE_ASC") {
    return arr.sort((a, b) => (Number(a.price) || Infinity) - (Number(b.price) || Infinity));
  }
  if (mode === "PRICE_DESC") {
    return arr.sort((a, b) => (Number(b.price) || -1) - (Number(a.price) || -1));
  }
  if (mode === "TITLE_ASC") {
    return arr.sort((a, b) => (a.title || "").localeCompare(b.title || "", "fr"));
  }
  // PRIORITY default
  return arr.sort((a, b) => (PRIORITY_MAP[b.priority]?.stars || 3) - (PRIORITY_MAP[a.priority]?.stars || 3));
}

function formatPrice(val) {
  if (val === null || val === undefined || isNaN(Number(val))) return "";
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(Number(val));
}

function getOccasionType(wl) {
  const raw = String(wl?.listType || "NOEL").trim().toUpperCase();
  if (raw === "ANNIVERSAIRE") return "ANNIVERSAIRE";
  if (raw === "ENVIES" || raw === "MES_ENVIES") return "ENVIES";
  return "NOEL";
}

function getOccasionLabel(wl) {
  const t = getOccasionType(wl);
  if (t === "NOEL") return `Noël ${wl.year || 2026}`;
  if (t === "ENVIES") return `Mes envies • ${wl.year || 2026}`;
  if (wl.eventDay && wl.eventMonth) {
    const dd = String(wl.eventDay).padStart(2, "0");
    const mm = String(wl.eventMonth).padStart(2, "0");
    return `Anniversaire • ${dd}/${mm}/${wl.year || 2026}`;
  }
  return `Anniversaire ${wl.year || 2026}`;
}

function getOccasionIcon(type) {
  if (type === "ANNIVERSAIRE") return "🎂";
  if (type === "ENVIES") return "✨";
  return "🎄";
}

const COVER_IMAGE_MAP = {
  cadeaux: "./covers/img_hero_christmas.jpg",
  sapin: "./covers/img_cover_pine_cabin.jpg",
  etoiles: "./covers/img_cover_golden_stars.jpg",
  carnet: "./covers/img_empty_wishlist.jpg",
  envies: "./covers/img_cover_envies.jpg"
};

function getCoverStyle(wl) {
  const imgUrl = safeCoverUrl(wl?.coverImageUrl);
  if (imgUrl) {
    return `background-image: url('${escapeHtml(imgUrl)}'); background-size: cover; background-position: center;`;
  }
  const presetKey = wl?.coverImageKey || (getOccasionType(wl) === "ANNIVERSAIRE" ? "anniversaire" : "cadeaux");
  const preset = COVER_PRESETS.find(p => p.key === presetKey) ||
    (getOccasionType(wl) === "ANNIVERSAIRE" ? COVER_PRESETS[1] : COVER_PRESETS[0]);
  const localImg = COVER_IMAGE_MAP[presetKey];
  if (localImg) {
    return `background-image: url('${localImg}'), ${preset.gradient}; background-size: cover; background-position: center;`;
  }
  return `background: ${preset.gradient};`;
}

function generateShareCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `KDO${suffix}`;
}

function computeCleanupUnlockTriple(type, year, eventMonth, eventDay) {
  if (type === "ANNIVERSAIRE" && eventMonth >= 1 && eventMonth <= 12 && eventDay >= 1 && eventDay <= 31) {
    const d = new Date(Date.UTC(year, eventMonth - 1, eventDay + 3));
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
  }
  return { y: year + 1, m: 1, d: 4 };
}

const RELEASE_DATE_ADMIN_EMAIL = "gokupsg@gmail.com";

function isReleaseDateAdmin() {
  return Boolean(
    state.user &&
    state.user.emailVerified &&
    state.user.email?.trim().toLowerCase() === RELEASE_DATE_ADMIN_EMAIL
  );
}

function resolveCleanupUnlockTriple(wl) {
  const cy = Number(wl?.cleanupUnlockYear);
  const cm = Number(wl?.cleanupUnlockMonth);
  const cd = Number(wl?.cleanupUnlockDay);
  if (cy && cm >= 1 && cm <= 12 && cd >= 1 && cd <= 31) {
    return { y: cy, m: cm, d: cd };
  }
  return computeCleanupUnlockTriple(getOccasionType(wl), Number(wl?.year) || 2026, Number(wl?.eventMonth), Number(wl?.eventDay));
}

function isPostEventCleanupUnlocked(wl) {
  const { y, m, d } = resolveCleanupUnlockTriple(wl);
  const unlockMs = Date.UTC(y, m - 1, d, 0, 0, 0);
  return Date.now() >= unlockMs;
}

function formatCleanupUnlockDateFr(wl) {
  const { y, m, d } = resolveCleanupUnlockTriple(wl);
  const dateObj = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return dateObj.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function openReleaseDateAdminModal(wl) {
  const { y, m, d } = resolveCleanupUnlockTriple(wl);
  const isoValue = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  openModal("Date de libération de la liste", `
    <div class="stack" style="gap:10px;">
      <p style="margin:0;color:var(--text-muted);font-size:0.9rem;">
        Modifiez la date à partir de laquelle le ménage post-événement est débloqué pour <strong>${escapeHtml(wl.title)}</strong>.
      </p>
      <div class="field">
        <label for="rdDateInput">Date de libération</label>
        <input id="rdDateInput" class="input" type="date" value="${isoValue}" />
      </div>
    </div>
  `, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "Enregistrer",
      className: "btn-primary",
      onClick: async (el, btn) => {
        const val = el.querySelector("#rdDateInput").value;
        if (!val) {
          showToast("Sélectionnez une date valide.");
          return;
        }
        const [ny, nm, nd] = val.split("-").map(Number);
        btn.disabled = true;
        try {
          await updateDoc(doc(state.db, "wishlists", wl.id), {
            cleanupUnlockYear: ny,
            cleanupUnlockMonth: nm,
            cleanupUnlockDay: nd,
            updatedAt: serverTimestamp()
          });
          showToast(`Date de libération mise à jour : ${nd}/${nm}/${ny}`);
          closeModal();
        } catch (err) {
          showToast(err?.message || "Erreur lors de la mise à jour.");
          btn.disabled = false;
        }
      }
    }
  ]);
}

function exportWishlistToPDF(wl, items, onlyAvailable, isOwnList = false) {
  const win = window.open("", "_blank");
  if (!win) {
    showToast("Autorisez les pop-ups pour ouvrir l'aperçu PDF.");
    return;
  }

  const isBirthday = getOccasionType(wl) === "ANNIVERSAIRE";
  const accentColor = isBirthday ? "#b45309" : "#8e1537";
  const accentSoft = isBirthday ? "#fef3c7" : "#ffe4e6";
  const preset = COVER_PRESETS.find(p => p.key === wl?.coverImageKey) ||
    (isBirthday ? COVER_PRESETS[1] : COVER_PRESETS[0]);
  const headerBg = preset.gradient;

  const filterLabel = isOwnList ? "Ma liste personnelle" : (onlyAvailable ? "Articles disponibles uniquement" : "Tous les articles");
  const docTitle = `${wl.title || "Liste"} — ${wl.ownerName || "Proche"}${onlyAvailable ? " (Disponibles)" : ""}`;
  const totalBudget = items.reduce((acc, it) => acc + (Number(it.price) || 0), 0);

  const cardsHtml = items.map(item => {
    const prio = PRIORITY_MAP[item.priority] || PRIORITY_MAP.STAR_3;
    const starsStr = "★".repeat(prio.stars) + "☆".repeat(Math.max(0, 5 - prio.stars));
    const url = safeHttpUrl(item.productUrl);
    const { primary: imgUrl, fallback: imgFallback } = getGiftImageUrls(item.imageUrl);
    const imgOnError = imgFallback ? ` onerror="this.onerror=null;this.src='${escapeHtml(imgFallback)}';"` : "";
    const res = state.sharedReservations[item.id];
    const isReserved = Boolean(res);
    const statusText = isReserved
      ? `Réservé (${escapeHtml(res.reservedByUid === state.user?.uid ? "vous" : res.reservedByName)})`
      : "Disponible";

    const metaPills = [];
    if (item.size) metaPills.push(`<span class="pill">Taille : ${escapeHtml(item.size)}</span>`);
    if (item.color) metaPills.push(`<span class="pill">Couleur : ${escapeHtml(item.color)}</span>`);
    if (item.storeName) metaPills.push(`<span class="pill">📍 ${escapeHtml(item.storeName)}</span>`);

    return `
      <div class="gift-card">
        <div class="thumb-wrap">
          ${imgUrl
            ? `<img class="thumb" src="${escapeHtml(imgUrl)}" alt="" referrerpolicy="no-referrer"${imgOnError} />`
            : `<div class="thumb placeholder">${isBirthday ? "🎂" : "🎁"}</div>`}
        </div>
        <div class="card-body">
          <div class="card-top">
            <div class="card-title">${escapeHtml(item.title || "Sans nom")}</div>
            ${item.price !== undefined && item.price !== null
              ? `<div class="price-badge">${escapeHtml(formatPrice(item.price))}</div>`
              : ""}
          </div>
          ${item.description ? `<div class="card-desc">${escapeHtml(item.description)}</div>` : ""}
          <div class="pills-row">
            <span class="pill stars" title="${escapeHtml(prio.label)}">${starsStr}</span>
            ${isOwnList ? "" : `<span class="pill status ${isReserved ? "reserved" : "available"}">${statusText}</span>`}
            ${metaPills.join("")}
            ${safeHttpUrl(item.storeLocationUrl) ? `<a class="link-btn" href="${escapeHtml(safeHttpUrl(item.storeLocationUrl))}" target="_blank" rel="noopener noreferrer">Localisation ↗</a>` : ""}
            ${url ? `<a class="link-btn" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Voir le produit ↗</a>` : ""}
          </div>
        </div>
      </div>
    `;
  }).join("");

  win.document.write(`<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(docTitle)}</title>
  <style>
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body {
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      background: #f8fafc;
      margin: 0;
      padding: 24px;
    }
    .sheet {
      max-width: 820px;
      margin: 0 auto;
    }
    .hero {
      background: ${headerBg};
      color: #ffffff;
      border-radius: 18px;
      padding: 24px 28px;
      margin-bottom: 18px;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
    }
    .hero-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    .occasion-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 12px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.22);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.02em;
    }
    .filter-pill {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.25);
      font-size: 11px;
      font-weight: 600;
    }
    .hero h1 {
      margin: 0;
      font-size: 26px;
      font-weight: 800;
      letter-spacing: -0.02em;
    }
    .hero-stats {
      display: flex;
      gap: 18px;
      flex-wrap: wrap;
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid rgba(255, 255, 255, 0.24);
      font-size: 13px;
      font-weight: 600;
    }
    .cards {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .gift-card {
      display: flex;
      gap: 14px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 14px;
      padding: 12px 14px;
      align-items: flex-start;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .thumb-wrap {
      flex-shrink: 0;
      width: 68px;
      height: 68px;
      border-radius: 10px;
      overflow: hidden;
      background: ${accentSoft};
      border: 1px solid #e2e8f0;
    }
    .thumb {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .thumb.placeholder {
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 26px;
    }
    .card-body {
      flex: 1;
      min-width: 0;
    }
    .card-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 10px;
    }
    .card-title {
      font-size: 15px;
      font-weight: 700;
      color: #0f172a;
      line-height: 1.3;
    }
    .price-badge {
      flex-shrink: 0;
      background: ${accentSoft};
      color: ${accentColor};
      font-weight: 800;
      font-size: 13px;
      padding: 3px 10px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .card-desc {
      margin-top: 4px;
      font-size: 12px;
      color: #475569;
      line-height: 1.4;
    }
    .pills-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-top: 8px;
    }
    .pill {
      display: inline-block;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: #f1f5f9;
      color: #334155;
    }
    .pill.stars {
      background: #fef9c3;
      color: #a16207;
      letter-spacing: 0.04em;
    }
    .pill.status.available {
      background: #dcfce7;
      color: #166534;
    }
    .pill.status.reserved {
      background: #fee2e2;
      color: #991b1b;
    }
    .link-btn {
      display: inline-block;
      padding: 2px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      text-decoration: none;
      background: #e0e7ff;
      color: #3730a3;
    }
    .empty {
      text-align: center;
      color: #64748b;
      background: #ffffff;
      border: 1px dashed #cbd5e1;
      border-radius: 14px;
      padding: 32px;
      font-size: 14px;
    }
    .footer {
      margin-top: 20px;
      text-align: center;
      font-size: 11px;
      color: #94a3b8;
    }
    @media print {
      body { background: #ffffff; padding: 0; }
      .hero { box-shadow: none; }
      @page { margin: 12mm; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="hero">
      <div class="hero-top">
        <span class="occasion-pill">${isBirthday ? "🎂" : "🎄"} ${escapeHtml(getOccasionLabel(wl))}</span>
        <span class="filter-pill">${escapeHtml(filterLabel)}</span>
      </div>
      <h1>${escapeHtml(wl.title)} — ${escapeHtml(wl.ownerName)}</h1>
      <div class="hero-stats">
        <span>🎁 ${items.length} article(s)</span>
        ${totalBudget > 0 ? `<span>💶 Total estimé : ${escapeHtml(formatPrice(totalBudget))}</span>` : ""}
        <span>📅 ${new Date().toLocaleDateString("fr-FR")}</span>
      </div>
    </div>

    <div class="cards">
      ${cardsHtml || `<div class="empty">Aucun article à afficher pour ce filtre.</div>`}
    </div>

    <div class="footer">
      Généré depuis KDO+ • Liste partagée avec la famille
    </div>
  </div>
  <script>
    window.addEventListener("load", () => {
      setTimeout(() => window.print(), 250);
    });
  </script>
</body>
</html>`);
  win.document.close();
}

function openExportPdfSelectionModal(wl, items, onlyAvailable, isOwnList = false) {
  if (!items.length) {
    showToast("Aucun article à exporter pour ce filtre.");
    return;
  }

  const listHtml = items.map(item => {
    const priceLabel = (item.price !== undefined && item.price !== null) ? escapeHtml(formatPrice(item.price)) : "Sans prix";
    const prio = PRIORITY_MAP[item.priority] || PRIORITY_MAP.STAR_3;
    return `
      <label style="display:flex;align-items:flex-start;gap:10px;padding:10px;border:1px solid var(--border, #334155);border-radius:10px;cursor:pointer;">
        <input type="checkbox" class="pdf-item-checkbox" value="${escapeHtml(item.id)}" data-price="${Number(item.price) || 0}" checked style="margin-top:3px;width:18px;height:18px;cursor:pointer;" />
        <div style="flex:1;min-width:0;">
          <div style="font-weight:700;">${escapeHtml(item.title || "Sans nom")}</div>
          <div style="font-size:0.84rem;color:var(--text-muted);margin-top:2px;">
            ${priceLabel} • ${escapeHtml(prio.label)}
          </div>
        </div>
      </label>
    `;
  }).join("");

  openModal("Sélectionner les articles pour le PDF", `
    <div class="stack" style="gap:10px;">
      <p style="margin:0;color:var(--text-muted);font-size:0.9rem;">
        Décochez les articles que vous ne souhaitez pas inclure dans le PDF (par exemple les produits trop chers).
      </p>
      <div class="row-wrap" style="justify-content:space-between;align-items:center;">
        <div id="pdfSelectionSummary" style="font-size:0.88rem;font-weight:600;"></div>
        <div class="row-wrap" style="gap:6px;">
          <button id="pdfSelectAllBtn" class="btn btn-outline" type="button" style="min-height:36px;padding:4px 10px;font-size:0.82rem;">Tout cocher</button>
          <button id="pdfDeselectAllBtn" class="btn btn-outline" type="button" style="min-height:36px;padding:4px 10px;font-size:0.82rem;">Tout décocher</button>
        </div>
      </div>
      <div class="stack" style="gap:8px;max-height:50vh;overflow-y:auto;">
        ${listHtml}
      </div>
    </div>
  `, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "📄 Générer le PDF",
      className: "btn-primary",
      onClick: (el) => {
        const checkedIds = new Set(
          Array.from(el.querySelectorAll(".pdf-item-checkbox:checked")).map(cb => cb.value)
        );
        const selectedItems = items.filter(it => checkedIds.has(it.id));
        if (!selectedItems.length) {
          showToast("Cochez au moins un article pour générer le PDF.");
          return;
        }
        closeModal();
        exportWishlistToPDF(wl, selectedItems, onlyAvailable, isOwnList);
      }
    }
  ]);

  const body = document.getElementById("modalBody");
  const summaryEl = body.querySelector("#pdfSelectionSummary");
  const checkboxes = Array.from(body.querySelectorAll(".pdf-item-checkbox"));

  const updateSummary = () => {
    const checked = checkboxes.filter(cb => cb.checked);
    const total = checked.reduce((acc, cb) => acc + (parseFloat(cb.dataset.price) || 0), 0);
    summaryEl.textContent = `${checked.length} / ${checkboxes.length} sélectionné(s)${total > 0 ? ` • Total : ${formatPrice(total)}` : ""}`;
  };

  checkboxes.forEach(cb => cb.addEventListener("change", updateSummary));
  body.querySelector("#pdfSelectAllBtn").addEventListener("click", () => {
    checkboxes.forEach(cb => { cb.checked = true; });
    updateSummary();
  });
  body.querySelector("#pdfDeselectAllBtn").addEventListener("click", () => {
    checkboxes.forEach(cb => { cb.checked = false; });
    updateSummary();
  });
  updateSummary();
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3800);
}

// --- Theme ---
function initTheme() {
  const saved = localStorage.getItem(STORAGE_THEME_KEY);
  const theme = saved || (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  document.documentElement.setAttribute("data-theme", theme);
  document.getElementById("themeToggleBtn").textContent = theme === "dark" ? "☀️" : "🌙";
}

document.getElementById("themeToggleBtn").addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme") || "dark";
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem(STORAGE_THEME_KEY, next);
  document.getElementById("themeToggleBtn").textContent = next === "dark" ? "☀️" : "🌙";
});

// --- Modal engine ---
function openModal(title, bodyHtml, footerButtons = []) {
  document.getElementById("modalTitle").textContent = title;
  const bodyEl = document.getElementById("modalBody");
  bodyEl.innerHTML = bodyHtml;
  const footerEl = document.getElementById("modalFooter");
  footerEl.innerHTML = "";
  footerButtons.forEach(btnCfg => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `btn ${btnCfg.className || "btn-tonal"}`;
    btn.textContent = btnCfg.label;
    btn.addEventListener("click", () => btnCfg.onClick(bodyEl, btn));
    footerEl.appendChild(btn);
  });
  document.getElementById("modalBackdrop").classList.remove("hidden");
}

function closeModal() {
  document.getElementById("modalBackdrop").classList.add("hidden");
}

document.getElementById("modalCloseBtn").addEventListener("click", closeModal);
document.getElementById("modalBackdrop").addEventListener("click", (e) => {
  if (e.target.id === "modalBackdrop") closeModal();
});

// --- Firebase Config resolution ---
function resolveFirebaseConfig() {
  const base = window.KDO_FIREBASE_CONFIG || {};
  let localOverride = {};
  try {
    localOverride = JSON.parse(localStorage.getItem(STORAGE_CONFIG_KEY) || "{}");
  } catch {
    localOverride = {};
  }
  const merged = { ...base, ...localOverride };
  const ready = Boolean(merged.apiKey && merged.projectId && merged.appId);
  return { config: merged, ready };
}

function parsePastedFirebaseConfig(raw) {
  const extract = (key) => {
    const m = raw.match(new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`));
    return m ? m[1].trim() : "";
  };
  const apiKey = extract("apiKey");
  const appId = extract("appId");
  const authDomain = extract("authDomain");
  const projectId = extract("projectId");
  const storageBucket = extract("storageBucket");
  const messagingSenderId = extract("messagingSenderId");
  if (!apiKey || !appId) return null;
  const result = { apiKey, appId };
  if (authDomain) result.authDomain = authDomain;
  if (projectId) result.projectId = projectId;
  if (storageBucket) result.storageBucket = storageBucket;
  if (messagingSenderId) result.messagingSenderId = messagingSenderId;
  return result;
}

// --- Boot & Auth ---
async function boot() {
  initTheme();
  const { config, ready } = resolveFirebaseConfig();
  if (!ready) {
    document.getElementById("setupView").classList.remove("hidden");
    document.getElementById("saveLocalConfigBtn").addEventListener("click", () => {
      const parsed = parsePastedFirebaseConfig(document.getElementById("configPasteInput").value);
      if (!parsed) {
        showToast("Copiez bien l'objet firebaseConfig contenant apiKey et appId.");
        return;
      }
      localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(parsed));
      location.reload();
    });
    return;
  }

  state.app = initializeApp(config);
  state.auth = getAuth(state.app);
  state.db = config.databaseId ? getFirestore(state.app, config.databaseId) : getFirestore(state.app);

  // Check redirect login result if any
  try {
    await getRedirectResult(state.auth);
  } catch (err) {
    console.warn("Redirect login error:", err);
  }

  document.getElementById("googleSignInBtn").addEventListener("click", async () => {
    const errEl = document.getElementById("authErrorMsg");
    errEl.classList.add("hidden");
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      await signInWithPopup(state.auth, provider);
    } catch (err) {
      if (err?.code === "auth/popup-blocked" || err?.code === "auth/operation-not-supported-in-this-environment") {
        await signInWithRedirect(state.auth, provider);
      } else {
        errEl.textContent = err?.code === "auth/unauthorized-domain"
          ? `Ce domaine (${location.hostname}) doit être ajouté dans Firebase Authentication → Settings → Authorized domains.`
          : (err?.message || "Erreur de connexion Google.");
        errEl.classList.remove("hidden");
      }
    }
  });

  document.getElementById("signOutBtn").addEventListener("click", async () => {
    await signOut(state.auth);
  });

  document.querySelectorAll(".nav-btn[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      updateNavButtons();
      renderActiveTab();
    });
  });

  onAuthStateChanged(state.auth, async (user) => {
    clearAllListeners();
    state.user = user;
    if (!user) {
      document.getElementById("authView").classList.remove("hidden");
      document.getElementById("appView").classList.add("hidden");
      document.getElementById("bottomNav").classList.add("hidden");
      document.getElementById("userPill").classList.add("hidden");
      document.getElementById("signOutBtn").classList.add("hidden");
      return;
    }

    document.getElementById("authView").classList.add("hidden");
    document.getElementById("appView").classList.remove("hidden");
    document.getElementById("bottomNav").classList.remove("hidden");
    document.getElementById("userPill").classList.remove("hidden");
    document.getElementById("signOutBtn").classList.remove("hidden");

    const displayName = user.displayName || user.email?.split("@")[0] || "Membre";
    document.getElementById("userNameLabel").textContent = displayName;
    const av = document.getElementById("userAvatar");
    av.innerHTML = user.photoURL
      ? `<img class="user-avatar" src="${escapeHtml(user.photoURL)}" alt="" referrerpolicy="no-referrer" />`
      : escapeHtml(displayName.charAt(0).toUpperCase());

    await syncUserProfile(user);
    startCoreListeners(user);

    // Check URL invite code (?code=KDO...)
    const urlCode = new URLSearchParams(location.search).get("code");
    if (urlCode) {
      history.replaceState({}, "", location.pathname);
      openJoinByCodeModal(urlCode);
    }

    // Check Bookmarklet parameters (?addUrl=...&addTitle=...&addImg=...&addPrice=...)
    const params = new URLSearchParams(location.search);
    const addUrl = params.get("addUrl");
    if (addUrl) {
      const rawPrice = (params.get("addPrice") || "").replace(",", ".");
      const parsedPrice = parseFloat(rawPrice);
      state.pendingBookmarkletItem = {
        title: params.get("addTitle") || "",
        productUrl: addUrl,
        imageUrl: params.get("addImg") || "",
        price: !isNaN(parsedPrice) && parsedPrice > 0 ? parsedPrice : undefined,
        priority: "STAR_3"
      };
      history.replaceState({}, "", location.pathname);
    }

    renderActiveTab();
  });
}

async function syncUserProfile(user) {
  const ref = doc(state.db, "users", user.uid);
  const displayName = (user.displayName || user.email?.split("@")[0] || "Membre famille").slice(0, 80);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload = {
        userId: user.uid,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };
      if (user.photoURL) payload.photoUrl = user.photoURL.slice(0, 500);
      await setDoc(ref, payload);
    } else {
      const updates = { displayName, updatedAt: serverTimestamp() };
      if (user.photoURL) updates.photoUrl = user.photoURL.slice(0, 500);
      await updateDoc(ref, updates);
    }
  } catch (err) {
    console.warn("syncUserProfile warning:", err);
  }
}

function clearAllListeners() {
  state.unsubCore.forEach(fn => fn && fn());
  state.unsubCore = [];
  if (state.unsubMyItems) {
    state.unsubMyItems();
    state.unsubMyItems = null;
  }
  state.unsubSharedDetail.forEach(fn => fn && fn());
  state.unsubSharedDetail = [];
  state.myWishlists = [];
  state.sharedWishlists = [];
  state.pendingInvites = [];
  state.notifications = [];
  state.myItems = [];
  state.sharedItems = [];
  state.sharedReservations = {};
  state.sharedAvailableOnly = false;
}

function startCoreListeners(user) {
  const uid = user.uid;

  // 1. Mes listes
  const qMy = query(collection(state.db, "wishlists"), where("ownerId", "==", uid));
  state.unsubCore.push(onSnapshot(qMy, (snap) => {
    state.myWishlists = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.year || 0) - (a.year || 0) || (a.title || "").localeCompare(b.title || ""));
    if (!state.selectedMyWishlistId || !state.myWishlists.some(w => w.id === state.selectedMyWishlistId)) {
      state.selectedMyWishlistId = state.myWishlists[0]?.id || null;
    }
    subscribeMyItems();
    renderActiveTab();

    // Si un cadeau arrive depuis le Bookmarklet, on ouvre la modale dès que les listes sont prêtes
    if (state.pendingBookmarkletItem && state.myWishlists.length > 0) {
      const prefill = state.pendingBookmarkletItem;
      state.pendingBookmarkletItem = null;
      const targetWl = state.myWishlists.find(w => w.id === state.selectedMyWishlistId) || state.myWishlists[0];
      state.activeTab = "mylist";
      updateNavButtons();
      renderActiveTab();
      openGiftFormModal(targetWl, null, prefill);
    }
  }, (err) => console.error("myWishlists err:", err)));

  // 2. Listes partagées
  const qShared = query(collection(state.db, "wishlists"), where("memberUids", "array-contains", uid));
  state.unsubCore.push(onSnapshot(qShared, (snap) => {
    state.sharedWishlists = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(w => w.ownerId !== uid)
      .sort((a, b) => (b.year || 0) - (a.year || 0) || (a.ownerName || "").localeCompare(b.ownerName || ""));
    if (state.selectedSharedWishlistId && !state.sharedWishlists.some(w => w.id === state.selectedSharedWishlistId)) {
      state.selectedSharedWishlistId = null;
      state.sharedAvailableOnly = false;
    }
    subscribeSharedDetail();
    renderActiveTab();
  }, (err) => console.error("sharedWishlists err:", err)));

  // 3. Invitations par e-mail (uniquement si emailVerified)
  if (user.email && user.emailVerified) {
    const cleanEmail = user.email.trim().toLowerCase();
    const qInv = query(collection(state.db, "wishlists"), where("invitedEmails", "array-contains", cleanEmail));
    state.unsubCore.push(onSnapshot(qInv, (snap) => {
      state.pendingInvites = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(w => w.ownerId !== uid && !(w.memberUids || []).includes(uid));
      renderActiveTab();
    }, (err) => console.error("pendingInvites err:", err)));
  }

  // 4. Notifications familiales (jamais pour le propriétaire)
  const qNotif = query(collection(state.db, "notifications"), where("memberUids", "array-contains", uid));
  state.unsubCore.push(onSnapshot(qNotif, (snap) => {
    state.notifications = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(n => n.ownerId !== uid)
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    updateUnreadBadges();
    renderActiveTab();
  }, (err) => console.error("notifications err:", err)));
}

function subscribeMyItems() {
  if (state.unsubMyItems) {
    state.unsubMyItems();
    state.unsubMyItems = null;
  }
  const wlId = state.selectedMyWishlistId;
  if (!wlId || !state.user) {
    state.myItems = [];
    return;
  }
  // IMPORTANT: L'app propriétaire ne lit JAMAIS les réservations.
  const qItems = query(
    collection(state.db, "wishlists", wlId, "items"),
    where("ownerId", "==", state.user.uid)
  );
  state.unsubMyItems = onSnapshot(qItems, (snap) => {
    state.myItems = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (PRIORITY_MAP[b.priority]?.stars || 3) - (PRIORITY_MAP[a.priority]?.stars || 3));
    if (state.activeTab === "mylist") renderActiveTab();
  }, (err) => console.error("myItems err:", err));
}

function subscribeSharedDetail() {
  state.unsubSharedDetail.forEach(fn => fn && fn());
  state.unsubSharedDetail = [];
  const wl = state.sharedWishlists.find(w => w.id === state.selectedSharedWishlistId);
  if (!wl || !state.user || wl.ownerId === state.user.uid) {
    state.sharedItems = [];
    state.sharedReservations = {};
    return;
  }
  const uid = state.user.uid;
  const qItems = query(
    collection(state.db, "wishlists", wl.id, "items"),
    where("memberUids", "array-contains", uid)
  );
  state.unsubSharedDetail.push(onSnapshot(qItems, (snap) => {
    state.sharedItems = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (PRIORITY_MAP[b.priority]?.stars || 3) - (PRIORITY_MAP[a.priority]?.stars || 3));
    if (state.activeTab === "shared") renderActiveTab();
  }));

  const qRes = query(
    collection(state.db, "wishlists", wl.id, "reservations"),
    where("memberUids", "array-contains", uid)
  );
  state.unsubSharedDetail.push(onSnapshot(qRes, (snap) => {
    const map = {};
    snap.docs.forEach(d => {
      const data = { id: d.id, ...d.data() };
      map[data.itemId] = data;
    });
    state.sharedReservations = map;
    if (state.activeTab === "shared") renderActiveTab();
  }));
}

function updateUnreadBadges() {
  const uid = state.user?.uid;
  const count = state.notifications.filter(n => n.actorUid !== uid && !(n.readByUids || []).includes(uid)).length;
  ["navUnreadRail", "navUnreadBottom"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = count > 99 ? "99+" : String(count);
    el.classList.toggle("hidden", count === 0);
  });
}

function updateNavButtons() {
  document.querySelectorAll(".nav-btn[data-tab]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === state.activeTab);
  });
}

// --- Firestore Actions ---
async function createWishlistAction({ title, year, listType, eventMonth, eventDay, coverKey, coverUrl, rawLinksText }) {
  const uid = state.user.uid;
  const ownerName = (state.user.displayName || state.user.email?.split("@")[0] || "Moi").slice(0, 80);
  const shareCode = generateShareCode();
  const wlRef = doc(collection(state.db, "wishlists"));
  const invRef = doc(state.db, "invites", shareCode);
  const unlock = computeCleanupUnlockTriple(listType, year, eventMonth, eventDay);

  const wlPayload = {
    ownerId: uid,
    ownerName,
    title: title.trim().slice(0, 100),
    year,
    listType,
    cleanupUnlockYear: unlock.y,
    cleanupUnlockMonth: unlock.m,
    cleanupUnlockDay: unlock.d,
    shareCode,
    memberUids: [],
    memberNames: {},
    invitedEmails: [],
    itemIds: [],
    coverImageKey: coverKey || (listType === "ANNIVERSAIRE" ? "anniversaire" : "cadeaux"),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  if (listType === "ANNIVERSAIRE" && eventMonth && eventDay) {
    wlPayload.eventMonth = eventMonth;
    wlPayload.eventDay = eventDay;
  }
  if (coverUrl) {
    wlPayload.coverImageUrl = coverUrl.slice(0, 200000);
    wlPayload.coverImageKey = "custom";
  }

  const invPayload = {
    wishlistId: wlRef.id,
    ownerId: uid,
    ownerName,
    title: wlPayload.title,
    year,
    createdAt: serverTimestamp()
  };

  // Étape 1 : créer d'abord la liste et le code d'invitation
  const initBatch = writeBatch(state.db);
  initBatch.set(wlRef, wlPayload);
  initBatch.set(invRef, invPayload);
  await initBatch.commit();

  // Étape 2 : ajouter les éventuels liens rapides
  const urls = extractUrlsFromText(rawLinksText, 25);
  const addedItemIds = [];
  if (urls.length > 0) {
    const itemsBatch = writeBatch(state.db);
    urls.forEach(url => {
      const itemRef = doc(collection(state.db, "wishlists", wlRef.id, "items"));
      addedItemIds.push(itemRef.id);
      itemsBatch.set(itemRef, {
        wishlistId: wlRef.id,
        ownerId: uid,
        memberUids: [],
        title: titleFromUrl(url),
        productUrl: url.slice(0, 1000),
        priority: "STAR_3",
        year,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    });
    itemsBatch.update(wlRef, { itemIds: addedItemIds, updatedAt: serverTimestamp() });
    await itemsBatch.commit();
  }

  state.selectedMyWishlistId = wlRef.id;
  state.activeTab = "mylist";
  updateNavButtons();
  showToast(
    addedItemIds.length > 0
      ? `Liste « ${wlPayload.title} » créée avec ${addedItemIds.length} cadeau(x) !`
      : `Liste « ${wlPayload.title} » créée !`
  );
}

async function bulkAddGiftsAction(wl, rawLinksText) {
  const uid = state.user.uid;
  const urls = extractUrlsFromText(rawLinksText, 25);
  if (!urls.length) throw new Error("Aucun lien valide détecté.");
  if ((wl.itemIds || []).length + urls.length > 100) {
    throw new Error("Limite de 100 cadeaux atteinte pour cette liste.");
  }

  const safeMembers = (wl.memberUids || []).filter(m => m !== uid).slice(0, 25);
  const batch = writeBatch(state.db);
  const addedItemIds = [];

  urls.forEach(url => {
    const itemRef = doc(collection(state.db, "wishlists", wl.id, "items"));
    addedItemIds.push(itemRef.id);
    batch.set(itemRef, {
      wishlistId: wl.id,
      ownerId: uid,
      memberUids: safeMembers,
      title: titleFromUrl(url),
      productUrl: url.slice(0, 1000),
      priority: "STAR_3",
      year: wl.year,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });

  batch.update(doc(state.db, "wishlists", wl.id), {
    itemIds: arrayUnion(...addedItemIds),
    updatedAt: serverTimestamp()
  });

  await batch.commit();
  showToast(`${addedItemIds.length} cadeau(x) importé(s) !`);
}

async function joinWishlistByCodeAction(rawCode) {
  const code = rawCode.trim().toUpperCase().replace(/\s+/g, "");
  if (!/^[A-Z0-9_-]{6,20}$/.test(code)) {
    throw new Error("Code d'invitation invalide (6 à 20 caractères).");
  }
  const uid = state.user.uid;
  const displayName = (state.user.displayName || state.user.email?.split("@")[0] || "Proche").slice(0, 80);

  const invSnap = await getDoc(doc(state.db, "invites", code));
  if (!invSnap.exists()) {
    throw new Error("Aucune liste trouvée pour ce code.");
  }
  const invite = invSnap.data();
  if (invite.ownerId === uid) {
    throw new Error("Vous êtes déjà le créateur de cette liste.");
  }

  const wlRef = doc(state.db, "wishlists", invite.wishlistId);
  try {
    await updateDoc(wlRef, {
      memberUids: arrayUnion(uid),
      [`memberNames.${uid}`]: displayName,
      updatedAt: serverTimestamp()
    });
  } catch {
    // Peut déjà être membre ou invité par e-mail -> la lecture suivante vérifiera l'accès
  }

  const wlSnap = await getDoc(wlRef);
  if (!wlSnap.exists()) {
    throw new Error("Impossible d'accéder à cette liste.");
  }
  const wl = { id: wlSnap.id, ...wlSnap.data() };
  if (!(wl.memberUids || []).includes(uid)) {
    await updateDoc(wlRef, {
      memberUids: arrayUnion(uid),
      [`memberNames.${uid}`]: displayName,
      updatedAt: serverTimestamp()
    });
  }
  await syncMemberOnItemsAndReservations(wl, uid);
  state.selectedSharedWishlistId = wl.id;
  state.sharedAvailableOnly = false;
  state.activeTab = "shared";
  updateNavButtons();
  subscribeSharedDetail();
  showToast(`Vous avez rejoint la liste de ${wl.ownerName} !`);
}

async function acceptEmailInviteAction(wl) {
  const uid = state.user.uid;
  const displayName = (state.user.displayName || state.user.email?.split("@")[0] || "Proche").slice(0, 80);
  await updateDoc(doc(state.db, "wishlists", wl.id), {
    memberUids: arrayUnion(uid),
    [`memberNames.${uid}`]: displayName,
    updatedAt: serverTimestamp()
  });
  await syncMemberOnItemsAndReservations(wl, uid);
  state.selectedSharedWishlistId = wl.id;
  state.sharedAvailableOnly = false;
  state.activeTab = "shared";
  updateNavButtons();
  subscribeSharedDetail();
  showToast(`Invitation acceptée : ${wl.title}`);
}

async function syncMemberOnItemsAndReservations(wl, uid) {
  for (const itemId of (wl.itemIds || [])) {
    try {
      const itemRef = doc(state.db, "wishlists", wl.id, "items", itemId);
      const itemSnap = await getDoc(itemRef);
      if (itemSnap.exists() && !(itemSnap.data().memberUids || []).includes(uid)) {
        await updateDoc(itemRef, { memberUids: arrayUnion(uid) });
      }
      const resRef = doc(state.db, "wishlists", wl.id, "reservations", itemId);
      const resSnap = await getDoc(resRef);
      if (resSnap.exists() && !(resSnap.data().memberUids || []).includes(uid)) {
        await updateDoc(resRef, { memberUids: arrayUnion(uid) });
      }
    } catch {
      // Ignore individual sync error
    }
  }
}

async function saveGiftAction(wl, existingItem, fields) {
  const uid = state.user.uid;
  const cleanTitle = fields.title.trim().slice(0, 120);
  if (!cleanTitle) throw new Error("Le nom du cadeau est requis.");

  const safeMembers = (wl.memberUids || []).filter(m => m !== uid).slice(0, 25);
  const wlRef = doc(state.db, "wishlists", wl.id);

  if (!existingItem) {
    if ((wl.itemIds || []).length >= 100) throw new Error("Limite de 100 cadeaux atteinte.");
    const itemRef = doc(collection(state.db, "wishlists", wl.id, "items"));
    const payload = {
      wishlistId: wl.id,
      ownerId: uid,
      memberUids: safeMembers,
      title: cleanTitle,
      priority: fields.priority || "STAR_3",
      year: wl.year,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };
    if (fields.description) payload.description = fields.description.slice(0, 500);
    if (fields.price !== null && !isNaN(fields.price)) payload.price = fields.price;
    if (fields.productUrl) payload.productUrl = fields.productUrl.slice(0, 1000);
    if (fields.imageUrl) payload.imageUrl = fields.imageUrl.slice(0, 1000);
    if (fields.size) payload.size = fields.size.slice(0, 40);
    if (fields.color) payload.color = fields.color.slice(0, 40);
    if (fields.storeName) payload.storeName = fields.storeName.slice(0, 80);
    if (fields.storeLocationUrl) payload.storeLocationUrl = fields.storeLocationUrl.slice(0, 1000);

    const batch = writeBatch(state.db);
    batch.set(itemRef, payload);
    batch.update(wlRef, { itemIds: arrayUnion(itemRef.id), updatedAt: serverTimestamp() });
    await batch.commit();
    showToast(`Cadeau « ${cleanTitle} » ajouté !`);
  } else {
    const itemRef = doc(state.db, "wishlists", wl.id, "items", existingItem.id);
    await updateDoc(itemRef, {
      title: cleanTitle,
      priority: fields.priority || "STAR_3",
      year: wl.year,
      memberUids: safeMembers,
      description: fields.description ? fields.description.slice(0, 500) : deleteField(),
      price: (fields.price !== null && !isNaN(fields.price)) ? fields.price : deleteField(),
      productUrl: fields.productUrl ? fields.productUrl.slice(0, 1000) : deleteField(),
      imageUrl: fields.imageUrl ? fields.imageUrl.slice(0, 1000) : deleteField(),
      size: fields.size ? fields.size.slice(0, 40) : deleteField(),
      color: fields.color ? fields.color.slice(0, 40) : deleteField(),
      storeName: fields.storeName ? fields.storeName.slice(0, 80) : deleteField(),
      storeLocationUrl: fields.storeLocationUrl ? fields.storeLocationUrl.slice(0, 1000) : deleteField(),
      updatedAt: serverTimestamp()
    });
    showToast("Cadeau mis à jour.");
  }
}

async function deleteGiftAction(wl, item) {
  const batch = writeBatch(state.db);
  batch.delete(doc(state.db, "wishlists", wl.id, "items", item.id));
  batch.update(doc(state.db, "wishlists", wl.id), {
    itemIds: arrayRemove(item.id),
    updatedAt: serverTimestamp()
  });
  await batch.commit();
  showToast("Cadeau retiré.");
}

async function moveGiftsAction(sourceWl, targetWl, itemsToMove) {
  if (!itemsToMove.length) throw new Error("Aucun cadeau sélectionné.");
  if (!targetWl || targetWl.id === sourceWl.id) throw new Error("Choisissez une autre liste de destination.");
  if ((targetWl.itemIds || []).length + itemsToMove.length > 100) {
    throw new Error("La liste de destination dépasserait la limite de 100 cadeaux.");
  }

  const uid = state.user.uid;
  const safeMembers = (targetWl.memberUids || []).filter(m => m !== uid).slice(0, 25);
  const batch = writeBatch(state.db);
  const newIds = [];
  const oldIds = [];

  for (const item of itemsToMove) {
    const newItemRef = doc(collection(state.db, "wishlists", targetWl.id, "items"));
    newIds.push(newItemRef.id);
    oldIds.push(item.id);
    const payload = {
      wishlistId: targetWl.id,
      ownerId: uid,
      memberUids: safeMembers,
      title: item.title || "Cadeau",
      priority: item.priority || "STAR_3",
      year: targetWl.year || 2026,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };
    ["description","price","productUrl","imageUrl","size","color","storeName","storeLocationUrl"].forEach(k => {
      if (item[k] !== undefined && item[k] !== null && item[k] !== "") payload[k] = item[k];
    });
    batch.set(newItemRef, payload);
    batch.delete(doc(state.db, "wishlists", sourceWl.id, "items", item.id));
  }

  batch.update(doc(state.db, "wishlists", targetWl.id), {
    itemIds: arrayUnion(...newIds),
    updatedAt: serverTimestamp()
  });
  batch.update(doc(state.db, "wishlists", sourceWl.id), {
    itemIds: arrayRemove(...oldIds),
    updatedAt: serverTimestamp()
  });

  await batch.commit();
  showToast(`${itemsToMove.length} cadeau(x) déplacé(s) vers « ${targetWl.title} » !`);
}

function openMoveGiftsModal(wl, items) {
  const otherLists = state.myWishlists.filter(w => w.id !== wl.id);
  if (!otherLists.length) {
    showToast("Créez d'abord une autre liste pour déplacer des cadeaux.");
    return;
  }
  if (!items.length) {
    showToast("Cette liste ne contient aucun cadeau à déplacer.");
    return;
  }

  const listHtml = items.map(item => {
    const priceLabel = (item.price !== undefined && item.price !== null) ? escapeHtml(formatPrice(item.price)) : "Sans prix";
    const prio = PRIORITY_MAP[item.priority] || PRIORITY_MAP.STAR_3;
    return `
      <label style="display:flex;align-items:flex-start;gap:10px;padding:10px;border:1px solid var(--border, #334155);border-radius:10px;cursor:pointer;">
        <input type="checkbox" class="move-item-checkbox" value="${escapeHtml(item.id)}" style="margin-top:3px;width:18px;height:18px;cursor:pointer;" />
        <div style="flex:1;min-width:0;">
          <div style="font-weight:700;">${escapeHtml(item.title || "Sans nom")}</div>
          <div style="font-size:0.84rem;color:var(--text-muted);margin-top:2px;">
            ${priceLabel} • ${escapeHtml(prio.label)}
          </div>
        </div>
      </label>
    `;
  }).join("");

  openModal("Déplacer des cadeaux", `
    <div class="stack" style="gap:10px;">
      <div class="field">
        <label for="moveTargetSelect">Liste de destination *</label>
        <select id="moveTargetSelect" class="select">
          ${otherLists.map(ol => `
            <option value="${escapeHtml(ol.id)}">
              ${getOccasionIcon(getOccasionType(ol))} ${escapeHtml(ol.title)}
            </option>
          `).join("")}
        </select>
      </div>
      <div class="row-wrap" style="justify-content:space-between;align-items:center;">
        <div id="moveSelectionSummary" style="font-size:0.88rem;font-weight:600;">0 / ${items.length} sélectionné(s)</div>
        <div class="row-wrap" style="gap:6px;">
          <button id="moveSelectAllBtn" class="btn btn-outline" type="button" style="min-height:36px;padding:4px 10px;font-size:0.82rem;">Tout cocher</button>
          <button id="moveDeselectAllBtn" class="btn btn-outline" type="button" style="min-height:36px;padding:4px 10px;font-size:0.82rem;">Tout décocher</button>
        </div>
      </div>
      <div class="stack" style="gap:8px;max-height:46vh;overflow-y:auto;">
        ${listHtml}
      </div>
    </div>
  `, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "➡️ Déplacer la sélection",
      className: "btn-primary",
      onClick: async (el, btn) => {
        const checkedIds = new Set(
          Array.from(el.querySelectorAll(".move-item-checkbox:checked")).map(cb => cb.value)
        );
        const selectedItems = items.filter(it => checkedIds.has(it.id));
        if (!selectedItems.length) {
          showToast("Cochez au moins un cadeau à déplacer.");
          return;
        }
        const targetId = el.querySelector("#moveTargetSelect").value;
        const targetWl = state.myWishlists.find(w => w.id === targetId);
        btn.disabled = true;
        try {
          await moveGiftsAction(wl, targetWl, selectedItems);
          closeModal();
        } catch (err) {
          showToast(err?.message || "Erreur lors du déplacement.");
          btn.disabled = false;
        }
      }
    }
  ]);

  const body = document.getElementById("modalBody");
  const summaryEl = body.querySelector("#moveSelectionSummary");
  const checkboxes = Array.from(body.querySelectorAll(".move-item-checkbox"));
  const updateSummary = () => {
    const count = checkboxes.filter(cb => cb.checked).length;
    summaryEl.textContent = `${count} / ${checkboxes.length} sélectionné(s)`;
  };
  checkboxes.forEach(cb => cb.addEventListener("change", updateSummary));
  body.querySelector("#moveSelectAllBtn").addEventListener("click", () => {
    checkboxes.forEach(cb => { cb.checked = true; });
    updateSummary();
  });
  body.querySelector("#moveDeselectAllBtn").addEventListener("click", () => {
    checkboxes.forEach(cb => { cb.checked = false; });
    updateSummary();
  });
}

async function deleteWishlistAction(wl) {
  const batch = writeBatch(state.db);
  (wl.itemIds || []).forEach(itemId => {
    batch.delete(doc(state.db, "wishlists", wl.id, "items", itemId));
  });
  if (wl.shareCode) {
    batch.delete(doc(state.db, "invites", wl.shareCode));
  }
  batch.delete(doc(state.db, "wishlists", wl.id));
  await batch.commit();
  showToast("Liste supprimée.");
}

async function editWishlistAction(wl, { title, year, listType, eventMonth, eventDay, coverKey, coverUrl }) {
  const cleanTitle = title.trim().slice(0, 100);
  if (!cleanTitle) throw new Error("Le nom de la liste ne peut pas être vide.");
  const unlock = computeCleanupUnlockTriple(listType, year, eventMonth, eventDay);
  const updates = {
    title: cleanTitle,
    year,
    listType,
    coverImageKey: coverUrl ? "custom" : (coverKey || (listType === "ANNIVERSAIRE" ? "anniversaire" : "cadeaux")),
    coverImageUrl: coverUrl ? coverUrl.slice(0, 200000) : deleteField(),
    updatedAt: serverTimestamp()
  };
  if (listType === "ANNIVERSAIRE" && eventMonth && eventDay) {
    updates.eventMonth = eventMonth;
    updates.eventDay = eventDay;
  } else {
    updates.eventMonth = deleteField();
    updates.eventDay = deleteField();
  }
  // Ne pas écraser une date de libération personnalisée si déjà présente
  if (!wl.cleanupUnlockYear) {
    updates.cleanupUnlockYear = unlock.y;
    updates.cleanupUnlockMonth = unlock.m;
    updates.cleanupUnlockDay = unlock.d;
  }

  const batch = writeBatch(state.db);
  batch.update(doc(state.db, "wishlists", wl.id), updates);
  if (wl.shareCode) {
    batch.update(doc(state.db, "invites", wl.shareCode), { title: cleanTitle, year });
  }
  await batch.commit();
  showToast(`Liste « ${cleanTitle} » mise à jour !`);
}

async function removeMemberFromWishlistAction(wl, memberUid, memberName) {
  const batch = writeBatch(state.db);
  batch.update(doc(state.db, "wishlists", wl.id), {
    memberUids: arrayRemove(memberUid),
    [`memberNames.${memberUid}`]: deleteField(),
    updatedAt: serverTimestamp()
  });
  (wl.itemIds || []).forEach(itemId => {
    batch.update(doc(state.db, "wishlists", wl.id, "items", itemId), {
      memberUids: arrayRemove(memberUid)
    });
  });
  await batch.commit();
  showToast(`${memberName || "Membre"} retiré(e) de la liste.`);
}

async function leaveSharedWishlistAction(wl) {
  const uid = state.user.uid;
  const batch = writeBatch(state.db);
  batch.update(doc(state.db, "wishlists", wl.id), {
    memberUids: arrayRemove(uid),
    [`memberNames.${uid}`]: deleteField(),
    updatedAt: serverTimestamp()
  });
  (wl.itemIds || []).forEach(itemId => {
    batch.update(doc(state.db, "wishlists", wl.id, "items", itemId), {
      memberUids: arrayRemove(uid)
    });
  });
  await batch.commit();
  state.selectedSharedWishlistId = null;
  state.sharedAvailableOnly = false;
  subscribeSharedDetail();
  renderActiveTab();
  showToast(`Vous avez quitté la liste « ${wl.title} ».`);
}

async function openPostEventCleanupModal(wl) {
  if (!isPostEventCleanupUnlocked(wl)) {
    showToast(`Le ménage est verrouillé jusqu'au ${formatCleanupUnlockDateFr(wl)}.`);
    return;
  }
  if (!state.myItems.length) {
    showToast("Cette liste ne contient aucun article.");
    return;
  }
  const otherLists = state.myWishlists.filter(w => w.id !== wl.id);
  const rowsHtml = state.myItems.map(item => `
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px;border:1px solid var(--border,#334155);border-radius:10px;">
      <div style="min-width:140px;flex:1;">
        <div style="font-weight:700;">${escapeHtml(item.title)}</div>
        <div style="font-size:0.82rem;color:var(--text-muted);">${item.price !== undefined && item.price !== null ? escapeHtml(formatPrice(item.price)) : "Sans prix"}</div>
      </div>
      <select class="select cleanup-action-select" data-item-id="${escapeHtml(item.id)}" style="max-width:210px;">
        <option value="DELETE">🗑️ Supprimer (reçu)</option>
        <option value="KEEP">✅ Conserver ici</option>
        ${otherLists.map(ol => `<option value="MOVE:${escapeHtml(ol.id)}">➡️ Vers ${escapeHtml(ol.title)}</option>`).join("")}
      </select>
    </div>
  `).join("");

  openModal(`Ménage post-événement — ${wl.title}`, `
    <div class="stack" style="gap:10px;">
      <p style="margin:0;color:var(--text-muted);font-size:0.9rem;">
        Choisissez quoi faire de chaque article après l'événement (les réservations éventuelles seront nettoyées automatiquement pour les articles supprimés ou déplacés).
      </p>
      <div class="stack" style="gap:8px;max-height:52vh;overflow-y:auto;">
        ${rowsHtml}
      </div>
    </div>
  `, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "Appliquer le ménage",
      className: "btn-primary",
      onClick: async (el, btn) => {
        btn.disabled = true;
        try {
          const selects = Array.from(el.querySelectorAll(".cleanup-action-select"));
          const batch = writeBatch(state.db);
          let deleted = 0;
          let moved = 0;
          const uid = state.user.uid;

          for (const sel of selects) {
            const itemId = sel.dataset.itemId;
            const action = sel.value;
            const item = state.myItems.find(x => x.id === itemId);
            if (!item || action === "KEEP") continue;

            if (action === "DELETE") {
              batch.delete(doc(state.db, "wishlists", wl.id, "items", itemId));
              batch.update(doc(state.db, "wishlists", wl.id), { itemIds: arrayRemove(itemId), updatedAt: serverTimestamp() });
              deleted++;
            } else if (action.startsWith("MOVE:")) {
              const targetId = action.slice(5);
              const targetWl = state.myWishlists.find(w => w.id === targetId);
              if (!targetWl) continue;
              const newItemRef = doc(collection(state.db, "wishlists", targetWl.id, "items"));
              const safeMembers = (targetWl.memberUids || []).filter(m => m !== uid).slice(0, 25);
              const payload = {
                wishlistId: targetWl.id,
                ownerId: uid,
                memberUids: safeMembers,
                title: item.title || "Cadeau",
                priority: item.priority || "STAR_3",
                year: targetWl.year || 2026,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
              };
              ["description","price","productUrl","imageUrl","size","color","storeName","storeLocationUrl"].forEach(k => {
                if (item[k] !== undefined && item[k] !== null && item[k] !== "") payload[k] = item[k];
              });
              batch.set(newItemRef, payload);
              batch.update(doc(state.db, "wishlists", targetWl.id), { itemIds: arrayUnion(newItemRef.id), updatedAt: serverTimestamp() });
              batch.delete(doc(state.db, "wishlists", wl.id, "items", itemId));
              batch.update(doc(state.db, "wishlists", wl.id), { itemIds: arrayRemove(itemId), updatedAt: serverTimestamp() });
              moved++;
            }
          }
          await batch.commit();
          showToast(`Ménage effectué : ${deleted} supprimé(s), ${moved} déplacé(s).`);
          closeModal();
        } catch (err) {
          showToast(err?.message || "Erreur lors du ménage.");
          btn.disabled = false;
        }
      }
    }
  ]);
}

function openEditWishlistModal(wl) {
  let listType = getOccasionType(wl);
  let year = Number(wl.year) || 2026;
  let coverKey = wl.coverImageKey || (listType === "ANNIVERSAIRE" ? "anniversaire" : "cadeaux");
  let coverUrl = safeCoverUrl(wl.coverImageUrl) || "";

  const bodyHtml = `
    <div class="field">
      <label>Type de liste</label>
      <div class="chip-row" id="editTypeChips">
        <button type="button" class="chip ${listType === "NOEL" ? "active-noel" : ""}" data-type="NOEL">🎄 Noël</button>
        <button type="button" class="chip ${listType === "ANNIVERSAIRE" ? "active-anniversaire" : ""}" data-type="ANNIVERSAIRE">🎂 Anniversaire</button>
        <button type="button" class="chip ${listType === "ENVIES" ? "active-all" : ""}" data-type="ENVIES">✨ Mes envies</button>
      </div>
    </div>
    <div class="field">
      <label>Année</label>
      <div class="chip-row" id="editYearChips">
        ${[2025, 2026, 2027, 2028].map(y => `<button type="button" class="chip ${y === year ? "active-all" : ""}" data-year="${y}">${y}</button>`).join("")}
      </div>
    </div>
    <div id="editBdayDateRow" class="row-wrap ${listType === "ANNIVERSAIRE" ? "" : "hidden"}">
      <div class="field" style="flex:1;">
        <label for="ewDay">Jour (1-31)</label>
        <input id="ewDay" class="input" type="number" min="1" max="31" value="${wl.eventDay || ""}" placeholder="14" />
      </div>
      <div class="field" style="flex:1;">
        <label for="ewMonth">Mois (1-12)</label>
        <input id="ewMonth" class="input" type="number" min="1" max="12" value="${wl.eventMonth || ""}" placeholder="06" />
      </div>
    </div>
    <div class="field">
      <label for="ewTitle">Nom de la liste</label>
      <input id="ewTitle" class="input" maxlength="100" value="${escapeHtml(wl.title || "")}" />
    </div>
    <div class="field">
      <label>Visuel de couverture</label>
      <div class="row-wrap" style="align-items:center;margin-bottom:8px;">
        <label class="btn btn-tonal" style="cursor:pointer;min-height:38px;padding:6px 12px;font-size:0.86rem;">
          📷 Importer une photo
          <input id="ewCoverFile" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" />
        </label>
        <button id="ewClearCoverBtn" type="button" class="btn btn-outline ${coverUrl ? "" : "hidden"}" style="min-height:38px;padding:6px 12px;font-size:0.86rem;">Retirer la photo</button>
      </div>
      <div id="ewCoverPreview" class="${coverUrl ? "" : "hidden"}" style="height:88px;border-radius:12px;margin-bottom:8px;background-size:cover;background-position:center;border:2px solid var(--primary);${coverUrl ? `background-image:url('${escapeHtml(coverUrl)}');` : ""}"></div>
      <div class="cover-grid" id="editCoverGrid">
        ${COVER_PRESETS.map(p => `
          <button type="button" class="cover-option ${!coverUrl && p.key === coverKey ? "selected" : ""}" data-cover="${p.key}" style="background:${p.gradient};">
            ${escapeHtml(p.label)}
          </button>
        `).join("")}
      </div>
    </div>
  `;

  openModal("Paramètres de la liste", bodyHtml, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "Enregistrer",
      className: "btn-primary",
      onClick: async (el, btn) => {
        const title = el.querySelector("#ewTitle").value.trim();
        const dayVal = parseInt(el.querySelector("#ewDay").value, 10);
        const monthVal = parseInt(el.querySelector("#ewMonth").value, 10);
        btn.disabled = true;
        try {
          await editWishlistAction(wl, {
            title,
            year,
            listType,
            eventDay: isNaN(dayVal) ? null : dayVal,
            eventMonth: isNaN(monthVal) ? null : monthVal,
            coverKey,
            coverUrl
          });
          closeModal();
        } catch (err) {
          showToast(err?.message || "Erreur lors de la mise à jour.");
          btn.disabled = false;
        }
      }
    }
  ]);

  const body = document.getElementById("modalBody");
  const bdayRow = body.querySelector("#editBdayDateRow");
  body.querySelectorAll("#editTypeChips .chip").forEach(chip => {
    chip.addEventListener("click", () => {
      listType = chip.dataset.type;
      body.querySelectorAll("#editTypeChips .chip").forEach(c => c.className = "chip");
      chip.className = `chip ${listType === "NOEL" ? "active-noel" : "active-anniversaire"}`;
      bdayRow.classList.toggle("hidden", listType !== "ANNIVERSAIRE");
    });
  });
  body.querySelectorAll("#editYearChips .chip").forEach(chip => {
    chip.addEventListener("click", () => {
      year = parseInt(chip.dataset.year, 10);
      body.querySelectorAll("#editYearChips .chip").forEach(c => c.className = "chip");
      chip.className = "chip active-all";
    });
  });
  const ewPreview = body.querySelector("#ewCoverPreview");
  const ewClearBtn = body.querySelector("#ewClearCoverBtn");
  body.querySelector("#ewCoverFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file);
      coverUrl = dataUrl;
      coverKey = "custom";
      ewPreview.style.backgroundImage = `url('${dataUrl}')`;
      ewPreview.classList.remove("hidden");
      ewClearBtn.classList.remove("hidden");
      body.querySelectorAll(".cover-option").forEach(o => o.classList.remove("selected"));
      showToast("Photo compressée prête à être enregistrée !");
    } catch (err) {
      showToast(err?.message || "Erreur lors de l'import de l'image.");
    }
    e.target.value = "";
  });
  ewClearBtn.addEventListener("click", () => {
    coverUrl = "";
    coverKey = listType === "ANNIVERSAIRE" ? "anniversaire" : "cadeaux";
    ewPreview.classList.add("hidden");
    ewClearBtn.classList.add("hidden");
    body.querySelectorAll(".cover-option").forEach(o => o.classList.toggle("selected", o.dataset.cover === coverKey));
  });
  body.querySelectorAll(".cover-option").forEach(opt => {
    opt.addEventListener("click", () => {
      coverUrl = "";
      coverKey = opt.dataset.cover;
      ewPreview.classList.add("hidden");
      ewClearBtn.classList.add("hidden");
      body.querySelectorAll(".cover-option").forEach(o => o.classList.toggle("selected", o.dataset.cover === coverKey));
    });
  });
}

async function renameWishlistAction(wl, newTitle) {
  const cleanTitle = newTitle.trim().slice(0, 100);
  if (!cleanTitle) throw new Error("Le nom de la liste ne peut pas être vide.");

  const batch = writeBatch(state.db);
  batch.update(doc(state.db, "wishlists", wl.id), {
    title: cleanTitle,
    updatedAt: serverTimestamp()
  });
  if (wl.shareCode) {
    batch.update(doc(state.db, "invites", wl.shareCode), {
      title: cleanTitle
    });
  }
  await batch.commit();
  showToast(`Liste renommée en « ${cleanTitle} » !`);
}

async function reserveGiftAction(wl, item, note) {
  const uid = state.user.uid;
  const actorName = (state.user.displayName || state.user.email?.split("@")[0] || "Un proche").slice(0, 80);
  const safeMembers = [...new Set((wl.memberUids || []).filter(m => m !== wl.ownerId))].slice(0, 25);
  const resRef = doc(state.db, "wishlists", wl.id, "reservations", item.id);
  const existing = await getDoc(resRef);
  if (existing.exists()) {
    throw new Error("Ce cadeau vient déjà d'être réservé par un proche.");
  }
  const resPayload = {
    itemId: item.id,
    wishlistId: wl.id,
    ownerId: wl.ownerId,
    reservedByUid: uid,
    reservedByName: actorName,
    memberUids: safeMembers,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  if (note && note.trim()) resPayload.note = note.trim().slice(0, 300);

  const notifRef = doc(collection(state.db, "notifications"));
  const notifPayload = {
    wishlistId: wl.id,
    wishlistTitle: (wl.title || "Liste").slice(0, 100),
    year: wl.year || 2026,
    ownerId: wl.ownerId,
    ownerName: (wl.ownerName || "Proche").slice(0, 80),
    itemId: item.id,
    itemTitle: (item.title || "Cadeau").slice(0, 120),
    actorUid: uid,
    actorName,
    action: "RESERVED",
    memberUids: safeMembers,
    readByUids: [uid],
    createdAt: serverTimestamp()
  };

  const batch = writeBatch(state.db);
  batch.set(resRef, resPayload);
  batch.set(notifRef, notifPayload);
  await batch.commit();
  showToast(`« ${item.title} » réservé en secret !`);
}

async function cancelReservationAction(wl, item) {
  const uid = state.user.uid;
  const actorName = (state.user.displayName || state.user.email?.split("@")[0] || "Un proche").slice(0, 80);
  const safeMembers = [...new Set((wl.memberUids || []).filter(m => m !== wl.ownerId))].slice(0, 25);
  const resRef = doc(state.db, "wishlists", wl.id, "reservations", item.id);
  const notifRef = doc(collection(state.db, "notifications"));

  const batch = writeBatch(state.db);
  batch.delete(resRef);
  batch.set(notifRef, {
    wishlistId: wl.id,
    wishlistTitle: (wl.title || "Liste").slice(0, 100),
    year: wl.year || 2026,
    ownerId: wl.ownerId,
    ownerName: (wl.ownerName || "Proche").slice(0, 80),
    itemId: item.id,
    itemTitle: (item.title || "Cadeau").slice(0, 120),
    actorUid: uid,
    actorName,
    action: "UNRESERVED",
    memberUids: safeMembers,
    readByUids: [uid],
    createdAt: serverTimestamp()
  });
  await batch.commit();
  showToast("Réservation annulée.");
}

async function markAllNotificationsReadAction() {
  const uid = state.user.uid;
  const unread = state.notifications.filter(n => n.actorUid !== uid && !(n.readByUids || []).includes(uid));
  for (const n of unread) {
    await updateDoc(doc(state.db, "notifications", n.id), { readByUids: arrayUnion(uid) });
  }
}

// --- Modals ---
function openCreateWishlistModal() {
  const bodyHtml = `
    <div class="field">
      <label>Type de liste</label>
      <div class="chip-row" id="createTypeChips">
        <button type="button" class="chip active-noel" data-type="NOEL">🎄 Noël</button>
        <button type="button" class="chip" data-type="ANNIVERSAIRE">🎂 Anniversaire</button>
        <button type="button" class="chip" data-type="ENVIES">✨ Mes envies</button>
      </div>
    </div>
    <div class="field">
      <label>Année</label>
      <div class="chip-row" id="createYearChips">
        ${[2025, 2026, 2027, 2028].map(y => `<button type="button" class="chip ${y === 2026 ? "active-all" : ""}" data-year="${y}">${y}</button>`).join("")}
      </div>
    </div>
    <div id="createBdayDateRow" class="row-wrap hidden">
      <div class="field" style="flex:1;">
        <label for="cwDay">Jour (1-31)</label>
        <input id="cwDay" class="input" type="number" min="1" max="31" placeholder="14" />
      </div>
      <div class="field" style="flex:1;">
        <label for="cwMonth">Mois (1-12)</label>
        <input id="cwMonth" class="input" type="number" min="1" max="12" placeholder="06" />
      </div>
    </div>
    <div class="field">
      <label for="cwTitle">Nom de la liste</label>
      <input id="cwTitle" class="input" maxlength="100" value="Noël 2026" />
    </div>
    <div class="field">
      <label>Visuel de couverture</label>
      <div class="row-wrap" style="align-items:center;margin-bottom:8px;">
        <label class="btn btn-tonal" style="cursor:pointer;min-height:38px;padding:6px 12px;font-size:0.86rem;">
          📷 Importer une photo
          <input id="cwCoverFile" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" />
        </label>
        <button id="cwClearCoverBtn" type="button" class="btn btn-outline hidden" style="min-height:38px;padding:6px 12px;font-size:0.86rem;">Retirer la photo</button>
      </div>
      <div id="cwCoverPreview" class="hidden" style="height:88px;border-radius:12px;margin-bottom:8px;background-size:cover;background-position:center;border:2px solid var(--primary);"></div>
      <div class="cover-grid" id="createCoverGrid">
        ${COVER_PRESETS.map((p, idx) => `
          <button type="button" class="cover-option ${idx === 0 ? "selected" : ""}" data-cover="${p.key}" style="background:${p.gradient};">
            ${escapeHtml(p.label)}
          </button>
        `).join("")}
      </div>
    </div>
    <div class="field">
      <label for="cwLinks">Ajout rapide par liens web (optionnel)</label>
      <textarea id="cwLinks" class="textarea" placeholder="Collez un ou plusieurs liens produits (un par ligne)..."></textarea>
      <small id="cwLinksCount" style="color:var(--text-muted);">Aucun lien détecté</small>
    </div>
  `;

  let listType = "NOEL";
  let year = 2026;
  let coverKey = "cadeaux";
  let coverUrl = "";

  openModal("Nouvelle liste", bodyHtml, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "Créer la liste",
      className: "btn-primary",
      onClick: async (el, btn) => {
        const title = el.querySelector("#cwTitle").value.trim();
        const rawLinksText = el.querySelector("#cwLinks").value;
        const dayVal = parseInt(el.querySelector("#cwDay").value, 10);
        const monthVal = parseInt(el.querySelector("#cwMonth").value, 10);
        if (!title) {
          showToast("Entrez un nom de liste.");
          return;
        }
        btn.disabled = true;
        try {
          await createWishlistAction({
            title,
            year,
            listType,
            eventDay: isNaN(dayVal) ? null : dayVal,
            eventMonth: isNaN(monthVal) ? null : monthVal,
            coverKey,
            coverUrl: coverUrl || null,
            rawLinksText
          });
          closeModal();
        } catch (err) {
          showToast(err?.message || "Erreur lors de la création.");
          btn.disabled = false;
        }
      }
    }
  ]);

  const body = document.getElementById("modalBody");
  const titleInput = body.querySelector("#cwTitle");
  const bdayRow = body.querySelector("#createBdayDateRow");

  body.querySelectorAll("#createTypeChips .chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const oldDefault = listType === "NOEL" ? `Noël ${year}` : `Anniversaire ${year}`;
      listType = chip.dataset.type;
      body.querySelectorAll("#createTypeChips .chip").forEach(c => c.className = "chip");
      chip.className = `chip ${listType === "NOEL" ? "active-noel" : "active-anniversaire"}`;
      bdayRow.classList.toggle("hidden", listType !== "ANNIVERSAIRE");
      if (titleInput.value === oldDefault || !titleInput.value.trim()) {
        titleInput.value = listType === "NOEL" ? `Noël ${year}` : `Anniversaire ${year}`;
      }
      if (!coverUrl && (coverKey === "cadeaux" || coverKey === "anniversaire")) {
        coverKey = listType === "NOEL" ? "cadeaux" : "anniversaire";
        body.querySelectorAll(".cover-option").forEach(o => o.classList.toggle("selected", o.dataset.cover === coverKey));
      }
    });
  });

  body.querySelectorAll("#createYearChips .chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const oldDefault = listType === "NOEL" ? `Noël ${year}` : `Anniversaire ${year}`;
      year = parseInt(chip.dataset.year, 10);
      body.querySelectorAll("#createYearChips .chip").forEach(c => c.className = "chip");
      chip.className = "chip active-all";
      if (titleInput.value === oldDefault || !titleInput.value.trim()) {
        titleInput.value = listType === "NOEL" ? `Noël ${year}` : `Anniversaire ${year}`;
      }
    });
  });

  const cwPreview = body.querySelector("#cwCoverPreview");
  const cwClearBtn = body.querySelector("#cwClearCoverBtn");
  body.querySelector("#cwCoverFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file);
      coverUrl = dataUrl;
      coverKey = "custom";
      cwPreview.style.backgroundImage = `url('${dataUrl}')`;
      cwPreview.classList.remove("hidden");
      cwClearBtn.classList.remove("hidden");
      body.querySelectorAll(".cover-option").forEach(o => o.classList.remove("selected"));
      showToast("Photo compressée prête pour la création !");
    } catch (err) {
      showToast(err?.message || "Erreur lors de l'import de l'image.");
    }
    e.target.value = "";
  });
  cwClearBtn.addEventListener("click", () => {
    coverUrl = "";
    coverKey = listType === "ANNIVERSAIRE" ? "anniversaire" : "cadeaux";
    cwPreview.classList.add("hidden");
    cwClearBtn.classList.add("hidden");
    body.querySelectorAll(".cover-option").forEach(o => o.classList.toggle("selected", o.dataset.cover === coverKey));
  });
  body.querySelectorAll(".cover-option").forEach(opt => {
    opt.addEventListener("click", () => {
      coverUrl = "";
      coverKey = opt.dataset.cover;
      cwPreview.classList.add("hidden");
      cwClearBtn.classList.add("hidden");
      body.querySelectorAll(".cover-option").forEach(o => o.classList.toggle("selected", o.dataset.cover === coverKey));
    });
  });

  body.querySelector("#cwLinks").addEventListener("input", (e) => {
    const urls = extractUrlsFromText(e.target.value, 25);
    body.querySelector("#cwLinksCount").textContent = urls.length
      ? `${urls.length} lien(s) détecté(s) pour création automatique`
      : "Aucun lien détecté";
  });
}

function openRenameWishlistModal(wl) {
  openModal("Renommer la liste", `
    <div class="field">
      <label for="rwTitle">Nouveau nom de la liste</label>
      <input id="rwTitle" class="input" maxlength="100" value="${escapeHtml(wl.title || "")}" placeholder="Ex: Noël 2026 — Maman" />
    </div>
  `, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "Enregistrer",
      className: "btn-primary",
      onClick: async (el, btn) => {
        const nextTitle = el.querySelector("#rwTitle").value.trim();
        if (!nextTitle) {
          showToast("Entrez un nom de liste.");
          return;
        }
        btn.disabled = true;
        try {
          await renameWishlistAction(wl, nextTitle);
          closeModal();
        } catch (err) {
          showToast(err?.message || "Erreur lors du renommage.");
          btn.disabled = false;
        }
      }
    }
  ]);
}

function openJoinByCodeModal(prefill = "") {
  openModal("Rejoindre une liste", `
    <p style="margin:0;color:var(--text-muted);">
      Saisissez le code secret partagé par un proche (exemple : <strong>KDO7X9P2M</strong>).
    </p>
    <div class="field">
      <label for="joinCodeInput">Code d'invitation</label>
      <input id="joinCodeInput" class="input" maxlength="20" value="${escapeHtml(prefill)}" placeholder="KDOXXXXXX" style="text-transform:uppercase;" />
    </div>
  `, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "Rejoindre",
      className: "btn-primary",
      onClick: async (el, btn) => {
        const code = el.querySelector("#joinCodeInput").value;
        btn.disabled = true;
        try {
          await joinWishlistByCodeAction(code);
          closeModal();
        } catch (err) {
          showToast(err?.message || "Impossible de rejoindre cette liste.");
          btn.disabled = false;
        }
      }
    }
  ]);
}

function openGiftFormModal(wl, existingItem = null, prefill = null) {
  const source = existingItem || prefill || {};
  const currentStars = source.priority ? (PRIORITY_MAP[source.priority]?.stars || 3) : 3;
  const showListPicker = !existingItem && state.myWishlists.length > 1;
  const listPickerHtml = showListPicker ? `
    <div class="field">
      <label for="gfWishlist">Ajouter dans la liste *</label>
      <select id="gfWishlist" class="select">
        ${state.myWishlists.map(w => `
          <option value="${escapeHtml(w.id)}" ${w.id === wl.id ? "selected" : ""}>
            ${getOccasionType(w) === "ANNIVERSAIRE" ? "🎂" : "🎄"} ${escapeHtml(w.title)}
          </option>
        `).join("")}
      </select>
    </div>
  ` : "";

  openModal(existingItem ? "Modifier le cadeau" : "Ajouter un cadeau", `
    ${listPickerHtml}
    <div class="field">
      <label for="gfTitle">Nom du cadeau *</label>
      <input id="gfTitle" class="input" maxlength="120" value="${escapeHtml(source.title || "")}" placeholder="Ex: Casque audio, Livre..." />
    </div>
    <div class="row-wrap">
      <div class="field" style="flex:1;">
        <label for="gfPrice">Prix (€)</label>
        <input id="gfPrice" class="input" type="number" step="0.01" min="0" value="${source.price ?? ""}" placeholder="49.90" />
      </div>
      <div class="field" style="flex:1;">
        <label for="gfPriority">Envie (étoiles)</label>
        <select id="gfPriority" class="select">
          <option value="STAR_5" ${currentStars === 5 ? "selected" : ""}>★★★★★ Coup de cœur</option>
          <option value="STAR_4" ${currentStars === 4 ? "selected" : ""}>★★★★ Très envie</option>
          <option value="STAR_3" ${currentStars === 3 ? "selected" : ""}>★★★ J'aimerais bien</option>
          <option value="STAR_2" ${currentStars === 2 ? "selected" : ""}>★★ Idée sympa</option>
          <option value="STAR_1" ${currentStars === 1 ? "selected" : ""}>★ Petite idée</option>
        </select>
      </div>
    </div>
    <div class="field">
      <label for="gfUrl">Lien marchand (optionnel)</label>
      <input id="gfUrl" class="input" type="url" value="${escapeHtml(source.productUrl || "")}" placeholder="https://www.boutique.fr/..." />
    </div>
    <div class="field">
      <label for="gfImage">URL de la photo (optionnel)</label>
      <input id="gfImage" class="input" type="url" value="${escapeHtml(source.imageUrl || "")}" placeholder="https://.../photo.jpg" />
    </div>
    <div class="row-wrap">
      <div class="field" style="flex:1;">
        <label for="gfSize">Taille / Pointure</label>
        <input id="gfSize" class="input" maxlength="40" value="${escapeHtml(source.size || "")}" placeholder="M, 42..." />
      </div>
      <div class="field" style="flex:1;">
        <label for="gfColor">Couleur</label>
        <input id="gfColor" class="input" maxlength="40" value="${escapeHtml(source.color || "")}" placeholder="Noir, Vert..." />
      </div>
    </div>
    <div class="row-wrap">
      <div class="field" style="flex:1;">
        <label for="gfStoreName">Magasin (optionnel)</label>
        <input id="gfStoreName" class="input" maxlength="80" value="${escapeHtml(source.storeName || "")}" placeholder="Ex: Fnac, Sephora, Cultura..." />
      </div>
      <div class="field" style="flex:1;">
        <label for="gfStoreLocationUrl">Lien magasin / Maps (optionnel)</label>
        <input id="gfStoreLocationUrl" class="input" type="url" value="${escapeHtml(source.storeLocationUrl || "")}" placeholder="https://maps.google.com/..." />
      </div>
    </div>
    <div class="field">
      <label for="gfDesc">Précisions (optionnel)</label>
      <textarea id="gfDesc" class="textarea" maxlength="500" placeholder="Édition, modèle exact...">${escapeHtml(source.description || "")}</textarea>
    </div>
  `, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "Enregistrer",
      className: "btn-primary",
      onClick: async (el, btn) => {
        const priceStr = el.querySelector("#gfPrice").value.trim().replace(",", ".");
        const parsedPrice = priceStr ? parseFloat(priceStr) : null;
        const selectedWlId = el.querySelector("#gfWishlist")?.value;
        const targetWl = (selectedWlId && state.myWishlists.find(w => w.id === selectedWlId)) || wl;
        btn.disabled = true;
        try {
          await saveGiftAction(targetWl, existingItem, {
            title: el.querySelector("#gfTitle").value,
            price: parsedPrice,
            priority: el.querySelector("#gfPriority").value,
            productUrl: safeHttpUrl(el.querySelector("#gfUrl").value),
            imageUrl: safeHttpUrl(el.querySelector("#gfImage").value),
            size: el.querySelector("#gfSize").value.trim(),
            color: el.querySelector("#gfColor").value.trim(),
            storeName: el.querySelector("#gfStoreName").value.trim(),
            storeLocationUrl: safeHttpUrl(el.querySelector("#gfStoreLocationUrl").value),
            description: el.querySelector("#gfDesc").value.trim()
          });
          if (!existingItem && targetWl.id !== state.selectedMyWishlistId) {
            state.selectedMyWishlistId = targetWl.id;
            subscribeMyItems();
            renderActiveTab();
          }
          closeModal();
        } catch (err) {
          showToast(err?.message || "Erreur lors de l'enregistrement.");
          btn.disabled = false;
        }
      }
    }
  ]);

  // Auto-détection du lien et pré-remplissage du nom + photo du cadeau
  const body = document.getElementById("modalBody");
  const urlInput = body.querySelector("#gfUrl");
  const titleInput = body.querySelector("#gfTitle");
  const imageInput = body.querySelector("#gfImage");
  if (urlInput && titleInput) {
    const handleUrlAutoFill = async () => {
      let raw = urlInput.value.trim();
      if (!raw) return;
      if (/^www\./i.test(raw)) {
        raw = "https://" + raw;
        urlInput.value = raw;
      }
      const extracted = extractUrlsFromText(raw, 1);
      if (extracted.length === 0) return;
      const cleanUrl = extracted[0];

      if (!titleInput.value.trim()) {
        titleInput.value = titleFromUrl(cleanUrl);
      }

      let foundImage = false;
      try {
        const res = await fetch(`https://api.microlink.io/?url=${encodeURIComponent(cleanUrl)}`);
        if (res.ok) {
          const json = await res.json();
          const data = json?.data;
          if (data) {
            if (imageInput && !imageInput.value.trim() && data.image?.url) {
              imageInput.value = data.image.url;
              foundImage = true;
            }
            if (data.title && (!titleInput.value.trim() || titleInput.value === titleFromUrl(cleanUrl))) {
              titleInput.value = data.title.slice(0, 120);
            }
          }
        }
      } catch (err) {
        console.warn("Récupération via Microlink impossible :", err);
      }

      if (!foundImage && imageInput && !imageInput.value.trim()) {
        try {
          const proxyRes = await fetch(`https://api.allorigins.win/get?url=${encodeURIComponent(cleanUrl)}`);
          if (proxyRes.ok) {
            const proxyJson = await proxyRes.json();
            const html = proxyJson?.contents || "";
            if (html) {
              const docParser = new DOMParser().parseFromString(html, "text/html");
              const ogImg = docParser.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.getAttribute("content");
              const ogTitle = docParser.querySelector('meta[property="og:title"], meta[name="twitter:title"]')?.getAttribute("content") || docParser.title;
              if (ogImg && /^https?:\/\//i.test(ogImg)) {
                imageInput.value = ogImg;
              }
              if (ogTitle && (!titleInput.value.trim() || titleInput.value === titleFromUrl(cleanUrl))) {
                titleInput.value = ogTitle.trim().slice(0, 120);
              }
            }
          }
        } catch (err) {
          console.warn("Récupération via AllOrigins impossible :", err);
        }
      }
    };
    urlInput.addEventListener("change", handleUrlAutoFill);
    urlInput.addEventListener("paste", () => setTimeout(handleUrlAutoFill, 50));
  }
}

function openBulkImportModal(wl) {
  openModal("Importer des liens", `
    <div class="field">
      <label for="bulkLinksInput">Collez vos liens (un par ligne)</label>
      <textarea id="bulkLinksInput" class="textarea" rows="6" placeholder="Bronzer poudre Too Faced : https://www.sephora.fr/fr/p/800180.html&#10;Blush YSL : https://tinyurl.com/4cc5suc2"></textarea>
      <small id="bulkLinksCount" style="color:var(--text-muted);">Aucun lien détecté</small>
    </div>
  `, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "Importer",
      className: "btn-primary",
      onClick: async (el, btn) => {
        const raw = el.querySelector("#bulkLinksInput").value;
        btn.disabled = true;
        try {
          await bulkAddGiftsAction(wl, raw);
          closeModal();
        } catch (err) {
          showToast(err?.message || "Erreur lors de l'import.");
          btn.disabled = false;
        }
      }
    }
  ]);

  const body = document.getElementById("modalBody");
  body.querySelector("#bulkLinksInput").addEventListener("input", (e) => {
    const urls = extractUrlsFromText(e.target.value, 25);
    body.querySelector("#bulkLinksCount").textContent = urls.length
      ? `${urls.length} lien(s) détecté(s) pour création automatique`
      : "Aucun lien détecté";
  });
}

function openShareModal(wl) {
  const shareUrl = `${location.origin}${location.pathname}?code=${encodeURIComponent(wl.shareCode)}`;
  const emails = wl.invitedEmails || [];
  openModal("Inviter mes proches", `
    <div class="stack">
      <div>
        <div style="font-size:0.85rem;color:var(--text-muted);margin-bottom:6px;">Code secret à partager :</div>
        <div class="row-wrap">
          <span class="code-box">${escapeHtml(wl.shareCode)}</span>
          <button id="copyCodeBtn" class="btn btn-tonal" type="button">Copier le code</button>
          <button id="copyLinkBtn" class="btn btn-outline" type="button">Copier le lien web</button>
        </div>
      </div>
      <div class="field">
        <label for="inviteEmailInput">Inviter par adresse Google (e-mail)</label>
        <div class="row-wrap">
          <input id="inviteEmailInput" class="input" type="email" placeholder="proche@gmail.com" style="flex:1;" />
          <button id="addInviteEmailBtn" class="btn btn-secondary" type="button">Ajouter</button>
        </div>
      </div>
      <div id="invitedEmailsList" class="chip-row">
        ${emails.map(em => `<span class="tag">${escapeHtml(em)}</span>`).join("") || `<span style="color:var(--text-muted);font-size:0.85rem;">Aucune invitation par e-mail pour le moment.</span>`}
      </div>
      <div class="field" style="margin-top:6px;">
        <label>Membres ayant rejoint la liste (${(wl.memberUids || []).length})</label>
        <div class="stack" style="gap:6px;">
          ${(wl.memberUids || []).length
            ? (wl.memberUids || []).map(mUid => {
                const mName = (wl.memberNames && wl.memberNames[mUid]) || "Proche";
                return `<div class="row-wrap" style="justify-content:space-between;padding:6px 10px;border:1px solid var(--border,#334155);border-radius:8px;">
                  <span>👤 ${escapeHtml(mName)}</span>
                  <button type="button" class="btn btn-danger" data-remove-member="${escapeHtml(mUid)}" data-member-name="${escapeHtml(mName)}" style="min-height:32px;padding:2px 10px;font-size:0.8rem;">Retirer</button>
                </div>`;
              }).join("")
            : `<span style="color:var(--text-muted);font-size:0.85rem;">Aucun membre n'a encore rejoint cette liste.</span>`}
        </div>
      </div>
    </div>
  `, [
    { label: "Fermer", className: "btn-primary", onClick: closeModal }
  ]);

  const body = document.getElementById("modalBody");
  body.querySelector("#copyCodeBtn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(wl.shareCode);
    showToast("Code copié !");
  });
  body.querySelector("#copyLinkBtn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(shareUrl);
    showToast("Lien d'invitation web copié !");
  });
  body.querySelectorAll("[data-remove-member]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const mUid = btn.dataset.removeMember;
      const mName = btn.dataset.memberName;
      if (confirm(`Retirer ${mName} de cette liste ?`)) {
        try {
          await removeMemberFromWishlistAction(wl, mUid, mName);
          closeModal();
        } catch (err) {
          showToast(err?.message || "Erreur lors du retrait.");
        }
      }
    });
  });
  body.querySelector("#addInviteEmailBtn").addEventListener("click", async () => {
    const email = body.querySelector("#inviteEmailInput").value.trim().toLowerCase();
    if (!email.includes("@")) {
      showToast("Entrez une adresse e-mail valide.");
      return;
    }
    try {
      await updateDoc(doc(state.db, "wishlists", wl.id), {
        invitedEmails: arrayUnion(email),
        updatedAt: serverTimestamp()
      });
      body.querySelector("#inviteEmailInput").value = "";
      showToast(`Invitation envoyée à ${email}`);
      closeModal();
    } catch (err) {
      showToast(err?.message || "Erreur lors de l'ajout.");
    }
  });
}

function openReserveModal(wl, item) {
  openModal("Réserver ce cadeau", `
    <p style="margin:0;">Vous réservez <strong>${escapeHtml(item.title)}</strong> pour ${escapeHtml(wl.ownerName)}. Le créateur ne le saura pas !</p>
    <div class="field">
      <label for="resNoteInput">Note pour la famille (optionnel)</label>
      <input id="resNoteInput" class="input" maxlength="300" placeholder="Ex: Commandé, livraison mardi..." />
    </div>
  `, [
    { label: "Annuler", className: "btn-outline", onClick: closeModal },
    {
      label: "Confirmer la réservation",
      className: "btn-secondary",
      onClick: async (el, btn) => {
        btn.disabled = true;
        try {
          await reserveGiftAction(wl, item, el.querySelector("#resNoteInput").value);
          closeModal();
        } catch (err) {
          showToast(err?.message || "Impossible de réserver.");
          btn.disabled = false;
        }
      }
    }
  ]);
}

// --- Renderers ---
function renderFilterChips(activeFilter, lists, onSelectPrefix) {
  const allCount = lists.length;
  const noelCount = lists.filter(w => getOccasionType(w) === "NOEL").length;
  const bdayCount = lists.filter(w => getOccasionType(w) === "ANNIVERSAIRE").length;
  const enviesCount = lists.filter(w => getOccasionType(w) === "ENVIES").length;
  return `
    <div class="chip-row">
      <button type="button" class="chip ${activeFilter === "ALL" ? "active-all" : ""}" data-${onSelectPrefix}="ALL">
        🌟 Toutes (${allCount})
      </button>
      <button type="button" class="chip ${activeFilter === "NOEL" ? "active-noel" : ""}" data-${onSelectPrefix}="NOEL">
        🎄 Noël (${noelCount})
      </button>
      <button type="button" class="chip ${activeFilter === "ANNIVERSAIRE" ? "active-anniversaire" : ""}" data-${onSelectPrefix}="ANNIVERSAIRE">
        🎂 Anniversaires (${bdayCount})
      </button>
      <button type="button" class="chip ${activeFilter === "ENVIES" ? "active-all" : ""}" data-${onSelectPrefix}="ENVIES">
        ✨ Mes envies (${enviesCount})
      </button>
    </div>
  `;
}

function renderWishlistCard(wl, isMine) {
  const type = getOccasionType(wl);
  const typeClass = type === "ANNIVERSAIRE" ? "anniversaire" : (type === "ENVIES" ? "envies" : "noel");
  const cardClass = type === "ANNIVERSAIRE" ? "card-anniversaire" : "card-noel";
  const count = (wl.itemIds || []).length;
  return `
    <div class="card ${cardClass}" style="padding:0;overflow:hidden;cursor:pointer;display:flex;flex-direction:column;" data-open-${isMine ? "my" : "shared"}="${escapeHtml(wl.id)}">
      <div style="${getCoverStyle(wl)};position:relative;height:96px;display:flex;align-items:flex-start;justify-content:space-between;padding:10px 12px;">
        <div style="position:absolute;inset:0;background:linear-gradient(180deg, rgba(15,23,42,0.28) 0%, rgba(15,23,42,0.68) 100%);pointer-events:none;"></div>
        <span class="occasion-badge ${typeClass}" style="position:relative;z-index:1;box-shadow:0 2px 6px rgba(0,0,0,0.25);">${getOccasionIcon(type)} ${escapeHtml(getOccasionLabel(wl))}</span>
        <span class="tag" style="position:relative;z-index:1;background:rgba(15,23,42,0.65);color:#fff;border-color:rgba(255,255,255,0.2);">${count} cadeau(x)</span>
      </div>
      <div style="padding:12px 16px 14px;">
        <div style="font-size:1.1rem;font-weight:800;">${escapeHtml(wl.title)}</div>
        <div style="font-size:0.86rem;color:var(--text-muted);margin-top:2px;">
          ${isMine ? `Code : <strong>${escapeHtml(wl.shareCode)}</strong> • ${(wl.memberUids || []).length} proche(s)` : `Liste de <strong>${escapeHtml(wl.ownerName)}</strong>`}
        </div>
        <div style="font-size:0.8rem;color:var(--text-muted);margin-top:6px;">
          ${isPostEventCleanupUnlocked(wl) ? "🔓" : "🔒"} Libération : <strong>${escapeHtml(formatCleanupUnlockDateFr(wl))}</strong>
        </div>
      </div>
    </div>
  `;
}

function renderGiftCard(item, { isMine, wl, reservation }) {
  const { primary: img, fallback: imgFallback } = getGiftImageUrls(item.imageUrl);
  const imgOnError = imgFallback ? ` onerror="this.onerror=null;this.src='${escapeHtml(imgFallback)}';"` : "";
  const url = safeHttpUrl(item.productUrl);
  const prio = PRIORITY_MAP[item.priority] || PRIORITY_MAP.STAR_3;
  const uid = state.user?.uid;
  const isReservedByMe = reservation && reservation.reservedByUid === uid;

  let resBlock = "";
  if (!isMine) {
    if (reservation) {
      resBlock = `
        <div class="row-wrap" style="margin-top:10px;">
          <span class="tag tag-reserved">🎁 Réservé par ${escapeHtml(isReservedByMe ? "vous" : reservation.reservedByName)}</span>
          ${reservation.note ? `<span class="tag">💬 ${escapeHtml(reservation.note)}</span>` : ""}
          ${isReservedByMe ? `<button type="button" class="btn btn-outline" data-cancel-res="${escapeHtml(item.id)}" style="min-height:40px;padding:6px 12px;">Annuler ma réservation</button>` : ""}
        </div>
      `;
    } else {
      resBlock = `
        <div class="row-wrap" style="margin-top:10px;">
          <span class="tag tag-available">Disponible</span>
          <button type="button" class="btn btn-secondary" data-reserve-item="${escapeHtml(item.id)}" style="min-height:42px;padding:8px 14px;">Réserver en secret</button>
        </div>
      `;
    }
  } else {
    resBlock = `
      <div class="row-wrap" style="margin-top:10px;">
        <button type="button" class="btn btn-tonal" data-edit-gift="${escapeHtml(item.id)}" style="min-height:40px;padding:6px 12px;">Modifier</button>
        <button type="button" class="btn btn-danger" data-delete-gift="${escapeHtml(item.id)}" style="min-height:40px;padding:6px 12px;">Supprimer</button>
      </div>
    `;
  }

  return `
    <div class="gift-card">
      ${img
        ? `<img class="gift-thumb" src="${escapeHtml(img)}" alt="${escapeHtml(item.title)}" loading="lazy" referrerpolicy="no-referrer"${imgOnError} />`
        : `<div class="gift-thumb">🎁</div>`}
      <div class="gift-body">
        <h3 class="gift-title">${escapeHtml(item.title)}</h3>
        ${item.description ? `<p style="margin:2px 0 6px;font-size:0.86rem;color:var(--text-muted);">${escapeHtml(item.description)}</p>` : ""}
        <div class="gift-meta">
          ${item.price !== undefined && item.price !== null ? `<span class="tag tag-price">${escapeHtml(formatPrice(item.price))}</span>` : ""}
          <span class="tag tag-stars">${escapeHtml(prio.label)}</span>
          ${item.size ? `<span class="tag">Taille : ${escapeHtml(item.size)}</span>` : ""}
          ${item.color ? `<span class="tag">Couleur : ${escapeHtml(item.color)}</span>` : ""}
          ${item.storeName ? `<span class="tag">📍 ${escapeHtml(item.storeName)}</span>` : ""}
          ${safeHttpUrl(item.storeLocationUrl) ? `<a class="tag" href="${escapeHtml(safeHttpUrl(item.storeLocationUrl))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:var(--primary);">Maps ↗</a>` : ""}
          ${url ? `<a class="tag" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:var(--primary);">Voir le site ↗</a>` : ""}
        </div>
        ${resBlock}
      </div>
    </div>
  `;
}

function renderActiveTab() {
  const container = document.getElementById("tabContent");
  if (!state.user) return;

  if (state.activeTab === "home") renderHomeTab(container);
  else if (state.activeTab === "mylist") renderMyListTab(container);
  else if (state.activeTab === "shared") renderSharedTab(container);
  else renderActivityTab(container);
}

function renderHomeTab(container) {
  const firstName = (state.user.displayName || "Bienvenue").split(" ")[0];
  const combined = [...state.myWishlists, ...state.sharedWishlists];
  const filteredMy = state.homeFilter === "ALL" ? state.myWishlists : state.myWishlists.filter(w => getOccasionType(w) === state.homeFilter);
  const filteredShared = state.homeFilter === "ALL" ? state.sharedWishlists : state.sharedWishlists.filter(w => getOccasionType(w) === state.homeFilter);

  container.innerHTML = `
    <div class="card stack">
      <div class="row-wrap" style="justify-content:space-between;">
        <div>
          <h1 style="margin:0;font-size:1.5rem;">Bonjour ${escapeHtml(firstName)} 👋</h1>
          <p style="margin:4px 0 0;color:var(--text-muted);font-size:0.92rem;">Vos listes sont synchronisées en direct avec votre téléphone.</p>
        </div>
      </div>
      <div class="row-wrap">
        <button id="homeCreateBtn" class="btn btn-primary" type="button">+ Nouvelle liste</button>
        <button id="homeJoinBtn" class="btn btn-outline" type="button">🔑 Rejoindre avec un code</button>
      </div>
    </div>

    ${state.pendingInvites.length ? `
      <div class="card stack" style="border-color:var(--tertiary);">
        <strong>📩 ${state.pendingInvites.length} invitation(s) en attente</strong>
        ${state.pendingInvites.map(inv => `
          <div class="row-wrap" style="justify-content:space-between;">
            <span><strong>${escapeHtml(inv.title)}</strong> par ${escapeHtml(inv.ownerName)}</span>
            <button class="btn btn-secondary" type="button" data-accept-invite="${escapeHtml(inv.id)}">Accepter</button>
          </div>
        `).join("")}
      </div>
    ` : ""}

    ${renderFilterChips(state.homeFilter, combined, "home-filter")}

    <div class="stack">
      <h2 style="margin:0;font-size:1.12rem;">Mes listes (${filteredMy.length})</h2>
      ${filteredMy.length
        ? `<div class="grid-2">${filteredMy.map(wl => renderWishlistCard(wl, true)).join("")}</div>`
        : `<div class="card" style="color:var(--text-muted);">Aucune liste personnelle pour ce filtre.</div>`}
    </div>

    <div class="stack">
      <h2 style="margin:0;font-size:1.12rem;">Listes de la famille (${filteredShared.length})</h2>
      ${filteredShared.length
        ? `<div class="grid-2">${filteredShared.map(wl => renderWishlistCard(wl, false)).join("")}</div>`
        : `<div class="card" style="color:var(--text-muted);">Aucune liste partagée pour ce filtre.</div>`}
    </div>
  `;

  container.querySelector("#homeCreateBtn").addEventListener("click", openCreateWishlistModal);
  container.querySelector("#homeJoinBtn").addEventListener("click", () => openJoinByCodeModal(""));
  container.querySelectorAll("[data-home-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.homeFilter = btn.dataset.homeFilter;
      renderActiveTab();
    });
  });
  container.querySelectorAll("[data-open-my]").forEach(el => {
    el.addEventListener("click", () => {
      state.selectedMyWishlistId = el.dataset.openMy;
      state.activeTab = "mylist";
      updateNavButtons();
      subscribeMyItems();
      renderActiveTab();
    });
  });
  container.querySelectorAll("[data-open-shared]").forEach(el => {
    el.addEventListener("click", () => {
      state.selectedSharedWishlistId = el.dataset.openShared;
      state.sharedAvailableOnly = false;
      state.activeTab = "shared";
      updateNavButtons();
      subscribeSharedDetail();
      renderActiveTab();
    });
  });
  container.querySelectorAll("[data-accept-invite]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const inv = state.pendingInvites.find(x => x.id === btn.dataset.acceptInvite);
      if (inv) await acceptEmailInviteAction(inv);
    });
  });
}

function renderMyListTab(container) {
  const activeWl = state.myWishlists.find(w => w.id === state.selectedMyWishlistId) || state.myWishlists[0] || null;

  if (!activeWl) {
    container.innerHTML = `
      <div class="card stack" style="text-align:center;padding:36px 20px;">
        <h2 style="margin:0;">Créez votre première liste</h2>
        <p style="margin:0;color:var(--text-muted);">Préparez vos idées cadeaux pour Noël ou un anniversaire et partagez le code avec vos proches.</p>
        <div><button id="emptyCreateBtn" class="btn btn-primary" type="button">+ Nouvelle liste</button></div>
      </div>
    `;
    container.querySelector("#emptyCreateBtn").addEventListener("click", openCreateWishlistModal);
    return;
  }

  const totalBudget = state.myItems.reduce((acc, it) => acc + (Number(it.price) || 0), 0);
  const type = getOccasionType(activeWl);

  container.innerHTML = `
    <div class="row-wrap" style="justify-content:space-between;">
      <div class="chip-row">
        ${state.myWishlists.map(w => `
          <button type="button" class="chip ${w.id === activeWl.id ? (getOccasionType(w) === "ANNIVERSAIRE" ? "active-anniversaire" : "active-noel") : ""}" data-select-my="${escapeHtml(w.id)}">
            ${getOccasionType(w) === "ANNIVERSAIRE" ? "🎂" : "🎄"} ${escapeHtml(w.title)}
          </button>
        `).join("")}
      </div>
      <button id="myNewListBtn" class="btn btn-tonal" type="button">+ Nouvelle liste</button>
    </div>

    <div class="card ${type === "ANNIVERSAIRE" ? "card-anniversaire" : "card-noel"} stack">
      <div class="cover-banner" style="${getCoverStyle(activeWl)};position:relative;overflow:hidden;border-radius:16px;padding:20px 22px;min-height:112px;display:flex;align-items:flex-end;">
        <div style="position:absolute;inset:0;background:linear-gradient(180deg, rgba(15,23,42,0.08) 0%, rgba(15,23,42,0.62) 100%);pointer-events:none;"></div>
        <div style="position:absolute;right:14px;top:8px;font-size:4.2rem;opacity:0.18;pointer-events:none;line-height:1;user-select:none;">${type === "ANNIVERSAIRE" ? "🎂" : "🎄"}</div>
        <div class="cover-banner-content" style="position:relative;z-index:1;">
          <span class="occasion-badge ${type === "ANNIVERSAIRE" ? "anniversaire" : "noel"}" style="display:inline-flex;align-items:center;gap:5px;padding:4px 11px;border-radius:999px;font-weight:700;font-size:0.78rem;letter-spacing:0.02em;box-shadow:0 2px 8px rgba(0,0,0,0.25);">${type === "ANNIVERSAIRE" ? "🎂" : "❄️"} ${escapeHtml(getOccasionLabel(activeWl))}</span>
          <h1 style="margin:8px 0 0;font-size:1.5rem;font-weight:800;color:#fff;text-shadow:0 2px 6px rgba(0,0,0,0.35);">${escapeHtml(activeWl.title)}</h1>
        </div>
      </div>
      <div style="color:var(--text-muted);font-size:0.9rem;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
        <span>${state.myItems.length} cadeau(x)${totalBudget > 0 ? ` • ${escapeHtml(formatPrice(totalBudget))}` : ""} • Code : <strong>${escapeHtml(activeWl.shareCode)}</strong> • ${(activeWl.memberUids || []).length} proche(s)</span>
        <span class="tag">${isPostEventCleanupUnlocked(activeWl) ? "🔓" : "🔒"} Libération : ${escapeHtml(formatCleanupUnlockDateFr(activeWl))}</span>
      </div>
      <div class="row-wrap">
        <button id="myAddGiftBtn" class="btn btn-primary" type="button">+ Ajouter un cadeau</button>
        <button id="myBulkImportBtn" class="btn btn-tonal" type="button">🔗 Importer des liens</button>
        <button id="myMoveGiftsBtn" class="btn btn-tonal" type="button">➡️ Déplacer</button>
        <button id="myRenameListBtn" class="btn btn-outline" type="button">⚙️ Paramètres</button>
        <button id="myShareBtn" class="btn btn-outline" type="button">👥 Inviter (${escapeHtml(activeWl.shareCode)})</button>
        <button id="myExportPdfBtn" class="btn btn-outline" type="button">📄 Export PDF</button>
        <button id="myCleanupBtn" class="btn btn-outline" type="button">${isPostEventCleanupUnlocked(activeWl) ? "🧹 Ménage" : "🔒 Ménage"}</button>
        ${isReleaseDateAdmin() ? `<button id="myReleaseDateBtn" class="btn btn-outline" type="button">🗓️ Date de libération</button>` : ""}
        <button id="myDeleteListBtn" class="btn btn-danger" type="button">Supprimer la liste</button>
      </div>
    </div>

    ${state.myItems.length ? `
      <div class="row-wrap" style="justify-content:flex-end;align-items:center;gap:8px;">
        <label for="mySortSelect" style="font-size:0.85rem;color:var(--text-muted);">Trier :</label>
        <select id="mySortSelect" class="select" style="width:auto;min-width:170px;">
          <option value="PRIORITY" ${state.mySort === "PRIORITY" ? "selected" : ""}>★ Priorité (envie)</option>
          <option value="PRICE_ASC" ${state.mySort === "PRICE_ASC" ? "selected" : ""}>💶 Prix croissant</option>
          <option value="PRICE_DESC" ${state.mySort === "PRICE_DESC" ? "selected" : ""}>💶 Prix décroissant</option>
          <option value="TITLE_ASC" ${state.mySort === "TITLE_ASC" ? "selected" : ""}>🔤 Nom (A-Z)</option>
        </select>
      </div>
    ` : ""}
    <div class="stack">
      ${state.myItems.length
        ? sortItems(state.myItems, state.mySort).map(item => renderGiftCard(item, { isMine: true, wl: activeWl })).join("")
        : `<div class="card" style="text-align:center;color:var(--text-muted);">Cette liste est encore vide. Cliquez sur « + Ajouter un cadeau ».</div>`}
    </div>
  `;

  container.querySelector("#myNewListBtn").addEventListener("click", openCreateWishlistModal);
  container.querySelector("#myAddGiftBtn").addEventListener("click", () => openGiftFormModal(activeWl, null));
  container.querySelector("#myBulkImportBtn").addEventListener("click", () => openBulkImportModal(activeWl));
  container.querySelector("#myMoveGiftsBtn").addEventListener("click", () => openMoveGiftsModal(activeWl, state.myItems));
  container.querySelector("#myRenameListBtn").addEventListener("click", () => openEditWishlistModal(activeWl));
  container.querySelector("#myCleanupBtn").addEventListener("click", () => openPostEventCleanupModal(activeWl));
  const mySortEl = container.querySelector("#mySortSelect");
  if (mySortEl) mySortEl.addEventListener("change", (e) => { state.mySort = e.target.value; renderActiveTab(); });
  container.querySelector("#myShareBtn").addEventListener("click", () => openShareModal(activeWl));
  container.querySelector("#myExportPdfBtn").addEventListener("click", () => {
    openExportPdfSelectionModal(activeWl, state.myItems, false, true);
  });
  const myRdBtn = container.querySelector("#myReleaseDateBtn");
  if (myRdBtn) myRdBtn.addEventListener("click", () => openReleaseDateAdminModal(activeWl));
  container.querySelector("#myDeleteListBtn").addEventListener("click", async () => {
    if (confirm(`Supprimer définitivement la liste « ${activeWl.title} » ?`)) {
      await deleteWishlistAction(activeWl);
    }
  });
  container.querySelectorAll("[data-select-my]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.selectedMyWishlistId = btn.dataset.selectMy;
      subscribeMyItems();
      renderActiveTab();
    });
  });
  container.querySelectorAll("[data-edit-gift]").forEach(btn => {
    btn.addEventListener("click", () => {
      const item = state.myItems.find(x => x.id === btn.dataset.editGift);
      if (item) openGiftFormModal(activeWl, item);
    });
  });
  container.querySelectorAll("[data-delete-gift]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const item = state.myItems.find(x => x.id === btn.dataset.deleteGift);
      if (item && confirm(`Retirer « ${item.title} » ?`)) {
        await deleteGiftAction(activeWl, item);
      }
    });
  });
}

function renderSharedTab(container) {
  const selected = state.sharedWishlists.find(w => w.id === state.selectedSharedWishlistId) || null;
  if (selected) {
    const type = getOccasionType(selected);
    const availableCount = state.sharedItems.filter(item => !state.sharedReservations[item.id]).length;
    const displayedItems = state.sharedAvailableOnly
      ? state.sharedItems.filter(item => !state.sharedReservations[item.id])
      : state.sharedItems;

    container.innerHTML = `
      <div class="row-wrap" style="justify-content:space-between;">
        <button id="backSharedBtn" class="btn btn-outline" type="button">← Toutes les listes partagées</button>
        <button id="leaveSharedBtn" class="btn btn-danger" type="button">Quitter cette liste</button>
      </div>
      <div class="card ${type === "ANNIVERSAIRE" ? "card-anniversaire" : "card-noel"} stack">
        <div class="cover-banner" style="${getCoverStyle(selected)};position:relative;overflow:hidden;border-radius:16px;padding:20px 22px;min-height:112px;display:flex;align-items:flex-end;">
          <div style="position:absolute;inset:0;background:linear-gradient(180deg, rgba(15,23,42,0.08) 0%, rgba(15,23,42,0.62) 100%);pointer-events:none;"></div>
          <div style="position:absolute;right:14px;top:8px;font-size:4.2rem;opacity:0.18;pointer-events:none;line-height:1;user-select:none;">${type === "ANNIVERSAIRE" ? "🎂" : "🎄"}</div>
          <div class="cover-banner-content" style="position:relative;z-index:1;">
            <span class="occasion-badge ${type === "ANNIVERSAIRE" ? "anniversaire" : "noel"}" style="display:inline-flex;align-items:center;gap:5px;padding:4px 11px;border-radius:999px;font-weight:700;font-size:0.78rem;letter-spacing:0.02em;box-shadow:0 2px 8px rgba(0,0,0,0.25);">${type === "ANNIVERSAIRE" ? "🎂" : "❄️"} ${escapeHtml(getOccasionLabel(selected))}</span>
            <h1 style="margin:8px 0 0;font-size:1.45rem;font-weight:800;color:#fff;text-shadow:0 2px 6px rgba(0,0,0,0.35);">${escapeHtml(selected.title)} — ${escapeHtml(selected.ownerName)}</h1>
          </div>
        </div>
        <div class="secret-banner">🤫 Les réservations sont secrètes : ${escapeHtml(selected.ownerName)} ne les voit jamais.</div>
        <div class="row-wrap" style="justify-content:space-between;align-items:center;">
          <div style="font-size:0.9rem;color:var(--text-muted);display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <span>${displayedItems.length} / ${state.sharedItems.length} article(s) affiché(s) • <strong>${availableCount}</strong> disponible(s)</span>
            <span class="tag">${isPostEventCleanupUnlocked(selected) ? "🔓" : "🔒"} Libération : ${escapeHtml(formatCleanupUnlockDateFr(selected))}</span>
          </div>
          <div class="row-wrap">
            <button id="toggleAvailableBtn" class="btn ${state.sharedAvailableOnly ? "btn-primary" : "btn-tonal"}" type="button">
              ${state.sharedAvailableOnly ? "👁️ Tout afficher" : `✨ Disponibles uniquement (${availableCount})`}
            </button>
            <button id="exportSharedPdfBtn" class="btn btn-outline" type="button">
              📄 Export PDF${state.sharedAvailableOnly ? " (dispo)" : ""}
            </button>
            ${isReleaseDateAdmin() ? `<button id="sharedReleaseDateBtn" class="btn btn-outline" type="button">🗓️ Date de libération</button>` : ""}
          </div>
        </div>
      </div>
      ${displayedItems.length ? `
        <div class="row-wrap" style="justify-content:flex-end;align-items:center;gap:8px;">
          <label for="sharedSortSelect" style="font-size:0.85rem;color:var(--text-muted);">Trier :</label>
          <select id="sharedSortSelect" class="select" style="width:auto;min-width:170px;">
            <option value="PRIORITY" ${state.sharedSort === "PRIORITY" ? "selected" : ""}>★ Priorité (envie)</option>
            <option value="PRICE_ASC" ${state.sharedSort === "PRICE_ASC" ? "selected" : ""}>💶 Prix croissant</option>
            <option value="PRICE_DESC" ${state.sharedSort === "PRICE_DESC" ? "selected" : ""}>💶 Prix décroissant</option>
            <option value="TITLE_ASC" ${state.sharedSort === "TITLE_ASC" ? "selected" : ""}>🔤 Nom (A-Z)</option>
          </select>
        </div>
      ` : ""}
      <div class="stack">
        ${displayedItems.length
          ? sortItems(displayedItems, state.sharedSort).map(item => renderGiftCard(item, { isMine: false, wl: selected, reservation: state.sharedReservations[item.id] })).join("")
          : `<div class="card" style="text-align:center;color:var(--text-muted);">${state.sharedAvailableOnly ? "Tous les articles de cette liste sont déjà réservés !" : "Aucun cadeau dans cette liste pour le moment."}</div>`}
      </div>
    `;

    container.querySelector("#leaveSharedBtn").addEventListener("click", async () => {
      if (confirm(`Quitter la liste « ${selected.title} » de ${selected.ownerName} ?`)) {
        await leaveSharedWishlistAction(selected);
      }
    });
    const sharedSortEl = container.querySelector("#sharedSortSelect");
    if (sharedSortEl) sharedSortEl.addEventListener("change", (e) => { state.sharedSort = e.target.value; renderActiveTab(); });
    container.querySelector("#backSharedBtn").addEventListener("click", () => {
      state.selectedSharedWishlistId = null;
      state.sharedAvailableOnly = false;
      subscribeSharedDetail();
      renderActiveTab();
    });
    container.querySelector("#toggleAvailableBtn").addEventListener("click", () => {
      state.sharedAvailableOnly = !state.sharedAvailableOnly;
      renderActiveTab();
    });
    container.querySelector("#exportSharedPdfBtn").addEventListener("click", () => {
      openExportPdfSelectionModal(selected, displayedItems, state.sharedAvailableOnly);
    });
    const sharedRdBtn = container.querySelector("#sharedReleaseDateBtn");
    if (sharedRdBtn) sharedRdBtn.addEventListener("click", () => openReleaseDateAdminModal(selected));
    container.querySelectorAll("[data-reserve-item]").forEach(btn => {
      btn.addEventListener("click", () => {
        const item = state.sharedItems.find(x => x.id === btn.dataset.reserveItem);
        if (item) openReserveModal(selected, item);
      });
    });
    container.querySelectorAll("[data-cancel-res]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const item = state.sharedItems.find(x => x.id === btn.dataset.cancelRes);
        if (item) await cancelReservationAction(selected, item);
      });
    });
    return;
  }

  const filtered = state.sharedFilter === "ALL"
    ? state.sharedWishlists
    : state.sharedWishlists.filter(w => getOccasionType(w) === state.sharedFilter);

  container.innerHTML = `
    <div class="card row-wrap" style="justify-content:space-between;">
      <div>
        <h2 style="margin:0;">Listes de mes proches</h2>
        <p style="margin:4px 0 0;color:var(--text-muted);font-size:0.9rem;">Rejoignez une liste avec un code et réservez en toute discrétion.</p>
      </div>
      <button id="sharedJoinBtn" class="btn btn-primary" type="button">🔑 Rejoindre avec un code</button>
    </div>

    ${renderFilterChips(state.sharedFilter, state.sharedWishlists, "shared-filter")}

    ${filtered.length
      ? `<div class="grid-2">${filtered.map(wl => renderWishlistCard(wl, false)).join("")}</div>`
      : `<div class="card" style="color:var(--text-muted);">Aucune liste partagée trouvée.</div>`}
  `;

  container.querySelector("#sharedJoinBtn").addEventListener("click", () => openJoinByCodeModal(""));
  container.querySelectorAll("[data-shared-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.sharedFilter = btn.dataset.sharedFilter;
      renderActiveTab();
    });
  });
  container.querySelectorAll("[data-open-shared]").forEach(el => {
    el.addEventListener("click", () => {
      state.selectedSharedWishlistId = el.dataset.openShared;
      state.sharedAvailableOnly = false;
      subscribeSharedDetail();
      renderActiveTab();
    });
  });
}

function renderActivityTab(container) {
  const uid = state.user.uid;
  const unread = state.notifications.filter(n => n.actorUid !== uid && !(n.readByUids || []).includes(uid)).length;
  container.innerHTML = `
    <div class="card row-wrap" style="justify-content:space-between;">
      <div>
        <h2 style="margin:0;">Activité familiale</h2>
        <p style="margin:4px 0 0;color:var(--text-muted);font-size:0.9rem;">Suivez les réservations en direct (cachées au créateur de chaque liste).</p>
      </div>
      ${unread > 0 ? `<button id="markAllReadBtn" class="btn btn-tonal" type="button">Tout marquer comme lu</button>` : ""}
    </div>

    <div class="stack">
      ${state.notifications.length
        ? state.notifications.map(n => {
            const isUnread = n.actorUid !== uid && !(n.readByUids || []).includes(uid);
            const verb = n.action === "UNRESERVED" ? "a libéré" : "a réservé";
            return `
              <div class="card" style="${isUnread ? "border-color:var(--primary);" : ""}">
                <div class="row-wrap" style="justify-content:space-between;">
                  <strong>${escapeHtml(n.actorName)} ${verb} « ${escapeHtml(n.itemTitle)} »</strong>
                  ${isUnread ? `<span class="tag tag-reserved">Nouveau</span>` : ""}
                </div>
                <div style="font-size:0.86rem;color:var(--text-muted);margin-top:4px;">
                  Sur la liste <strong>${escapeHtml(n.wishlistTitle)}</strong> (${escapeHtml(n.ownerName)})
                </div>
              </div>
            `;
          }).join("")
        : `<div class="card" style="color:var(--text-muted);">Aucune activité récente.</div>`}
    </div>
  `;

  const markBtn = container.querySelector("#markAllReadBtn");
  if (markBtn) markBtn.addEventListener("click", markAllNotificationsReadAction);
}

boot();
