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
  pick: null,               // null = ajout au repas ; 'recipe' = ajout à la recette en cours d'édition
  favorites: [],
  recipes: [],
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
// Nombre saisi au clavier (virgule ou point)
const parseNum = (v) => Number(String(v ?? '').trim().replace(',', '.'));
const fmtNum = (n) => String(Math.round(n * 100) / 100).replace('.', ',');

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

// Pendant la visite d'un profil, ces appels répondent « comme » ce compte (le serveur filtre selon ce qu'il partage)
const VIEW_PATHS = /^\/(me(\/(avatar|background|badges))?$|badges$|foods\?|goal\?|weights\?|stats\?|month\?|water\?|recipes$)/;

async function api(path, { method = 'GET', body } = {}) {
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  if (state.viewAs && VIEW_PATHS.test(path)) headers['X-View-As'] = String(state.viewAs);
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers,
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
  const pages = ['journal', 'recettes', 'reglages', ...(user.show_stats ? ['statistiques'] : []),
    ...(user.combined_journal ? [] : [...(user.show_water ? ['eau'] : []), ...(user.show_weight ? ['poids'] : [])])];
  showPage(pages.includes(page) ? page : 'journal');
  if (page === 'statistiques' && user.show_stats) loadStats();
  loadDay();
  loadFavorites();
  loadRecipes();
  loadBadges();
  checkNewRecipes();
  if (user.privacy_notice) {
    // Prévenir la personne quand un admin a changé sa confidentialité
    setTimeout(() => alert(user.privacy_notice), 300);
    api('/me/privacy-notice/seen', { method: 'POST' }).catch(() => {});
  }
}

function logoutLocal() {
  if (state.viewAs) { state.viewAs = null; state.me = null; document.body.classList.remove('viewing', 'viewing-admin'); }
  $('[data-badge-row]').hidden = true;
  state.user = null;
  visitingLook = false;
  document.body.classList.add('is-guest');
  document.body.classList.remove('is-loading');
  $('[data-user-name]').textContent = 'FoodTracking';
  $('[data-profile-switch]').hidden = true;
  $('[data-user-role]').textContent = 'Suivi alimentaire';
  community.member = null;
  renderAvatar();
  renderBackground();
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
  // Clic en dehors de la boîte (sur le fond) : fermer
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    const inside = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
    if (!inside) dialog.close();
  });
});


/* -------------------------------------------------
   4. CHARGEMENT ET AFFICHAGE DU JOUR
------------------------------------------------- */

async function loadDay() {
  const day = state.day;
  $$('[data-day-label]').forEach((el) => { el.textContent = dayLabel(day); });
  try {
    const [foods, water, goal] = await Promise.allSettled([
      api(`/foods?day=${day}`),
      api(`/water?day=${day}`),
      api(`/goal?day=${day}`),   // l'objectif en vigueur ce jour-là (un changement ne touche pas le passé)
    ]);
    if (day !== state.day) return;   // l'utilisateur a changé de jour entre-temps
    // En visite, une partie peut être privée : on l'affiche comme telle au lieu d'une erreur
    if (foods.status === 'rejected' && !state.viewAs) throw foods.reason;
    state.privateFood = foods.status === 'rejected';
    state.foods = foods.status === 'fulfilled' ? foods.value : [];
    state.water = water.status === 'fulfilled' ? water.value : [];
    state.dayGoal = goal.status === 'fulfilled' ? goal.value : null;
    if (state.user.show_weight) {
      state.weights = await api(`/weights?day=${day}`).catch(() => null);
      if (day === state.day) renderWeight();
    }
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
  $('[data-profile-switch]').hidden = false;
  const ownAdmin = state.viewAs ? u.own_admin : u.is_admin;
  $('[data-user-role]').textContent = ownAdmin ? 'Administrateur' : 'Suivi alimentaire';
  $('[data-view-note]').hidden = !state.viewAs;
  $('[data-view-admin]').hidden = !(state.viewAs && state.me?.is_admin);
  renderAvatar();
  $$('[data-water-step]').forEach((el) => { el.textContent = liters(u.water_step_ml); });

  const form = $('[data-settings-form]');
  ['name', 'kcal_goal', 'water_goal_ml', 'water_step_ml'].forEach((key) => { form[key].value = u[key]; });
  ['share_food', 'share_water', 'share_recipes', 'show_stats', 'show_weight', 'show_water', 'combined_journal']
    .forEach((key) => { form[key].checked = Boolean(u[key]); });
  form.bg_mode.value = u.bg_mode || 'cover';
  form.box_color.value = u.box_color || '';
  if (u.box_color) $('[data-box-picker]').value = u.box_color;
  form.bg_dim.value = u.bg_dim ?? 40;
  renderBackground();
  $('[data-stats-nav]').hidden = !u.show_stats;
  applyLayout();
  renderApiKey();
}

// Sous-titre d'une entrée : marque · portions · grammes, ou « Ajout rapide » avec ses macros
function entryMeta(f) {
  if (f.is_quick) {
    const n = nutrition(f);
    return `<span class="tag quick-tag">Ajout rapide</span> P ${grams(n.proteins)} · G ${grams(n.carbs)} · L ${grams(n.fat)}`;
  }
  return `${f.brand ? `${esc(f.brand)} · ` : ''}${portionsText(f)}${grams(f.quantity_g)}`;
}

// Totaux d'un repas affichés dans son en-tête : calories + protéines
function mealTotals(items) {
  const t = items.reduce((sum, f) => {
    const n = nutrition(f);
    return { kcal: sum.kcal + n.kcal, proteins: sum.proteins + n.proteins };
  }, { kcal: 0, proteins: 0 });
  return `<p class="meal-kcal">${round(t.kcal)} kcal<span class="meal-prot">${grams(t.proteins)} prot.</span></p>`;
}

// « 3 portions · » si l'entrée a une portion et un nombre rond de portions
function portionsText(f) {
  const ratio = f.serving_g ? f.quantity_g / f.serving_g : 0;
  if (!ratio || Math.abs(ratio * 4 - Math.round(ratio * 4)) > 0.01) return '';
  return `${fmtNum(ratio)} portion${ratio > 1 ? 's' : ''} · `;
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
  $('[data-side-kcal]').textContent = `${round(t.kcal)} / ${dayGoal().kcal} kcal`;
  $('[data-side-water]').textContent = `${liters(water)} / ${liters(dayGoal().water_ml)}`;
  $('[data-side-macros]').textContent = `${round(t.proteins)} · ${round(t.carbs)} · ${round(t.fat)} g`;
}

// Objectif du jour affiché (avant le 1er chargement : celui du profil)
const dayGoal = () => state.dayGoal || { kcal: state.user.kcal_goal, water_ml: state.user.water_goal_ml };

function renderFoods() {
  if (state.privateFood) {
    $('[data-meals]').innerHTML = '<p class="private-box"><ion-icon name="lock-closed-outline"></ion-icon> Journal privé</p>';
    renderSidebar();
    return;
  }
  const t = totals();
  const goal = dayGoal().kcal;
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
    const rows = items.map((f) => `
      <li class="entry">
        ${f.image_url ? `<img class="entry-img" src="${esc(f.image_url)}" alt="" loading="lazy">` : `<span class="entry-img"><ion-icon name="${f.is_quick ? 'flash-outline' : 'fast-food-outline'}"></ion-icon></span>`}
        <div class="entry-info">
          <p class="entry-name">${esc(f.name)}</p>
          <p class="entry-meta">${entryMeta(f)}</p>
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
          ${mealTotals(items)}
          ${items.length ? `<button class="icon-btn icon-btn-sm" data-meal-recipe="${meal.id}" aria-label="Enregistrer ce repas en recette" title="Enregistrer en recette"><ion-icon name="book-outline"></ion-icon></button>` : ''}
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

  // Repas -> recette : ouvre l'éditeur avec les aliments du repas et leurs quantités
  const toRecipe = event.target.closest('[data-meal-recipe]');
  if (toRecipe) {
    const meal = toRecipe.dataset.mealRecipe;
    const items = state.foods.filter((f) => f.meal === meal).map((f) => ({ ...productFields(f), quantity_g: f.quantity_g }));
    const when = fromDay(state.day).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
    openRecipeEditor({ id: null, name: `${MEAL_LABELS[meal]} du ${when}`, description: '', items });
    recipeForm.name.select();
  }

  if (del) {
    const id = Number(del.dataset.foodDelete);
    await api(`/foods/${id}`, { method: 'DELETE' }).catch((err) => toast(err.message));
    state.foods = state.foods.filter((f) => f.id !== id);
    renderFoods();
  }

  if (edit) {
    const item = state.foods.find((f) => f.id === Number(edit.dataset.foodEdit));
    if (item.is_quick) openQuickEditor(item); else openEntryEditor(item);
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

const TAB_STEPS = ['search', 'favorites', 'history', 'recipes'];

function showStep(step) {
  $$('[data-step]', foodModal).forEach((el) => { el.hidden = el.dataset.step !== step; });
  // Les onglets restent visibles sur les 3 listes (pas sur les écrans détail / création)
  $('[data-tabs]').hidden = !TAB_STEPS.includes(step);
  $$('[data-tab]').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === step));
  if (step === 'favorites') renderFavoritePicks();
  if (step === 'history') loadHistory();
  if (step === 'recipes') renderRecipePicks();
  if (step !== 'search') stopScanner();
}

$$('[data-tab]').forEach((tab) => tab.addEventListener('click', () => showStep(tab.dataset.tab)));

function openFoodModal(mealId, pick = null) {
  state.meal = mealId;
  state.pick = pick;
  $('[data-food-title]').textContent = pick === 'recipe'
    ? 'Ajouter à la recette'
    : `Ajouter : ${MEALS.find((m) => m.id === mealId).label}`;
  $('[data-add-label]').textContent = pick === 'recipe' ? 'Ajouter à la recette' : 'Ajouter';
  // Pas de recette dans une recette
  $('[data-tab="recipes"]').hidden = pick === 'recipe';
  $('[data-quick-open]').hidden = pick === 'recipe';   // l'ajout rapide va au journal, pas dans une recette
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
            <span class="entry-meta">${p.source === 'custom' ? `<span class="tag">${siteTag(p)}</span> ` : ''}${[p.brand, p.package].filter(Boolean).map(esc).join(' · ')}</span>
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

// Étiquette des aliments du site : créés, ou fiches Open Food Facts corrigées
const siteTag = (p) => (p.from_off ? 'Corrigé sur le site' : 'Ajouté sur le site');

function showProduct(product) {
  // Retour vers la liste d'où vient le produit
  const current = $$('[data-step]', foodModal).find((el) => !el.hidden)?.dataset.step;
  state.backStep = TAB_STEPS.includes(current) ? current : 'search';
  state.product = product;
  renderFavButton();
  const img = $('[data-product-img]');
  img.innerHTML = product.image_url
    ? `<img src="${esc(product.image_url)}" alt="">`
    : '<ion-icon name="fast-food-outline"></ion-icon>';
  $('[data-product-name]').textContent = product.name;
  $('[data-product-brand]').textContent = [product.source === 'custom' && siteTag(product), product.brand, product.package]
    .filter(Boolean).join(' · ');
  $('[data-custom-delete]').hidden = !(product.source === 'custom' && product.created_by === state.user.id);
  // Corriger la fiche : aliments du site, ou produits Open Food Facts avec un code-barres
  $('[data-product-edit]').hidden = !(product.source === 'custom' || ((product.source === 'off' || product.source === 'entry') && product.barcode));
  $('[data-product-per100]').textContent =
    `Pour 100 g : ${round(product.kcal_100g)} kcal · P ${grams(product.proteins_100g)} · G ${grams(product.carbs_100g)} · L ${grams(product.fat_100g)}`;

  // Unité « portion » seulement si l'aliment en donne une (Open Food Facts ou fiche du site)
  const serving = hasServing(product);
  $('[data-unit-serving]').hidden = !serving;
  if (serving) setUnit('serving', 1); else setUnit('g', 100);
  showStep('detail');
  stopScanner();
}

const qtyInput = $('[data-qty]');
const hasServing = (p) => Number(p?.serving_g) > 0;
const currentUnit = () => $('[data-unit-switch] input:checked').value;

// Quantité saisie convertie en grammes
const qtyGrams = () => (currentUnit() === 'serving' ? parseNum(qtyInput.value) * state.product.serving_g : parseNum(qtyInput.value)) || 0;

function servingText(p) {
  const g = grams(p.serving_g);
  const label = String(p.serving_label || '').trim();
  // « 65 g » n'apporte rien de plus ; « 1 cookie (65 g) » oui
  return label && label.replace(/\s/g, '').toLowerCase() !== g.replace(/\s/g, '').toLowerCase() ? `${label} · ${g}` : g;
}

function setUnit(unit, value) {
  $(`[data-unit-switch] input[value="${unit}"]`).checked = true;
  qtyInput.value = fmtNum(value);
  updatePreview();
}

// Changement d'unité : on garde la même quantité réelle
$('[data-unit-switch]').addEventListener('change', () => {
  const p = state.product;
  const value = parseNum(qtyInput.value) || 0;
  if (currentUnit() === 'serving') qtyInput.value = fmtNum(value / p.serving_g);
  else qtyInput.value = fmtNum(value * p.serving_g);
  updatePreview();
});

function updatePreview() {
  const p = state.product;
  const quantity = qtyGrams();
  $('[data-qty-hint]').textContent = hasServing(p)
    ? `1 portion = ${servingText(p)}${currentUnit() === 'serving' ? ` · soit ${grams(quantity)}` : ''}`
    : '';
  const n = nutrition(p, quantity);
  $('[data-preview="kcal"]').textContent = `${round(n.kcal)} kcal`;
  $('[data-preview="proteins"]').textContent = grams(n.proteins);
  $('[data-preview="carbs"]').textContent = grams(n.carbs);
  $('[data-preview="fat"]').textContent = grams(n.fat);
}

qtyInput.addEventListener('input', updatePreview);

// Modifier une entrée du journal : même écran que l'ajout, avec g / portion
function openEntryEditor(item) {
  state.editEntry = item;
  state.pick = null;
  $('[data-food-title]').textContent = 'Modifier la quantité';
  $('[data-add-label]').textContent = 'Enregistrer';
  foodModal.showModal();
  showProduct({ ...item, source: 'entry' });
  $('[data-step="detail"] [data-back]').hidden = true;
  $('[data-fav-toggle]').hidden = true;
  const ratio = item.serving_g ? item.quantity_g / item.serving_g : 0;
  // Nombre de portions « rond » (ex. 1, 1,5, 2) : on garde l'unité portion, sinon grammes
  if (hasServing(item) && Math.abs(ratio * 4 - Math.round(ratio * 4)) < 0.01) setUnit('serving', ratio);
  else setUnit('g', item.quantity_g);
}

foodModal.addEventListener('close', () => {
  state.editEntry = null;
  state.sheetFrom = null;
  $('[data-step="detail"] [data-back]').hidden = false;
  $('[data-fav-toggle]').hidden = false;
});

$$('[data-back]').forEach((btn) => btn.addEventListener('click', () => showStep(btn.dataset.back || state.backStep || 'search')));


/* --- Créer un aliment absent d'Open Food Facts (gardé dans notre base) --- */

const createForm = $('[data-create-form]');

// Photos choisies dans le formulaire (Blob recadré), envoyées après la création
const photos = { front: null, ingredients: null, nutrition: null };

function setPhoto(slot, blob) {
  const key = slot.dataset.photoSlot;
  photos[key] = blob;
  const preview = $('[data-photo-preview]', slot);
  preview.innerHTML = blob ? `<img src="${URL.createObjectURL(blob)}" alt="">` : '<ion-icon name="image-outline"></ion-icon>';
  preview.classList.toggle('has-photo', Boolean(blob));
  $('[data-photo-remove]', slot).hidden = !blob;
}

$$('[data-photo-slot]').forEach((slot) => {
  const ratio = Number(slot.dataset.ratio) || NaN;   // vide = cadre libre
  $$('[data-photo-input]', slot).forEach((input) => input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const blob = await cropImage(file, { aspectRatio: ratio, maxSize: 1600 });
    if (blob) setPhoto(slot, blob);
  }));
  $('[data-photo-remove]', slot).addEventListener('click', () => setPhoto(slot, null));
});

function setCreateMode(food) {
  state.editFood = food;
  $('[data-create-intro]').textContent = food
    ? 'Corrige les valeurs de l\'étiquette. La fiche est mise à jour pour tous les comptes (recherche, scan, favoris). Les repas déjà notés ne changent pas.'
    : 'Recopie l\'étiquette. L\'aliment est enregistré sur le site pour tous les comptes (recherche et scan) et, si la case est cochée, envoyé à Open Food Facts.';
  $('[data-create-submit-label]').textContent = food ? 'Enregistrer la fiche' : 'Créer l\'aliment';
  $('[data-create-back]').dataset.back = food ? 'detail' : '';
  createForm.barcode.readOnly = Boolean(food?.barcode);
}

$('[data-create-open]').addEventListener('click', () => {
  setCreateMode(null);
  createForm.reset();
  $$('[data-photo-slot]').forEach((slot) => setPhoto(slot, null));
  $('[data-create-error]').textContent = '';
  $('[data-create-scan-status]').textContent = '';
  const q = searchInput.value.trim();
  if (q && !/^\d+$/.test(q)) createForm.name.value = q;
  createForm.barcode.value = missingBarcode || (/^\d{8,14}$/.test(q) ? q : '');
  $('[data-off-contrib]').hidden = !state.user.off_contrib;
  stopScanner();
  showStep('create');
  createForm.name.focus();
});

// Modifier la fiche d'un aliment : même formulaire, pré-rempli
$('[data-product-edit]').addEventListener('click', () => startSheetEdit(state.product));

// Ouvre le formulaire de fiche pré-rempli (depuis l'ajout, une entrée du journal ou l'onglet Aliments)
async function startSheetEdit(product) {
  let p = product;
  // Fiche à jour et complète (la copie d'un favori ou d'une recherche peut être partielle)
  if (p.barcode) {
    try { p = await api(`/off/product/${p.barcode}`); } catch { /* on garde la fiche affichée */ }
  }
  setCreateMode(p);
  createForm.reset();
  $$('[data-photo-slot]').forEach((slot) => setPhoto(slot, null));
  $('[data-create-error]').textContent = '';
  $('[data-create-scan-status]').textContent = '';
  const value = (v) => (v === null || v === undefined || v === '' ? '' : String(v));
  const decimal = (v) => (v === null || v === undefined || v === '' ? '' : fmtNum(Math.round(Number(v) * 100) / 100));
  createForm.name.value = value(p.name);
  createForm.brand.value = value(p.brand);
  createForm.barcode.value = value(p.barcode);
  createForm.quantity.value = value(p.package);
  createForm.serving_g.value = decimal(p.serving_g);
  createForm.categories.value = value(p.categories);
  createForm.ingredients.value = value(p.ingredients);
  NUTRI_FIELDS.forEach((key) => { createForm[key].value = decimal(p[key]); });
  $('[data-off-contrib]').hidden = !state.user.off_contrib;
  // Correction : pas d'envoi à Open Food Facts par défaut
  if (createForm.send_off) createForm.send_off.checked = false;
  if (!foodModal.open) {
    $('[data-food-title]').textContent = 'Modifier la fiche';
    foodModal.showModal();
  }
  showStep('create');
  createForm.kcal_100g.focus();
}

const NUTRI_FIELDS = ['kcal_100g', 'fat_100g', 'saturated_fat_100g', 'carbs_100g', 'sugars_100g',
  'fiber_100g', 'proteins_100g', 'salt_100g'];

function readCreateForm() {
  const data = Object.fromEntries(new FormData(createForm));
  const toNum = (v) => (String(v ?? '').trim() === '' ? null : Number(String(v).replace(',', '.')));
  const body = {
    name: data.name.trim(),
    brand: data.brand,
    barcode: data.barcode,
    quantity: data.quantity,
    categories: data.categories,
    ingredients: data.ingredients,
    serving_g: toNum(data.serving_g),
    send_off: Boolean(data.send_off) && state.user.off_contrib,
  };
  // Valeurs « pour 1 portion » : converties pour 100 g
  const factor = data.per === 'serving' ? 100 / body.serving_g : 1;
  if (data.per === 'serving' && !(body.serving_g > 0)) {
    throw new Error('Indique la portion en grammes pour convertir les valeurs pour 100 g.');
  }
  NUTRI_FIELDS.forEach((key) => {
    const value = toNum(data[key]);
    body[key] = value === null ? null : Math.round(value * factor * 100) / 100;
  });
  return body;
}

async function uploadBlob(url, blob) {
  const response = await fetch(url, {
    method: url.includes('off-photo') ? 'POST' : 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'image/jpeg' },
    body: blob,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
  return data;
}

createForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('[data-create-error]');
  const submit = $('[data-create-submit]');
  error.textContent = '';
  let body;
  try { body = readCreateForm(); } catch (err) { error.textContent = err.message; return; }
  if (body.send_off && !String(body.barcode || '').trim()) {
    error.textContent = 'Le code-barres est obligatoire pour envoyer à Open Food Facts (ou décoche la case).';
    return;
  }

  submit.disabled = true;
  const notes = [];
  try {
    const editing = state.editFood;
    let product;
    if (editing?.source === 'custom') {
      product = await api(`/custom-foods/${editing.custom_id}`, { method: 'PUT', body });
    } else if (editing) {
      // Produit Open Food Facts : on crée notre fiche corrigée, avec le même code-barres
      product = await api('/custom-foods', {
        method: 'POST',
        body: { ...body, barcode: editing.barcode, from_off: true, image_url: editing.image_url },
      });
    } else {
      product = await api('/custom-foods', { method: 'POST', body });
    }
    if (product.off) notes.push(product.off);

    // Photos : celle du produit reste sur le site, les 2 autres vont seulement à Open Food Facts
    if (photos.front) {
      try {
        product = await uploadBlob(`/api/custom-foods/${product.custom_id}/image${body.send_off ? '?off=1' : ''}`, photos.front);
        if (product.off) notes.push(product.off);
      } catch (err) { notes.push({ ok: false, message: `Photo : ${err.message}` }); }
    }
    if (body.send_off) {
      for (const field of ['ingredients', 'nutrition']) {
        if (!photos[field]) continue;
        try {
          const { off } = await uploadBlob(`/api/custom-foods/${product.custom_id}/off-photo?field=${field}`, photos[field]);
          notes.push(off);
        } catch (err) { notes.push({ ok: false, message: err.message }); }
      }
    }

    const failed = notes.filter((n) => !n.ok);
    const done = editing ? 'mis à jour' : 'créé';
    toast(failed.length
      ? `${product.name} ${done} · ${failed.map((n) => n.message).join(' · ')}`
      : `${product.name} ${done}${notes.length ? ' et envoyé à Open Food Facts ✓' : ''}`);
    missingBarcode = null;
    if (editing) {
      await loadFavorites().catch(() => {});
      if (searchInput.value.trim()) search(searchInput.value);
    }
    setCreateMode(null);
    if (editing && state.editEntry) {
      // Ouvert depuis une entrée du journal : elle reprend les valeurs corrigées
      const entry = state.editEntry;
      Object.assign(entry, await api(`/foods/${entry.id}`, { method: 'PATCH', body: { product: productFields(product) } }));
      renderFoods();
      foodModal.close();
      return;
    }
    if (editing && state.sheetFrom === 'aliments') {
      state.sheetFrom = null;
      foodModal.close();
      openFoodSheet(product);
      browseFoods();
      return;
    }
    showProduct(product);
  } catch (err) {
    error.textContent = err.message;
  } finally {
    submit.disabled = false;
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
  const quantity = Math.round(qtyGrams() * 100) / 100;
  if (!(quantity > 0)) { toast('Indique une quantité'); return; }
  if (state.editEntry) {
    const item = state.editEntry;
    try {
      Object.assign(item, await api(`/foods/${item.id}`, { method: 'PATCH', body: { quantity_g: quantity } }));
      renderFoods();
      foodModal.close();
    } catch (err) { toast(err.message); }
    return;
  }
  if (state.pick === 'recipe') {
    editor.items.push({ ...productFields(p), quantity_g: quantity });
    renderEditorItems();
    foodModal.close();
    return;
  }
  try {
    const entry = await api('/foods', {
      method: 'POST',
      body: { ...productFields(p), day: state.day, meal: state.meal, quantity_g: quantity },
    });
    if (entry.day === state.day) { state.foods.push(entry); renderFoods(); }
    foodModal.close();
    toast(`${p.name} ajouté`);
  } catch (err) { toast(err.message); }
});


/* --- Disposition : onglets séparés, ou « tout sur une page » (Réglages) ---
   Les blocs Poids et Eau sont déplacés tels quels (avec leurs boutons) dans le Journal. */

function applyLayout() {
  const u = state.user;
  if (!u) return;
  const combined = Boolean(u.combined_journal);
  $('[data-weight-nav]').hidden = !u.show_weight || combined;
  $('[data-water-nav]').hidden = combined || !u.show_water;
  $('[data-side-water-item]').hidden = !u.show_water;
  const weightPanel = $('[data-weight-panel]');
  const waterPanel = $('[data-water-panel]');
  if (combined && u.show_weight) $('[data-slot-weight]').append(weightPanel);
  else $('[data-page="poids"]').append(weightPanel);
  if (combined && u.show_water) $('[data-slot-water]').append(waterPanel);
  else $('[data-page="eau"]').append(waterPanel);
  const active = $('article.active')?.dataset.page;
  if ((active === 'eau' && (combined || !u.show_water)) || (active === 'poids' && (combined || !u.show_weight))) showPage('journal');
}


/* --- Poids --- */

const weightForm = $('[data-weight-form]');
const kg = (n) => `${String(Math.round(n * 10) / 10).replace('.', ',')}`;
const nowTime = () => new Date().toTimeString().slice(0, 5);

function renderWeight() {
  const data = state.weights;
  if (!data) return;
  if (!weightForm.time.value) weightForm.time.value = nowTime();
  $('[data-weight-last]').textContent = data.last ? kg(data.last.weight_kg) : '—';
  let delta = '&nbsp;';
  if (data.last) {
    const when = data.last.day === state.day ? `à ${data.last.time.replace(':', 'h')}` : `le ${shortDate(data.last.day)}`;
    delta = when;
    if (data.previous) {
      const d = data.last.weight_kg - data.previous.weight_kg;
      delta += ` · ${d > 0 ? '+' : d < 0 ? '−' : '±'}${kg(Math.abs(d))} kg vs la pesée d'avant`;
    }
  }
  $('[data-weight-delta]').innerHTML = esc(delta).replace('&amp;nbsp;', '&nbsp;');
  $('[data-weight-list]').innerHTML = data.entries.length
    ? [...data.entries].reverse().map((w) => `
      <li class="entry">
        <span class="entry-img"><ion-icon name="scale-outline"></ion-icon></span>
        <div class="entry-info">
          <p class="entry-name">${kg(w.weight_kg)} kg</p>
          <p class="entry-meta">${w.time.replace(':', 'h')}</p>
        </div>
        <button class="icon-btn icon-btn-sm" data-weight-delete="${w.id}" aria-label="Supprimer"><ion-icon name="trash-outline"></ion-icon></button>
      </li>`).join('')
    : '<li class="empty">Pas de pesée ce jour-là.</li>';
}

weightForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('[data-weight-error]');
  error.textContent = '';
  const weight = parseNum(weightForm.weight_kg.value);
  if (!(weight >= 20 && weight <= 400)) { error.textContent = 'Poids invalide (en kg, ex. 72,4)'; return; }
  try {
    await api('/weights', { method: 'POST', body: { day: state.day, time: weightForm.time.value || nowTime(), weight_kg: weight } });
    weightForm.weight_kg.value = '';
    weightForm.time.value = nowTime();
    state.weights = await api(`/weights?day=${state.day}`);
    renderWeight();
    toast('Pesée ajoutée');
  } catch (err) { error.textContent = err.message; }
});

$('[data-weight-list]').addEventListener('click', async (event) => {
  const btn = event.target.closest('[data-weight-delete]');
  if (!btn) return;
  try {
    await api(`/weights/${btn.dataset.weightDelete}`, { method: 'DELETE' });
    state.weights = await api(`/weights?day=${state.day}`);
    renderWeight();
  } catch (err) { toast(err.message); }
});


/* --- Ajout rapide : nom + totaux, seulement dans le journal --- */

const quickForm = $('[data-quick-form]');

function openQuick(entry = null) {
  quickForm.reset();
  $('[data-quick-error]').textContent = '';
  if (entry) {
    const n = nutrition(entry);
    quickForm.name.value = entry.name;
    quickForm.kcal.value = fmtNum(Math.round(n.kcal));
    quickForm.proteins.value = fmtNum(n.proteins);
    quickForm.carbs.value = fmtNum(n.carbs);
    quickForm.fat.value = fmtNum(n.fat);
  } else {
    const q = searchInput.value.trim();
    if (q && !/^\d+$/.test(q)) quickForm.name.value = q;
  }
  $('[data-quick-submit]').textContent = entry ? 'Enregistrer' : 'Ajouter au repas';
  $('[data-quick-back]').hidden = Boolean(entry);
  stopScanner();
  showStep('quick');
  quickForm.name.focus();
}

$('[data-quick-open]').addEventListener('click', () => openQuick());

function openQuickEditor(item) {
  state.editEntry = item;
  state.pick = null;
  $('[data-food-title]').textContent = 'Modifier l\'ajout rapide';
  foodModal.showModal();
  openQuick(item);
}

quickForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(quickForm));
  const body = { quick: true, name: data.name.trim() };
  for (const key of ['kcal', 'proteins', 'carbs', 'fat']) {
    const raw = String(data[key] ?? '').trim();
    const value = raw === '' ? 0 : parseNum(raw);
    if (!Number.isFinite(value) || value < 0) { $('[data-quick-error]').textContent = 'Valeur invalide'; return; }
    body[key] = value;
  }
  try {
    if (state.editEntry) {
      Object.assign(state.editEntry, await api(`/foods/${state.editEntry.id}`, { method: 'PATCH', body }));
      renderFoods();
      foodModal.close();
      toast('Ajout rapide modifié');
      return;
    }
    const entry = await api('/foods', { method: 'POST', body: { ...body, day: state.day, meal: state.meal } });
    if (entry.day === state.day) { state.foods.push(entry); renderFoods(); }
    foodModal.close();
    toast(`${entry.name} ajouté`);
  } catch (err) {
    $('[data-quick-error]').textContent = err.message;
  }
});


/* --- Favoris --- */

// Champs utiles d'un aliment (journal, favoris, recettes)
function productFields(p) {
  const keys = ['source', 'custom_id', 'barcode', 'name', 'brand', 'image_url', 'serving_g', 'serving_label', 'package',
    'kcal_100g', 'proteins_100g', 'carbs_100g', 'fat_100g'];
  return Object.fromEntries(keys.map((k) => [k, p[k] ?? null]));
}

// Même clé que le serveur : code-barres, sinon aliment perso, sinon nom + marque
function itemKey(p) {
  if (p.barcode) return `b:${p.barcode}`;
  if (p.custom_id) return `c:${p.custom_id}`;
  return `n:${p.name.toLowerCase()}|${(p.brand || '').toLowerCase()}`;
}

const findFavorite = (p) => state.favorites.find((f) => f.key === itemKey(p));

async function loadFavorites() {
  try { state.favorites = await api('/favorites'); } catch { state.favorites = []; }
}

function renderFavButton() {
  const fav = state.product && findFavorite(state.product);
  const btn = $('[data-fav-toggle]');
  btn.classList.toggle('active', Boolean(fav));
  btn.innerHTML = `<ion-icon name="${fav ? 'star' : 'star-outline'}"></ion-icon>`;
  btn.setAttribute('aria-label', fav ? 'Retirer des favoris' : 'Ajouter aux favoris');
}

$('[data-fav-toggle]').addEventListener('click', async () => {
  const p = state.product;
  const fav = findFavorite(p);
  try {
    if (fav) {
      await api(`/favorites/${fav.favorite_id}`, { method: 'DELETE' });
      state.favorites = state.favorites.filter((f) => f !== fav);
      toast('Retiré des favoris');
    } else {
      state.favorites.push(await api('/favorites', { method: 'POST', body: productFields(p) }));
      state.favorites.sort((a, b) => a.name.localeCompare(b.name));
      toast('Ajouté aux favoris ★');
    }
    renderFavButton();
  } catch (err) { toast(err.message); }
});

function productRow(p, attrs, extra = '') {
  return `
    <li class="result-row">
      <button class="result" ${attrs}>
        ${p.image_url ? `<img class="entry-img" src="${esc(p.image_url)}" alt="" loading="lazy">` : '<span class="entry-img"><ion-icon name="fast-food-outline"></ion-icon></span>'}
        <span class="entry-info">
          <span class="entry-name">${esc(p.name)}</span>
          <span class="entry-meta">${[p.brand, p.package].filter(Boolean).map(esc).join(' · ')}</span>
        </span>
        <span class="entry-kcal">${round(p.kcal_100g)} kcal<small>/100 g</small></span>
      </button>
      ${extra}
    </li>`;
}

function renderFavoritePicks() {
  $('[data-favorites]').innerHTML = state.favorites.length
    ? state.favorites.map((f, i) => productRow(f, `data-fav-pick="${i}"`)).join('')
    : '<li class="empty">Aucun favori. Ouvre un aliment et touche l\'étoile ★ pour l\'ajouter ici.</li>';
}

// --- Historique : derniers aliments ajoutés ---
let foodHistory = [];

async function loadHistory() {
  const list = $('[data-history]');
  if (!foodHistory.length) list.innerHTML = '<li class="empty">Chargement…</li>';
  try { foodHistory = await api('/foods/recent'); } catch (err) { list.innerHTML = `<li class="empty">${esc(err.message)}</li>`; return; }
  list.innerHTML = foodHistory.length
    ? foodHistory.map((f, i) => productRow(
      { ...f, package: `${portionsText(f)}${grams(f.quantity_g)} le ${shortDate(f.day)}` },
      `data-history-pick="${i}"`,
    )).join('')
    : '<li class="empty">Rien pour l\'instant : les aliments que tu ajoutes apparaîtront ici.</li>';
}

$('[data-history]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-history-pick]');
  if (!btn) return;
  const f = foodHistory[Number(btn.dataset.historyPick)];
  showProduct(productFields(f));
  // Reprend la dernière quantité : en portions si c'était un nombre rond de portions, sinon en grammes
  const ratio = f.serving_g ? f.quantity_g / f.serving_g : 0;
  if (hasServing(f) && Math.abs(ratio * 4 - Math.round(ratio * 4)) < 0.01) setUnit('serving', ratio);
  else setUnit('g', f.quantity_g);
});

$('[data-favorites]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-fav-pick]');
  if (btn) showProduct(state.favorites[Number(btn.dataset.favPick)]);
});


/* --- Recettes : choix dans la fenêtre d'ajout --- */

const recipeImage = (r) => (r.image_version
  ? `<img src="/api/recipes/${r.id}/image?v=${r.image_version}" alt="" loading="lazy">`
  : '<ion-icon name="restaurant-outline"></ion-icon>');

const sumKcal = (items) => items.reduce((s, i) => s + nutrition(i).kcal, 0);

// Totaux complets d'une liste d'aliments (recette)
function sumMacros(items) {
  return items.reduce((t, i) => {
    const n = nutrition(i);
    return { kcal: t.kcal + n.kcal, proteins: t.proteins + n.proteins, carbs: t.carbs + n.carbs, fat: t.fat + n.fat };
  }, { kcal: 0, proteins: 0, carbs: 0, fat: 0 });
}

// Bloc « Total » : calories + les 3 macros (même style que le résumé du Journal)
function macroTotals(items) {
  if (!items.length) return '';
  const t = sumMacros(items);
  return `
    <p class="recipe-total-title">Total de la recette</p>
    <ul class="macros macros-preview">
      <li class="macro"><span>Calories</span><strong>${round(t.kcal)} kcal</strong></li>
      <li class="macro macro-protein"><span>Protéines</span><strong>${grams(t.proteins)}</strong></li>
      <li class="macro macro-carbs"><span>Glucides</span><strong>${grams(t.carbs)}</strong></li>
      <li class="macro macro-fat"><span>Lipides</span><strong>${grams(t.fat)}</strong></li>
    </ul>`;
}

// Ligne compacte pour les cartes : kcal en gras + macros avec une pastille de couleur (le texte reste neutre)
function macroLine(items) {
  const t = sumMacros(items);
  return `<span class="card-macros"><b>${round(t.kcal)} kcal</b>`
    + `<span><i class="dot dot-protein"></i>P ${grams(t.proteins)}</span>`
    + `<span><i class="dot dot-carbs"></i>G ${grams(t.carbs)}</span>`
    + `<span><i class="dot dot-fat"></i>L ${grams(t.fat)}</span></span>`;
}

async function loadRecipes() {
  try { state.recipes = await api('/recipes'); } catch { state.recipes = []; }
  renderRecipePage();
}

function renderRecipePicks() {
  $('[data-recipe-picks]').innerHTML = state.recipes.length
    ? state.recipes.map((r, i) => `
      <li class="result-row">
        <button class="result" data-recipe-pick="${i}">
          <span class="entry-img recipe-thumb">${recipeImage(r)}</span>
          <span class="entry-info">
            <span class="entry-name">${esc(r.name)}</span>
            <span class="entry-meta">${(() => { const t = sumMacros(r.items); return `P ${grams(t.proteins)} · G ${grams(t.carbs)} · L ${grams(t.fat)}`; })()}</span>
          </span>
          <span class="entry-kcal">${round(sumKcal(r.items))} kcal</span>
        </button>
        <button class="chip quick-add" data-recipe-quick="${i}"><ion-icon name="add"></ion-icon> Ajouter</button>
      </li>`).join('')
    : '<li class="empty">Aucune recette. Crée-en une dans l\'onglet Recettes du site.</li>';
}

async function addItemsToMeal(items, label) {
  try {
    const rows = await api('/foods/batch', {
      method: 'POST',
      body: { day: state.day, meal: state.meal, items: items.map((i) => ({ ...productFields(i), quantity_g: i.quantity_g })) },
    });
    if (rows[0]?.day === state.day) { state.foods.push(...rows); renderFoods(); }
    foodModal.close();
    toast(`${label} ajouté (${rows.length} aliment${rows.length > 1 ? 's' : ''})`);
  } catch (err) { toast(err.message); }
}

let recipeDraft = null;   // copie de la recette à ajouter, quantités modifiables

$('[data-recipe-picks]').addEventListener('click', (event) => {
  const quick = event.target.closest('[data-recipe-quick]');
  const open = event.target.closest('[data-recipe-pick]');
  if (quick) {
    const r = state.recipes[Number(quick.dataset.recipeQuick)];
    addItemsToMeal(r.items, r.name);
  } else if (open) {
    const r = state.recipes[Number(open.dataset.recipePick)];
    recipeDraft = { ...r, items: r.items.map((i) => ({ ...i })) };
    $('[data-recipe-pick-img]').innerHTML = recipeImage(r);
    $('[data-recipe-pick-name]').textContent = r.name;
    renderRecipeDraft();
    showStep('recipe');
  }
});

// Lignes d'aliments avec quantité modifiable (fenêtre d'ajout ET éditeur de recette)
function qtyRows(items, prefix) {
  return items.map((i, idx) => `
    <li class="entry">
      ${i.image_url ? `<img class="entry-img" src="${esc(i.image_url)}" alt="" loading="lazy">` : '<span class="entry-img"><ion-icon name="fast-food-outline"></ion-icon></span>'}
      <div class="entry-info">
        <p class="entry-name">${esc(i.name)}</p>
        <p class="entry-meta">${round(nutrition(i).kcal)} kcal</p>
      </div>
      <label class="qty-input"><input type="text" inputmode="decimal" autocomplete="off" value="${fmtNum(i.quantity_g)}" data-${prefix}-qty="${idx}" aria-label="Quantité en grammes"><span>g</span></label>
      <button type="button" class="icon-btn icon-btn-sm" data-${prefix}-remove="${idx}" aria-label="Retirer"><ion-icon name="close"></ion-icon></button>
    </li>`).join('');
}

function renderRecipeDraft() {
  const items = recipeDraft.items;
  $('[data-recipe-pick-items]').innerHTML = items.length ? qtyRows(items, 'draft') : '<li class="empty">Plus aucun aliment.</li>';
  $('[data-recipe-pick-total]').innerHTML = macroTotals(items);
  $('[data-recipe-pick-add]').disabled = items.length === 0;
}

$('[data-recipe-pick-items]').addEventListener('input', (event) => {
  const idx = event.target.dataset.draftQty;
  if (idx === undefined) return;
  recipeDraft.items[idx].quantity_g = parseNum(event.target.value) || 0;
  event.target.closest('.entry').querySelector('.entry-meta').textContent = `${round(nutrition(recipeDraft.items[idx]).kcal)} kcal`;
  $('[data-recipe-pick-total]').innerHTML = macroTotals(recipeDraft.items.filter((i) => i.quantity_g > 0));
});

$('[data-recipe-pick-items]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-draft-remove]');
  if (!btn) return;
  recipeDraft.items.splice(Number(btn.dataset.draftRemove), 1);
  renderRecipeDraft();
});

$('[data-recipe-pick-add]').addEventListener('click', () => {
  const items = recipeDraft.items.filter((i) => i.quantity_g > 0);
  if (items.length) addItemsToMeal(items, recipeDraft.name);
});


/* --- Page Recettes : liste + éditeur --- */

// Après une modification par un admin : rafraîchir les listes où la recette apparaît
function refreshRecipeLists() {
  loadRecipes();
  if (recipeFilter.tab === 'community') loadCommunityRecipes(true);
  if (community.member) loadMemberRecipes();
}

const recipeModal = $('[data-recipe-modal]');
const recipeForm = $('[data-recipe-form]');
const editor = { id: null, items: [], tags: [], image_version: null, photoBlob: null, removePhoto: false };

// Tags de recette (mêmes identifiants que le serveur)
const RECIPE_TAGS = [
  { id: 'breakfast', label: 'Petit-déj' },
  { id: 'lunch', label: 'Déjeuner' },
  { id: 'dinner', label: 'Dîner' },
  { id: 'snack', label: 'Collation' },
  { id: 'dessert', label: 'Dessert' },
  { id: 'veggie', label: 'Végétarien' },
  { id: 'quick', label: 'Rapide' },
  { id: 'protein', label: 'Protéiné' },
  { id: 'light', label: 'Léger' },
];
const TAG_LABEL = Object.fromEntries(RECIPE_TAGS.map((t) => [t.id, t.label]));
const recipeFilter = { tab: 'mine', q: '', tag: null };
const normalize = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const tagsLine = (tags) => (tags?.length ? `<span class="recipe-tags">${tags.map((t) => `<span>${esc(TAG_LABEL[t] || t)}</span>`).join('')}</span>` : '');

function recipeCard(r, attr, extra = '') {
  return `
    <li>
      <button class="recipe-card" ${attr}>
        <figure class="recipe-card-img">${recipeImage(r)}</figure>
        <span class="recipe-card-body">
          <span class="h4 recipe-card-title">${esc(r.name)}</span>
          <span class="entry-meta">${extra}${r.items.length} aliment${r.items.length > 1 ? 's' : ''}</span>
          ${macroLine(r.items)}
          ${tagsLine(r.tags)}
        </span>
      </button>
    </li>`;
}

// Filtre « Mes recettes » côté site : texte (nom ou aliment, sans accents) + tag
function matchRecipe(r) {
  if (recipeFilter.tag && !(r.tags || []).includes(recipeFilter.tag)) return false;
  if (!recipeFilter.q) return true;
  const q = normalize(recipeFilter.q);
  return normalize(r.name).includes(q) || r.items.some((i) => normalize(i.name).includes(q));
}

function renderRecipePage() {
  const list = state.recipes.map((r, i) => ({ r, i })).filter(({ r }) => matchRecipe(r));
  $('[data-recipe-list]').innerHTML = list.length
    ? list.map(({ r, i }) => recipeCard(r, `data-recipe-edit="${i}"`)).join('')
    : `<li class="empty">${state.recipes.length ? 'Aucune recette ne correspond.' : 'Pas encore de recette.'}</li>`;
}

// --- Onglets + recherche + tags de la page Recettes ---
function renderTagFilters() {
  $('[data-tag-filters]').innerHTML = [{ id: '', label: 'Tous' }, ...RECIPE_TAGS].map((t) => `
    <button type="button" class="chip${(recipeFilter.tag || '') === t.id ? ' active' : ''}" data-tag-filter="${t.id}"
      aria-pressed="${(recipeFilter.tag || '') === t.id}">${t.label}</button>`).join('');
}

function refreshRecipes() {
  if (recipeFilter.tab === 'mine') renderRecipePage();
  else loadCommunityRecipes(true);
}

// --- Point rouge « nouvelles recettes » : vérifié à l'ouverture, toutes les 2 min et au retour sur l'onglet du navigateur ---
async function checkNewRecipes() {
  if (!state.user) return;
  try {
    const { unread } = await api('/community/recipes/unread');
    // Déjà sur l'onglet Communauté : rien à signaler, on marque comme vu
    const onCommunity = recipeFilter.tab === 'community' && $('[data-page="recettes"]').classList.contains('active');
    if (unread && onCommunity) { markRecipesSeen(); return; }
    $$('[data-recipes-dot]').forEach((dot) => { dot.hidden = !unread; });
  } catch { /* pas grave */ }
}

function markRecipesSeen() {
  $$('[data-recipes-dot]').forEach((dot) => { dot.hidden = true; });
  api('/community/recipes/seen', { method: 'POST' }).catch(() => {});
}

setInterval(checkNewRecipes, 120000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkNewRecipes(); });

$$('[data-recipes-tab]').forEach((tab) => tab.addEventListener('click', () => {
  recipeFilter.tab = tab.dataset.recipesTab;
  if (recipeFilter.tab === 'community') markRecipesSeen();
  $$('[data-recipes-tab]').forEach((t) => t.classList.toggle('active', t === tab));
  $$('[data-recipes-panel]').forEach((p) => { p.hidden = p.dataset.recipesPanel !== recipeFilter.tab; });
  refreshRecipes();
}));

$('[data-tag-filters]').addEventListener('click', (event) => {
  const chip = event.target.closest('[data-tag-filter]');
  if (!chip) return;
  recipeFilter.tag = chip.dataset.tagFilter || null;
  renderTagFilters();
  refreshRecipes();
});

let recipeSearchTimer;
$('[data-recipe-search]').addEventListener('input', (event) => {
  clearTimeout(recipeSearchTimer);
  recipeSearchTimer = setTimeout(() => { recipeFilter.q = event.target.value.trim(); refreshRecipes(); }, 300);
});
$('[data-recipe-search-form]').addEventListener('submit', (event) => event.preventDefault());

// --- Recettes de la communauté (24 par page, « Voir plus ») ---
const communityRecipes = { list: [], offset: 0, loading: 0 };

async function loadCommunityRecipes(reset = false) {
  if (reset) { communityRecipes.list = []; communityRecipes.offset = 0; }
  const ticket = ++communityRecipes.loading;
  const params = new URLSearchParams({ offset: communityRecipes.offset });
  if (recipeFilter.q) params.set('q', recipeFilter.q);
  if (recipeFilter.tag) params.set('tag', recipeFilter.tag);
  try {
    const data = await api(`/community/recipes?${params}`);
    if (ticket !== communityRecipes.loading) return;   // une recherche plus récente a été lancée
    communityRecipes.list.push(...data.recipes);
    communityRecipes.offset += data.recipes.length;
    $('[data-community-recipes]').innerHTML = communityRecipes.list.length
      ? communityRecipes.list.map((r, i) => recipeCard(r, `data-community-recipe="${i}"`, `${esc(r.author.name)} · `)).join('')
      : '<li class="empty">Aucune recette partagée ne correspond.</li>';
    $('[data-community-more]').hidden = !data.more;
  } catch (err) { toast(err.message); }
}

$('[data-community-more]').addEventListener('click', () => loadCommunityRecipes());

$('[data-community-recipes]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-community-recipe]');
  if (!btn) return;
  const r = communityRecipes.list[Number(btn.dataset.communityRecipe)];
  openRecipeView(r, r.author.name);
});

renderTagFilters();

// --- Tags dans l'éditeur ---
function renderEditorTags() {
  $('[data-recipe-tags]').innerHTML = RECIPE_TAGS.map((t) => `
    <button type="button" class="chip${editor.tags.includes(t.id) ? ' active' : ''}" data-recipe-tag="${t.id}"
      aria-pressed="${editor.tags.includes(t.id)}">${t.label}</button>`).join('');
}

$('[data-recipe-tags]').addEventListener('click', (event) => {
  const chip = event.target.closest('[data-recipe-tag]');
  if (!chip) return;
  const id = chip.dataset.recipeTag;
  editor.tags = editor.tags.includes(id) ? editor.tags.filter((t) => t !== id) : [...editor.tags, id];
  renderEditorTags();
});

function setEditorPhoto(src) {
  $('[data-recipe-photo]').innerHTML = src ? `<img src="${src}" alt="">` : '<ion-icon name="image-outline"></ion-icon>';
  $('[data-recipe-photo-remove]').hidden = !src;
}

function openRecipeEditor(recipe = null) {
  editor.id = recipe?.id ?? null;
  editor.items = recipe ? recipe.items.map((i) => ({ ...i })) : [];
  editor.tags = [...(recipe?.tags || [])];
  renderEditorTags();
  editor.image_version = recipe?.image_version ?? null;
  editor.photoBlob = null;
  editor.removePhoto = false;
  recipeForm.reset();
  recipeForm.name.value = recipe?.name ?? '';
  recipeForm.description.value = recipe?.description ?? '';
  $('[data-recipe-title]').textContent = editor.id ? 'Modifier la recette' : 'Nouvelle recette';
  $('[data-recipe-delete]').hidden = !editor.id;
  $('[data-recipe-error]').textContent = '';
  setEditorPhoto(editor.image_version ? `/api/recipes/${editor.id}/image?v=${editor.image_version}` : null);
  renderEditorItems();
  recipeModal.showModal();
}

function renderEditorItems() {
  $('[data-recipe-items]').innerHTML = editor.items.length
    ? qtyRows(editor.items, 'edit')
    : '<li class="empty">Ajoute les aliments de la recette avec leur quantité.</li>';
  $('[data-recipe-total]').innerHTML = macroTotals(editor.items.filter((i) => i.quantity_g > 0));
}

$('[data-recipe-new]').addEventListener('click', () => openRecipeEditor());

$('[data-recipe-list]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-recipe-edit]');
  if (!btn) return;
  const r = state.recipes[Number(btn.dataset.recipeEdit)];
  // En visite : fiche en lecture (copie possible), pas l'éditeur
  if (state.viewAs) openRecipeView(r, state.user.name); else openRecipeEditor(r);
});

$('[data-recipe-add-food]').addEventListener('click', () => openFoodModal(state.meal || 'lunch', 'recipe'));

$('[data-recipe-items]').addEventListener('input', (event) => {
  const idx = event.target.dataset.editQty;
  if (idx === undefined) return;
  editor.items[idx].quantity_g = parseNum(event.target.value) || 0;
  event.target.closest('.entry').querySelector('.entry-meta').textContent = `${round(nutrition(editor.items[idx]).kcal)} kcal`;
  $('[data-recipe-total]').innerHTML = macroTotals(editor.items.filter((i) => i.quantity_g > 0));
});

$('[data-recipe-items]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-edit-remove]');
  if (!btn) return;
  editor.items.splice(Number(btn.dataset.editRemove), 1);
  renderEditorItems();
});

$('[data-recipe-photo-input]').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const blob = await cropImage(file, { aspectRatio: 4 / 3, maxSize: 800 });
    if (!blob) return;
    editor.photoBlob = blob;
    editor.removePhoto = false;
    setEditorPhoto(URL.createObjectURL(editor.photoBlob));
  } catch (err) { toast(err.message); }
});

$('[data-recipe-photo-remove]').addEventListener('click', () => {
  editor.photoBlob = null;
  editor.removePhoto = Boolean(editor.image_version);
  setEditorPhoto(null);
});

recipeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('[data-recipe-error]');
  const items = editor.items.filter((i) => i.quantity_g > 0);
  if (!items.length) { error.textContent = 'Ajoute au moins un aliment.'; return; }
  try {
    const body = { name: recipeForm.name.value, description: recipeForm.description.value, tags: editor.tags, items: items.map((i) => ({ ...productFields(i), quantity_g: i.quantity_g })) };
    const saved = editor.id
      ? await api(`/recipes/${editor.id}`, { method: 'PUT', body })
      : await api('/recipes', { method: 'POST', body });

    if (editor.photoBlob) {
      const response = await fetch(`/api/recipes/${saved.id}/image`, {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'image/jpeg' }, body: editor.photoBlob,
      });
      if (!response.ok) toast('Recette enregistrée, mais la photo a échoué');
    } else if (editor.removePhoto) {
      await api(`/recipes/${saved.id}/image`, { method: 'DELETE' });
    }
    recipeModal.close();
    toast(`Recette « ${saved.name} » enregistrée`);
    refreshRecipeLists();
  } catch (err) {
    error.textContent = err.message;
  }
});

$('[data-recipe-delete]').addEventListener('click', async () => {
  if (!confirm('Supprimer cette recette ? (les repas déjà notés ne changent pas)')) return;
  try {
    await api(`/recipes/${editor.id}`, { method: 'DELETE' });
    recipeModal.close();
    toast('Recette supprimée');
    refreshRecipeLists();
  } catch (err) { toast(err.message); }
});


/* --- Scanner de code-barres ---
   La caméra est ouverte directement au clic (exigence de Safari iOS).
   Lecture : BarcodeDetector du navigateur s'il existe (Chrome Android), sinon ZXing chargé à la demande.
   Secours : « photo du code-barres » (appareil photo du téléphone), lue de la même façon. */

const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
const scan = { stream: null, timer: null };
let readerPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Impossible de charger le module (connexion ?)'));
    document.head.append(s);
  });
}

// Les essais tournent à chaque image : zone lue, agrandissement, contraste, méthode noir et blanc.
// Mesuré sur des codes petits / lointains / flous : le renfort de contraste est ce qui aide le plus.
const SCAN_PASSES = [
  { zone: [0.075, 0.25, 0.85, 0.5], scale: 1, contrast: 1.8, bin: 'H' },   // bande du cadre de visée
  { zone: [0, 0, 1, 1], scale: 2, contrast: 2.5, bin: 'H', bright: 1.1 },   // image entière agrandie (codes flous)
  { zone: [0.15, 0.35, 0.7, 0.3], scale: 2, contrast: 1.8, bin: 'G' },     // centre serré (codes petits)
  { zone: [0.075, 0.25, 0.85, 0.5], scale: 2, contrast: 2.5, bin: 'G', bright: 1.1 },
  { zone: [0, 0, 1, 1], scale: 1, contrast: 1.8, bin: 'H' },
  { zone: [0.15, 0.35, 0.7, 0.3], scale: 3, contrast: 2.5, bin: 'H', bright: 1.1 },
];

// Dessine la zone voulue, en niveaux de gris et contraste renforcé (fait à la main : marche sur tous les navigateurs)
function prepareFrame(source, pass, canvas, ctx) {
  const w = source.videoWidth || source.naturalWidth || source.width;
  const h = source.videoHeight || source.naturalHeight || source.height;
  if (!w || !h) return false;
  const [zx, zy, zw, zh] = pass.zone;
  const sw = w * zw;
  const sh = h * zh;
  const scale = Math.min(pass.scale, 2600 / sw);
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(source, w * zx, h * zy, sw, sh, 0, 0, canvas.width, canvas.height);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const k = pass.contrast;
  const b = pass.bright || 1;   // éclaircit un peu après le contraste
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
    const v = Math.max(0, Math.min(255, ((l - 128) * k + 128) * b));
    d[i] = v; d[i + 1] = v; d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return true;
}

// Renvoie une fonction read(source, attempt) -> code | null (source = <video>, <img> ou <canvas>)
function getBarcodeReader() {
  if (!readerPromise) {
    readerPromise = (async () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      if ('BarcodeDetector' in window) {
        try {
          const supported = await window.BarcodeDetector.getSupportedFormats();
          const formats = BARCODE_FORMATS.filter((f) => supported.includes(f));
          if (formats.length) {
            const detector = new window.BarcodeDetector({ formats });
            // Détecteur du navigateur (Android) : image brute une fois sur deux, image renforcée sinon ;
            // s'il y a plusieurs codes, on prend le plus grand (le plus proche)
            return async (source, attempt = 0) => {
              let input = source;
              if (attempt % 2 === 1 && prepareFrame(source, SCAN_PASSES[(attempt >> 1) % SCAN_PASSES.length], canvas, ctx)) input = canvas;
              const found = await detector.detect(input);
              if (!found.length) return null;
              found.sort((a, b2) => (b2.boundingBox?.width || 0) - (a.boundingBox?.width || 0));
              return found[0].rawValue || null;
            };
          }
        } catch { /* on passe à ZXing */ }
      }

      if (!window.ZXing) await loadScript('https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js');
      const Z = window.ZXing;
      const reader = new Z.MultiFormatReader();
      reader.setHints(new Map([
        [Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]],
        [Z.DecodeHintType.TRY_HARDER, true],
      ]));
      return async (source, attempt = 0) => {
        const pass = SCAN_PASSES[attempt % SCAN_PASSES.length];
        if (!prepareFrame(source, pass, canvas, ctx)) return null;
        const lum = new Z.HTMLCanvasElementLuminanceSource(canvas);
        const binarizer = pass.bin === 'H' ? new Z.HybridBinarizer(lum) : new Z.GlobalHistogramBinarizer(lum);
        try {
          return reader.decode(new Z.BinaryBitmap(binarizer)).getText();
        } catch {
          return null;   // rien trouvé sur cette image
        } finally {
          reader.reset();
        }
      };
    })().catch((err) => { readerPromise = null; throw err; });
  }
  return readerPromise;
}

function cameraError(err) {
  if (!window.isSecureContext) return 'La caméra demande une connexion sécurisée (https).';
  if (err?.name === 'NotAllowedError') return 'Accès à la caméra refusé : autorise-le pour ce site dans les réglages du navigateur, ou utilise le bouton photo.';
  if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') return 'Aucune caméra trouvée : utilise le bouton photo ou tape le code.';
  if (err?.name === 'NotReadableError') return 'La caméra est déjà utilisée par une autre app.';
  return `Caméra indisponible (${err?.message || err}) : utilise le bouton photo ou tape le code.`;
}

// Ouvre la caméra dans la zone .scanner qui contient viewId ; appelle onCode(code) dès qu'un code est lu
async function startScanner(viewId, statusEl, onCode) {
  stopScanner();
  if (!navigator.mediaDevices?.getUserMedia) {
    statusEl.textContent = cameraError(new Error('caméra non prise en charge par ce navigateur'));
    return;
  }
  statusEl.textContent = 'Ouverture de la caméra…';
  // Premier appel async du clic : la caméra est demandée tout de suite
  const streamPromise = navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  let stream;
  try {
    stream = await streamPromise;
  } catch (err) {
    statusEl.textContent = cameraError(err);
    return;
  }

  const view = document.getElementById(viewId);
  const box = view.closest('[data-scanner]');
  view.innerHTML = '<video playsinline muted autoplay></video><span class="scan-frame"></span>';
  const video = view.querySelector('video');
  video.srcObject = stream;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  scan.stream = stream;
  await video.play().catch(() => {});
  tuneCamera(stream);
  statusEl.textContent = 'Vise le code-barres dans le cadre…';

  let read;
  try {
    read = await getBarcodeReader();
  } catch (err) {
    stopScanner();
    statusEl.textContent = `${err.message} : utilise le bouton photo ou tape le code.`;
    return;
  }

  let attempt = 0;
  let last = { code: null, at: 0 };
  const tick = async () => {
    if (scan.stream !== stream) return;   // arrêté entre-temps
    let code = null;
    if (video.readyState >= 2) { try { code = await read(video, attempt); } catch { /* image suivante */ } }
    attempt += 1;
    if (scan.stream !== stream) return;
    if (code && validBarcode(code)) {
      const now = Date.now();
      if (code === last.code && now - last.at < 4000) {
        if (navigator.vibrate) navigator.vibrate(80);
        stopScanner();
        statusEl.textContent = '';
        onCode(code);
        return;
      }
      last = { code, at: now };
      attempt -= 1;                        // on confirme avec la même méthode, qui vient de marcher
      scan.timer = setTimeout(tick, 60);   // sur l'image suivante
      return;
    }
    scan.timer = setTimeout(tick, 120);
  };
  tick();
}

// Réglages de la caméra quand le téléphone les propose : mise au point continue et léger zoom
// (les gros capteurs des téléphones récents font mal la mise au point de près : zoomer laisse reculer)
async function tuneCamera(stream) {
  const track = stream.getVideoTracks()[0];
  if (!track?.getCapabilities) return;
  const caps = track.getCapabilities();
  const advanced = [];
  if (caps.focusMode?.includes('continuous')) advanced.push({ focusMode: 'continuous' });
  if (caps.zoom && caps.zoom.max >= 1.5) advanced.push({ zoom: Math.min(caps.zoom.max, 1.5) });
  for (const constraint of advanced) {
    try { await track.applyConstraints({ advanced: [constraint] }); } catch { /* réglage refusé : tant pis */ }
  }
}

// Un code n'est validé que s'il est lu 2 fois de suite à l'identique (évite les faux codes
// quand le code est flou ou lu à moitié) ; EAN-13 / EAN-8 / UPC vérifiés par leur chiffre de contrôle.
function validBarcode(code) {
  if (!/^\d{6,14}$/.test(code)) return false;
  if (code.length !== 12 && code.length !== 13) return true;   // EAN-8 / UPC-E : la double lecture suffit
  const digits = code.split('').map(Number);
  const check = digits.pop();
  const sum = digits.reverse().reduce((t, d, i) => t + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

function stopScanner() {
  clearTimeout(scan.timer);
  if (scan.stream) scan.stream.getTracks().forEach((t) => t.stop());
  scan.stream = null;
  $$('[data-scanner]').forEach((box) => {
    box.hidden = true;
    box.querySelector('.scanner-view').innerHTML = '';
  });
}

// Lit un code-barres sur une photo (secours si la caméra en direct ne marche pas)
async function readBarcodeFromFile(file) {
  const read = await getBarcodeReader();
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    // Sur une photo on peut prendre le temps : toutes les zones, avec les 2 méthodes
    for (let attempt = 0; attempt < SCAN_PASSES.length * 2; attempt += 1) {
      const code = await read(img, attempt);
      if (code && validBarcode(code)) return code;
    }
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Formulaire « créer un aliment » : le code lu remplit le champ
async function fillCreateBarcode(code) {
  const status = $('[data-create-scan-status]');
  createForm.barcode.value = code;
  status.textContent = '';
  // Déjà connu (Open Food Facts ou site) ? On le propose directement au lieu d'un doublon
  try {
    const product = await api(`/off/product/${code}`);
    toast('Ce produit existe déjà : le voici');
    showProduct(product);
  } catch {
    toast(`Code-barres ${code} ajouté`);
  }
}

$('[data-scan-btn]').addEventListener('click', () => (
  scan.stream ? stopScanner() : startScanner('scanner-view', foodStatus, lookupBarcode)
));

$('[data-create-scan-btn]').addEventListener('click', () => (
  scan.stream ? stopScanner() : startScanner('create-scanner-view', $('[data-create-scan-status]'), fillCreateBarcode)
));

$$('[data-scan-stop]').forEach((btn) => btn.addEventListener('click', stopScanner));

$$('[data-scan-photo]').forEach((input) => input.addEventListener('change', async () => {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  const target = input.dataset.scanPhoto;
  const status = target === 'create' ? $('[data-create-scan-status]') : foodStatus;
  stopScanner();
  status.textContent = 'Lecture du code-barres…';
  try {
    const code = await readBarcodeFromFile(file);
    if (!code) {
      status.textContent = 'Aucun code-barres lu : reprends la photo de plus près, bien nette et à plat.';
      return;
    }
    status.textContent = '';
    if (target === 'create') fillCreateBarcode(code); else lookupBarcode(code);
  } catch (err) {
    status.textContent = err.message;
  }
}));


/* -------------------------------------------------
   6. EAU
------------------------------------------------- */

function renderWater() {
  const total = state.water.reduce((s, w) => s + w.amount_ml, 0);
  const goal = dayGoal().water_ml;

  const fill = `${Math.min(100, (total / goal) * 100)}%`;
  $$('[data-water-total]').forEach((el) => { el.textContent = liters(total); });
  $$('[data-water-goal]').forEach((el) => { el.textContent = liters(goal); });
  $('[data-water-gauge]').style.setProperty('--fill', fill);
  $('[data-water-gauge]').classList.toggle('done', total >= goal);
  // Version compacte : barre + résumé « 3 ajouts · dernier à 18h37 »
  const card = $('[data-water-panel] .water');
  card.style.setProperty('--fill', fill);
  card.classList.toggle('done', total >= goal);
  const lastAdd = state.water[state.water.length - 1];
  $('[data-water-last]').textContent = lastAdd
    ? `${state.water.length} ajout${state.water.length > 1 ? 's' : ''} · dernier à ${new Date(lastAdd.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h')}`
    : 'Rien de bu pour l\'instant';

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
    const form = event.target;
    const body = Object.fromEntries(new FormData(form));
    // Cases décochées : absentes du formulaire, on les envoie quand même à false
    ['share_food', 'share_water', 'share_recipes', 'show_stats', 'show_weight', 'show_water', 'combined_journal']
      .forEach((key) => { body[key] = form[key].checked; });
    body.today = toDay(new Date());   // le nouvel objectif vaut à partir d'aujourd'hui
    state.user = await api('/me', { method: 'PUT', body });
    renderUser();
    state.dayGoal = await api(`/goal?day=${state.day}`).catch(() => null);
    loadDay();   // recharge le jour (pesées si le suivi du poids vient d'être activé)
    renderFoods();
    renderWater();
    status.textContent = 'Enregistré ✓';
  } catch (err) {
    status.textContent = err.message;
  }
  setTimeout(() => { status.textContent = ''; }, 3000);
});


/* --- Calculer son objectif de calories (Réglages) ---
   Mifflin-St Jeor : 10 × poids + 6,25 × taille − 5 × âge + 5 (homme) ou − 161 (femme),
   × niveau d'activité, puis −500 kcal pour perdre ou +300 kcal pour prendre du muscle. */

const calcModal = $('[data-kcal-calc]');
const calcForm = $('[data-calc-form]');
const CALC_STORE = 'ft-calc';   // valeurs gardées sur cet appareil seulement

function calcKcal() {
  const d = Object.fromEntries(new FormData(calcForm));
  const age = parseNum(d.age);
  const weight = parseNum(d.weight);
  const height = parseNum(d.height);
  const ok = age >= 12 && age <= 100 && weight >= 30 && weight <= 300 && height >= 120 && height <= 230;
  $('[data-calc-result]').hidden = !ok;
  $('[data-calc-apply]').disabled = !ok;
  if (!ok) return null;
  const bmr = 10 * weight + 6.25 * height - 5 * age + (d.sex === 'f' ? -161 : 5);
  const tdee = bmr * Number(d.activity);
  const adjust = Number(d.goal);
  // Plancher de sécurité : on ne descend pas sous 1 200 (femme) / 1 500 (homme) kcal
  const floor = d.sex === 'f' ? 1200 : 1500;
  const total = Math.max(floor, Math.round((tdee + adjust) / 10) * 10);
  $('[data-calc-total]').textContent = nf(total);
  $('[data-calc-bmr]').textContent = `${nf(bmr)} kcal`;
  $('[data-calc-tdee]').textContent = `${nf(tdee)} kcal`;
  $('[data-calc-adjust]').textContent = adjust ? `${adjust > 0 ? '+' : '−'}${nf(Math.abs(adjust))} kcal` : 'aucun';
  $('[data-calc-note]').textContent = total === floor && tdee + adjust < floor
    ? `Ramené à ${nf(floor)} kcal : descendre plus bas n'est pas conseillé sans suivi médical.`
    : adjust < 0 ? 'Environ −0,5 kg par semaine.' : adjust > 0 ? 'Léger surplus pour limiter la prise de gras.' : '';
  localStorage.setItem(CALC_STORE, JSON.stringify(d));
  return total;
}

$$('[data-kcal-calc-open]').forEach((btn) => btn.addEventListener('click', () => {
  calcForm.reset();
  try {
    const saved = JSON.parse(localStorage.getItem(CALC_STORE) || '{}');
    Object.entries(saved).forEach(([key, value]) => {
      const field = calcForm.elements[key];
      if (!field) return;
      if (field instanceof RadioNodeList) { const r = [...field].find((el) => el.value === value); if (r) r.checked = true; } else field.value = value;
    });
  } catch { /* rien de sauvegardé */ }
  calcKcal();
  calcModal.showModal();
}));

calcForm.addEventListener('input', calcKcal);
calcForm.addEventListener('change', calcKcal);

calcForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const total = calcKcal();
  if (!total) return;
  const settings = $('[data-settings-form]');
  settings.kcal_goal.value = total;
  calcModal.close();
  settings.requestSubmit();   // enregistre tout de suite
  toast(`Objectif réglé sur ${nf(total)} kcal / jour`);
});


/* --- Clé API (Réglages) --- */

function renderApiKey(newKey = null) {
  const k = state.user.api_key;
  const fmt = (d) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  $('[data-api-key-status]').innerHTML = k
    ? `Clé active <code>${esc(k.prefix)}</code> · créée le ${fmt(k.created_at)}${k.used_at ? ` · dernière utilisation le ${fmt(k.used_at)}` : ' · jamais utilisée'}`
    : 'Aucune clé.';
  $('[data-api-key-new]').hidden = !newKey;
  $('[data-api-key-copy]').hidden = !newKey;
  $('[data-api-key-value]').textContent = newKey || '';
  $('[data-api-key-revoke]').hidden = !k;
  $('[data-api-key-generate] span').textContent = k ? 'Nouvelle clé' : 'Générer une clé';
  $('[data-api-base]').textContent = location.origin;
}

$('[data-api-key-generate]').addEventListener('click', async () => {
  if (state.user.api_key && !confirm('Créer une nouvelle clé ? L\'ancienne cessera de fonctionner.')) return;
  try {
    const { key, user } = await api('/me/api-key', { method: 'POST' });
    state.user = user;
    renderApiKey(key);
  } catch (err) { toast(err.message); }
});

$('[data-api-key-copy]').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('[data-api-key-value]').textContent);
    toast('Clé copiée');
  } catch { toast('Copie impossible : sélectionne la clé à la main'); }
});

$('[data-api-key-revoke]').addEventListener('click', async () => {
  if (!confirm('Révoquer la clé ? Les outils qui l\'utilisent ne pourront plus lire tes données.')) return;
  try {
    state.user = await api('/me/api-key', { method: 'DELETE' });
    renderApiKey();
    toast('Clé révoquée');
  } catch (err) { toast(err.message); }
});


/* --- Recadrage de photo (Cropper.js chargé à la demande) --- */

const cropModal = $('[data-crop-modal]');
let cropperReady = null;

function loadCropper() {
  if (!cropperReady) {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'https://unpkg.com/cropperjs@1.6.2/dist/cropper.min.css';
    document.head.append(css);
    cropperReady = loadScript('https://unpkg.com/cropperjs@1.6.2/dist/cropper.min.js')
      .catch((err) => { cropperReady = null; throw err; });
  }
  return cropperReady;
}

// Ouvre la fenêtre de recadrage ; renvoie un JPEG (Blob) ou null si annulé
async function cropImage(file, { aspectRatio = NaN, maxSize = 1200 } = {}) {
  try {
    await loadCropper();
  } catch {
    toast('Outil de recadrage indisponible : photo gardée telle quelle');
    return resizeImage(file, Math.min(maxSize, 1024), Number.isNaN(aspectRatio) ? null : aspectRatio);
  }
  const img = $('[data-crop-img]');
  const url = URL.createObjectURL(file);
  img.src = url;
  await img.decode().catch(() => {});
  cropModal.showModal();

  const cropper = new window.Cropper(img, {
    aspectRatio,
    viewMode: 1,
    dragMode: 'move',
    autoCropArea: 0.9,
    background: false,
    responsive: true,
    toggleDragModeOnDblclick: false,
  });

  return new Promise((resolve) => {
    const ctrl = new AbortController();
    let done = false;
    const finish = (blob) => {
      if (done) return;
      done = true;
      ctrl.abort();
      cropper.destroy();
      URL.revokeObjectURL(url);
      if (cropModal.open) cropModal.close();
      resolve(blob);
    };
    const opts = { signal: ctrl.signal };
    $('[data-crop-ok]').addEventListener('click', () => {
      const canvas = cropper.getCroppedCanvas({
        maxWidth: maxSize, maxHeight: maxSize, fillColor: '#fff', imageSmoothingQuality: 'high',
      });
      if (!canvas) { finish(null); return; }
      canvas.toBlob((blob) => finish(blob), 'image/jpeg', 0.88);
    }, opts);
    $$('[data-crop-cancel]').forEach((btn) => btn.addEventListener('click', () => finish(null), opts));
    $('[data-crop-rotate]').addEventListener('click', () => cropper.rotate(90), opts);
    $('[data-crop-reset]').addEventListener('click', () => cropper.reset(), opts);
    cropModal.addEventListener('close', () => finish(null), opts);   // Échap ou clic sur le fond
  });
}


/* --- Fond d'écran du compte (Réglages) --- */

const BG_STYLES = {
  cover: { size: 'cover', repeat: 'no-repeat' },
  contain: { size: 'contain', repeat: 'no-repeat' },
  stretch: { size: '100% 100%', repeat: 'no-repeat' },
  tile: { size: 'auto', repeat: 'repeat' },
  center: { size: 'auto', repeat: 'no-repeat' },
};

// --- Couleur des boîtes : une teinte choisie -> les 4 couleurs de fond du site ---
function hexToHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255; const g = ((n >> 8) & 255) / 255; const b = (n & 255) / 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, sat, l];
}

// Clair interdit : la luminosité est plafonnée à 26 % pour garder le texte blanc lisible
function applyBoxColor(hex) {
  const root = document.documentElement.style;
  const vars = ['--bg-box', '--bg-box-2', '--bg-tag', '--border', '--bg-page'];
  if (!/^#[0-9a-f]{6}$/i.test(hex || '')) { vars.forEach((v) => root.removeProperty(v)); return; }
  const [h, sat, l0] = hexToHsl(hex);
  const l = Math.min(0.26, Math.max(0.04, l0)) * 100;
  const sp = Math.round(Math.min(sat, 0.6) * 100);
  root.setProperty('--bg-box', `hsl(${h}, ${sp}%, ${l}%)`);
  root.setProperty('--bg-box-2', `hsl(${h}, ${sp}%, ${l + 1.5}%)`);
  root.setProperty('--bg-tag', `hsl(${h}, ${sp}%, ${l + 5}%)`);
  root.setProperty('--border', `hsl(${h}, ${Math.round(sp * 0.6)}%, ${l + 11}%)`);
  root.setProperty('--bg-page', `hsl(${h}, ${sp}%, ${Math.max(3, l - 5)}%)`);
}

// Pose une apparence : la mienne, ou celle d'un profil visité dans Communauté
function paintLook(look) {
  const layer = $('[data-user-bg]');
  const version = look?.bg_version;
  layer.hidden = !version;
  $('[data-bg-fx]').hidden = Boolean(version);   // le fond décoratif s'efface derrière l'image
  applyBoxColor(look?.box_color);
  if (!version) return;
  const mode = BG_STYLES[look.bg_mode] ? look.bg_mode : 'cover';
  layer.style.backgroundImage = `url("${look.url}")`;
  layer.style.backgroundSize = BG_STYLES[mode].size;
  layer.style.backgroundRepeat = BG_STYLES[mode].repeat;
  layer.style.setProperty('--bg-dim', (Number(look.bg_dim) || 0) / 100);
}

let visitingLook = false;   // true pendant la visite d'un profil

// Mon apparence ; mode, assombrissement et couleur lus dans le formulaire (aperçu en direct avant d'enregistrer)
function renderBackground() {
  const u = state.user;
  const version = u?.bg_version;
  const form = $('[data-settings-form]');
  const dim = Number(form.bg_dim.value) || 0;
  $('[data-bg-dim-value]').textContent = `${dim} %`;
  $('[data-bg-remove]').hidden = !version;
  $('[data-bg-options]').hidden = !version;
  const url = version ? `${state.viewAs ? `/api/users/${state.viewAs}/background` : '/api/me/background'}?v=${version}` : '';
  $('[data-bg-preview]').innerHTML = version ? `<img src="${url}" alt="">` : '<ion-icon name="image-outline"></ion-icon>';
  const color = form.box_color.value;
  $$('[data-box-swatch]').forEach((sw) => sw.classList.toggle('active', sw.dataset.boxSwatch === color));
  $('.swatch-custom').classList.toggle('active', Boolean(color) && !$(`[data-box-swatch="${color}"]`));
  if (visitingLook) return;
  paintLook(u ? { bg_version: version, url, bg_mode: form.bg_mode.value, bg_dim: dim, box_color: color } : null);
}

$('[data-box-colors]').addEventListener('click', (event) => {
  const sw = event.target.closest('[data-box-swatch]');
  if (!sw) return;
  $('[data-settings-form]').box_color.value = sw.dataset.boxSwatch;
  renderBackground();
});

$('[data-box-picker]').addEventListener('input', (event) => {
  $('[data-settings-form]').box_color.value = event.target.value;
  renderBackground();
});

$('[data-settings-form]').bg_mode.addEventListener('change', renderBackground);
$('[data-settings-form]').bg_dim.addEventListener('input', renderBackground);

$('[data-bg-input]').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  const status = $('[data-bg-status]');
  status.textContent = 'Envoi…';
  try {
    const blob = await resizeImage(file, 2560, null);   // garde la forme de l'image, 2560 px max
    const response = await fetch('/api/me/background', {
      method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'image/jpeg' }, body: blob,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
    state.user = data;
    renderBackground();
    status.textContent = 'Fond enregistré ✓';
  } catch (err) {
    status.textContent = err.message;
  }
  setTimeout(() => { status.textContent = ''; }, 3000);
});

$('[data-bg-remove]').addEventListener('click', async () => {
  try {
    state.user = await api('/me/background', { method: 'DELETE' });
    renderBackground();
  } catch (err) { toast(err.message); }
});


/* --- Photo de profil : remplace le logo du panneau de gauche --- */

const LOGO = './assets/images/logo.svg';

function renderAvatar() {
  const version = state.user?.avatar_version;
  const base = state.viewAs ? `/api/users/${state.viewAs}/avatar` : '/api/me/avatar';
  const src = version ? `${base}?v=${version}` : LOGO;
  $$('[data-avatar], [data-avatar-preview]').forEach((img) => {
    img.src = src;
    img.closest('figure').classList.toggle('has-photo', Boolean(version));
  });
  $('[data-avatar-remove]').hidden = !version;
}

// Secours sans Cropper : recadre au centre (ratio donné, ou garde la forme) et réduit
function resizeImage(file, size = 256, ratio = 1) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      let sw = w;
      let sh = h;
      if (ratio) { if (w / h > ratio) sw = h * ratio; else sh = w / ratio; }
      const scale = Math.min(1, size / Math.max(sw, sh));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(sw * scale);
      canvas.height = Math.round(sh * scale);
      canvas.getContext('2d').drawImage(img, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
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
  try {
    const blob = await cropImage(file, { aspectRatio: 1, maxSize: 256 });
    if (!blob) return;
    status.textContent = 'Envoi…';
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
   8. COMMUNAUTÉ
------------------------------------------------- */

const community = { members: [], member: null, day: toDay(new Date()), recipes: [] };

const memberAvatar = (m) => (m.avatar_version
  ? `<img src="/api/users/${m.id}/avatar?v=${m.avatar_version}" alt="">`
  : `<span class="member-initial">${esc(m.name.charAt(0).toUpperCase())}</span>`);

function shareTags(m) {
  const tag = (on, label) => `<span class="share-tag ${on ? 'on' : ''}"><ion-icon name="${on ? 'eye-outline' : 'lock-closed-outline'}"></ion-icon>${label}</span>`;
  return tag(m.share_food, 'Journal') + tag(m.share_water, 'Eau') + tag(m.share_recipes, 'Recettes');
}

async function loadCommunity() {
  endVisitLook();
  $('[data-community-list]').hidden = false;
  $('[data-member-view]').hidden = true;
  try {
    community.members = await api('/community');
  } catch (err) { toast(err.message); return; }
  $('[data-members]').innerHTML = community.members.length
    ? community.members.map((m, i) => `
      <li>
        <button class="member-card" data-member="${i}">
          <figure class="member-avatar">${memberAvatar(m)}</figure>
          <span class="member-card-body">
            <span class="h4 member-card-name">${esc(m.name)}</span>
            <span class="member-shares">${shareTags(m)}</span>
          </span>
          <ion-icon name="chevron-forward" class="member-arrow"></ion-icon>
        </button>
      </li>`).join('')
    : '<li class="empty">Personne d\'autre n\'a encore de compte.</li>';
}

// Quitter un profil visité par un onglet : on remet son apparence
$$('[data-nav-link]').forEach((link) => link.addEventListener('click', () => {
  if (link.dataset.navLink === 'statistiques') loadStats();
}));

// --- Flèche à côté du prénom : changer de profil ---
const profileModal = $('[data-profile-modal]');

async function openProfileSwitcher() {
  try { community.members = await api('/community'); } catch (err) { toast(err.message); return; }
  const me = state.me || state.user;
  const myAvatar = me.avatar_version ? `<img src="/api/me/avatar?v=${me.avatar_version}" alt="">` : `<span class="member-initial">${esc(me.name.charAt(0).toUpperCase())}</span>`;
  $('[data-profile-list]').innerHTML = `
    <li>
      <button class="member-card${state.viewAs ? '' : ' current'}" data-profile-me>
        <figure class="member-avatar">${myAvatar}</figure>
        <span class="member-card-body"><span class="h4 member-card-name">${esc(me.name)}</span><span class="entry-meta">Mon profil</span></span>
        <ion-icon name="${state.viewAs ? 'chevron-forward' : 'checkmark'}" class="member-arrow"></ion-icon>
      </button>
    </li>` + community.members.map((m, i) => `
    <li>
      <button class="member-card${state.viewAs === m.id ? ' current' : ''}" data-profile-member="${i}">
        <figure class="member-avatar">${memberAvatar(m)}</figure>
        <span class="member-card-body">
          <span class="h4 member-card-name">${esc(m.name)}</span>
          <span class="member-shares">${shareTags(m)}</span>
        </span>
        <ion-icon name="${state.viewAs === m.id ? 'checkmark' : 'chevron-forward'}" class="member-arrow"></ion-icon>
      </button>
    </li>`).join('');
  profileModal.showModal();
}

// --- Visite d'un profil : tout le site affiche ce compte (journal, poids, eau, stats, recettes) ---
async function reloadProfile() {
  renderUser();
  state.day = toDay(new Date());
  showPage('journal');
  loadDay();
  loadRecipes();
  loadBadges();
  if (state.user.show_stats) loadStats();
}

async function viewProfile(member) {
  const me = state.me || state.user;
  state.viewAs = member.id;
  let u;
  try { u = await api('/me'); } catch (err) { state.viewAs = null; toast(err.message); return; }
  state.me = me;
  community.member = member;
  // Ce qui n'est pas partagé disparaît des onglets ; les droits restent ceux du visiteur
  state.user = {
    ...u,
    own_admin: u.is_admin,
    is_admin: me.is_admin,
    off_contrib: me.off_contrib,
    show_weight: u.show_weight && u.share_food,
    show_stats: u.show_stats && u.share_food,
    show_water: u.show_water && u.share_water,
  };
  document.body.classList.add('viewing');
  document.body.classList.toggle('viewing-admin', Boolean(me.is_admin));
  visitingLook = false;
  await reloadProfile();
  toast(`Profil de ${u.name}`);
}

async function backToMyProfile() {
  if (!state.viewAs) { showPage('journal'); return; }
  state.viewAs = null;
  state.user = state.me;
  state.me = null;
  community.member = null;
  document.body.classList.remove('viewing', 'viewing-admin');
  visitingLook = false;
  await reloadProfile();
}

$('[data-view-exit]').addEventListener('click', backToMyProfile);
$('[data-view-admin]').addEventListener('click', () => $('[data-admin-user-open]').click());

$('[data-profile-switch]').addEventListener('click', openProfileSwitcher);

$('[data-profile-list]').addEventListener('click', (event) => {
  const mine = event.target.closest('[data-profile-me]');
  const other = event.target.closest('[data-profile-member]');
  if (!mine && !other) return;
  profileModal.close();
  if (mine) { backToMyProfile(); return; }
  viewProfile(community.members[Number(other.dataset.profileMember)]);
});

$('[data-members]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-member]');
  if (btn) openMember(community.members[Number(btn.dataset.member)]);
});

$('[data-member-back]').addEventListener('click', backToMyProfile);

// Pendant une visite de profil, on montre son fond et sa couleur ; on remet les miens en sortant
function showVisitLook(m) {
  visitingLook = true;
  const look = m.look || {};
  paintLook({ ...look, url: look.bg_version ? `/api/users/${m.id}/background?v=${look.bg_version}` : '' });
}

function endVisitLook() {
  if (!visitingLook) return;
  visitingLook = false;
  renderBackground();
}

function openMember(m) {
  community.member = m;
  showVisitLook(m);
  $('[data-admin-user-open]').hidden = !state.user.is_admin;
  community.day = toDay(new Date());
  $('[data-community-list]').hidden = true;
  $('[data-member-view]').hidden = false;
  $('[data-member-avatar]').innerHTML = memberAvatar(m);
  $('[data-member-name]').textContent = m.name;
  $('[data-member-shares]').innerHTML = shareTags(m);
  showMemberTab('journal');
  window.scrollTo(0, 0);
}

function showMemberTab(tab) {
  $$('[data-member-tab]').forEach((b) => b.classList.toggle('active', b.dataset.memberTab === tab));
  $$('[data-member-panel]').forEach((p) => { p.hidden = p.dataset.memberPanel !== tab; });
  if (tab === 'journal') loadMemberDay(); else loadMemberRecipes();
}

$$('[data-member-tab]').forEach((b) => b.addEventListener('click', () => showMemberTab(b.dataset.memberTab)));

const privateBox = (what) => `<p class="private-box"><ion-icon name="lock-closed-outline"></ion-icon> ${what} privé</p>`;

async function loadMemberDay() {
  const m = community.member;
  const day = community.day;
  $('[data-mday-label]').textContent = dayLabel(day);
  const box = $('[data-member-day]');
  if (!m.share_food && !m.share_water) { box.innerHTML = privateBox('Journal et eau'); return; }
  let data;
  try { data = await api(`/users/${m.id}/day?day=${day}`); } catch (err) { box.innerHTML = `<p class="empty">${esc(err.message)}</p>`; return; }
  if (community.member !== m || community.day !== day) return;

  let html = '';
  if (data.foods) {
    const t = data.foods.reduce((sum, f) => {
      const n = nutrition(f);
      Object.keys(sum).forEach((k) => { sum[k] += n[k]; });
      return sum;
    }, { kcal: 0, proteins: 0, carbs: 0, fat: 0 });
    html += `
      <section class="summary card">
        <div class="summary-main"><p class="summary-value">${round(t.kcal)} <small>kcal</small></p></div>
        <ul class="macros">
          <li class="macro macro-protein"><span>Protéines</span><strong>${grams(t.proteins)}</strong></li>
          <li class="macro macro-carbs"><span>Glucides</span><strong>${grams(t.carbs)}</strong></li>
          <li class="macro macro-fat"><span>Lipides</span><strong>${grams(t.fat)}</strong></li>
        </ul>
      </section>
      <div class="meals">${MEALS.map((meal) => {
        const items = data.foods.filter((f) => f.meal === meal.id);
        if (!items.length) return '';
        return `
          <section class="meal card">
            <header class="meal-head">
              <div class="icon-box"><ion-icon name="${meal.icon}"></ion-icon></div>
              <h3 class="h4">${meal.label}</h3>
              ${mealTotals(items)}
            </header>
            <ul class="entry-list">${items.map((f) => `
              <li class="entry">
                ${f.image_url ? `<img class="entry-img" src="${esc(f.image_url)}" alt="" loading="lazy">` : '<span class="entry-img"><ion-icon name="fast-food-outline"></ion-icon></span>'}
                <div class="entry-info">
                  <p class="entry-name">${esc(f.name)}</p>
                  <p class="entry-meta">${entryMeta(f)}</p>
                </div>
                <p class="entry-kcal">${round(nutrition(f).kcal)} kcal</p>
              </li>`).join('')}
            </ul>
          </section>`;
      }).join('') || '<p class="empty">Rien de noté ce jour-là.</p>'}</div>`;
  } else {
    html += privateBox('Journal');
  }
  if (data.water) {
    const total = data.water.reduce((s2, w) => s2 + w.amount_ml, 0);
    html += `<p class="member-water"><ion-icon name="water-outline"></ion-icon> Eau : <strong>${liters(total)}</strong></p>`;
  } else {
    html += privateBox('Eau');
  }
  box.innerHTML = html;
}

$('[data-mday-prev]').addEventListener('click', () => { community.day = shiftDay(community.day, -1); loadMemberDay(); });
$('[data-mday-next]').addEventListener('click', () => { community.day = shiftDay(community.day, 1); loadMemberDay(); });
$('[data-mday-today]').addEventListener('click', () => { community.day = toDay(new Date()); loadMemberDay(); });

async function loadMemberRecipes() {
  const m = community.member;
  const list = $('[data-member-recipes]');
  if (!m.share_recipes) { list.innerHTML = `<li>${privateBox('Recettes')}</li>`; return; }
  try { community.recipes = await api(`/users/${m.id}/recipes`); } catch (err) { list.innerHTML = `<li class="empty">${esc(err.message)}</li>`; return; }
  if (community.member !== m) return;
  list.innerHTML = community.recipes.length
    ? community.recipes.map((r, i) => `
      <li>
        <button class="recipe-card" data-member-recipe="${i}">
          <figure class="recipe-card-img">${recipeImage(r)}</figure>
          <span class="recipe-card-body">
            <span class="h4 recipe-card-title">${esc(r.name)}</span>
            <span class="entry-meta">${r.items.length} aliment(s) · ${round(sumKcal(r.items))} kcal</span>
          </span>
        </button>
      </li>`).join('')
    : '<li class="empty">Aucune recette.</li>';
}

const recipeView = $('[data-recipe-view]');
let viewedRecipe = null;

$('[data-member-recipes]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-member-recipe]');
  if (!btn) return;
  openRecipeView(community.recipes[Number(btn.dataset.memberRecipe)], community.member.name);
});

// Fiche d'une recette d'un autre compte (depuis son profil ou depuis « Recettes de la communauté »)
function openRecipeView(r, authorName) {
  viewedRecipe = r;
  $('[data-recipe-view-name]').textContent = r.name;
  $('[data-recipe-view-img]').innerHTML = recipeImage(r);
  $('[data-recipe-view-author]').textContent = `Recette de ${authorName}`;
  $('[data-recipe-view-tags]').innerHTML = tagsLine(r.tags);
  $('[data-recipe-admin]').hidden = !state.user.is_admin;
  $('[data-recipe-view-desc]').textContent = r.description || '';   // texte brut : retours à la ligne gardés par le CSS
  $('[data-recipe-view-desc-box]').hidden = !r.description;
  $('[data-recipe-view-items]').innerHTML = r.items.map((i) => `
    <li class="entry">
      ${i.image_url ? `<img class="entry-img" src="${esc(i.image_url)}" alt="" loading="lazy">` : '<span class="entry-img"><ion-icon name="fast-food-outline"></ion-icon></span>'}
      <div class="entry-info">
        <p class="entry-name">${esc(i.name)}</p>
        <p class="entry-meta">${grams(i.quantity_g)} · P ${grams(nutrition(i).proteins)} · G ${grams(nutrition(i).carbs)} · L ${grams(nutrition(i).fat)}</p>
      </div>
      <p class="entry-kcal">${round(nutrition(i).kcal)} kcal</p>
    </li>`).join('');
  $('[data-recipe-view-total]').innerHTML = macroTotals(r.items);
  recipeView.showModal();
}

$('[data-recipe-copy]').addEventListener('click', async () => {
  try {
    const copy = await api(`/recipes/${viewedRecipe.id}/copy`, { method: 'POST' });
    recipeView.close();
    toast(`« ${copy.name} » ajoutée à tes recettes`);
    loadRecipes();
  } catch (err) { toast(err.message); }
});


/* -------------------------------------------------
   8 bis. STATISTIQUES (onglet activé dans Réglages)
   Graphiques en SVG faits main : barres fines (≤ 24 px, bout arrondi),
   grille en traits fins, une bulle d'info au survol et au clavier,
   tableau jour par jour pour tout relire sans survol.
------------------------------------------------- */

const stats = { range: 7, data: null };
const MEAL_LABELS = Object.fromEntries(MEALS.map((m) => [m.id, m.label]));
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, parent = null) {
  const el = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  if (parent) parent.append(el);
  return el;
}

// Graduations « rondes » : 0, 500, 1 000… (3 à 4 traits)
function niceTicks(max) {
  if (!(max > 0)) return [0, 1];
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((st) => st >= raw);
  const ticks = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(Math.round(v * 100) / 100);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

const nf = (n) => Math.round(n).toLocaleString('fr-FR');
const shortDate = (day) => fromDay(day).toLocaleDateString('fr-FR', { day: 'numeric', month: 'numeric' });
const longDate = (day) => fromDay(day).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

// --- Bulle d'info (une seule pour toute la page) ---
const vizTip = $('[data-viz-tooltip]');

function showTip(target, value, label) {
  vizTip.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = value;
  const small = document.createElement('span');
  small.textContent = label;
  vizTip.append(strong, small);
  vizTip.hidden = false;
  const r = target.getBoundingClientRect();
  const x = Math.min(window.innerWidth - 70, Math.max(70, r.left + r.width / 2));
  vizTip.style.left = `${x}px`;
  vizTip.style.top = `${Math.max(50, r.top + (Number(target.dataset.barTop) || 0))}px`;
}

const hideTip = () => { vizTip.hidden = true; };

// --- Histogramme vertical, une série + trait d'objectif ---
function columnChart(el, days, { key, color, goalKey, format, label }) {
  const goals = days.map((d) => d[goalKey]);
  const goal = Math.max(...goals);
  el.replaceChildren();
  const width = el.clientWidth || 300;
  const height = 190;
  const m = { l: 38, r: 10, t: 16, b: 24 };
  const pw = width - m.l - m.r;
  const ph = height - m.t - m.b;
  const values = days.map((d) => d[key]);
  if (!values.some((v) => v > 0)) {
    el.innerHTML = '<p class="viz-empty">Rien de noté sur cette période.</p>';
    return;
  }
  const ticks = niceTicks(Math.max(...values, goal || 0) * 1.05);
  const max = ticks[ticks.length - 1];
  const y = (v) => m.t + ph - (v / max) * ph;
  const band = pw / days.length;
  const barW = Math.max(1, Math.min(24, band - 2));   // 2 px d'écart entre barres voisines

  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, height, role: 'img', 'aria-label': label });
  ticks.forEach((t) => {
    svgEl('line', { class: 'grid', x1: m.l, x2: width - m.r, y1: y(t), y2: y(t) }, svg);
    const tx = svgEl('text', { x: m.l - 6, y: y(t) + 3, 'text-anchor': 'end' }, svg);
    tx.textContent = format.tick(t);
  });

  // Étiquettes de dates : toutes sur 7 jours, sinon une sur 7 ou sur 15
  const every = days.length <= 7 ? 1 : days.length <= 31 ? 7 : 15;
  days.forEach((d, i) => {
    if ((days.length - 1 - i) % every !== 0) return;
    const tx = svgEl('text', { x: m.l + band * i + band / 2, y: height - 6, 'text-anchor': 'middle' }, svg);
    tx.textContent = days.length <= 7
      ? fromDay(d.date).toLocaleDateString('fr-FR', { weekday: 'short' }).replace('.', '')
      : shortDate(d.date);
  });

  days.forEach((d, i) => {
    const v = d[key];
    const x = m.l + band * i + (band - barW) / 2;
    // Zone de survol : toute la hauteur de la colonne, plus large que la barre
    const hit = svgEl('rect', {
      class: 'hit', x: m.l + band * i, y: m.t, width: band, height: ph, tabindex: 0,
      'aria-label': `${longDate(d.date)} : ${v > 0 ? format.value(v) : 'rien de noté'}`,
    }, svg);
    hit.dataset.barTop = v > 0 ? y(v) - m.t : ph;
    const tipText = v > 0 ? format.value(v) : 'Rien de noté';
    hit.addEventListener('pointerenter', () => showTip(hit, tipText, longDate(d.date)));
    hit.addEventListener('focus', () => showTip(hit, tipText, longDate(d.date)));
    hit.addEventListener('pointerleave', hideTip);
    hit.addEventListener('blur', hideTip);
    if (!(v > 0)) { svgEl('g', {}, svg); return; }   // jour vide : pas de barre
    const top = y(v);
    const h = m.t + ph - top;
    const r = Math.min(4, barW / 2, h);
    // Bout arrondi en haut, carré sur la ligne de base
    svgEl('path', {
      class: 'bar', fill: color,
      d: `M${x},${m.t + ph} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${m.t + ph} Z`,
    }, svg);
  });

  // Trait d'objectif en escalier : chaque jour garde l'objectif qu'il avait
  if (goal) {
    let d = '';
    goals.forEach((g, i) => {
      const x0 = m.l + band * i;
      d += `${i === 0 ? 'M' : 'L'}${x0},${y(g)} L${x0 + band},${y(g)} `;
    });
    svgEl('path', { class: 'goal', d, fill: 'none' }, svg);
    const last = goals[goals.length - 1];
    const gl = svgEl('text', { class: 'goal-label', x: width - m.r, y: y(last) - 5, 'text-anchor': 'end' }, svg);
    gl.textContent = `objectif ${format.tick(last)}`;
  }
  el.append(svg);
}

// --- Courbe (poids) : trait 2 px, points ≥ 8 px avec anneau, axe resserré autour des valeurs ---
function lineChart(el, days, { color, label, format }) {
  el.replaceChildren();
  const pts = days.map((d, i) => ({ ...d, i })).filter((d) => d.value !== null);
  if (!pts.length) { el.innerHTML = '<p class="viz-empty">Aucune pesée sur cette période.</p>'; return; }
  const width = el.clientWidth || 300;
  const height = 190;
  const m = { l: 38, r: 44, t: 16, b: 24 };
  const pw = width - m.l - m.r;
  const ph = height - m.t - m.b;
  const vals = pts.map((p) => p.value);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (hi - lo < 2) { lo -= 1; hi += 1; }
  const step = [0.5, 1, 2, 5, 10].find((st) => (hi - lo) / st <= 4) || 10;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const y = (v) => m.t + ph - ((v - lo) / (hi - lo)) * ph;
  const band = pw / days.length;
  const x = (i) => m.l + band * i + band / 2;

  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, height, role: 'img', 'aria-label': label });
  for (let t = lo; t <= hi + step / 2; t += step) {
    svgEl('line', { class: 'grid', x1: m.l, x2: width - m.r, y1: y(t), y2: y(t) }, svg);
    const tx = svgEl('text', { x: m.l - 6, y: y(t) + 3, 'text-anchor': 'end' }, svg);
    tx.textContent = kg(t);
  }
  const every = days.length <= 7 ? 1 : days.length <= 31 ? 7 : 15;
  days.forEach((d, i) => {
    if ((days.length - 1 - i) % every !== 0) return;
    const tx = svgEl('text', { x: x(i), y: height - 6, 'text-anchor': 'middle' }, svg);
    tx.textContent = days.length <= 7
      ? fromDay(d.date).toLocaleDateString('fr-FR', { weekday: 'short' }).replace('.', '')
      : shortDate(d.date);
  });
  svgEl('path', {
    d: pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i)},${y(p.value)}`).join(' '),
    fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
  }, svg);
  const surface = cssVar('--bg-box-2');
  pts.forEach((p) => {
    svgEl('circle', { cx: x(p.i), cy: y(p.value), r: 4, fill: color, stroke: surface, 'stroke-width': 2, class: 'bar' }, svg);
    // Zone de survol large (24 px) autour du point
    const hit = svgEl('circle', {
      class: 'hit', cx: x(p.i), cy: y(p.value), r: 12, tabindex: 0,
      'aria-label': `${longDate(p.date)} : ${format(p.value)}`,
    }, svg);
    hit.dataset.barTop = 0;
    const on = () => showTip(hit, format(p.value), longDate(p.date));
    hit.addEventListener('pointerenter', on);
    hit.addEventListener('focus', on);
    hit.addEventListener('pointerleave', hideTip);
    hit.addEventListener('blur', hideTip);
  });
  // Étiquette directe sur le dernier point seulement
  const last = pts[pts.length - 1];
  const lt = svgEl('text', { class: 'goal-label', x: x(last.i) + 8, y: y(last.value) + 3 }, svg);
  lt.textContent = format(last.value);
  el.append(svg);
}

// --- Part des calories par macro (barre segmentée haute) ---
function macroBar(el, avg) {
  const parts = [
    { name: 'Protéines', kcal: avg.proteins * 4, grams: avg.proteins, color: cssVar('--color-protein'), text: 'seg-light' },
    { name: 'Glucides', kcal: avg.carbs * 4, grams: avg.carbs, color: cssVar('--color-carbs'), text: 'seg-dark' },
    { name: 'Lipides', kcal: avg.fat * 9, grams: avg.fat, color: cssVar('--color-fat'), text: 'seg-light' },
  ];
  const total = parts.reduce((t, p) => t + p.kcal, 0);
  if (!(total > 0)) { el.innerHTML = '<p class="viz-empty">Rien de noté sur cette période.</p>'; return; }
  const width = el.clientWidth || 300;
  const bar = parts.filter((p) => p.kcal > 0).map((p) => {
    const share = p.kcal / total;
    const pct = `${Math.round(share * 100)} %`;
    // Le pourcentage n'est écrit que s'il tient dans le bloc ; sinon il reste dans la bulle et la légende
    const fits = share * width >= 46;
    return `<div class="seg ${p.text}" style="flex:${share};background:${p.color}" tabindex="0"
      data-tip="${pct} des calories" data-tip-label="${p.name} · ${grams(p.grams)} / jour"
      aria-label="${p.name} : ${pct} des calories, ${grams(p.grams)} par jour">${fits ? pct : ''}</div>`;
  }).join('');
  el.innerHTML = `<div class="seg-bar" role="img" aria-label="Part des calories par macro">${bar}</div>
    <ul class="viz-legend">${parts.map((p) => `<li><i style="background:${p.color}"></i>${p.name} <small>${grams(p.grams)} / jour</small></li>`).join('')}</ul>`;
  $$('.seg', el).forEach((seg) => {
    const on = () => showTip(seg, seg.dataset.tip, seg.dataset.tipLabel);
    seg.addEventListener('pointerenter', on);
    seg.addEventListener('focus', on);
    seg.addEventListener('pointerleave', hideTip);
    seg.addEventListener('blur', hideTip);
  });
}

// --- Calories moyennes par repas (barres horizontales, ordre de la journée) ---
function mealBars(el, meals) {
  const rows = MEALS.map((m) => ({ name: m.label, avg: meals[m.id].days ? meals[m.id].kcal / meals[m.id].days : 0 }));
  const max = Math.max(...rows.map((r) => r.avg));
  if (!(max > 0)) { el.innerHTML = '<p class="viz-empty">Rien de noté sur cette période.</p>'; return; }
  el.innerHTML = `<div class="hbars">${rows.map((r) => `
    <div class="hbar">
      <span class="hbar-name">${r.name}</span>
      <span class="hbar-track">
        ${r.avg > 0 ? `<span class="hbar-fill" style="width:calc(${(r.avg / max) * 100}% - 70px)"></span>` : ''}
        <span class="hbar-value">${r.avg > 0 ? `${nf(r.avg)} kcal` : '—'}</span>
      </span>
    </div>`).join('')}</div>`;
}

const average = (list, key) => (list.length ? list.reduce((t, d) => t + d[key], 0) / list.length : 0);

function statsSummary(days) {
  const tracked = days.filter((d) => d.entries > 0);
  const watered = days.filter((d) => d.water_ml > 0);
  return {
    tracked,
    kcal: average(tracked, 'kcal'),
    proteins: average(tracked, 'proteins'),
    carbs: average(tracked, 'carbs'),
    fat: average(tracked, 'fat'),
    water: average(watered, 'water_ml'),
    watered,
  };
}

function deltaText(now, before, unit, n) {
  if (!(before > 0) || !(now > 0)) return '';
  const d = now - before;
  const sign = d > 0 ? '+' : d < 0 ? '−' : '±';
  return `${sign}${unit === 'L' ? liters(Math.abs(d)).replace(' L', '') : nf(Math.abs(d))} ${unit} vs les ${n} j d'avant`;
}

function renderStats() {
  const data = stats.data;
  if (!data) return;
  const n = data.days.length;
  const cur = statsSummary(data.days);
  const prev = statsSummary(data.previous.days);
  const onTarget = cur.tracked.filter((d) => Math.abs(d.kcal - d.kcal_goal) <= d.kcal_goal * 0.1).length;

  $('[data-stats-period]').textContent = `du ${shortDate(data.from)} au ${shortDate(data.to)}`;

  const tile = (label, value, unit, delta) => `
    <li class="kpi">
      <p class="kpi-label">${label}</p>
      <p class="kpi-value">${value}${unit ? ` <small>${unit}</small>` : ''}</p>
      <p class="kpi-delta">${delta || '&nbsp;'}</p>
    </li>`;
  $('[data-stats-kpis]').innerHTML = [
    tile('Calories par jour', cur.tracked.length ? nf(cur.kcal) : '—', 'kcal', deltaText(cur.kcal, prev.kcal, 'kcal', n)),
    tile('Protéines par jour', cur.tracked.length ? grams(cur.proteins).replace(' g', '') : '—', 'g', deltaText(cur.proteins, prev.proteins, 'g', n)),
    state.user.show_water ? tile('Eau par jour', cur.watered.length ? liters(cur.water).replace(' L', '') : '—', 'L', deltaText(cur.water, prev.water, 'L', n)) : '',
    tile('Jours suivis', `${cur.tracked.length}/${n}`, '', `${onTarget} dans l'objectif (±10 %)`),
  ].join('');

  $('[data-stats-kcal-sub]').textContent = cur.tracked.length
    ? `Moyenne ${nf(cur.kcal)} kcal sur ${cur.tracked.length} jour(s) suivi(s) · objectif de chaque jour en trait.`
    : 'Objectif de chaque jour en trait.';
  $('[data-stats-water-sub]').textContent = 'Objectif de chaque jour en trait.';

  columnChart($('[data-chart="kcal"]'), data.days, {
    key: 'kcal', color: cssVar('--color-kcal'), goalKey: 'kcal_goal',
    label: `Calories par jour, du ${shortDate(data.from)} au ${shortDate(data.to)}`,
    format: { tick: (v) => nf(v), value: (v) => `${nf(v)} kcal` },
  });
  macroBar($('[data-chart="macros"]'), cur);
  mealBars($('[data-chart="meals"]'), data.meals);
  columnChart($('[data-chart="water"]'), data.days, {
    key: 'water_ml', color: cssVar('--color-water-viz'), goalKey: 'water_goal_ml',
    label: `Eau par jour, du ${shortDate(data.from)} au ${shortDate(data.to)}`,
    format: { tick: (v) => (v === 0 ? '0' : liters(v)), value: (v) => liters(v) },
  });

  // Eau (si activée)
  const showWater = Boolean(state.user.show_water);
  $('[data-stats-water-card]').hidden = !showWater;
  $$('[data-water-col]').forEach((el) => { el.hidden = !showWater; });

  // Poids (si activé) : courbe + chiffre clé
  const showW = Boolean(state.user.show_weight);
  $('[data-stats-weight-card]').hidden = !showW;
  $$('[data-weight-col]').forEach((el) => { el.hidden = !showW; });
  const wByDay = Object.fromEntries((data.weights || []).map((w) => [w.date, w.weight_kg]));
  if (showW) {
    const ws = data.weights || [];
    const first = ws[0];
    const last = ws[ws.length - 1];
    $('[data-stats-weight-sub]').textContent = ws.length
      ? `${kg(last.weight_kg)} kg le ${shortDate(last.date)}${ws.length > 1 ? ` · ${last.weight_kg - first.weight_kg > 0 ? '+' : last.weight_kg - first.weight_kg < 0 ? '−' : '±'}${kg(Math.abs(last.weight_kg - first.weight_kg))} kg depuis le ${shortDate(first.date)}` : ''}`
      : 'Aucune pesée sur cette période.';
    lineChart($('[data-chart="weight"]'), data.days.map((d) => ({ date: d.date, value: wByDay[d.date] ?? null })), {
      color: cssVar('--color-weight'),
      label: `Poids du ${shortDate(data.from)} au ${shortDate(data.to)}`,
      format: (v) => `${kg(v)} kg`,
    });
    $('[data-stats-kpis]').insertAdjacentHTML('beforeend', tile('Poids', last ? kg(last.weight_kg) : '—', 'kg',
      ws.length > 1 ? `${last.weight_kg - first.weight_kg > 0 ? '+' : last.weight_kg - first.weight_kg < 0 ? '−' : '±'}${kg(Math.abs(last.weight_kg - first.weight_kg))} kg sur la période` : ''));
  }

  $('[data-stats-table]').innerHTML = [...data.days].reverse().map((d) => `
    <tr>
      <td>${longDate(d.date)}</td>
      <td>${d.entries ? nf(d.kcal) : '—'}</td>
      <td>${d.entries ? grams(d.proteins) : '—'}</td>
      <td>${d.entries ? grams(d.carbs) : '—'}</td>
      <td>${d.entries ? grams(d.fat) : '—'}</td>
      ${showWater ? `<td>${d.water_ml ? liters(d.water_ml) : '—'}</td>` : ''}
      ${showW ? `<td>${wByDay[d.date] ? `${kg(wByDay[d.date])} kg` : '—'}</td>` : ''}
    </tr>`).join('');
}

async function loadStats() {
  const body = $('[data-stats-body]');
  body.classList.add('loading');   // on garde l'ancien rendu pendant le chargement
  try {
    stats.data = await api(`/stats?to=${toDay(new Date())}&days=${stats.range}`);
    renderStats();
  } catch (err) {
    toast(err.message);
  } finally {
    body.classList.remove('loading');
  }
}

$$('[data-stats-range]').forEach((btn) => btn.addEventListener('click', () => {
  stats.range = Number(btn.dataset.statsRange);
  $$('[data-stats-range]').forEach((b) => {
    b.classList.toggle('active', b === btn);
    b.setAttribute('aria-pressed', String(b === btn));
  });
  loadStats();
}));

$('[data-nav-link="statistiques"]').addEventListener('click', loadStats);

// Les graphiques suivent la largeur de la box
let statsResize;
new ResizeObserver(() => {
  clearTimeout(statsResize);
  statsResize = setTimeout(() => { if ($('[data-page="statistiques"]').classList.contains('active')) renderStats(); }, 150);
}).observe($('[data-stats-body]'));
window.addEventListener('scroll', hideTip, { passive: true });


/* -------------------------------------------------
   8 ter. ADMINISTRATION (visible seulement pour les administrateurs)
------------------------------------------------- */

// Recette d'un autre compte : modifier dans l'éditeur, ou supprimer
$('[data-recipe-admin-edit]').addEventListener('click', () => {
  if (!viewedRecipe) return;
  recipeView.close();
  openRecipeEditor(viewedRecipe);
  $('[data-recipe-title]').textContent = 'Modifier la recette (admin)';
});

$('[data-recipe-admin-delete]').addEventListener('click', async () => {
  if (!viewedRecipe || !confirm(`Supprimer « ${viewedRecipe.name} » pour de bon ? Son auteur la perdra.`)) return;
  try {
    await api(`/recipes/${viewedRecipe.id}`, { method: 'DELETE' });
    recipeView.close();
    toast('Recette supprimée');
    refreshRecipeLists();
  } catch (err) { toast(err.message); }
});

// Compte visité : prénom, e-mail, mot de passe, objectifs
const adminModal = $('[data-admin-user-modal]');
const adminForm = $('[data-admin-user-form]');

$('[data-admin-user-open]').addEventListener('click', async () => {
  const m = community.member;
  if (!m) return;
  try {
    const u = await api(`/admin/users/${m.id}`);
    adminForm.reset();
    ['name', 'email', 'kcal_goal', 'water_goal_ml'].forEach((k) => { adminForm[k].value = u[k]; });
    ['share_food', 'share_water', 'share_recipes'].forEach((k) => { adminForm[k].checked = Boolean(u[k]); });
    $('[data-admin-user-error]').textContent = '';
    adminModal.showModal();
  } catch (err) { toast(err.message); }
});

adminForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const m = community.member;
  const body = Object.fromEntries(new FormData(adminForm));
  if (!body.password) delete body.password;
  ['share_food', 'share_water', 'share_recipes'].forEach((k) => { body[k] = adminForm[k].checked; });
  body.today = toDay(new Date());
  try {
    const u = await api(`/admin/users/${m.id}`, { method: 'PUT', body });
    m.name = u.name;
    if (state.viewAs === m.id) { state.user.name = u.name; renderUser(); }
    Object.assign(m, { share_food: u.share_food, share_water: u.share_water, share_recipes: u.share_recipes });
    $('[data-member-name]').textContent = u.name;
    $('[data-member-shares]').innerHTML = shareTags(m);
    showMemberTab($('[data-member-tab].active')?.dataset.memberTab || 'journal');   // réaffiche selon la nouvelle confidentialité
    adminModal.close();
    toast(`Compte de ${u.name} mis à jour${body.password ? ' (mot de passe changé)' : ''}`);
  } catch (err) {
    $('[data-admin-user-error]').textContent = err.message;
  }
});


/* -------------------------------------------------
   8 quater. BADGES : bronze, argent, or ; 3 affichés sous la photo
------------------------------------------------- */

const BADGES = {
  food_streak: { icon: 'flame', name: 'Série repas', unit: 'jours de suite avec un repas noté' },
  water_streak: { icon: 'water', name: 'Série eau', unit: "jours de suite avec de l'eau notée" },
  custom: { icon: 'color-palette', name: 'Personnalisation', unit: 'photo, fond, badges affichés' },
  recipes: { icon: 'book', name: 'Cuisinier', unit: 'recettes créées' },
};
const TIERS = ['', 'Bronze', 'Argent', 'Or'];
let badgeData = { badges: [], showcase: [] };

function badgeIcon(family, tier, small = false) {
  const b = BADGES[family];
  return `<span class="badge tier-${tier}${small ? ' badge-sm' : ''}" title="${b.name}${tier ? ` · ${TIERS[tier]}` : ' · pas encore obtenu'}">
    <ion-icon name="${b.icon}"></ion-icon></span>`;
}

async function loadBadges() {
  try { badgeData = await api('/badges'); } catch { badgeData = { badges: [], showcase: [] }; }
  renderBadges();
}

function badgeProgress(b) {
  const next = b.steps[b.tier];   // prochain palier (undefined si or)
  if (b.family === 'custom') {
    const d = b.done || {};
    return `Photo ${d.avatar ? '✓' : '✗'} · Fond ${d.background ? '✓' : '✗'} · Badges affichés ${d.showcase ? '✓' : '✗'}`;
  }
  const base = b.family.endsWith('streak')
    ? `Record ${b.value} j${b.current ? ` · en cours ${b.current} j` : ''}`
    : `${b.value} recette${b.value > 1 ? 's' : ''}`;
  return next ? `${base} · prochain palier : ${next}` : `${base} · niveau max atteint`;
}

function renderBadges() {
  const { badges, showcase } = badgeData;
  const byFamily = Object.fromEntries(badges.map((b) => [b.family, b]));
  // Colonne de gauche : 3 emplacements sur une ligne
  const row = $('[data-badge-row]');
  row.hidden = !state.user;
  row.innerHTML = [0, 1, 2].map((i) => {
    const f = showcase[i];
    return f && byFamily[f] ? `<li>${badgeIcon(f, byFamily[f].tier, true)}</li>` : '<li><span class="badge badge-sm badge-empty"></span></li>';
  }).join('');
  // Réglages : progression + choix
  $('[data-badge-list]').innerHTML = badges.map((b) => `
    <li class="badge-item">
      ${badgeIcon(b.family, b.tier)}
      <div class="badge-info">
        <p class="badge-name">${BADGES[b.family].name} <small>${b.tier ? TIERS[b.tier] : 'à débloquer'}</small></p>
        <p class="entry-meta">${badgeProgress(b)}</p>
        <p class="badge-steps">${b.steps.map((st, i) => `<span class="${b.tier > i ? 'on' : ''}">${TIERS[i + 1]} ${b.family === 'custom' ? `${st}/3` : st}</span>`).join('')}</p>
      </div>
      <label class="check badge-show"><input type="checkbox" data-badge-show="${b.family}" ${showcase.includes(b.family) ? 'checked' : ''} ${b.tier ? '' : 'disabled'}><span>Afficher</span></label>
    </li>`).join('');
}

$('[data-badge-list]').addEventListener('change', async (event) => {
  const box = event.target.closest('[data-badge-show]');
  if (!box) return;
  let showcase = badgeData.showcase.filter((f) => f !== box.dataset.badgeShow);
  if (box.checked) {
    if (showcase.length >= 3) { box.checked = false; toast('3 badges maximum : décoche-en un'); return; }
    showcase = [...showcase, box.dataset.badgeShow];
  }
  try {
    badgeData = await api('/me/badges', { method: 'PUT', body: { showcase } });
    renderBadges();
  } catch (err) { toast(err.message); }
});


/* -------------------------------------------------
   8 quinquies. ALIMENTS : chercher, filtrer, corriger, supprimer ou masquer
------------------------------------------------- */

let browseList = [];
let browseTicket = 0;

async function browseFoods() {
  const q = $('[data-food-search]').value.trim();
  const status = $('[data-food-browse-status]');
  if (q.length < 2) { $('[data-food-browse]').innerHTML = ''; status.textContent = 'Cherche un aliment pour voir sa fiche, la corriger ou la retirer.'; return; }
  const ticket = ++browseTicket;
  status.textContent = 'Recherche…';
  let list;
  try {
    if (/^\d{8,14}$/.test(q)) list = [await api(`/off/product/${q}`)];
    else list = await api(`/off/search?q=${encodeURIComponent(q)}&size=50${state.user.is_admin ? '&hidden=1' : ''}`);
  } catch (err) { if (ticket === browseTicket) status.textContent = err.message; return; }
  if (ticket !== browseTicket) return;
  const f = Object.fromEntries($$('[data-food-filter]').map((el) => [el.dataset.foodFilter, el.value.trim()]));
  const pmin = parseNum(f.pmin); const kmax = parseNum(f.kmax);
  list = list.filter((p) => (!f.source || p.source === f.source)
    && (!(pmin > 0) || p.proteins_100g >= pmin)
    && (!(kmax > 0) || p.kcal_100g <= kmax));
  if (f.sort === 'protein') list.sort((a, b) => b.proteins_100g - a.proteins_100g);
  if (f.sort === 'kcal') list.sort((a, b) => a.kcal_100g - b.kcal_100g);
  if (f.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  browseList = list;
  status.textContent = list.length ? `${list.length} aliment(s)` : 'Aucun aliment ne correspond.';
  $('[data-food-browse]').innerHTML = list.map((p, i) => productRow(
    { ...p, package: `${p.source === 'custom' ? 'Fiche du site · ' : ''}${p.hidden ? 'Masqué · ' : ''}P ${grams(p.proteins_100g)} · G ${grams(p.carbs_100g)} · L ${grams(p.fat_100g)}${p.brand ? ` · ${p.brand}` : ''}`, brand: null },
    `data-browse-pick="${i}"`,
  )).join('');
}

let browseTimer;
$('[data-food-search]').addEventListener('input', () => { clearTimeout(browseTimer); browseTimer = setTimeout(browseFoods, 450); });
$('[data-food-search-form]').addEventListener('submit', (event) => { event.preventDefault(); browseFoods(); });
$$('[data-food-filter]').forEach((el) => el.addEventListener('change', browseFoods));
$$('[data-food-filter]').forEach((el) => el.addEventListener('input', () => { clearTimeout(browseTimer); browseTimer = setTimeout(browseFoods, 450); }));

$('[data-food-browse]').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-browse-pick]');
  if (btn) openFoodSheet(browseList[Number(btn.dataset.browsePick)]);
});

// --- Fiche d'un aliment ---
const sheetModal = $('[data-food-sheet]');
let sheetProduct = null;

function openFoodSheet(p) {
  sheetProduct = p;
  $('[data-sheet-name]').textContent = p.name;
  $('[data-sheet-img]').innerHTML = p.image_url ? `<img src="${esc(p.image_url)}" alt="">` : '<ion-icon name="fast-food-outline"></ion-icon>';
  $('[data-sheet-brand]').textContent = [p.brand, p.package].filter(Boolean).join(' · ');
  $('[data-sheet-source]').textContent = `${p.source === 'custom' ? 'Fiche du site' : 'Open Food Facts'}${p.barcode ? ` · ${p.barcode}` : ''}${p.hidden ? ' · masqué dans l\'app' : ''}`;
  const v = (x, unit) => (x === null || x === undefined ? '—' : `${String(Math.round(x * 10) / 10).replace('.', ',')} ${unit}`);
  const rows = [['Énergie', v(p.kcal_100g, 'kcal')], ['Matières grasses', v(p.fat_100g, 'g')], ['dont saturés', v(p.saturated_fat_100g, 'g')],
    ['Glucides', v(p.carbs_100g, 'g')], ['dont sucres', v(p.sugars_100g, 'g')], ['Fibres', v(p.fiber_100g, 'g')],
    ['Protéines', v(p.proteins_100g, 'g')], ['Sel', v(p.salt_100g, 'g')]];
  $('[data-sheet-values]').innerHTML = `<tr><th>Pour 100 g</th><th></th></tr>${rows.map(([k, val]) => `<tr><td>${k}</td><td>${val}</td></tr>`).join('')}`;
  $('[data-sheet-ingredients]').textContent = p.ingredients ? `Ingrédients : ${p.ingredients}` : '';
  const admin = Boolean(state.user.is_admin);
  const own = p.source === 'custom' && (p.created_by === state.user.id || admin);
  $('[data-sheet-edit]').hidden = !(p.source === 'custom' || p.barcode);
  $('[data-sheet-delete]').hidden = !own;
  $('[data-sheet-hide]').hidden = !(admin && p.source === 'off' && p.barcode);
  $('[data-sheet-hide] span').textContent = p.hidden ? 'Réafficher dans l\'app' : 'Masquer dans l\'app';
  const off = $('[data-sheet-off]');
  off.hidden = !p.barcode;
  if (p.barcode) off.href = `https://world.openfoodfacts.org/product/${encodeURIComponent(p.barcode)}`;
  $('[data-sheet-note]').textContent = p.source === 'off'
    ? 'Open Food Facts ne permet pas de supprimer un produit : tu peux corriger sa fiche (elle remplace celle d\'OFF dans l\'app et peut être envoyée à OFF), le signaler sur leur site' + (admin ? ', ou le masquer dans l\'app.' : '.')
    : 'Fiche créée sur le site : elle peut être corrigée par tous, supprimée par son créateur ou un administrateur.';
  sheetModal.showModal();
}

$('[data-sheet-edit]').addEventListener('click', () => {
  sheetModal.close();
  state.sheetFrom = 'aliments';
  state.editEntry = null;
  state.pick = null;
  startSheetEdit(sheetProduct);
});

$('[data-sheet-delete]').addEventListener('click', async () => {
  if (!confirm(`Supprimer « ${sheetProduct.name} » de la base du site ? Les repas déjà notés ne changent pas.`)) return;
  try {
    await api(`/custom-foods/${sheetProduct.custom_id}`, { method: 'DELETE' });
    sheetModal.close();
    toast('Fiche supprimée');
    browseFoods();
  } catch (err) { toast(err.message); }
});

$('[data-sheet-hide]').addEventListener('click', async () => {
  const p = sheetProduct;
  try {
    if (p.hidden) await api(`/hidden-products/${p.barcode}`, { method: 'DELETE' });
    else await api('/hidden-products', { method: 'POST', body: { barcode: p.barcode } });
    sheetModal.close();
    toast(p.hidden ? 'Produit réaffiché dans l\'app' : 'Produit masqué : il n\'apparaît plus dans les recherches');
    browseFoods();
  } catch (err) { toast(err.message); }
});


/* -------------------------------------------------
   9. DÉMARRAGE : déjà connecté ?
------------------------------------------------- */

api('/me').then(onLogin).catch(logoutLocal);
