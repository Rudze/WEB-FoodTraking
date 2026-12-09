'use strict';

/*
  script.js — tout le comportement du site.
  Chaque bloc est indépendant : si l'élément HTML n'existe pas, le bloc ne fait rien.
*/


/* -------------------------------------------------
   1. PANNEAU DE GAUCHE (mobile) : ouvrir / fermer
------------------------------------------------- */

const sidebar = document.querySelector('[data-sidebar]');
const sidebarBtn = document.querySelector('[data-sidebar-btn]');

if (sidebar && sidebarBtn) {
  sidebarBtn.addEventListener('click', () => {
    sidebar.classList.toggle('active');
  });
}


/* -------------------------------------------------
   2. NAVIGATION ENTRE LES PAGES
   Le bouton data-nav-link="x" affiche l'article data-page="x".
   La page est gardée dans l'URL (#x) : un rafraîchissement
   ou un lien direct ouvre la bonne page.
------------------------------------------------- */

const navLinks = document.querySelectorAll('[data-nav-link]');
const pages = document.querySelectorAll('[data-page]');

function showPage(name) {
  const target = document.querySelector(`[data-page="${name}"]`);
  if (!target) return; // page inconnue : on ne change rien

  pages.forEach((page) => page.classList.toggle('active', page === target));
  navLinks.forEach((link) => link.classList.toggle('active', link.dataset.navLink === name));

  history.replaceState(null, '', `#${name}`);
  window.scrollTo(0, 0);
}

navLinks.forEach((link) => {
  link.addEventListener('click', () => showPage(link.dataset.navLink));
});

// Au chargement : ouvrir la page indiquée dans l'URL, s'il y en a une
if (location.hash) {
  showPage(decodeURIComponent(location.hash.slice(1)));
}


/* -------------------------------------------------
   3. FOND : les points s'allument autour de la souris
------------------------------------------------- */

const bgFx = document.querySelector('[data-bg-fx]');

if (bgFx) {
  window.addEventListener('pointermove', (event) => {
    bgFx.style.setProperty('--mx', `${event.clientX}px`);
    bgFx.style.setProperty('--my', `${event.clientY}px`);
  });
}


/* -------------------------------------------------
   4. ANNÉE automatique dans le pied du panneau
------------------------------------------------- */

document.querySelectorAll('[data-year]').forEach((el) => {
  el.textContent = new Date().getFullYear();
});
