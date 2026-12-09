// db.js — connexion PostgreSQL (pool) + création des tables au démarrage.
import { readFile } from 'node:fs/promises';
import pg from 'pg';

// DATE → 'YYYY-MM-DD' (pas d'objet Date, pas de décalage de fuseau)
pg.types.setTypeParser(1082, (value) => value);
// NUMERIC → nombre JS
pg.types.setTypeParser(1700, (value) => parseFloat(value));

export const pool = new pg.Pool({
  host: process.env.PGHOST || 'postgres',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'foodtracking',
  user: process.env.PGUSER || 'foodtracking',
  password: process.env.PGPASSWORD,
  // PGSSL=true si on passe par HAProxy (certificat auto-signé)
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 10,
});

export const query = (text, params) => pool.query(text, params);

export async function migrate() {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
  await pool.query('DELETE FROM sessions WHERE expires_at < now()');
}
