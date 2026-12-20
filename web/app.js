// MenuControl PWA — mirrors MenuControlCore's logic (Dish, MenuCatalog,
// TraySelectionViewModel, MealLogStore) in vanilla JS, reusing the same
// data/menu_catalog_carbs.json catalog. No build step, no framework.

const AGE_GROUP = "secondaria_adulti"; // the user's school level — see specs.md

const CATEGORY_NAMES = {
  primi_piatti: "Primi",
  secondi_piatti: "Secondi",
  contorni: "Contorni",
  frutta_fresca: "Frutta",
  pane: "Pane",
  dessert: "Dessert",
};

let catalog = []; // [{id, name, carbsG, category}]
let selectedIds = new Set();

// ---------- catalog loading ----------

async function loadCatalog() {
  const res = await fetch("data/menu_catalog_carbs.json");
  const json = await res.json();
  catalog = json.dishes
    .filter((d) => d.carbs_g[AGE_GROUP] !== null && d.carbs_g[AGE_GROUP] !== undefined)
    .map((d, i) => ({
      id: `${d.category}:${d.name}:${i}`,
      name: d.name,
      carbsG: d.carbs_g[AGE_GROUP],
      category: d.category,
    }));
}

function categoriesInOrder() {
  const seen = new Set();
  const ordered = [];
  for (const dish of catalog) {
    if (!seen.has(dish.category)) {
      seen.add(dish.category);
      ordered.push(dish.category);
    }
  }
  return ordered;
}

// ---------- selection / totals ----------

function toggle(dishId) {
  if (selectedIds.has(dishId)) {
    selectedIds.delete(dishId);
  } else {
    selectedIds.add(dishId);
  }
  renderTray();
}

function selectedDishes() {
  return catalog.filter((d) => selectedIds.has(d.id));
}

function totalCarbsG() {
  return selectedDishes().reduce((sum, d) => sum + d.carbsG, 0);
}

function clearSelection() {
  selectedIds.clear();
}

// ---------- school tray -> food log ----------

// The tray no longer keeps its own history: a logged tray becomes a Diario
// entry (description = dish names, items + total carbs stored alongside).
// Old tray history is moved into the Diario once (foodlog-ui.js).
function logCurrentSelection() {
  const dishes = selectedDishes();
  if (dishes.length === 0) return;
  const items = dishes.map((d) => ({ name: d.name, carbs_g: d.carbsG }));
  FoodLogUI.saveTray(items, totalCarbsG());
  clearSelection();
  renderTray();
  showTab("log");
  const msg = document.getElementById("save-msg");
  msg.textContent = "Vassoio salvato nel diario ✓";
  msg.className = "msg ok";
}

// ---------- rendering ----------

function renderTray() {
  const container = document.getElementById("catalog-list");
  container.innerHTML = "";

  for (const category of categoriesInOrder()) {
    const section = document.createElement("div");
    section.className = "category-section";

    const title = document.createElement("div");
    title.className = "category-title";
    title.textContent = CATEGORY_NAMES[category] || category;
    section.appendChild(title);

    const card = document.createElement("div");
    card.className = "category-card";

    for (const dish of catalog.filter((d) => d.category === category)) {
      const row = document.createElement("div");
      row.className = "dish-row" + (selectedIds.has(dish.id) ? " selected" : "");
      row.innerHTML = `
        <div class="checkbox">${selectedIds.has(dish.id) ? "✓" : ""}</div>
        <div class="dish-info">
          <div class="dish-name">${escapeHtml(dish.name)}</div>
          <div class="dish-carbs">${Math.round(dish.carbsG)} g carboidrati</div>
        </div>`;
      row.addEventListener("click", () => toggle(dish.id));
      card.appendChild(row);
    }

    section.appendChild(card);
    container.appendChild(section);
  }

  const totalCarbs = totalCarbsG();
  document.getElementById("total-carbs").textContent = Math.round(totalCarbs);
  document.getElementById("log-button").disabled = selectedIds.size === 0;
}
function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

// ---------- tabs ----------

const TAB_TITLES = { log: "Diario pasti", tray: "Il vassoio di oggi", settings: "Impostazioni" };

function showTab(tab) {
  for (const t of Object.keys(TAB_TITLES)) {
    document.getElementById(`${t}-screen`).classList.toggle("hidden", t !== tab);
  }
  document.getElementById("tray-footer").classList.toggle("hidden", tab !== "tray");
  document.getElementById("screen-title").textContent = TAB_TITLES[tab];
  document.querySelectorAll(".tab-button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });
}

// ---------- init ----------

async function init() {
  FoodLogUI.init();
  document.querySelectorAll(".tab-button, [data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => showTab(btn.dataset.tab || btn.dataset.goto));
  });
  document.getElementById("log-button").addEventListener("click", logCurrentSelection);
  showTab("log");

  await loadCatalog();
  renderTray();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

init();
