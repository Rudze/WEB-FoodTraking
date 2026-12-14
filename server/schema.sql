-- schema.sql — tables de FoodTracking.
-- Lancé automatiquement au démarrage du serveur (IF NOT EXISTS : sans risque).

CREATE TABLE IF NOT EXISTS users (
  id             SERIAL PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  kcal_goal      INTEGER NOT NULL DEFAULT 2000,
  water_goal_ml  INTEGER NOT NULL DEFAULT 2000,
  water_step_ml  INTEGER NOT NULL DEFAULT 1000,   -- volume ajouté par le bouton « + »
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Photo de profil (JPEG carré 256 px, redimensionné par le navigateur)
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar BYTEA;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS food_entries (
  id             SERIAL PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day            DATE NOT NULL,
  meal           TEXT NOT NULL CHECK (meal IN ('breakfast', 'lunch', 'dinner', 'snack')),
  barcode        TEXT,
  name           TEXT NOT NULL,
  brand          TEXT,
  image_url      TEXT,
  quantity_g     NUMERIC(8, 2) NOT NULL CHECK (quantity_g > 0),
  kcal_100g      NUMERIC(8, 2) NOT NULL DEFAULT 0,
  proteins_100g  NUMERIC(8, 2) NOT NULL DEFAULT 0,
  carbs_100g     NUMERIC(8, 2) NOT NULL DEFAULT 0,
  fat_100g       NUMERIC(8, 2) NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS food_entries_user_day ON food_entries (user_id, day);

CREATE TABLE IF NOT EXISTS water_entries (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  amount_ml   INTEGER NOT NULL CHECK (amount_ml > 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS water_entries_user_day ON water_entries (user_id, day);

-- Aliments ajoutés à la main (absents d'Open Food Facts), partagés entre tous les comptes
CREATE TABLE IF NOT EXISTS custom_foods (
  id             SERIAL PRIMARY KEY,
  created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  barcode        TEXT UNIQUE,
  name           TEXT NOT NULL,
  brand          TEXT,
  serving_g      NUMERIC(8, 2),
  kcal_100g      NUMERIC(8, 2) NOT NULL DEFAULT 0,
  proteins_100g  NUMERIC(8, 2) NOT NULL DEFAULT 0,
  carbs_100g     NUMERIC(8, 2) NOT NULL DEFAULT 0,
  fat_100g       NUMERIC(8, 2) NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Aliments favoris (fiche complète en JSON, une par aliment et par compte)
CREATE TABLE IF NOT EXISTS favorite_foods (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  product     JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, key)
);

-- Recettes : un nom, une photo, une liste d'aliments avec leur quantité
CREATE TABLE IF NOT EXISTS recipes (
  id                SERIAL PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  image             BYTEA,
  image_updated_at  TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS recipe_items (
  id          SERIAL PRIMARY KEY,
  recipe_id   INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL DEFAULT 0,
  product     JSONB NOT NULL,
  quantity_g  NUMERIC(8, 2) NOT NULL CHECK (quantity_g > 0)
);

CREATE INDEX IF NOT EXISTS recipe_items_recipe ON recipe_items (recipe_id);

-- Fiche complète des aliments créés (comme Open Food Facts) + photo du produit
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS quantity TEXT;
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS categories TEXT;
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS ingredients TEXT;
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS saturated_fat_100g NUMERIC(8, 2);
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS sugars_100g NUMERIC(8, 2);
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS fiber_100g NUMERIC(8, 2);
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS salt_100g NUMERIC(8, 2);
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS image BYTEA;
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS image_updated_at TIMESTAMPTZ;

-- Portion de l'aliment gardée avec l'entrée du journal (pour la modifier « à la pièce »)
ALTER TABLE food_entries ADD COLUMN IF NOT EXISTS serving_g NUMERIC(8, 2);
ALTER TABLE food_entries ADD COLUMN IF NOT EXISTS serving_label TEXT;

-- Communauté : ce que chaque compte montre aux autres
ALTER TABLE users ADD COLUMN IF NOT EXISTS share_food BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS share_water BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS share_recipes BOOLEAN NOT NULL DEFAULT true;

-- Fiche Open Food Facts corrigée sur le site : même code-barres, prioritaire sur OFF.
-- image_url garde la photo d'Open Food Facts tant qu'aucune photo n'est envoyée.
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS from_off BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE custom_foods ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

-- Clé API personnelle (lecture seule des totaux) : seule l'empreinte SHA-256 est gardée
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_key_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_key_prefix TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_key_created_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_key_used_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS users_api_key_hash ON users (api_key_hash);

-- Ajout rapide : un nom + des totaux (kcal, macros) saisis à la main, sans fiche d'aliment
ALTER TABLE food_entries ADD COLUMN IF NOT EXISTS is_quick BOOLEAN NOT NULL DEFAULT false;

-- Onglet Statistiques (activé dans Réglages)
ALTER TABLE users ADD COLUMN IF NOT EXISTS show_stats BOOLEAN NOT NULL DEFAULT false;

-- Recettes : description / étapes de préparation et de cuisson
ALTER TABLE recipes ADD COLUMN IF NOT EXISTS description TEXT;

-- Historique des objectifs : un changement s'applique à partir du jour où il est fait,
-- les jours passés gardent l'objectif qu'ils avaient. Ligne « 1970-01-01 » = objectif de départ.
CREATE TABLE IF NOT EXISTS goal_history (
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_day       DATE NOT NULL,
  kcal_goal      INTEGER NOT NULL,
  water_goal_ml  INTEGER NOT NULL,
  PRIMARY KEY (user_id, from_day)
);

INSERT INTO goal_history (user_id, from_day, kcal_goal, water_goal_ml)
  SELECT id, DATE '1970-01-01', kcal_goal, water_goal_ml FROM users
  ON CONFLICT DO NOTHING;

-- Suivi du poids (activé dans Réglages) : une ou plusieurs pesées par jour, avec l'heure
CREATE TABLE IF NOT EXISTS weight_entries (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  time        TIME NOT NULL,
  weight_kg   NUMERIC(5, 2) NOT NULL CHECK (weight_kg > 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS weight_entries_user_day ON weight_entries (user_id, day);

-- Options d'interface : onglet Poids, et Journal « tout sur une page » (poids + repas + eau)
ALTER TABLE users ADD COLUMN IF NOT EXISTS show_weight BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS combined_journal BOOLEAN NOT NULL DEFAULT false;

-- Fond d'écran personnalisé (image + façon de l'afficher + assombrissement en %)
ALTER TABLE users ADD COLUMN IF NOT EXISTS bg_image BYTEA;
ALTER TABLE users ADD COLUMN IF NOT EXISTS bg_updated_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS bg_mode TEXT NOT NULL DEFAULT 'cover';
ALTER TABLE users ADD COLUMN IF NOT EXISTS bg_dim INTEGER NOT NULL DEFAULT 40;

-- Suivis activables (Réglages > Suivis) : poids et eau, tous deux actifs par défaut
ALTER TABLE users ADD COLUMN IF NOT EXISTS show_water BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE users ALTER COLUMN show_weight SET DEFAULT true;

-- Migrations ponctuelles (exécutées une seule fois)
CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now());
DO $$
BEGIN
  -- Le suivi du poids passe « actif par défaut » : on l'active pour les comptes existants
  IF NOT EXISTS (SELECT 1 FROM app_migrations WHERE name = 'weight_default_on') THEN
    UPDATE users SET show_weight = true;
    INSERT INTO app_migrations (name) VALUES ('weight_default_on');
  END IF;
END $$;

-- Personnalisation : couleur des boîtes (hex), visible aussi par les visiteurs du profil
ALTER TABLE users ADD COLUMN IF NOT EXISTS box_color TEXT;

-- Recettes : tags (petit-déj, dessert, végétarien…) pour filtrer et retrouver
ALTER TABLE recipes ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';

-- Administrateurs : peuvent modifier les recettes de tous et certains réglages des comptes
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false;

-- Point rouge « nouvelles recettes de la communauté » : dernière visite de l'onglet
ALTER TABLE users ADD COLUMN IF NOT EXISTS recipes_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Transparence : la personne est prévenue quand un admin change sa confidentialité
ALTER TABLE users ADD COLUMN IF NOT EXISTS privacy_notice TEXT;

-- Produits Open Food Facts masqués dans l'app par un admin (impossible de les supprimer chez OFF)
CREATE TABLE IF NOT EXISTS hidden_products (
  barcode     TEXT PRIMARY KEY,
  hidden_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  hidden_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Badges : niveau atteint par famille (1 bronze, 2 argent, 3 or) ; jamais perdu une fois obtenu
CREATE TABLE IF NOT EXISTS user_badges (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family     TEXT NOT NULL,
  tier       INTEGER NOT NULL CHECK (tier BETWEEN 1 AND 3),
  earned_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, family)
);
-- Les 3 badges affichés sous la photo de profil
ALTER TABLE users ADD COLUMN IF NOT EXISTS badge_showcase TEXT[] NOT NULL DEFAULT '{}';
