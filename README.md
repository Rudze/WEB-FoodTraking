# FoodTracking

<div align="center">

<a href="https://forthebadge.com"><img alt="forthebadge" src="https://forthebadge.com/images/badges/built-with-love.svg" height="35" /></a> &nbsp;
<a href="https://forthebadge.com"><img alt="forthebadge" src="https://forthebadge.com/images/badges/made-with-javascript.svg" height="35" /></a> &nbsp;
<a href="https://forthebadge.com"><img alt="forthebadge" src="https://forthebadge.com/images/badges/uses-html.svg" height="35" /></a> &nbsp;
<a href="https://forthebadge.com"><img alt="forthebadge" src="https://forthebadge.com/images/badges/uses-css.svg" height="35" /></a>

</div>

---

## About the Project

A self-hosted **food diary and water tracker**, in the spirit of FatSecret.

Food data comes from **[Open Food Facts](https://world.openfoodfacts.org)** (text search or barcode scan). Everything is stored in the **PostgreSQL** database of my home server, and the app runs in a **Docker** container next to it.

The front-end follows my web template (`WEB-Template`): left panel, content box on the right, navbar in the top-right corner.

---

## Features

* ✅ Accounts (sign up / log in, secure session cookie, scrypt passwords)
* ✅ **Day picker**: previous / next day, "today" button and a month calendar (dots on days with data)
* ✅ **Food diary** with 4 meals: breakfast, lunch, dinner, snacks
* ✅ Open Food Facts **search** and **barcode scanner** (camera, or type the barcode)
* ✅ Quantity in grams with live calories / proteins / carbs / fat
* ✅ Daily calorie goal + macro totals
* ✅ **Water tab**: one tap on **+** adds your bottle size (default 1 L), undo button, history, daily goal
* ✅ **Custom foods** for products missing from Open Food Facts, optionally sent to Open Food Facts with your OFF account (`OFF_USER` / `OFF_PASSWORD`)
* ✅ **Favorites**: star a food to find it in the Favorites tab
* ✅ **Recipes** page: name, photo, foods with quantities; add a whole recipe to a meal in one click, or adjust quantities first
* ✅ Settings: name, calorie goal, water goal, "+" volume
* ✅ Responsive (mobile navbar at the bottom)

---

## Project Structure

```text
WEB-FoodTraking/
├── public/                   # front-end (HTML / CSS / vanilla JS, from WEB-Template)
│   ├── index.html
│   └── assets/
│       ├── css/style.css     # section 1 = theme variables
│       └── js/
│           ├── script.js     # template: panel, page navigation, background
│           └── app.js        # the app: auth, diary, search, scanner, water
├── server/
│   ├── index.js              # Express API + static files
│   ├── db.js                 # PostgreSQL pool, runs schema.sql at start
│   └── schema.sql            # tables (users, sessions, food_entries, water_entries)
├── Dockerfile
├── docker-compose.yml        # joins the external "homelab" Docker network
└── .env.example
```

---

## API

| Method | Route | Description |
| --- | --- | --- |
| POST | `/api/auth/register` · `/api/auth/login` · `/api/auth/logout` | Account |
| GET / PUT | `/api/me` | Profile and goals |
| GET / POST | `/api/foods?day=YYYY-MM-DD` · `/api/foods` | Diary entries |
| PATCH / DELETE | `/api/foods/:id` | Edit quantity / delete |
| GET / POST / DELETE | `/api/water?day=` · `/api/water` · `/api/water/:id` | Water |
| GET | `/api/month?month=YYYY-MM` | Calendar totals |
| GET | `/api/off/search?q=` · `/api/off/product/:barcode` | Open Food Facts proxy |

---

## Installation

### 1. Database

On the server, create a role and a database in the `postgres` container (tables are created by the app at start-up):

```bash
docker exec -it postgres psql -U postgres
```

```sql
CREATE ROLE foodtracking LOGIN PASSWORD 'a-strong-password';
CREATE DATABASE foodtracking OWNER foodtracking;
```

### 2. App

```bash
git clone git@github.com:Rudze/WEB-FoodTraking.git /opt/homelab/foodtracking
cd /opt/homelab/foodtracking
cp .env.example .env      # set PGPASSWORD
docker compose up -d --build
```

The container has no published port: HAProxy reaches it on the `homelab` network at `foodtracking:3000`. The camera (barcode scanner) needs **HTTPS**.

### Local development

Needs Node 22 and a reachable PostgreSQL (`PGSSL=true` through `psql.rudydavid.fr`):

```bash
npm install
cp .env.example .env      # COOKIE_SECURE=false for http://localhost
npm run dev               # http://localhost:3000
```

---

## Contact

If you have any questions, feel free to reach out at contact@rudydavid.fr

---

### Show Your Support

Give a ⭐ if you like this project!
