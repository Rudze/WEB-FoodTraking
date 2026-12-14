// index.js — API de FoodTracking + service des fichiers du site (public/).
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { pool, query, migrate } from './db.js';

const PORT = Number(process.env.PORT || 3000);
const COOKIE = 'ft_session';
const SESSION_DAYS = 30;
const COOKIE_SECURE = process.env.COOKIE_SECURE !== 'false';
const ALLOW_SIGNUP = process.env.ALLOW_SIGNUP !== 'false';
const OFF_UA = 'FoodTracking/1.0 (self-hosted)';
const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
// Compte Open Food Facts pour y envoyer les aliments créés (facultatif)
const OFF_USER = process.env.OFF_USER || '';
const OFF_PASSWORD = process.env.OFF_PASSWORD || '';
const OFF_ENABLED = Boolean(OFF_USER && OFF_PASSWORD);

const scrypt = promisify(crypto.scrypt);
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '50kb' }));


/* -------------------------------------------------
   1. OUTILS
------------------------------------------------- */

// Erreur avec code HTTP, renvoyée telle quelle au client
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Évite les try/catch dans chaque route
const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

function num(value, { min = 0, max = 100000, fallback } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    if (fallback !== undefined) return fallback;
    throw new HttpError(400, 'Valeur numérique invalide');
  }
  return Math.min(max, Math.max(min, n));
}

// Case à cocher : true/false, "on", "true"… ; absent = valeur actuelle
const bool = (v, current) => (v === undefined ? current : v === true || v === 'on' || v === 'true');

const text = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 64);
  return `${salt}:${hash.toString('hex')}`;
}

async function checkPassword(password, stored) {
  const [salt, hex] = stored.split(':');
  const hash = await scrypt(password, salt, 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hex, 'hex'));
}

function readCookie(req, name) {
  const found = (req.headers.cookie || '').split(';').map((c) => c.trim().split('='))
    .find(([key]) => key === name);
  return found ? decodeURIComponent(found.slice(1).join('=')) : null;
}

function setSessionCookie(res, token, maxAgeSec) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (COOKIE_SECURE) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function openSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await query(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`,
    [token, userId],
  );
  setSessionCookie(res, token, SESSION_DAYS * 86400);
}

// Colonnes de users sans la photo (lourde) : la photo a sa propre route
const USER_COLS = `u.id, u.email, u.name, u.password_hash, u.kcal_goal, u.water_goal_ml, u.water_step_ml,
  u.avatar_updated_at, u.share_food, u.share_water, u.share_recipes, u.api_key_prefix, u.api_key_created_at, u.api_key_used_at, u.show_stats, u.show_weight, u.show_water, u.combined_journal,
  u.bg_updated_at, u.bg_mode, u.bg_dim, u.box_color, u.is_admin, u.privacy_notice, u.badge_showcase`;
const RET_USER = `id, email, name, kcal_goal, water_goal_ml, water_step_ml, avatar_updated_at, share_food, share_water,
  share_recipes, api_key_prefix, api_key_created_at, api_key_used_at, show_stats, show_weight, show_water, combined_journal, bg_updated_at, bg_mode, bg_dim, box_color, is_admin, privacy_notice`;

const publicUser = (u) => ({
  id: u.id, email: u.email, name: u.name,
  kcal_goal: u.kcal_goal, water_goal_ml: u.water_goal_ml, water_step_ml: u.water_step_ml,
  // Version de la photo (null = pas de photo) : sert à vider le cache du navigateur
  avatar_version: u.avatar_updated_at ? new Date(u.avatar_updated_at).getTime() : null,
  off_contrib: OFF_ENABLED,
  // Communauté : ce que les autres comptes peuvent voir
  share_food: u.share_food, share_water: u.share_water, share_recipes: u.share_recipes,
  show_stats: u.show_stats,
  show_weight: u.show_weight,
  show_water: u.show_water,
  combined_journal: u.combined_journal,
  // Fond d'écran : version (null = aucun), mode d'affichage, assombrissement (%)
  bg_version: u.bg_updated_at ? new Date(u.bg_updated_at).getTime() : null,
  bg_mode: u.bg_mode,
  bg_dim: u.bg_dim,
  box_color: u.box_color,
  is_admin: Boolean(u.is_admin),
  privacy_notice: u.privacy_notice || null,
  // Clé API : seulement le début (la clé complète n'est montrée qu'à sa création)
  api_key: u.api_key_prefix
    ? { prefix: u.api_key_prefix, created_at: u.api_key_created_at, used_at: u.api_key_used_at }
    : null,
});

// Limite simple anti-force brute sur la connexion / l'inscription (par IP)
const attempts = new Map();
function rateLimit(req, _res, next) {
  const now = Date.now();
  const entry = attempts.get(req.ip) || { count: 0, reset: now + 15 * 60 * 1000 };
  if (now > entry.reset) { entry.count = 0; entry.reset = now + 15 * 60 * 1000; }
  entry.count += 1;
  attempts.set(req.ip, entry);
  if (entry.count > 20) return next(new HttpError(429, 'Trop de tentatives, réessaie dans quelques minutes'));
  next();
}

// Route protégée : charge l'utilisateur depuis le cookie de session
const auth = route(async (req, _res, next) => {
  const token = readCookie(req, COOKIE);
  if (!token) throw new HttpError(401, 'Non connecté');
  const { rows } = await query(
    `SELECT ${USER_COLS} FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = $1 AND s.expires_at > now()`,
    [token],
  );
  if (!rows[0]) throw new HttpError(401, 'Session expirée');
  req.user = rows[0];

  // Visite d'un profil : l'en-tête X-View-As fait répondre l'API « comme » ce compte,
  // en lecture seule et seulement pour ce qu'il partage (l'admin peut en plus changer ses réglages).
  const viewAs = Number(req.get('x-view-as'));
  if (viewAs && viewAs !== req.user.id) {
    const { rows: target } = await query(`SELECT ${USER_COLS} FROM users u WHERE u.id = $1`, [viewAs]);
    if (!target[0]) throw new HttpError(404, 'Utilisateur introuvable');
    const t = target[0];
    const admin = Boolean(req.user.is_admin);
    const path = req.originalUrl.split('?')[0];
    const read = req.method === 'GET';
    const allowed =
      (read && /^\/api\/(me|badges)$/.test(path))
      || (read && /^\/api\/(foods|goal|weights|stats|month)$/.test(path) && t.share_food)
      || (read && path === '/api/water' && t.share_water)
      || (read && path === '/api/recipes' && t.share_recipes)
      || (admin && /^\/api\/me(\/(avatar|background|badges))?$/.test(path) && ['PUT', 'DELETE'].includes(req.method));
    if (!allowed) throw new HttpError(403, 'Privé');
    req.realUser = req.user;
    req.user = t;
    req.viewing = true;
  }
  next();
});


/* -------------------------------------------------
   2. COMPTE
------------------------------------------------- */

app.post('/api/auth/register', rateLimit, route(async (req, res) => {
  if (!ALLOW_SIGNUP) throw new HttpError(403, 'Les inscriptions sont fermées');
  const email = text(req.body.email, 200)?.toLowerCase();
  const name = text(req.body.name, 60);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'E-mail invalide');
  if (!name) throw new HttpError(400, 'Prénom requis');
  if (password.length < 8) throw new HttpError(400, 'Mot de passe : 8 caractères minimum');

  const { rows } = await query(
    `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING RETURNING ${RET_USER}`,
    [email, name, await hashPassword(password)],
  );
  if (!rows[0]) throw new HttpError(409, 'Un compte existe déjà avec cet e-mail');
  await query(
    `INSERT INTO goal_history (user_id, from_day, kcal_goal, water_goal_ml) VALUES ($1, DATE '1970-01-01', $2, $3)
     ON CONFLICT DO NOTHING`,
    [rows[0].id, rows[0].kcal_goal, rows[0].water_goal_ml],
  );
  await openSession(res, rows[0].id);
  res.status(201).json(publicUser(rows[0]));
}));

app.post('/api/auth/login', rateLimit, route(async (req, res) => {
  const email = text(req.body.email, 200)?.toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const { rows } = await query(`SELECT ${USER_COLS} FROM users u WHERE u.email = $1`, [email]);
  if (!rows[0] || !(await checkPassword(password, rows[0].password_hash))) {
    throw new HttpError(401, 'E-mail ou mot de passe incorrect');
  }
  await openSession(res, rows[0].id);
  res.json(publicUser(rows[0]));
}));

app.post('/api/auth/logout', route(async (req, res) => {
  const token = readCookie(req, COOKIE);
  if (token) await query('DELETE FROM sessions WHERE token = $1', [token]);
  setSessionCookie(res, '', 0);
  res.status(204).end();
}));

app.get('/api/me', auth, (req, res) => {
  const u = publicUser(req.user);
  // Visite par un autre compte : pas d'e-mail ni de clé API (sauf pour un admin)
  if (req.viewing && !req.realUser.is_admin) { delete u.email; delete u.api_key; delete u.privacy_notice; }
  if (req.viewing) { u.viewed = true; delete u.privacy_notice; }
  res.json(u);
});

// Message « un admin a changé ta confidentialité » : lu, on l'efface
app.post('/api/me/privacy-notice/seen', auth, route(async (req, res) => {
  await query('UPDATE users SET privacy_notice = NULL WHERE id = $1', [req.user.id]);
  res.status(204).end();
}));

app.put('/api/me', auth, route(async (req, res) => {
  const u = req.user;
  const { rows } = await query(
    `UPDATE users SET name = $2, kcal_goal = $3, water_goal_ml = $4, water_step_ml = $5,
       share_food = $6, share_water = $7, share_recipes = $8, show_stats = $9,
       show_weight = $10, combined_journal = $11, bg_mode = $12, bg_dim = $13, show_water = $14, box_color = $15
     WHERE id = $1 RETURNING ${RET_USER}`,
    [
      u.id,
      text(req.body.name, 60) || u.name,
      Math.round(num(req.body.kcal_goal, { min: 500, max: 10000, fallback: u.kcal_goal })),
      Math.round(num(req.body.water_goal_ml, { min: 100, max: 10000, fallback: u.water_goal_ml })),
      Math.round(num(req.body.water_step_ml, { min: 10, max: 5000, fallback: u.water_step_ml })),
      bool(req.body.share_food, u.share_food),
      bool(req.body.share_water, u.share_water),
      bool(req.body.share_recipes, u.share_recipes),
      bool(req.body.show_stats, u.show_stats),
      bool(req.body.show_weight, u.show_weight),
      bool(req.body.combined_journal, u.combined_journal),
      BG_MODES.includes(req.body.bg_mode) ? req.body.bg_mode : u.bg_mode,
      Math.round(num(req.body.bg_dim, { min: 0, max: 85, fallback: u.bg_dim })),
      bool(req.body.show_water, u.show_water),
      // Couleur des boîtes : #rrggbb, ou vide = couleur d'origine
      req.body.box_color === undefined ? u.box_color
        : (/^#[0-9a-f]{6}$/i.test(req.body.box_color) ? req.body.box_color.toLowerCase() : null),
    ],
  );
  const n = rows[0];
  if (n.kcal_goal !== u.kcal_goal || n.water_goal_ml !== u.water_goal_ml) {
    // Nouvel objectif à partir d'aujourd'hui (jour du téléphone, sinon Paris) ; le passé garde l'ancien
    const today = isDay(req.body.today) ? req.body.today : todayParis();
    await query(
      `INSERT INTO goal_history (user_id, from_day, kcal_goal, water_goal_ml) VALUES ($1, DATE '1970-01-01', $2, $3)
       ON CONFLICT DO NOTHING`,
      [u.id, u.kcal_goal, u.water_goal_ml],
    );
    await query(
      `INSERT INTO goal_history (user_id, from_day, kcal_goal, water_goal_ml) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, from_day) DO UPDATE SET kcal_goal = EXCLUDED.kcal_goal, water_goal_ml = EXCLUDED.water_goal_ml`,
      [u.id, today, n.kcal_goal, n.water_goal_ml],
    );
    // Les objectifs déjà prévus pour plus tard (changement fait depuis un autre fuseau) suivent aussi
    await query('DELETE FROM goal_history WHERE user_id = $1 AND from_day > $2', [u.id, today]);
  }
  res.json(publicUser(n));
}));


// Photo de profil : JPEG déjà redimensionné par le navigateur (256 px)
app.put('/api/me/avatar', auth, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '500kb' }),
  route(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Image invalide');
    const { rows } = await query(
      `UPDATE users SET avatar = $2, avatar_updated_at = now() WHERE id = $1
       RETURNING ${RET_USER}`,
      [req.user.id, req.body],
    );
    res.json(publicUser(rows[0]));
  }));

app.delete('/api/me/avatar', auth, route(async (req, res) => {
  const { rows } = await query(
    `UPDATE users SET avatar = NULL, avatar_updated_at = NULL WHERE id = $1
     RETURNING ${RET_USER}`,
    [req.user.id],
  );
  res.json(publicUser(rows[0]));
}));

// Fond d'écran : image déjà réduite par le navigateur (2560 px max)
const BG_MODES = ['cover', 'contain', 'stretch', 'tile', 'center'];

app.put('/api/me/background', auth, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '4mb' }),
  route(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Image invalide');
    const { rows } = await query(
      `UPDATE users SET bg_image = $2, bg_updated_at = now() WHERE id = $1 RETURNING ${RET_USER}`,
      [req.user.id, req.body],
    );
    res.json(publicUser(rows[0]));
  }));

app.delete('/api/me/background', auth, route(async (req, res) => {
  const { rows } = await query(
    `UPDATE users SET bg_image = NULL, bg_updated_at = NULL WHERE id = $1 RETURNING ${RET_USER}`, [req.user.id],
  );
  res.json(publicUser(rows[0]));
}));

app.get('/api/me/background', auth, route(async (req, res) => {
  const { rows } = await query('SELECT bg_image FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]?.bg_image) throw new HttpError(404, 'Pas de fond');
  const buf = rows[0].bg_image;
  const type = buf[0] === 0x89 ? 'image/png' : buf[0] === 0x52 ? 'image/webp' : 'image/jpeg';
  res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000' }).send(buf);
}));

app.get('/api/me/avatar', auth, route(async (req, res) => {
  const { rows } = await query('SELECT avatar FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]?.avatar) throw new HttpError(404, 'Pas de photo');
  const buf = rows[0].avatar;
  // Type deviné d'après les premiers octets
  const type = buf[0] === 0x89 ? 'image/png' : buf[0] === 0x52 ? 'image/webp' : 'image/jpeg';
  res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000' }).send(buf);
}));


/* -------------------------------------------------
   3. JOURNAL ALIMENTAIRE
------------------------------------------------- */

// Historique : les derniers aliments ajoutés (un seul exemplaire de chacun, le plus récent), hors ajouts rapides
app.get('/api/foods/recent', auth, route(async (req, res) => {
  const { rows } = await query(
    `SELECT * FROM (
       SELECT DISTINCT ON (COALESCE(barcode, lower(name) || '|' || lower(COALESCE(brand, '')))) *
       FROM food_entries WHERE user_id = $1 AND NOT is_quick
       ORDER BY COALESCE(barcode, lower(name) || '|' || lower(COALESCE(brand, ''))), created_at DESC
     ) t ORDER BY created_at DESC LIMIT 50`,
    [req.user.id],
  );
  res.json(rows);
}));

app.get('/api/foods', auth, route(async (req, res) => {
  if (!isDay(req.query.day)) throw new HttpError(400, 'Jour invalide');
  const { rows } = await query(
    'SELECT * FROM food_entries WHERE user_id = $1 AND day = $2 ORDER BY created_at',
    [req.user.id, req.query.day],
  );
  res.json(rows);
}));

// Fiche d'aliment nettoyée (journal, favoris, recettes)
function cleanItem(b) {
  const name = text(b?.name, 200);
  if (!name) throw new HttpError(400, 'Nom requis');
  const image = text(b.image_url, 500);
  return {
    source: b.source === 'custom' ? 'custom' : 'off',
    custom_id: Number.isInteger(b.custom_id) ? b.custom_id : null,
    barcode: text(String(b.barcode ?? ''), 40),
    name,
    brand: text(b.brand, 200),
    image_url: image && (image.startsWith('https://') || /^\/api\/custom-foods\/\d+\/image(\?v=\d+)?$/.test(image)) ? image : null,
    serving_g: b.serving_g ? num(b.serving_g, { min: 0.1, max: 10000, fallback: null }) : null,
    serving_label: text(b.serving_label, 60),
    kcal_100g: num(b.kcal_100g, { fallback: 0, max: 1000 }),
    proteins_100g: num(b.proteins_100g, { fallback: 0, max: 100 }),
    carbs_100g: num(b.carbs_100g, { fallback: 0, max: 100 }),
    fat_100g: num(b.fat_100g, { fallback: 0, max: 100 }),
  };
}

async function insertFood(db, userId, day, meal, raw) {
  const f = cleanItem(raw);
  const { rows } = await db.query(
    `INSERT INTO food_entries
       (user_id, day, meal, barcode, name, brand, image_url, quantity_g, kcal_100g, proteins_100g, carbs_100g, fat_100g,
        serving_g, serving_label)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
    [
      userId, day, meal, f.barcode, f.name, f.brand, f.image_url,
      num(raw.quantity_g, { min: 0.1, max: 10000 }),
      f.kcal_100g, f.proteins_100g, f.carbs_100g, f.fat_100g,
      f.serving_g, f.serving_label,
    ],
  );
  return rows[0];
}

function checkDayMeal(b) {
  if (!isDay(b.day)) throw new HttpError(400, 'Jour invalide');
  if (!MEALS.includes(b.meal)) throw new HttpError(400, 'Repas invalide');
}

// Ajout rapide : nom + totaux saisis à la main (ex. repas au resto estimé par une IA).
// Stocké comme 100 g « valant » ces totaux, avec is_quick = true.
function quickValues(b) {
  const name = text(b.name, 200);
  if (!name) throw new HttpError(400, 'Nom requis');
  return {
    name,
    kcal: num(b.kcal, { max: 20000 }),
    proteins: num(b.proteins, { fallback: 0, max: 2000 }),
    carbs: num(b.carbs, { fallback: 0, max: 2000 }),
    fat: num(b.fat, { fallback: 0, max: 2000 }),
  };
}

// Objectif en vigueur un jour donné (le plus récent changement fait ce jour-là ou avant)
async function goalsFor(userId, day) {
  const { rows } = await query(
    `SELECT kcal_goal, water_goal_ml FROM goal_history WHERE user_id = $1 AND from_day <= $2
     ORDER BY from_day DESC LIMIT 1`,
    [userId, day],
  );
  if (rows[0]) return { kcal: rows[0].kcal_goal, water_ml: rows[0].water_goal_ml };
  const u = await query('SELECT kcal_goal, water_goal_ml FROM users WHERE id = $1', [userId]);
  return { kcal: u.rows[0].kcal_goal, water_ml: u.rows[0].water_goal_ml };
}

app.get('/api/goal', auth, route(async (req, res) => {
  if (!isDay(req.query.day)) throw new HttpError(400, 'Jour invalide');
  res.json(await goalsFor(req.user.id, req.query.day));
}));

app.post('/api/foods', auth, route(async (req, res) => {
  checkDayMeal(req.body);
  if (req.body.quick) {
    const q = quickValues(req.body);
    const { rows } = await query(
      `INSERT INTO food_entries (user_id, day, meal, name, quantity_g, kcal_100g, proteins_100g, carbs_100g, fat_100g, is_quick)
       VALUES ($1, $2, $3, $4, 100, $5, $6, $7, $8, true) RETURNING *`,
      [req.user.id, req.body.day, req.body.meal, q.name, q.kcal, q.proteins, q.carbs, q.fat],
    );
    return res.status(201).json(rows[0]);
  }
  res.status(201).json(await insertFood({ query }, req.user.id, req.body.day, req.body.meal, req.body));
}));

// Plusieurs aliments d'un coup (recette) : tout ou rien
app.post('/api/foods/batch', auth, route(async (req, res) => {
  const b = req.body;
  checkDayMeal(b);
  if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 100) {
    throw new HttpError(400, 'Liste d\'aliments invalide');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rows = [];
    for (const item of b.items) rows.push(await insertFood(client, req.user.id, b.day, b.meal, item));
    await client.query('COMMIT');
    res.status(201).json(rows);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

app.patch('/api/foods/:id', auth, route(async (req, res) => {
  if (req.body.quick) {
    const q = quickValues(req.body);
    const { rows } = await query(
      `UPDATE food_entries SET name = $3, kcal_100g = $4, proteins_100g = $5, carbs_100g = $6, fat_100g = $7
       WHERE id = $1 AND user_id = $2 AND is_quick RETURNING *`,
      [Number(req.params.id), req.user.id, q.name, q.kcal, q.proteins, q.carbs, q.fat],
    );
    if (!rows[0]) throw new HttpError(404, 'Aliment introuvable');
    return res.json(rows[0]);
  }
  if (req.body.product) {
    // Fiche corrigée : l'entrée reprend les nouvelles valeurs (nom, marque, valeurs pour 100 g, portion)
    const f = cleanItem(req.body.product);
    const { rows } = await query(
      `UPDATE food_entries SET name = $3, brand = $4, image_url = COALESCE($5, image_url), kcal_100g = $6,
         proteins_100g = $7, carbs_100g = $8, fat_100g = $9, serving_g = $10, serving_label = $11
       WHERE id = $1 AND user_id = $2 AND NOT is_quick RETURNING *`,
      [Number(req.params.id), req.user.id, f.name, f.brand, f.image_url, f.kcal_100g, f.proteins_100g,
        f.carbs_100g, f.fat_100g, f.serving_g, f.serving_label],
    );
    if (!rows[0]) throw new HttpError(404, 'Aliment introuvable');
    return res.json(rows[0]);
  }
  const meal = MEALS.includes(req.body.meal) ? req.body.meal : null;
  const quantity = req.body.quantity_g !== undefined ? num(req.body.quantity_g, { min: 0.1, max: 10000 }) : null;
  const { rows } = await query(
    `UPDATE food_entries SET quantity_g = COALESCE($3, quantity_g), meal = COALESCE($4, meal)
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [Number(req.params.id), req.user.id, quantity, meal],
  );
  if (!rows[0]) throw new HttpError(404, 'Aliment introuvable');
  res.json(rows[0]);
}));

app.delete('/api/foods/:id', auth, route(async (req, res) => {
  await query('DELETE FROM food_entries WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
  res.status(204).end();
}));


/* -------------------------------------------------
   4. EAU
------------------------------------------------- */

app.get('/api/water', auth, route(async (req, res) => {
  if (!isDay(req.query.day)) throw new HttpError(400, 'Jour invalide');
  const { rows } = await query(
    'SELECT * FROM water_entries WHERE user_id = $1 AND day = $2 ORDER BY created_at',
    [req.user.id, req.query.day],
  );
  res.json(rows);
}));

app.post('/api/water', auth, route(async (req, res) => {
  if (!isDay(req.body.day)) throw new HttpError(400, 'Jour invalide');
  const amount = Math.round(num(req.body.amount_ml, { min: 1, max: 5000, fallback: req.user.water_step_ml }));
  const { rows } = await query(
    'INSERT INTO water_entries (user_id, day, amount_ml) VALUES ($1, $2, $3) RETURNING *',
    [req.user.id, req.body.day, amount],
  );
  res.status(201).json(rows[0]);
}));

app.delete('/api/water/:id', auth, route(async (req, res) => {
  await query('DELETE FROM water_entries WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
  res.status(204).end();
}));


/* -------------------------------------------------
   5. STATISTIQUES (calendrier : jours remplis du mois)
------------------------------------------------- */

app.get('/api/month', auth, route(async (req, res) => {
  const month = String(req.query.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'Mois invalide');
  const start = `${month}-01`;
  const { rows } = await query(
    `SELECT day, SUM(kcal) AS kcal, SUM(water) AS water FROM (
       SELECT day, quantity_g * kcal_100g / 100 AS kcal, 0 AS water FROM food_entries
        WHERE user_id = $1 AND day >= $2::date AND day < ($2::date + interval '1 month')
       UNION ALL
       SELECT day, 0, amount_ml FROM water_entries
        WHERE user_id = $1 AND day >= $2::date AND day < ($2::date + interval '1 month')
     ) t GROUP BY day ORDER BY day`,
    [req.user.id, start],
  );
  res.json(rows.map((r) => ({ day: r.day, kcal: Math.round(r.kcal), water_ml: Number(r.water) })));
}));


/* -------------------------------------------------
   6. OPEN FOOD FACTS (proxy : User-Agent propre + format simplifié)
------------------------------------------------- */

const OFF_FIELDS = 'code,product_name,product_name_fr,brands,nutriments,image_small_url,serving_quantity,serving_size,quantity,'
  + 'categories,ingredients_text_fr,ingredients_text';

function cleanProduct(p) {
  const n = p.nutriments || {};
  const brands = Array.isArray(p.brands) ? p.brands : String(p.brands || '').split(',');
  return {
    source: 'off',
    barcode: p.code,
    name: p.product_name_fr || p.product_name || 'Produit sans nom',
    brand: brands.map((b) => b.replace(/^[a-z]{2}:/, '').trim()).filter(Boolean).slice(0, 2).join(', ') || null,
    image_url: p.image_small_url || null,
    serving_g: Number(p.serving_quantity) || null,
    serving_label: p.serving_size || null,   // ex. « 1 cookie (65 g) », tel que donné par Open Food Facts
    package: p.quantity || null,
    kcal_100g: n['energy-kcal_100g'] ?? (n.energy_100g ? n.energy_100g / 4.184 : 0),
    proteins_100g: n.proteins_100g ?? 0,
    carbs_100g: n.carbohydrates_100g ?? 0,
    fat_100g: n.fat_100g ?? 0,
    // Détail de la fiche : sert à pré-remplir le formulaire « Modifier la fiche »
    saturated_fat_100g: n['saturated-fat_100g'] ?? null,
    sugars_100g: n.sugars_100g ?? null,
    fiber_100g: n.fiber_100g ?? null,
    salt_100g: n.salt_100g ?? null,
    categories: p.categories || null,
    ingredients: p.ingredients_text_fr || p.ingredients_text || null,
  };
}

async function offFetch(url) {
  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': OFF_UA },
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    // Réseau / DNS / délai dépassé : message clair plutôt qu'« Erreur serveur »
    console.error('Open Food Facts injoignable :', err.cause?.code || err.name, url.split('?')[0]);
    throw new HttpError(502, 'Open Food Facts est injoignable pour le moment, réessaie dans un instant');
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new HttpError(502, 'Open Food Facts ne répond pas');
  return response.json();
}

/* --- Aliments ajoutés par les utilisateurs (absents d'Open Food Facts) --- */

// Colonnes des aliments créés, sans la photo (lourde)
const CUSTOM_COLS = `id, created_by, barcode, name, brand, serving_g, quantity, categories, ingredients,
  kcal_100g, proteins_100g, carbs_100g, fat_100g, saturated_fat_100g, sugars_100g, fiber_100g, salt_100g,
  image_updated_at, image_url, from_off`;

const customProduct = (c) => ({
  source: 'custom',
  custom_id: c.id,
  created_by: c.created_by,
  from_off: c.from_off,   // fiche Open Food Facts corrigée sur le site
  barcode: c.barcode,
  name: c.name,
  brand: c.brand,
  image_url: c.image_updated_at ? `/api/custom-foods/${c.id}/image?v=${new Date(c.image_updated_at).getTime()}` : c.image_url,
  serving_g: c.serving_g,
  serving_label: null,
  package: c.quantity,
  kcal_100g: c.kcal_100g,
  proteins_100g: c.proteins_100g,
  carbs_100g: c.carbs_100g,
  fat_100g: c.fat_100g,
  saturated_fat_100g: c.saturated_fat_100g,
  sugars_100g: c.sugars_100g,
  fiber_100g: c.fiber_100g,
  salt_100g: c.salt_100g,
  categories: c.categories,
  ingredients: c.ingredients,
});

async function searchCustom(q) {
  const { rows } = await query(
    `SELECT ${CUSTOM_COLS} FROM custom_foods
     WHERE name ILIKE '%' || $1 || '%' OR brand ILIKE '%' || $1 || '%' OR barcode = $1
     ORDER BY name LIMIT 10`,
    [q.replace(/[%_\\]/g, '\\$&')],
  );
  return rows.map(customProduct);
}

async function hiddenSet() {
  const { rows } = await query('SELECT barcode FROM hidden_products');
  return new Set(rows.map((r) => r.barcode));
}

app.get('/api/off/search', auth, route(async (req, res) => {
  const q = text(req.query.q, 100);
  if (!q) return res.json([]);
  const size = Math.round(num(req.query.size, { min: 5, max: 50, fallback: 25 }));
  const url = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}`
    + `&page_size=${size}&langs=fr&fields=${OFF_FIELDS}`;
  // Nos aliments d'abord ; si Open Food Facts est en panne, on garde au moins les nôtres
  const [custom, off] = await Promise.allSettled([searchCustom(q), offFetch(url)]);
  if (custom.status === 'rejected') throw custom.reason;
  let offList = off.status === 'fulfilled' ? (off.value?.hits || []).map(cleanProduct) : [];
  if (off.status === 'rejected' && custom.value.length === 0) throw off.reason;
  // Produits OFF corrigés sur le site : on montre notre fiche à la place (même code-barres)
  const codes = offList.map((p) => p.barcode).filter(Boolean);
  if (codes.length) {
    const { rows } = await query(`SELECT ${CUSTOM_COLS} FROM custom_foods WHERE barcode = ANY($1)`, [codes]);
    const fixed = new Map(rows.map((c) => [c.barcode, customProduct(c)]));
    const shown = new Set(custom.value.map((p) => p.barcode).filter(Boolean));
    offList = offList
      .map((p) => fixed.get(p.barcode) || p)
      .filter((p) => !(p.source === 'custom' && shown.has(p.barcode)));
  }
  // Produits masqués par un admin : retirés (l'admin peut les voir pour les réafficher)
  const hidden = await hiddenSet();
  const showHidden = req.query.hidden === '1' && req.user.is_admin;
  offList = offList
    .map((p) => (hidden.has(p.barcode) ? { ...p, hidden: true } : p))
    .filter((p) => !p.hidden || showHidden);
  res.json([...custom.value, ...offList]);
}));

// Masquer / réafficher un produit Open Food Facts dans l'app (admin)
app.post('/api/hidden-products', auth, route(async (req, res) => {
  if (!req.user.is_admin) throw new HttpError(403, 'Réservé aux administrateurs');
  const code = String(req.body.barcode || '').replace(/\D/g, '');
  if (!code) throw new HttpError(400, 'Code-barres invalide');
  await query('INSERT INTO hidden_products (barcode, hidden_by) VALUES ($1, $2) ON CONFLICT DO NOTHING', [code, req.user.id]);
  console.log(`admin ${req.user.id} a masqué le produit ${code}`);
  res.status(204).end();
}));

app.delete('/api/hidden-products/:code', auth, route(async (req, res) => {
  if (!req.user.is_admin) throw new HttpError(403, 'Réservé aux administrateurs');
  await query('DELETE FROM hidden_products WHERE barcode = $1', [String(req.params.code).replace(/\D/g, '')]);
  res.status(204).end();
}));

app.get('/api/off/product/:code', auth, route(async (req, res) => {
  const code = String(req.params.code).replace(/\D/g, '');
  if (!code) throw new HttpError(400, 'Code-barres invalide');
  // Un même produit peut être lu en UPC-A (12 chiffres) ou en EAN-13 (le même avec un 0 devant)
  const codes = [code];
  if (code.length === 12) codes.push(`0${code}`);
  if (code.length === 13 && code.startsWith('0')) codes.push(code.slice(1));
  const { rows } = await query(`SELECT ${CUSTOM_COLS} FROM custom_foods WHERE barcode = ANY($1)`, [codes]);
  if (rows[0]) return res.json(customProduct(rows[0]));
  const hidden = await hiddenSet();
  if (codes.some((c) => hidden.has(c)) && !req.user.is_admin) throw new HttpError(404, 'Produit introuvable');
  for (const c of codes) {
    const data = await offFetch(`https://world.openfoodfacts.org/api/v2/product/${c}.json?fields=${OFF_FIELDS}`);
    if (data && data.status !== 0 && data.product) return res.json(cleanProduct({ ...data.product, code: c }));
  }
  throw new HttpError(404, 'Produit introuvable');
}));

const optNum = (v, max) => (v === undefined || v === null || v === '' ? null : num(v, { max }));

// Valeurs d'une fiche (après le nom), dans l'ordre des colonnes brand → salt_100g
const foodValues = (b) => [
  text(b.brand, 200),
  b.serving_g ? num(b.serving_g, { min: 0.1, max: 10000 }) : null,
  text(b.quantity, 60), text(b.categories, 300), text(b.ingredients, 3000),
  num(b.kcal_100g, { max: 1000 }),
  num(b.proteins_100g, { fallback: 0, max: 100 }),
  num(b.carbs_100g, { fallback: 0, max: 100 }),
  num(b.fat_100g, { fallback: 0, max: 100 }),
  optNum(b.saturated_fat_100g, 100), optNum(b.sugars_100g, 100),
  optNum(b.fiber_100g, 100), optNum(b.salt_100g, 100),
];

// Seules les photos d'Open Food Facts sont gardées en lien
const offImageUrl = (url) => (/^https:\/\/images\.openfoodfacts\.org\//.test(String(url || '')) ? String(url).slice(0, 500) : null);

// Les favoris gardent une copie de la fiche : on y reporte les nouvelles valeurs
async function refreshFavorites(food) {
  const product = customProduct(food);
  const keys = [`c:${food.id}`, food.barcode && `b:${food.barcode}`].filter(Boolean);
  const fields = ['source', 'custom_id', 'name', 'brand', 'image_url', 'serving_g', 'package',
    'kcal_100g', 'proteins_100g', 'carbs_100g', 'fat_100g'];
  const patch = Object.fromEntries(fields.map((k) => [k, product[k] ?? null]));
  await query('UPDATE favorite_foods SET product = product || $2::jsonb WHERE key = ANY($1)', [keys, patch]);
}

app.post('/api/custom-foods', auth, route(async (req, res) => {
  const b = req.body;
  const name = text(b.name, 200);
  if (!name) throw new HttpError(400, 'Nom requis');
  const barcode = text(String(b.barcode ?? '').replace(/\D/g, ''), 14);
  const { rows } = await query(
    `INSERT INTO custom_foods (created_by, barcode, name, brand, serving_g, quantity, categories, ingredients,
       kcal_100g, proteins_100g, carbs_100g, fat_100g, saturated_fat_100g, sugars_100g, fiber_100g, salt_100g,
       from_off, image_url)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     ON CONFLICT (barcode) DO NOTHING RETURNING ${CUSTOM_COLS}`,
    [
      req.user.id, barcode, name, ...foodValues(b),
      Boolean(b.from_off && barcode), b.from_off ? offImageUrl(b.image_url) : null,
    ],
  );
  if (!rows[0]) throw new HttpError(409, 'Un aliment existe déjà avec ce code-barres');
  if (rows[0].from_off) await refreshFavorites(rows[0]);

  // Envoi facultatif à Open Food Facts (il faut un code-barres et le compte OFF configuré)
  let off = null;
  if (b.send_off && OFF_ENABLED) {
    off = barcode ? await contributeToOff(rows[0]) : { ok: false, message: 'Code-barres requis pour Open Food Facts' };
  }
  res.status(201).json({ ...customProduct(rows[0]), off });
}));

// Corriger une fiche du site : ouvert à tous les comptes (les fiches sont partagées).
// Les repas déjà notés gardent leurs valeurs ; les favoris sont mis à jour.
app.put('/api/custom-foods/:id', auth, route(async (req, res) => {
  const b = req.body;
  const name = text(b.name, 200);
  if (!name) throw new HttpError(400, 'Nom requis');
  const { rows } = await query(
    `UPDATE custom_foods SET name = $2, brand = $3, serving_g = $4, quantity = $5, categories = $6, ingredients = $7,
       kcal_100g = $8, proteins_100g = $9, carbs_100g = $10, fat_100g = $11, saturated_fat_100g = $12,
       sugars_100g = $13, fiber_100g = $14, salt_100g = $15, updated_by = $16, updated_at = now()
     WHERE id = $1 RETURNING ${CUSTOM_COLS}`,
    [Number(req.params.id), name, ...foodValues(b), req.user.id],
  );
  if (!rows[0]) throw new HttpError(404, 'Aliment introuvable');
  await refreshFavorites(rows[0]);

  let off = null;
  if (b.send_off && OFF_ENABLED) {
    off = rows[0].barcode ? await contributeToOff(rows[0]) : { ok: false, message: 'Code-barres requis pour Open Food Facts' };
  }
  res.json({ ...customProduct(rows[0]), off });
}));


async function offPost(url, body, label) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'User-Agent': OFF_UA },
      body,
      signal: AbortSignal.timeout(30000),
    });
    const data = await response.json().catch(() => ({}));
    const ok = response.ok && (data.status === 1 || data.status === 'status ok');
    if (ok) return { ok: true, message: `${label} envoyé à Open Food Facts` };
    const detail = data.status_verbose || data.error || response.status;
    console.error(`Open Food Facts a refusé : ${label}`, response.status, detail);
    return { ok: false, message: `Open Food Facts a refusé : ${label} (${detail})` };
  } catch (err) {
    console.error('Open Food Facts injoignable :', err.message);
    return { ok: false, message: 'Open Food Facts injoignable' };
  }
}

async function contributeToOff(food) {
  const form = new URLSearchParams({
    code: food.barcode,
    user_id: OFF_USER,
    password: OFF_PASSWORD,
    lc: 'fr',
    lang: 'fr',
    product_name: food.name,
    product_name_fr: food.name,
    brands: food.brand || '',
    nutrition_data_per: '100g',
    comment: 'Ajouté depuis FoodTracking',
  });
  if (food.quantity) form.set('quantity', food.quantity);
  if (food.serving_g) form.set('serving_size', `${food.serving_g} g`);
  if (food.categories) form.set('categories', food.categories);
  if (food.ingredients) form.set('ingredients_text_fr', food.ingredients);
  const nutriments = {
    'energy-kcal': [food.kcal_100g, 'kcal'],
    fat: [food.fat_100g, 'g'],
    'saturated-fat': [food.saturated_fat_100g, 'g'],
    carbohydrates: [food.carbs_100g, 'g'],
    sugars: [food.sugars_100g, 'g'],
    fiber: [food.fiber_100g, 'g'],
    proteins: [food.proteins_100g, 'g'],
    salt: [food.salt_100g, 'g'],
  };
  for (const [key, [value, unit]] of Object.entries(nutriments)) {
    if (value === null || value === undefined) continue;
    form.set(`nutriment_${key}`, String(value));
    form.set(`nutriment_${key}_unit`, unit);
  }
  return offPost('https://world.openfoodfacts.org/cgi/product_jqm2.pl', form, 'La fiche');
}

// Photo envoyée à Open Food Facts : front (produit), ingredients, nutrition (tableau)
const OFF_PHOTO_FIELDS = { front: 'La photo du produit', ingredients: 'La photo des ingrédients', nutrition: 'La photo du tableau' };

function contributeImageToOff(barcode, field, buffer) {
  const imagefield = `${field}_fr`;
  const form = new FormData();
  form.set('code', barcode);
  form.set('user_id', OFF_USER);
  form.set('password', OFF_PASSWORD);
  form.set('imagefield', imagefield);
  form.set(`imgupload_${imagefield}`, new Blob([buffer], { type: 'image/jpeg' }), `${field}.jpg`);
  return offPost('https://world.openfoodfacts.org/cgi/product_image_upload.pl', form, OFF_PHOTO_FIELDS[field]);
}

const rawImage = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '2mb' });

async function ownCustomFood(id, userId) {
  const { rows } = await query('SELECT id, barcode, created_by FROM custom_foods WHERE id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'Aliment introuvable');
  if (rows[0].created_by !== userId) throw new HttpError(403, 'Seul le créateur peut modifier la photo');
  return rows[0];
}

// Photo du produit (gardée sur le site) ; ?off=1 l'envoie aussi à Open Food Facts
app.put('/api/custom-foods/:id/image', auth, rawImage, route(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Image invalide');
  const food = await ownCustomFood(Number(req.params.id), req.user.id);
  const { rows } = await query(
    `UPDATE custom_foods SET image = $2, image_updated_at = now() WHERE id = $1 RETURNING ${CUSTOM_COLS}`,
    [food.id, req.body],
  );
  const off = req.query.off === '1' && OFF_ENABLED && food.barcode
    ? await contributeImageToOff(food.barcode, 'front', req.body) : null;
  res.json({ ...customProduct(rows[0]), off });
}));

// Photos uniquement pour Open Food Facts (ingrédients, tableau nutritionnel)
app.post('/api/custom-foods/:id/off-photo', auth, rawImage, route(async (req, res) => {
  const field = String(req.query.field);
  if (!['ingredients', 'nutrition'].includes(field)) throw new HttpError(400, 'Type de photo invalide');
  if (!OFF_ENABLED) throw new HttpError(400, 'Compte Open Food Facts non configuré');
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Image invalide');
  const food = await ownCustomFood(Number(req.params.id), req.user.id);
  if (!food.barcode) throw new HttpError(400, 'Code-barres requis pour Open Food Facts');
  res.json({ off: await contributeImageToOff(food.barcode, field, req.body) });
}));

app.get('/api/custom-foods/:id/image', auth, route(async (req, res) => {
  const { rows } = await query('SELECT image FROM custom_foods WHERE id = $1', [Number(req.params.id)]);
  if (!rows[0]?.image) throw new HttpError(404, 'Pas de photo');
  const buf = rows[0].image;
  const type = buf[0] === 0x89 ? 'image/png' : buf[0] === 0x52 ? 'image/webp' : 'image/jpeg';
  res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000' }).send(buf);
}));

app.delete('/api/custom-foods/:id', auth, route(async (req, res) => {
  const { rowCount } = await query(
    'DELETE FROM custom_foods WHERE id = $1 AND (created_by = $2 OR $3)', [Number(req.params.id), req.user.id, Boolean(req.user.is_admin)],
  );
  if (!rowCount) throw new HttpError(404, 'Aliment introuvable (seul son créateur peut le supprimer)');
  res.status(204).end();
}));


/* -------------------------------------------------
   7. FAVORIS
------------------------------------------------- */

// Clé unique d'un aliment : code-barres, sinon aliment perso, sinon nom
function itemKey(f) {
  if (f.barcode) return `b:${f.barcode}`;
  if (f.custom_id) return `c:${f.custom_id}`;
  return `n:${f.name.toLowerCase()}|${(f.brand || '').toLowerCase()}`;
}

app.get('/api/favorites', auth, route(async (req, res) => {
  const { rows } = await query(
    'SELECT id, key, product FROM favorite_foods WHERE user_id = $1 ORDER BY product->>\'name\'',
    [req.user.id],
  );
  res.json(rows.map((r) => ({ ...r.product, favorite_id: r.id, key: r.key })));
}));

app.post('/api/favorites', auth, route(async (req, res) => {
  const product = cleanItem(req.body);
  const key = itemKey(product);
  const { rows } = await query(
    `INSERT INTO favorite_foods (user_id, key, product) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, key) DO UPDATE SET product = EXCLUDED.product RETURNING id, key, product`,
    [req.user.id, key, product],
  );
  res.status(201).json({ ...rows[0].product, favorite_id: rows[0].id, key: rows[0].key });
}));

app.delete('/api/favorites/:id', auth, route(async (req, res) => {
  await query('DELETE FROM favorite_foods WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
  res.status(204).end();
}));


/* -------------------------------------------------
   8. RECETTES
------------------------------------------------- */

const recipeImageVersion = (r) => (r.image_updated_at ? new Date(r.image_updated_at).getTime() : null);

async function loadRecipes(userId, recipeId = null) {
  const { rows } = await query(
    `SELECT r.id, r.name, r.description, r.tags, r.image_updated_at,
            COALESCE(json_agg(json_build_object('product', i.product, 'quantity_g', i.quantity_g) ORDER BY i.position)
                     FILTER (WHERE i.id IS NOT NULL), '[]') AS items
     FROM recipes r LEFT JOIN recipe_items i ON i.recipe_id = r.id
     WHERE r.user_id = $1 AND ($2::int IS NULL OR r.id = $2)
     GROUP BY r.id ORDER BY r.name`,
    [userId, recipeId],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description || '',
    tags: r.tags || [],
    image_version: recipeImageVersion(r),
    items: r.items.map((i) => ({ ...i.product, quantity_g: Number(i.quantity_g) })),
  }));
}

// Tags possibles (les mêmes côté site)
const RECIPE_TAGS = ['breakfast', 'lunch', 'dinner', 'snack', 'dessert', 'veggie', 'quick', 'protein', 'light'];

// Enregistre nom + aliments (remplace la liste existante)
async function saveRecipe(userId, recipeId, body) {
  const name = text(body.name, 120);
  if (!name) throw new HttpError(400, 'Nom de la recette requis');
  const description = text(body.description, 5000);   // préparation, cuisson… (retours à la ligne gardés)
  const tags = Array.isArray(body.tags) ? [...new Set(body.tags.filter((t) => RECIPE_TAGS.includes(t)))] : [];
  if (!Array.isArray(body.items) || body.items.length === 0) throw new HttpError(400, 'Ajoute au moins un aliment');
  if (body.items.length > 100) throw new HttpError(400, 'Trop d\'aliments');
  const items = body.items.map((i) => ({ product: cleanItem(i), quantity_g: num(i.quantity_g, { min: 0.1, max: 10000 }) }));

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let id = recipeId;
    if (id) {
      const { rowCount } = await client.query(
        'UPDATE recipes SET name = $3, description = $4, tags = $5, updated_at = now() WHERE id = $1 AND user_id = $2',
        [id, userId, name, description, tags],
      );
      if (!rowCount) throw new HttpError(404, 'Recette introuvable');
      await client.query('DELETE FROM recipe_items WHERE recipe_id = $1', [id]);
    } else {
      const { rows } = await client.query(
        'INSERT INTO recipes (user_id, name, description, tags) VALUES ($1, $2, $3, $4) RETURNING id',
        [userId, name, description, tags],
      );
      id = rows[0].id;
    }
    for (const [position, item] of items.entries()) {
      await client.query(
        'INSERT INTO recipe_items (recipe_id, position, product, quantity_g) VALUES ($1, $2, $3, $4)',
        [id, position, item.product, item.quantity_g],
      );
    }
    await client.query('COMMIT');
    return id;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

app.get('/api/recipes', auth, route(async (req, res) => res.json(await loadRecipes(req.user.id))));

// Nouvelles recettes partagées par les autres depuis ma dernière visite de l'onglet Communauté
app.get('/api/community/recipes/unread', auth, route(async (req, res) => {
  const { rows } = await query(
    `SELECT count(*)::int AS n FROM recipes r JOIN users u ON u.id = r.user_id AND u.share_recipes
     WHERE r.user_id <> $1 AND r.created_at > (SELECT recipes_seen_at FROM users WHERE id = $1)`,
    [req.user.id],
  );
  res.json({ unread: rows[0].n });
}));

app.post('/api/community/recipes/seen', auth, route(async (req, res) => {
  await query('UPDATE users SET recipes_seen_at = now() WHERE id = $1', [req.user.id]);
  res.status(204).end();
}));

// Recettes partagées par les autres comptes : recherche (nom, aliment), tag, 24 par page
app.get('/api/community/recipes', auth, route(async (req, res) => {
  const q = text(req.query.q, 80);
  const tag = RECIPE_TAGS.includes(req.query.tag) ? req.query.tag : null;
  const offset = Math.max(0, Math.round(num(req.query.offset, { max: 100000, fallback: 0 })));
  const { rows } = await query(
    `SELECT r.id, r.name, r.description, r.tags, r.image_updated_at,
            u.id AS author_id, u.name AS author_name, u.avatar_updated_at AS author_avatar,
            COALESCE(json_agg(json_build_object('product', i.product, 'quantity_g', i.quantity_g) ORDER BY i.position)
                     FILTER (WHERE i.id IS NOT NULL), '[]') AS items
     FROM recipes r
     JOIN users u ON u.id = r.user_id AND u.share_recipes
     LEFT JOIN recipe_items i ON i.recipe_id = r.id
     WHERE r.user_id <> $1
       AND ($2::text IS NULL OR $2 = ANY(r.tags))
       AND ($3::text IS NULL OR r.name ILIKE '%' || $3 || '%'
            OR EXISTS (SELECT 1 FROM recipe_items x WHERE x.recipe_id = r.id AND x.product->>'name' ILIKE '%' || $3 || '%'))
     GROUP BY r.id, u.id
     ORDER BY r.updated_at DESC
     LIMIT 25 OFFSET $4`,
    [req.user.id, tag, q ? q.replace(/[%_\\]/g, '\\$&') : null, offset],
  );
  const list = rows.slice(0, 24).map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description || '',
    tags: r.tags || [],
    image_version: recipeImageVersion(r),
    items: r.items.map((i) => ({ ...i.product, quantity_g: Number(i.quantity_g) })),
    author: { id: r.author_id, name: r.author_name, avatar_version: r.author_avatar ? new Date(r.author_avatar).getTime() : null },
  }));
  res.json({ recipes: list, more: rows.length > 24 });
}));

app.post('/api/recipes', auth, route(async (req, res) => {
  const id = await saveRecipe(req.user.id, null, req.body);
  res.status(201).json((await loadRecipes(req.user.id, id))[0]);
}));

// Propriétaire de la recette à modifier : moi, ou n'importe qui si je suis administrateur
async function recipeOwner(req) {
  if (!req.user.is_admin) return req.user.id;
  const { rows } = await query('SELECT user_id FROM recipes WHERE id = $1', [Number(req.params.id)]);
  if (!rows[0]) throw new HttpError(404, 'Recette introuvable');
  return rows[0].user_id;
}

app.put('/api/recipes/:id', auth, route(async (req, res) => {
  const owner = await recipeOwner(req);
  const id = await saveRecipe(owner, Number(req.params.id), req.body);
  res.json((await loadRecipes(owner, id))[0]);
}));

app.delete('/api/recipes/:id', auth, route(async (req, res) => {
  const owner = await recipeOwner(req);
  await query('DELETE FROM recipes WHERE id = $1 AND user_id = $2', [Number(req.params.id), owner]);
  res.status(204).end();
}));

// Photo de la recette (redimensionnée par le navigateur)
app.put('/api/recipes/:id/image', auth, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '800kb' }),
  route(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Image invalide');
    const { rows } = await query(
      `UPDATE recipes SET image = $3, image_updated_at = now() WHERE id = $1 AND user_id = $2
       RETURNING image_updated_at`,
      [Number(req.params.id), await recipeOwner(req), req.body],
    );
    if (!rows[0]) throw new HttpError(404, 'Recette introuvable');
    res.json({ image_version: recipeImageVersion(rows[0]) });
  }));

app.delete('/api/recipes/:id/image', auth, route(async (req, res) => {
  await query(
    'UPDATE recipes SET image = NULL, image_updated_at = NULL WHERE id = $1 AND user_id = $2',
    [Number(req.params.id), await recipeOwner(req)],
  );
  res.json({ image_version: null });
}));

app.get('/api/recipes/:id/image', auth, route(async (req, res) => {
  const { rows } = await query(
    `SELECT r.image FROM recipes r JOIN users u ON u.id = r.user_id
     WHERE r.id = $1 AND (r.user_id = $2 OR u.share_recipes)`, [Number(req.params.id), req.user.id],
  );
  if (!rows[0]?.image) throw new HttpError(404, 'Pas de photo');
  const buf = rows[0].image;
  const type = buf[0] === 0x89 ? 'image/png' : buf[0] === 0x52 ? 'image/webp' : 'image/jpeg';
  res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000' }).send(buf);
}));


/* -------------------------------------------------
   8 bis. CLÉ API PERSONNELLE + API v1 (lecture seule des totaux)
------------------------------------------------- */

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

// Crée (ou remplace) la clé : elle n'est renvoyée qu'une fois, seule son empreinte est gardée
app.post('/api/me/api-key', auth, route(async (req, res) => {
  const key = `ft_${crypto.randomBytes(24).toString('base64url')}`;
  const { rows } = await query(
    `UPDATE users SET api_key_hash = $2, api_key_prefix = $3, api_key_created_at = now(), api_key_used_at = NULL
     WHERE id = $1 RETURNING ${RET_USER}`,
    [req.user.id, sha256(key), `${key.slice(0, 9)}…`],
  );
  res.status(201).json({ key, user: publicUser(rows[0]) });
}));

app.delete('/api/me/api-key', auth, route(async (req, res) => {
  const { rows } = await query(
    `UPDATE users SET api_key_hash = NULL, api_key_prefix = NULL, api_key_created_at = NULL, api_key_used_at = NULL
     WHERE id = $1 RETURNING ${RET_USER}`,
    [req.user.id],
  );
  res.json(publicUser(rows[0]));
}));

// CORS ouvert : l'API v1 s'utilise avec la clé, jamais avec le cookie du site
app.use('/api/v1', (req, res, next) => {
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, X-API-Key',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  });
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

const apiHits = new Map();
const apiKeyAuth = route(async (req, _res, next) => {
  const header = req.get('authorization') || '';
  const key = req.get('x-api-key') || (header.startsWith('Bearer ') ? header.slice(7).trim() : '') || '';
  if (!key.startsWith('ft_')) throw new HttpError(401, 'Clé API manquante (en-tête Authorization: Bearer ft_…)');
  const hash = sha256(key);
  // 120 requêtes par minute et par clé
  const now = Date.now();
  const hit = apiHits.get(hash) || { count: 0, reset: now + 60000 };
  if (now > hit.reset) { hit.count = 0; hit.reset = now + 60000; }
  hit.count += 1;
  apiHits.set(hash, hit);
  if (hit.count > 120) throw new HttpError(429, 'Trop de requêtes, réessaie dans une minute');
  const { rows } = await query(
    `UPDATE users SET api_key_used_at = now() WHERE api_key_hash = $1
     RETURNING id, name, kcal_goal, water_goal_ml`, [hash],
  );
  if (!rows[0]) throw new HttpError(401, 'Clé API invalide ou révoquée');
  req.apiUser = rows[0];
  next();
});

// Jour courant à Paris (le serveur peut être en UTC)
const todayParis = () => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const r1 = (n) => Math.round(Number(n) * 10) / 10;

app.get('/api/v1/day', apiKeyAuth, route(async (req, res) => {
  const day = req.query.date || todayParis();
  if (!isDay(day)) throw new HttpError(400, 'Date invalide (format AAAA-MM-JJ)');
  const u = req.apiUser;
  const [foods, water] = await Promise.all([
    query('SELECT * FROM food_entries WHERE user_id = $1 AND day = $2 ORDER BY created_at', [u.id, day]),
    query('SELECT COALESCE(SUM(amount_ml), 0) AS ml FROM water_entries WHERE user_id = $1 AND day = $2', [u.id, day]),
  ]);
  const values = (f) => {
    const k = f.quantity_g / 100;
    return { kcal: f.kcal_100g * k, proteins_g: f.proteins_100g * k, carbs_g: f.carbs_100g * k, fat_g: f.fat_100g * k };
  };
  const sum = (list) => list.reduce((t, f) => {
    const v = values(f);
    Object.keys(t).forEach((key) => { t[key] += v[key]; });
    return t;
  }, { kcal: 0, proteins_g: 0, carbs_g: 0, fat_g: 0 });
  const rounded = (t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, k === 'kcal' ? Math.round(v) : r1(v)]));

  res.json({
    date: day,
    user: u.name,
    goals: await goalsFor(u.id, day),
    totals: { ...rounded(sum(foods.rows)), water_ml: Number(water.rows[0].ml) },
    weight_kg: (await dailyWeights(u.id, day, day))[0]?.weight_kg ?? null,
    meals: Object.fromEntries(MEALS.map((m) => {
      const list = foods.rows.filter((f) => f.meal === m);
      return [m, { ...rounded(sum(list)), items: list.length }];
    })),
    entries: foods.rows.map((f) => ({
      meal: f.meal,
      name: f.name,
      brand: f.brand,
      quantity_g: f.is_quick ? null : r1(f.quantity_g),
      quick: f.is_quick,
      ...rounded(values(f)),
    })),
  });
}));

// Totaux par jour (jours vides inclus, à zéro) : sert à l'API v1 et à l'onglet Statistiques
async function dailyTotals(userId, from, to) {
  const { rows } = await query(
    `SELECT d::date AS day,
            COALESCE(f.kcal, 0) AS kcal, COALESCE(f.p, 0) AS p, COALESCE(f.c, 0) AS c, COALESCE(f.l, 0) AS l,
            COALESCE(f.n, 0) AS n, COALESCE(w.ml, 0) AS ml,
            COALESCE(g.kcal_goal, u.kcal_goal) AS kcal_goal, COALESCE(g.water_goal_ml, u.water_goal_ml) AS water_goal_ml
     FROM generate_series($2::date, $3::date, interval '1 day') d
     JOIN users u ON u.id = $1
     LEFT JOIN LATERAL (
       SELECT kcal_goal, water_goal_ml FROM goal_history
       WHERE user_id = $1 AND from_day <= d::date ORDER BY from_day DESC LIMIT 1
     ) g ON true
     LEFT JOIN (
       SELECT day, SUM(quantity_g * kcal_100g / 100) AS kcal, SUM(quantity_g * proteins_100g / 100) AS p,
              SUM(quantity_g * carbs_100g / 100) AS c, SUM(quantity_g * fat_100g / 100) AS l, COUNT(*) AS n
       FROM food_entries WHERE user_id = $1 AND day BETWEEN $2 AND $3 GROUP BY day
     ) f ON f.day = d::date
     LEFT JOIN (
       SELECT day, SUM(amount_ml) AS ml FROM water_entries WHERE user_id = $1 AND day BETWEEN $2 AND $3 GROUP BY day
     ) w ON w.day = d::date
     ORDER BY d`,
    [userId, from, to],
  );
  return rows.map((r) => ({
    date: r.day,
    kcal: Number(r.kcal),
    proteins: Number(r.p),
    carbs: Number(r.c),
    fat: Number(r.l),
    entries: Number(r.n),
    water_ml: Number(r.ml),
    kcal_goal: r.kcal_goal,
    water_goal_ml: r.water_goal_ml,
  }));
}

app.get('/api/v1/days', apiKeyAuth, route(async (req, res) => {
  const to = req.query.to || todayParis();
  const from = req.query.from || to;
  if (!isDay(from) || !isDay(to)) throw new HttpError(400, 'Dates invalides (format AAAA-MM-JJ)');
  if (from > to) throw new HttpError(400, '« from » doit être avant « to »');
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 366) throw new HttpError(400, '366 jours maximum');
  const rows = await dailyTotals(req.apiUser.id, from, to);
  res.json({
    from,
    to,
    goals: { kcal: req.apiUser.kcal_goal, water_ml: req.apiUser.water_goal_ml },
    days: rows.map((r) => ({
      date: r.day,
      kcal: Math.round(r.kcal),
      proteins_g: r1(r.proteins),
      carbs_g: r1(r.carbs),
      fat_g: r1(r.fat),
      water_ml: r.water_ml,
      goal_kcal: r.kcal_goal,
      goal_water_ml: r.water_goal_ml,
    })),
  });
}));


/* -------------------------------------------------
   8 quater. POIDS
------------------------------------------------- */

const weightJson = (w) => w && ({ id: w.id, day: w.day, time: String(w.time).slice(0, 5), weight_kg: Number(w.weight_kg) });

// Pesées du jour + dernière pesée connue ce jour-là ou avant (et la précédente, pour l'écart)
app.get('/api/weights', auth, route(async (req, res) => {
  if (!isDay(req.query.day)) throw new HttpError(400, 'Jour invalide');
  const [entries, last] = await Promise.all([
    query('SELECT * FROM weight_entries WHERE user_id = $1 AND day = $2 ORDER BY time', [req.user.id, req.query.day]),
    query(
      `SELECT * FROM weight_entries WHERE user_id = $1 AND day <= $2 ORDER BY day DESC, time DESC LIMIT 2`,
      [req.user.id, req.query.day],
    ),
  ]);
  res.json({ entries: entries.rows.map(weightJson), last: weightJson(last.rows[0]) || null, previous: weightJson(last.rows[1]) || null });
}));

app.post('/api/weights', auth, route(async (req, res) => {
  if (!isDay(req.body.day)) throw new HttpError(400, 'Jour invalide');
  const time = /^\d{2}:\d{2}$/.test(req.body.time || '') ? req.body.time : '08:00';
  const weight = num(req.body.weight_kg, { min: 20, max: 400 });
  const { rows } = await query(
    'INSERT INTO weight_entries (user_id, day, time, weight_kg) VALUES ($1, $2, $3, $4) RETURNING *',
    [req.user.id, req.body.day, time, Math.round(weight * 100) / 100],
  );
  res.status(201).json(weightJson(rows[0]));
}));

app.delete('/api/weights/:id', auth, route(async (req, res) => {
  await query('DELETE FROM weight_entries WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
  res.status(204).end();
}));

// Poids par jour (moyenne des pesées du jour) sur une période
async function dailyWeights(userId, from, to) {
  const { rows } = await query(
    `SELECT day, AVG(weight_kg) AS kg FROM weight_entries WHERE user_id = $1 AND day BETWEEN $2 AND $3
     GROUP BY day ORDER BY day`,
    [userId, from, to],
  );
  return rows.map((r) => ({ date: r.day, weight_kg: Math.round(Number(r.kg) * 100) / 100 }));
}


/* -------------------------------------------------
   8 ter. STATISTIQUES (onglet du site)
------------------------------------------------- */

app.get('/api/stats', auth, route(async (req, res) => {
  const to = String(req.query.to || '');
  const days = Math.min(366, Math.max(1, Math.round(num(req.query.days, { min: 1, max: 366, fallback: 7 }))));
  if (!isDay(to)) throw new HttpError(400, 'Jour invalide');
  const shift = (day, n) => {
    const d = new Date(`${day}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const from = shift(to, -(days - 1));
  const prevTo = shift(from, -1);
  const prevFrom = shift(prevTo, -(days - 1));
  const [current, previous, meals, weights] = await Promise.all([
    dailyTotals(req.user.id, from, to),
    dailyTotals(req.user.id, prevFrom, prevTo),
    query(
      `SELECT meal, SUM(quantity_g * kcal_100g / 100) AS kcal, COUNT(DISTINCT day) AS days
       FROM food_entries WHERE user_id = $1 AND day BETWEEN $2 AND $3 GROUP BY meal`,
      [req.user.id, from, to],
    ),
    dailyWeights(req.user.id, from, to),
  ]);
  res.json({
    from,
    to,
    weights,
    goals: { kcal: req.user.kcal_goal, water_ml: req.user.water_goal_ml },
    days: current,
    previous: { from: prevFrom, to: prevTo, days: previous },
    meals: Object.fromEntries(MEALS.map((m) => {
      const row = meals.rows.find((r) => r.meal === m);
      return [m, { kcal: row ? Number(row.kcal) : 0, days: row ? Number(row.days) : 0 }];
    })),
  });
}));


/* -------------------------------------------------
   9. COMMUNAUTÉ : les autres comptes, selon ce qu'ils partagent
------------------------------------------------- */

async function loadMember(id) {
  const { rows } = await query(
    `SELECT id, name, avatar_updated_at, share_food, share_water, share_recipes, bg_updated_at, bg_mode, bg_dim, box_color
     FROM users WHERE id = $1`, [id],
  );
  if (!rows[0]) throw new HttpError(404, 'Utilisateur introuvable');
  return rows[0];
}

const memberJson = (m) => ({
  id: m.id,
  name: m.name,
  avatar_version: m.avatar_updated_at ? new Date(m.avatar_updated_at).getTime() : null,
  share_food: m.share_food,
  share_water: m.share_water,
  share_recipes: m.share_recipes,
  recipes: m.recipes === undefined ? undefined : Number(m.recipes),
  // Apparence du profil (fond d'écran + couleur des boîtes), montrée à ceux qui le visitent
  look: {
    bg_version: m.bg_updated_at ? new Date(m.bg_updated_at).getTime() : null,
    bg_mode: m.bg_mode,
    bg_dim: m.bg_dim,
    box_color: m.box_color,
  },
});

app.get('/api/community', auth, route(async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.name, u.avatar_updated_at, u.share_food, u.share_water, u.share_recipes,
            u.bg_updated_at, u.bg_mode, u.bg_dim, u.box_color,
            (SELECT count(*) FROM recipes r WHERE r.user_id = u.id) AS recipes
     FROM users u WHERE u.id <> $1 ORDER BY lower(u.name)`,
    [req.user.id],
  );
  res.json(rows.map((m) => ({ ...memberJson(m), recipes: m.share_recipes ? Number(m.recipes) : null })));
}));

app.get('/api/users/:id/background', auth, route(async (req, res) => {
  const { rows } = await query('SELECT bg_image FROM users WHERE id = $1', [Number(req.params.id)]);
  if (!rows[0]?.bg_image) throw new HttpError(404, 'Pas de fond');
  const buf = rows[0].bg_image;
  const type = buf[0] === 0x89 ? 'image/png' : buf[0] === 0x52 ? 'image/webp' : 'image/jpeg';
  res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000' }).send(buf);
}));

app.get('/api/users/:id/avatar', auth, route(async (req, res) => {
  const { rows } = await query('SELECT avatar FROM users WHERE id = $1', [Number(req.params.id)]);
  if (!rows[0]?.avatar) throw new HttpError(404, 'Pas de photo');
  const buf = rows[0].avatar;
  const type = buf[0] === 0x89 ? 'image/png' : buf[0] === 0x52 ? 'image/webp' : 'image/jpeg';
  res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000' }).send(buf);
}));

// Journal + eau d'un jour : chaque partie est null si la personne ne la partage pas
app.get('/api/users/:id/day', auth, route(async (req, res) => {
  if (!isDay(req.query.day)) throw new HttpError(400, 'Jour invalide');
  const m = await loadMember(Number(req.params.id));
  const [foods, water] = await Promise.all([
    m.share_food
      ? query('SELECT * FROM food_entries WHERE user_id = $1 AND day = $2 ORDER BY created_at', [m.id, req.query.day])
      : null,
    m.share_water
      ? query('SELECT amount_ml, created_at FROM water_entries WHERE user_id = $1 AND day = $2 ORDER BY created_at', [m.id, req.query.day])
      : null,
  ]);
  res.json({ member: memberJson(m), foods: foods?.rows ?? null, water: water?.rows ?? null });
}));

app.get('/api/users/:id/recipes', auth, route(async (req, res) => {
  const m = await loadMember(Number(req.params.id));
  if (!m.share_recipes) throw new HttpError(403, 'Recettes privées');
  res.json(await loadRecipes(m.id));
}));

// Copier la recette d'un autre compte dans les miennes (photo comprise)
app.post('/api/recipes/:id/copy', auth, route(async (req, res) => {
  const { rows } = await query(
    `SELECT r.id, r.user_id FROM recipes r JOIN users u ON u.id = r.user_id
     WHERE r.id = $1 AND (r.user_id = $2 OR u.share_recipes)`, [Number(req.params.id), req.user.id],
  );
  if (!rows[0]) throw new HttpError(404, 'Recette introuvable');
  const [src] = await loadRecipes(rows[0].user_id, rows[0].id);
  const id = await saveRecipe(req.user.id, null, { name: src.name, description: src.description, tags: src.tags, items: src.items });
  await query(
    `UPDATE recipes SET image = s.image, image_updated_at = s.image_updated_at
     FROM recipes s WHERE recipes.id = $1 AND s.id = $2`, [id, src.id],
  );
  res.status(201).json((await loadRecipes(req.user.id, id))[0]);
}));


/* -------------------------------------------------
   9 ter. BADGES : 3 niveaux (bronze, argent, or) par famille, jamais perdus une fois obtenus
------------------------------------------------- */

const BADGE_FAMILIES = ['food_streak', 'water_streak', 'custom', 'recipes'];
const BADGE_STEPS = { food_streak: [5, 50, 100], water_streak: [5, 50, 100], custom: [1, 2, 3], recipes: [1, 5, 15] };

// Plus longue suite de jours consécutifs, et suite en cours (jusqu'à aujourd'hui ou hier)
function streaks(days) {
  const nums = days.map((d) => Math.round(Date.parse(`${d}T12:00:00Z`) / 86400000)).sort((a, b) => a - b);
  let best = 0; let run = 0; let prev = null;
  for (const n of nums) { run = prev !== null && n === prev + 1 ? run + 1 : 1; best = Math.max(best, run); prev = n; }
  const today = Math.round(Date.parse(`${todayParis()}T12:00:00Z`) / 86400000);
  const current = prev !== null && today - prev <= 1 ? run : 0;
  return { best, current };
}

async function computeBadges(u) {
  const [food, water, recipes, owned] = await Promise.all([
    query('SELECT DISTINCT day::text AS d FROM food_entries WHERE user_id = $1', [u.id]),
    query('SELECT DISTINCT day::text AS d FROM water_entries WHERE user_id = $1', [u.id]),
    query('SELECT count(*)::int AS n FROM recipes WHERE user_id = $1', [u.id]),
    query('SELECT family, tier FROM user_badges WHERE user_id = $1', [u.id]),
  ]);
  const fs = streaks(food.rows.map((r) => r.d));
  const ws = streaks(water.rows.map((r) => r.d));
  const customDone = [Boolean(u.avatar_updated_at), Boolean(u.bg_updated_at), (u.badge_showcase || []).length > 0];
  const progress = {
    food_streak: { value: fs.best, current: fs.current },
    water_streak: { value: ws.best, current: ws.current },
    custom: { value: customDone.filter(Boolean).length, done: { avatar: customDone[0], background: customDone[1], showcase: customDone[2] } },
    recipes: { value: recipes.rows[0].n },
  };
  const had = Object.fromEntries(owned.rows.map((r) => [r.family, r.tier]));
  const result = [];
  for (const family of BADGE_FAMILIES) {
    const steps = BADGE_STEPS[family];
    const reached = steps.filter((st) => progress[family].value >= st).length;
    const tier = Math.max(reached, had[family] || 0);
    if (tier > (had[family] || 0)) {
      await query(
        `INSERT INTO user_badges (user_id, family, tier) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, family) DO UPDATE SET tier = GREATEST(user_badges.tier, EXCLUDED.tier), earned_at = now()`,
        [u.id, family, tier],
      );
    }
    result.push({ family, tier, steps, ...progress[family] });
  }
  return { badges: result, showcase: (u.badge_showcase || []).filter((f) => BADGE_FAMILIES.includes(f)) };
}

app.get('/api/badges', auth, route(async (req, res) => res.json(await computeBadges(req.user))));

// Choisir les 3 badges affichés (seulement des badges obtenus)
app.put('/api/me/badges', auth, route(async (req, res) => {
  const { rows } = await query('SELECT family FROM user_badges WHERE user_id = $1', [req.user.id]);
  const earned = new Set(rows.map((r) => r.family));
  const showcase = [...new Set((Array.isArray(req.body.showcase) ? req.body.showcase : [])
    .filter((f) => earned.has(f)))].slice(0, 3);
  await query('UPDATE users SET badge_showcase = $2 WHERE id = $1', [req.user.id, showcase]);
  const { rows: u } = await query(`SELECT ${USER_COLS} FROM users u WHERE u.id = $1`, [req.user.id]);
  res.json(await computeBadges(u[0]));
}));


/* -------------------------------------------------
   9 bis. ADMINISTRATION (comptes avec is_admin)
------------------------------------------------- */

const requireAdmin = (req, _res, next) => (req.user?.is_admin ? next() : next(new HttpError(403, 'Réservé aux administrateurs')));

app.get('/api/admin/users/:id', auth, requireAdmin, route(async (req, res) => {
  const { rows } = await query(
    `SELECT id, name, email, kcal_goal, water_goal_ml, is_admin, created_at, share_food, share_water, share_recipes
     FROM users WHERE id = $1`,
    [Number(req.params.id)],
  );
  if (!rows[0]) throw new HttpError(404, 'Utilisateur introuvable');
  res.json(rows[0]);
}));

// Modifier un compte : prénom, e-mail, mot de passe (déconnecte ses sessions), objectifs
app.put('/api/admin/users/:id', auth, requireAdmin, route(async (req, res) => {
  const id = Number(req.params.id);
  const { rows: cur } = await query('SELECT * FROM users WHERE id = $1', [id]);
  const u = cur[0];
  if (!u) throw new HttpError(404, 'Utilisateur introuvable');
  const b = req.body;
  const email = b.email === undefined ? u.email : text(b.email, 200)?.toLowerCase();
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'E-mail invalide');
  const name = text(b.name, 60) || u.name;
  const kcal = Math.round(num(b.kcal_goal, { min: 500, max: 10000, fallback: u.kcal_goal }));
  const water = Math.round(num(b.water_goal_ml, { min: 100, max: 10000, fallback: u.water_goal_ml }));
  let hash = u.password_hash;
  if (b.password) {
    if (String(b.password).length < 8) throw new HttpError(400, 'Mot de passe : 8 caractères minimum');
    hash = await hashPassword(String(b.password));
  }
  try {
    await query(
      'UPDATE users SET name = $2, email = $3, password_hash = $4, kcal_goal = $5, water_goal_ml = $6 WHERE id = $1',
      [id, name, email, hash, kcal, water],
    );
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'Cet e-mail est déjà utilisé par un autre compte');
    throw err;
  }
  if (kcal !== u.kcal_goal || water !== u.water_goal_ml) {
    const today = isDay(b.today) ? b.today : todayParis();
    await query(
      `INSERT INTO goal_history (user_id, from_day, kcal_goal, water_goal_ml) VALUES ($1, DATE '1970-01-01', $2, $3)
       ON CONFLICT DO NOTHING`, [id, u.kcal_goal, u.water_goal_ml],
    );
    await query(
      `INSERT INTO goal_history (user_id, from_day, kcal_goal, water_goal_ml) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, from_day) DO UPDATE SET kcal_goal = EXCLUDED.kcal_goal, water_goal_ml = EXCLUDED.water_goal_ml`,
      [id, today, kcal, water],
    );
  }
  // Confidentialité : l'admin peut changer ce que le compte partage ; la personne en est prévenue
  const shares = { share_food: 'Journal', share_water: 'Eau', share_recipes: 'Recettes' };
  const changed = Object.keys(shares).filter((k) => b[k] !== undefined && bool(b[k], u[k]) !== u[k]);
  if (changed.length) {
    const after = Object.fromEntries(Object.keys(shares).map((k) => [k, changed.includes(k) ? bool(b[k], u[k]) : u[k]]));
    const notice = `Un administrateur a modifié ta confidentialité : ${changed
      .map((k) => `${shares[k]} ${after[k] ? 'visible' : 'privé'}`).join(', ')}. Tu peux la changer dans Réglages.`;
    await query(
      'UPDATE users SET share_food = $2, share_water = $3, share_recipes = $4, privacy_notice = $5 WHERE id = $1',
      [id, after.share_food, after.share_water, after.share_recipes, id === req.user.id ? null : notice],
    );
  }

  // Nouveau mot de passe : la personne doit se reconnecter (sauf si c'est l'admin lui-même)
  if (b.password && id !== req.user.id) await query('DELETE FROM sessions WHERE user_id = $1', [id]);
  console.log(`admin ${req.user.id} a modifié le compte ${id}${b.password ? ' (mot de passe)' : ''}${changed.length ? ` (confidentialité : ${changed.join(', ')})` : ''}`);
  const { rows } = await query(
    `SELECT id, name, email, kcal_goal, water_goal_ml, is_admin, created_at, share_food, share_water, share_recipes
     FROM users WHERE id = $1`, [id],
  );
  res.json(rows[0]);
}));


/* -------------------------------------------------
   10. SITE + ERREURS
------------------------------------------------- */

app.get('/healthz', (_req, res) => res.send('ok'));

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Route inconnue')));

// Page d'accueil : on ajoute ?v=<empreinte> aux CSS / JS. Cloudflare garde ces fichiers
// en cache plusieurs heures chez le navigateur : sans ça, une nouvelle page tournerait avec un vieux script.
const PUBLIC_DIR = path.join(import.meta.dirname, '..', 'public');
const VERSIONED = ['assets/css/style.css', 'assets/js/script.js', 'assets/js/app.js'];
let indexHtml = await readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
for (const file of VERSIONED) {
  const hash = crypto.createHash('sha1').update(await readFile(path.join(PUBLIC_DIR, file))).digest('hex').slice(0, 10);
  indexHtml = indexHtml.replaceAll(`./${file}"`, `./${file}?v=${hash}"`);
}

app.get(['/', '/index.html'], (_req, res) => {
  res.set('Cache-Control', 'no-cache').type('html').send(indexHtml);
});

app.use(express.static(PUBLIC_DIR, {
  index: false,
  // Fichiers versionnés (?v=...) : cache long sans risque
  setHeaders: (res, file) => {
    if (/\.(css|js)$/.test(file)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
  },
}));

app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Erreur serveur' : err.message });
});

await migrate();
app.listen(PORT, () => console.log(`FoodTracking sur http://localhost:${PORT}`));
