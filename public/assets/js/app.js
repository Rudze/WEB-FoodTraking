'use strict';

/*
  app.js — l'application FoodTracking (après script.js du template).
  Parle à l'API du serveur (/api/...) ; le serveur parle à PostgreSQL et à Open Food Facts.
*/


/* -------------------------------------------------
   1. OUTILS
------------------------------------------------- */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const MEALS = [
  { id: 'breakfast', label: 'Petit-déjeuner', icon: 'cafe-outline' },
  { id: 'lunch', label: 'Déjeuner', icon: 'restaurant-outline' },
  { id: 'dinner', label: 'Dîner', icon: 'moon-outline' },
  { id: 'snack', label: 'Collations', icon: 'ice-cream-outline' },
];

const state = {
  user: null,
  day: toDay(new Date()),   // jour suivi, 'YYYY-MM-DD'
  foods: [],
  water: [],
  calMonth: null,           // mois affiché dans le calendrier (Date au 1er)
  meal: null,               // repas en cours d'ajout
  product: null,            // produit choisi dans la fenêtre d'ajout
};

// Date locale → 'YYYY-MM-DD'
function toDay(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const fromDay = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d); };

function shiftDay(day, delta) {
  const d = fromDay(day);
  d.setDate(d.getDate() + delta);
  return toDay(d);
}

function dayLabel(day) {
  const today = toDay(new Date());
  if (day === today) return "Aujourd'hui";
  if (day === shiftDay(today, -1)) return 'Hier';
  if (day === shiftDay(today, 1)) return 'Demain';
  const label = fromDay(day).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const liters = (ml) => `${(ml / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} L`;
const grams = (g) => `${Math.round(g * 10) / 10} g`.replace('.', ',');
const round = (n) => Math.round(n);

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Valeurs d'une entrée pour sa quantité
function nutrition(item, quantity = item.quantity_g) {
  const k = quantity / 100;
  return {
    kcal: item.kcal_100g * k,
    proteins: item.proteins_100g * k,
    carbs: item.carbs_100g * k,
    fat: item.fat_100g * k,
  };
}

let toastTimer;
function toast(message) {
  const el = $('[data-toast]');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== '/auth/login' && state.user) logoutLocal();
  if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
  return data;
}


/* -------------------------------------------------
   2. CONNEXION / INSCRIPTION
------------------------------------------------- */

const authForm = $('[data-auth-form]');

function setAuthMode(mode) {
  authForm.dataset.mode = mode;
  const signup = mode === 'signup';
  $('[data-auth-title]').textContent = signup ? 'Créer un compte' : 'Connexion';
  $('[data-auth-submit]').textContent = signup ? 'Créer mon compte' : 'Se connecter';
  $('[data-auth-switch]').textContent = signup ? 'Déjà un compte ? Se connecter' : 'Pas de compte ? Créer un compte';
  $('[data-signup-only]').required = signup;
  authForm.password.autocomplete = signup ? 'new-password' : 'current-password';
  $('[data-auth-error]').textContent = '';
}

$('[data-auth-switch]').addEventListener('click', () => {
  setAuthMode(authForm.dataset.mode === 'login' ? 'signup' : 'login');
});

authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const signup = authForm.dataset.mode === 'signup';
  const data = Object.fromEntries(new FormData(authForm));
  try {
    const user = await api(signup ? '/auth/register' : '/auth/login', { method: 'POST', body: data });
    authForm.reset();
    onLogin(user);
  } catch (err) {
    $('[data-auth-error]').textContent = err.message;
  }
});

function onLogin(user) {
  state.user = user;
  document.body.classList.remove('is-guest', 'is-loading');
  renderUser();
  const page = location.hash.slice(1);
  showPage(['journal', 'eau', 'reglages'].includes(page) ? page : 'journal');
  loadDay();
}

function logoutLocal() {
  state.user = null;
  document.body.classList.add('is-guest');
  document.body.classList.remove('is-loading');
  $('[data-user-name]').textContent = 'FoodTracking';
  renderAvatar();
  showPage('connexion');
}

$('[data-logout]').addEventListener('click', async () => {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  logoutLocal();
});

// Les liens internes (ex. « Réglages » sur la page Eau)
$$('[data-goto]').forEach((btn) => btn.addEventListener('click', () => showPage(btn.dataset.goto)));


/* -------------------------------------------------
   3. JOUR SUIVI + CALENDRIER
------------------------------------------------- */

function setDay(day) {
  state.day = day;
  loadDay();
}

$$('[data-day-bar]').forEach((bar) => {
  $('[data-day-prev]', bar).addEventListener('click', () => setDay(shiftDay(state.day, -1)));
  $('[data-day-next]', bar).addEventListener('click', () => setDay(shiftDay(state.day, 1)));
  $('[data-day-today]', bar).addEventListener('click', () => setDay(toDay(new Date())));
  $('[data-day-open]', bar).addEventListener('click', openCalendar);
});

const calendar = $('[data-calendar]');

function openCalendar() {
  const d = fromDay(state.day);
  state.calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
  renderCalendar();
  calendar.showModal();
}

async function renderCalendar() {
  const month = state.calMonth;
  const title = month.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  $('[data-cal-title]').textContent = title.charAt(0).toUpperCase() + title.slice(1);

  const key = toDay(month).slice(0, 7);
  const grid = $('[data-cal-days]');
  const offset = (month.getDay() + 6) % 7;                 // lundi = 0
  const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const today = toDay(new Date());

  let html = '<span></span>'.repeat(offset);
  for (let i = 1; i <= count; i++) {
    const day = `${key}-${String(i).padStart(2, '0')}`;
    const cls = ['cal-day', day === today && 'is-today', day === state.day && 'is-selected'].filter(Boolean).join(' ');
    html += `<button class="${cls}" data-cal-day="${day}">${i}</button>`;
  }
  grid.innerHTML = html;

  // Petits points sous les jours déjà remplis
  try {
    const stats = await api(`/month?month=${key}`);
    if (toDay(state.calMonth).slice(0, 7) !== key) return;   // mois changé entre-temps
    stats.forEach((s) => {
      const btn = grid.querySelector(`[data-cal-day="${s.day}"]`);
      if (!btn) return;
      if (s.kcal > 0) btn.classList.add('has-food');
      if (s.water_ml > 0) btn.classList.add('has-water');
      btn.title = `${s.kcal} kcal · ${liters(s.water_ml)}`;
    });
  } catch { /* pas grave : calendrier sans points */ }
}

$('[data-cal-days]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-cal-day]');
  if (!btn) return;
  calendar.close();
  setDay(btn.dataset.calDay);
});

$('[data-cal-prev]').addEventListener('click', () => { state.calMonth.setMonth(state.calMonth.getMonth() - 1); renderCalendar(); });
$('[data-cal-next]').addEventListener('click', () => { state.calMonth.setMonth(state.calMonth.getMonth() + 1); renderCalendar(); });
$('[data-cal-today]').addEventListener('click', () => { calendar.close(); setDay(toDay(new Date())); });

// Fermer les fenêtres : bouton data-close ou clic sur le fond
$$('dialog').forEach((dialog) => {
  $$('[data-close]', dialog).forEach((btn) => btn.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
});


/* -------------------------------------------------
   4. CHARGEMENT ET AFFICHAGE DU JOUR
------------------------------------------------- */

async function loadDay() {
  const day = state.day;
  $$('[data-day-label]').forEach((el) => { el.textContent = dayLabel(day); });
  try {
    const [foods, water] = await Promise.all([
      api(`/foods?day=${day}`),
      api(`/water?day=${day}`),
    ]);
    if (day !== state.day) return;   // l'utilisateur a changé de jour entre-temps
    state.foods = foods;
    state.water = water;
    renderFoods();
    renderWater();
  } catch (err) {
    toast(err.message);
  }
}

function renderUser() {
  const u = state.user;
  $('[data-user-name]').textContent = u.name;
  $('[data-user-name]').title = u.name;
  renderAvatar();
  $$('[data-water-step]').forEach((el) => { el.textContent = liters(u.water_step_ml); });

  const form = $('[data-settings-form]');
  ['name', 'kcal_goal', 'water_goal_ml', 'water_step_ml'].forEach((key) => { form[key].value = u[key]; });
}

function totals() {
  return state.foods.reduce((sum, item) => {
    const n = nutrition(item);
    Object.keys(sum).forEach((key) => { sum[key] += n[key]; });
    return sum;
  }, { kcal: 0, proteins: 0, carbs: 0, fat: 0 });
}

function renderSidebar() {
  const t = totals();
  const water = state.water.reduce((s, w) => s + w.amount_ml, 0);
  $('[data-side-day]').textContent = dayLabel(state.day);
  $('[data-side-kcal]').textContent = `${round(t.kcal)} / ${state.user.kcal_goal} kcal`;
  $('[data-side-water]').textContent = `${liters(water)} / ${liters(state.user.water_goal_ml)}`;
  $('[data-side-macros]').textContent = `${round(t.proteins)} · ${round(t.carbs)} · ${round(t.fat)} g`;
}

function renderFoods() {
  const t = totals();
  const goal = state.user.kcal_goal;
  const left = goal - round(t.kcal);

  $('[data-kcal-total]').textContent = round(t.kcal);
  $('[data-kcal-goal]').textContent = goal;
  $('[data-kcal-left]').textContent = left >= 0 ? `Encore ${left} kcal` : `${-left} kcal au-dessus de l'objectif`;
  $('[data-kcal-bar]').style.width = `${Math.min(100, (t.kcal / goal) * 100)}%`;
  $('[data-kcal-bar]').classList.toggle('over', left < 0);
  $('[data-macro="proteins"]').textContent = grams(t.proteins);
  $('[data-macro="carbs"]').textContent = grams(t.carbs);
  $('[data-macro="fat"]').textContent = grams(t.fat);

  $('[data-meals]').innerHTML = MEALS.map((meal) => {
    const items = state.foods.filter((f) => f.meal === meal.id);
    const kcal = items.reduce((s, f) => s + nutrition(f).kcal, 0);
    const rows = items.map((f) => `
      <li class="entry">
        ${f.image_url ? `<img class="entry-img" src="${esc(f.image_url)}" alt="" loading="lazy">` : '<span class="entry-img"><ion-icon name="fast-food-outline"></ion-icon></span>'}
        <div class="entry-info">
          <p class="entry-name">${esc(f.name)}</p>
          <p class="entry-meta">${f.brand ? `${esc(f.brand)} · ` : ''}${grams(f.quantity_g)}</p>
        </div>
        <p class="entry-kcal">${round(nutrition(f).kcal)} kcal</p>
        <button class="icon-btn icon-btn-sm" data-food-edit="${f.id}" aria-label="Modifier la quantité"><ion-icon name="create-outline"></ion-icon></button>
        <button class="icon-btn icon-btn-sm" data-food-delete="${f.id}" aria-label="Supprimer"><ion-icon name="trash-outline"></ion-icon></button>
      </li>`).join('');

    return `
      <section class="meal card">
        <header class="meal-head">
          <div class="icon-box"><ion-icon name="${meal.icon}"></ion-icon></div>
          <h3 class="h4">${meal.label}</h3>
          <p class="meal-kcal">${round(kcal)} kcal</p>
        </header>
        ${rows ? `<ul class="entry-list">${rows}</ul>` : ''}
        <button class="add-btn" data-add-meal="${meal.id}"><ion-icon name="add"></ion-icon><span>Ajouter un aliment</span></button>
      </section>`;
  }).join('');

  renderSidebar();
}

$('[data-meals]').addEventListener('click', async (event) => {
  const add = event.target.closest('[data-add-meal]');
  const del = event.target.closest('[data-food-delete]');
  const edit = event.target.closest('[data-food-edit]');

  if (add) openFoodModal(add.dataset.addMeal);

  if (del) {
    const id = Number(del.dataset.foodDelete);
    await api(`/foods/${id}`, { method: 'DELETE' }).catch((err) => toast(err.message));
    state.foods = state.foods.filter((f) => f.id !== id);
    renderFoods();
  }

  if (edit) {
    const item = state.foods.find((f) => f.id === Number(edit.dataset.foodEdit));
    const value = prompt(`Quantité de « ${item.name} » (g)`, item.quantity_g);
    const quantity = Number(String(value ?? '').replace(',', '.'));
    if (!value || !(quantity > 0)) return;
    try {
      const updated = await api(`/foods/${item.id}`, { method: 'PATCH', body: { quantity_g: quantity } });
      Object.assign(item, updated);
      renderFoods();
    } catch (err) { toast(err.message); }
  }
});


/* -------------------------------------------------
   5. AJOUTER UN ALIMENT (recherche + code-barres)
------------------------------------------------- */

const foodModal = $('[data-food-modal]');
const searchInput = $('[data-search-input]');
const results = $('[data-results]');
const foodStatus = $('[data-food-status]');
let searchTimer;
let searchId = 0;
let found = [];
let missingBarcode = null;   // dernier code-barres introuvable : pré-rempli à la création

function showStep(step) {
  $$('[data-step]', foodModal).forEach((el) => { el.hidden = el.dataset.step !== step; });
}

function openFoodModal(mealId) {
  state.meal = mealId;
  $('[data-food-title]').textContent = `Ajouter : ${MEALS.find((m) => m.id === mealId).label}`;
  showStep('search');
  searchInput.value = '';
  results.innerHTML = '';
  foodStatus.textContent = 'Tape le nom d\'un aliment, ou scanne son code-barres.';
  foodModal.showModal();
  searchInput.focus();
}

foodModal.addEventListener('close', stopScanner);

async function search(q) {
  q = q.trim();
  const id = ++searchId;
  if (q.length < 2) { results.innerHTML = ''; return; }

  // Que des chiffres : c'est un code-barres tapé à la main
  if (/^\d{8,14}$/.test(q)) return lookupBarcode(q);

  missingBarcode = null;
  foodStatus.textContent = 'Recherche…';
  try {
    const list = await api(`/off/search?q=${encodeURIComponent(q)}`);
    if (id !== searchId) return;
    found = list;
    foodStatus.textContent = list.length ? `${list.length} résultat(s)` : 'Aucun résultat.';
    results.innerHTML = list.map((p, i) => `
      <li>
        <button class="result" data-result="${i}">
          ${p.image_url ? `<img class="entry-img" src="${esc(p.image_url)}" alt="" loading="lazy">` : '<span class="entry-img"><ion-icon name="fast-food-outline"></ion-icon></span>'}
          <span class="entry-info">
            <span class="entry-name">${esc(p.name)}</span>
            <span class="entry-meta">${p.source === 'custom' ? '<span class="tag">Ajouté sur le site</span> ' : ''}${[p.brand, p.package].filter(Boolean).map(esc).join(' · ')}</span>
          </span>
          <span class="entry-kcal">${round(p.kcal_100g)} kcal<small>/100 g</small></span>
        </button>
      </li>`).join('');
  } catch (err) {
    if (id === searchId) foodStatus.textContent = err.message;
  }
}

searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => search(searchInput.value), 450);
});

$('[data-search-form]').addEventListener('submit', (event) => {
  event.preventDefault();
  clearTimeout(searchTimer);
  search(searchInput.value);
});

results.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-result]');
  if (btn) showProduct(found[Number(btn.dataset.result)]);
});

async function lookupBarcode(code) {
  foodStatus.textContent = `Code-barres ${code}…`;
  results.innerHTML = '';
  try {
    showProduct(await api(`/off/product/${code}`));
  } catch (err) {
    missingBarcode = code;
    foodStatus.textContent = `${err.message} (${code}). Tu peux le créer avec le bouton ci-dessous.`;
  }
}

function showProduct(product) {
  state.product = product;
  const img = $('[data-product-img]');
  img.innerHTML = product.image_url
    ? `<img src="${esc(product.image_url)}" alt="">`
    : '<ion-icon name="fast-food-outline"></ion-icon>';
  $('[data-product-name]').textContent = product.name;
  $('[data-product-brand]').textContent = [product.source === 'custom' && 'Ajouté sur le site', product.brand, product.package]
    .filter(Boolean).join(' · ');
  $('[data-custom-delete]').hidden = !(product.source === 'custom' && product.created_by === state.user.id);
  $('[data-product-per100]').textContent =
    `Pour 100 g : ${round(product.kcal_100g)} kcal · P ${grams(product.proteins_100g)} · G ${grams(product.carbs_100g)} · L ${grams(product.fat_100g)}`;

  // Raccourcis de quantité : portion indiquée par le produit + valeurs courantes
  const presets = [...new Set([product.serving_g, 50, 100, 150, 200].filter(Boolean).map(round))];
  $('[data-qty-presets]').innerHTML = presets.map((g) =>
    `<button type="button" class="chip" data-qty-preset="${g}">${g} g${g === round(product.serving_g) ? ' (portion)' : ''}</button>`).join('');

  $('[data-qty]').value = round(product.serving_g || 100);
  updatePreview();
  showStep('detail');
  stopScanner();
}

function updatePreview() {
  const quantity = Number($('[data-qty]').value) || 0;
  const n = nutrition(state.product, quantity);
  $('[data-preview="kcal"]').textContent = `${round(n.kcal)} kcal`;
  $('[data-preview="proteins"]').textContent = grams(n.proteins);
  $('[data-preview="carbs"]').textContent = grams(n.carbs);
  $('[data-preview="fat"]').textContent = grams(n.fat);
}

$('[data-qty]').addEventListener('input', updatePreview);

$('[data-qty-presets]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-qty-preset]');
  if (!btn) return;
  $('[data-qty]').value = btn.dataset.qtyPreset;
  updatePreview();
});

$$('[data-back]').forEach((btn) => btn.addEventListener('click', () => showStep('search')));


/* --- Créer un aliment absent d'Open Food Facts (gardé dans notre base) --- */

const createForm = $('[data-create-form]');

$('[data-create-open]').addEventListener('click', () => {
  createForm.reset();
  $('[data-create-error]').textContent = '';
  const q = searchInput.value.trim();
  if (q && !/^\d+$/.test(q)) createForm.name.value = q;
  createForm.barcode.value = missingBarcode || (/^\d{8,14}$/.test(q) ? q : '');
  stopScanner();
  showStep('create');
  createForm.name.focus();
});

createForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(
    [...new FormData(createForm)].map(([key, value]) => [key, String(value).replace(',', '.').trim()]),
  );
  try {
    const product = await api('/custom-foods', { method: 'POST', body });
    toast(`${product.name} créé`);
    missingBarcode = null;
    showProduct(product);
  } catch (err) {
    $('[data-create-error]').textContent = err.message;
  }
});

$('[data-custom-delete]').addEventListener('click', async () => {
  const p = state.product;
  if (!confirm(`Supprimer « ${p.name} » de la base du site ? (les repas déjà notés ne changent pas)`)) return;
  try {
    await api(`/custom-foods/${p.custom_id}`, { method: 'DELETE' });
    toast(`${p.name} supprimé`);
    showStep('search');
    search(searchInput.value);
  } catch (err) { toast(err.message); }
});

$('[data-add-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const p = state.product;
  try {
    const entry = await api('/foods', {
      method: 'POST',
      body: {
        day: state.day, meal: state.meal, quantity_g: Number($('[data-qty]').value),
        barcode: p.barcode, name: p.name, brand: p.brand, image_url: p.image_url,
        kcal_100g: p.kcal_100g, proteins_100g: p.proteins_100g, carbs_100g: p.carbs_100g, fat_100g: p.fat_100g,
      },
    });
    if (entry.day === state.day) { state.foods.push(entry); renderFoods(); }
    foodModal.close();
    toast(`${p.name} ajouté`);
  } catch (err) { toast(err.message); }
});


/* --- Scanner de code-barres (caméra) : bibliothèque html5-qrcode chargée à la demande --- */

let scanner = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Impossible de charger le scanner'));
    document.head.append(s);
  });
}

async function startScanner() {
  const box = $('[data-scanner]');
  box.hidden = false;
  foodStatus.textContent = 'Vise le code-barres avec la caméra…';
  try {
    if (!window.Html5Qrcode) await loadScript('https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js');
    const F = window.Html5QrcodeSupportedFormats;
    scanner = new window.Html5Qrcode('scanner-view', {
      formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E],
      experimentalFeatures: { useBarCodeDetectorIfSupported: true },
      verbose: false,
    });
    await scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: (w, h) => ({ width: Math.min(300, w * 0.9), height: Math.min(160, h * 0.6) }) },
      (code) => { stopScanner(); lookupBarcode(code); },
    );
  } catch (err) {
    stopScanner();
    foodStatus.textContent = `Caméra indisponible : ${err.message || err}. Tape le code-barres à la main.`;
  }
}

async function stopScanner() {
  $('[data-scanner]').hidden = true;
  if (!scanner) return;
  const s = scanner;
  scanner = null;
  try { if (s.isScanning) await s.stop(); s.clear(); } catch { /* déjà arrêté */ }
}

$('[data-scan-btn]').addEventListener('click', () => (scanner ? stopScanner() : startScanner()));
$('[data-scan-stop]').addEventListener('click', stopScanner);


/* -------------------------------------------------
   6. EAU
------------------------------------------------- */

function renderWater() {
  const total = state.water.reduce((s, w) => s + w.amount_ml, 0);
  const goal = state.user.water_goal_ml;

  $('[data-water-total]').textContent = liters(total);
  $('[data-water-goal]').textContent = liters(goal);
  $('[data-water-gauge]').style.setProperty('--fill', `${Math.min(100, (total / goal) * 100)}%`);
  $('[data-water-gauge]').classList.toggle('done', total >= goal);

  $('[data-water-list]').innerHTML = state.water.length
    ? [...state.water].reverse().map((w) => `
      <li class="entry">
        <span class="entry-img"><ion-icon name="water-outline"></ion-icon></span>
        <div class="entry-info">
          <p class="entry-name">${liters(w.amount_ml)}</p>
          <p class="entry-meta">${new Date(w.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</p>
        </div>
        <button class="icon-btn icon-btn-sm" data-water-delete="${w.id}" aria-label="Supprimer"><ion-icon name="trash-outline"></ion-icon></button>
      </li>`).join('')
    : '<li class="empty">Rien pour l\'instant. Appuie sur + quand tu finis ta bouteille.</li>';

  renderSidebar();
}

$('[data-water-add]').addEventListener('click', async () => {
  try {
    const entry = await api('/water', { method: 'POST', body: { day: state.day, amount_ml: state.user.water_step_ml } });
    if (entry.day === state.day) { state.water.push(entry); renderWater(); }
  } catch (err) { toast(err.message); }
});

async function deleteWater(id) {
  try {
    await api(`/water/${id}`, { method: 'DELETE' });
    state.water = state.water.filter((w) => w.id !== id);
    renderWater();
  } catch (err) { toast(err.message); }
}

$('[data-water-undo]').addEventListener('click', () => {
  const last = state.water[state.water.length - 1];
  if (last) deleteWater(last.id);
});

$('[data-water-list]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-water-delete]');
  if (btn) deleteWater(Number(btn.dataset.waterDelete));
});


/* -------------------------------------------------
   7. RÉGLAGES
------------------------------------------------- */

$('[data-settings-form]').addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = $('[data-settings-status]');
  try {
    state.user = await api('/me', { method: 'PUT', body: Object.fromEntries(new FormData(event.target)) });
    renderUser();
    renderFoods();
    renderWater();
    status.textContent = 'Enregistré ✓';
  } catch (err) {
    status.textContent = err.message;
  }
  setTimeout(() => { status.textContent = ''; }, 3000);
});


/* --- Photo de profil : remplace le logo du panneau de gauche --- */

const LOGO = './assets/images/logo.svg';

function renderAvatar() {
  const version = state.user?.avatar_version;
  const src = version ? `/api/me/avatar?v=${version}` : LOGO;
  $$('[data-avatar], [data-avatar-preview]').forEach((img) => {
    img.src = src;
    img.closest('figure').classList.toggle('has-photo', Boolean(version));
  });
  $('[data-avatar-remove]').hidden = !version;
}

// Recadre au centre en carré 256 px et renvoie un JPEG
function resizeImage(file, size = 256) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d').drawImage(
        img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size,
      );
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Image illisible'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Image illisible')); };
    img.src = url;
  });
}

$('[data-avatar-input]').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  const status = $('[data-avatar-status]');
  status.textContent = 'Envoi…';
  try {
    const blob = await resizeImage(file);
    const response = await fetch('/api/me/avatar', {
      method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'image/jpeg' }, body: blob,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
    state.user = data;
    renderAvatar();
    status.textContent = 'Photo enregistrée ✓';
  } catch (err) {
    status.textContent = err.message;
  }
  setTimeout(() => { status.textContent = ''; }, 3000);
});

$('[data-avatar-remove]').addEventListener('click', async () => {
  try {
    state.user = await api('/me/avatar', { method: 'DELETE' });
    renderAvatar();
  } catch (err) { toast(err.message); }
});


/* -------------------------------------------------
   8. DÉMARRAGE : déjà connecté ?
------------------------------------------------- */

api('/me').then(onLogin).catch(logoutLocal);
