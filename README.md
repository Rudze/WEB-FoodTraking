<h2 align="center">
FoodTracking
</h2>

---

<div align="center">
<img alt="FoodTracking food diary" src="./assets_readme/images/background.png" />
</div>

<br/>

<div align="center">

<a href="https://forthebadge.com"><img alt="forthebadge" src="https://forthebadge.com/images/badges/built-with-love.svg" height="35" /></a> &nbsp;
<a href="https://forthebadge.com"><img alt="forthebadge" src="https://forthebadge.com/images/badges/uses-html.svg" height="35" /></a> &nbsp;
<a href="https://forthebadge.com"><img alt="forthebadge" src="https://forthebadge.com/images/badges/uses-css.svg" height="35" /></a> &nbsp;
<a href="https://forthebadge.com"><img alt="forthebadge" src="https://forthebadge.com/images/badges/made-with-javascript.svg" height="35" /></a> &nbsp;
<a href="https://nodejs.org"><img alt="Node.js" src="https://img.shields.io/badge/Node.js-5FA04E?style=for-the-badge&logo=nodedotjs&logoColor=white" height="35" /></a> &nbsp;
<a href="https://www.postgresql.org"><img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" height="35" /></a> &nbsp;
<a href="https://www.docker.com"><img alt="Docker" src="https://img.shields.io/badge/Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white" height="35" /></a> &nbsp;
<a href="https://world.openfoodfacts.org"><img alt="Open Food Facts" src="https://img.shields.io/badge/Open_Food_Facts-341100?style=for-the-badge&logo=openfoodfacts&logoColor=white" height="35" /></a>

</div>

---

## About the Project

This project is a **self-hosted food diary and water tracker**, in the spirit of FatSecret.

The main goal is to **log meals day by day** with real product data from **Open Food Facts** (search or barcode scan), and to keep everything in my own **PostgreSQL** database.

It is a plain **HTML / CSS / JavaScript** front-end (same layout as my other sites) served by a small **Node.js / Express** API, packaged as one **Docker** container.

---

## Features

* ✅ **Accounts** with secure session cookies and scrypt passwords, profile picture
* ✅ **Day picker** and month **calendar**, 4 meals: breakfast, lunch, dinner, snacks
* ✅ **Open Food Facts search** and **barcode scanner** (live camera or photo of the barcode)
* ✅ **Calories and macros** per meal and per day, with a daily goal
* ✅ **Custom foods** with a full label (photo with cropping, nutrients, ingredients), optionally **sent to Open Food Facts**
* ✅ **Edit a food label**: fix outdated Open Food Facts values (or a custom food); the corrected label replaces the Open Food Facts one for every account (search, scan, favorites), past meals keep their values
* ✅ **Favorites** and **Recipes** (photo + foods): add a whole recipe to a meal in one click, or adjust quantities first
* ✅ **Quick add**: a name and totals (kcal, macros) for meals eaten out, kept only in the journal
* ✅ **Personal API key** (read-only) to fetch daily calories, macros and water from other tools
* ✅ **Statistics** tab (opt-in): 7 / 30 / 90-day averages, calories and water per day, macro split, calories per meal
* ✅ **Water tracking**: one tap on **+** adds your bottle size (default 1 L)
* ✅ **Responsive**: works on desktop and phone

---

## Project Structure

```text
WEB-FoodTraking/
├── public/              # front-end: index.html, assets/css, assets/js (app.js = the app)
├── server/
│   ├── index.js         # Express API + static files
│   ├── db.js            # PostgreSQL pool
│   └── schema.sql       # tables, created at start-up
├── assets_readme/       # README images
├── Dockerfile
├── docker-compose.yml
└── .env.example         # settings (database, cookies, Open Food Facts account)
```

---

## Installation

### Requirements

* **Docker** with Docker Compose
* A **PostgreSQL** database (a role and an empty database for the app)
* **HTTPS** in front of the app (needed for the camera)

### Setup

```bash
git clone https://github.com/Rudze/WEB-FoodTraking
cd WEB-FoodTraking
cp .env.example .env    # fill in the database settings
docker compose up -d --build
```

The tables are created automatically on first start. Set `OFF_USER` / `OFF_PASSWORD` in `.env` to send new foods to Open Food Facts.

---

## Roadmap

* 📊 Weekly and monthly charts (calories, macros, water)
* 🎯 Macro goals (proteins, carbs, fat)
* ⚖️ Weight tracking

---

## Contact

If you have any questions, feel free to reach out at contact@rudydavid.fr

---

### Show Your Support

Give a ⭐ if you like this project!
