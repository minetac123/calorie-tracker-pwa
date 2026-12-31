// ==========================================================================
// CONFIGURATION & GLOBAL STATE
// ==========================================================================
// The Gemini key is NOT stored client-side anymore — all AI calls go through
// the backend proxy (/api/gemini, /api/chat) which holds GEMINI_API_KEY.
const DEFAULT_API_KEY = "";

// Where the backend lives.
//
// On the web the app is served from the same origin as its API, so a relative
// path is right. Inside the iOS build the web assets are bundled into the app
// and served from capacitor://localhost — a relative /api/... would resolve
// against that scheme and hit nothing, so the native build has to be told the
// real origin. Change this if you deploy the backend somewhere else.
const NATIVE_API_ORIGIN = 'https://project-8rjn0.vercel.app';

function isNativeApp() {
  return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

function apiUrl(path) {
  return isNativeApp() ? NATIVE_API_ORIGIN + path : path;
}

let appState = {
  apiKey: DEFAULT_API_KEY,
  goals: {
    calories: 2000,
    protein: 130,
    carbs: 220,
    fat: 65
  },
  logs: {}, // Format: { "YYYY-MM-DD": [ { id, time, name, amount, calories, protein, carbs, fat }, ... ] }
  favorites: [],
  collapsedCats: {}
};

// Temporary store for AI scanning review
let tempDetectedItems = [];

// Currently viewed day in the dashboard/calendar.
// null = today. Otherwise a "YYYY-MM-DD" string for a past day the user
// navigated to via the calendar strip.
let selectedDate = null;
let currentPhotoBase64 = null;
let currentGeminiData = null; // Store full response from Gemini
let selectedOptionIndex = 0;  // Currently selected option index

window.combineModeActive = false;
window.combineSelectedIds = new Set();
window.activeActionItem = null;
window.copyMoveActionType = 'copy';

// ==========================================================================
// STORAGE FUNCTIONS
// ==========================================================================
// Storage filling up must never stop the app from recording what someone ate or
// lifted. If the write fails, free the most expendable things and try again —
// and if even that fails, keep running rather than throwing into every caller.
function pruneForSpace(round) {
  if (round === 1) {
    // Queued images and parked photos are the heaviest and the least precious.
    if (Array.isArray(appState.pendingPhotos)) {
      appState.pendingPhotos.forEach((x) => { if (x) delete x.dataUrl; });
    }
    if (Array.isArray(appState.coachQueue)) {
      appState.coachQueue.forEach((x) => { if (x) delete x.image; });
    }
    if (Array.isArray(appState.coachLog) && appState.coachLog.length > 120) {
      appState.coachLog = appState.coachLog.slice(-120);
    }
    return true;
  }
  if (round === 2) {
    // Thumbnails inside the workout chat.
    const ses = appState.activeSession;
    if (ses && Array.isArray(ses.messages)) ses.messages.forEach((m) => { if (m) delete m.thumb; });
    appState.pendingPhotos = [];
    appState.coachQueue = [];
    return true;
  }
  if (round === 3) {
    // Oldest food history. Keep the last 60 days — the cloud copy has the rest.
    const keys = Object.keys(appState.logs || {}).sort();
    if (keys.length > 60) {
      keys.slice(0, keys.length - 60).forEach((k) => { delete appState.logs[k]; });
      return true;
    }
  }
  return false;
}

function saveState(skipCloudSync = false) {
  let saved = false;
  for (let round = 0; round <= 3 && !saved; round++) {
    try {
      if (round > 0 && !pruneForSpace(round)) continue;
      localStorage.setItem('fitai_state', JSON.stringify(appState));
      saved = true;
      if (round > 0) {
        console.warn(`Úložiště bylo plné, uvolněno v kole ${round}`);
        showToast('Úložiště bylo plné, uklidil jsem starší fotky');
      }
    } catch (e) {
      if (round === 3) console.error('Stav se nepodařilo uložit ani po úklidu:', e);
    }
  }
  if (!skipCloudSync) {
    const session = getSession();
    if (session) {
      clearTimeout(window._syncTimeout);
      window._syncTimeout = setTimeout(syncToCloud, 500);
    }
  }
}

function loadState() {
  const saved = localStorage.getItem('fitai_state');
  if (saved) {
    try {
      appState = JSON.parse(saved);
      // Poškozený tvar (číslo, pole, null…) jsou data, ne stav — zálohuj raw a resetuj,
      // ať se původní obsah aspoň dá ručně vytáhnout z fitai_state_backup.
      if (!appState || typeof appState !== 'object' || Array.isArray(appState)) {
        try { localStorage.setItem('fitai_state_backup', saved); } catch (_) {}
        resetState();
        return;
      }
      // The Gemini key is an app-level secret tied to the current build, NOT user
      // data. Always force the bundled key so a stale key persisted from an older
      // build (or pulled from cloud) can never break AI analysis.
      appState.apiKey = DEFAULT_API_KEY;
      // Guarantee nested properties exist (i se správným typem — string místo
      // pole/objectu by jinak prošel a shodil render o pár obrazovek dál)
      const isPlainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
      if (!isPlainObj(appState.goals)) {
        appState.goals = { calories: 2000, protein: 130, carbs: 220, fat: 65 };
      }
      if (!isPlainObj(appState.logs)) {
        appState.logs = {};
      }
      if (!isPlainObj(appState.water)) {
        appState.water = {};
      }
      if (appState.weight === undefined || appState.weight === null || appState.weight === '') {
        appState.weight = 75.6;
      } else if (!Number.isFinite(Number(appState.weight))) {
        appState.weight = 75.6;
      } else {
        appState.weight = Number(appState.weight);
      }
      if (appState.weightTarget === undefined || appState.weightTarget === null || appState.weightTarget === '') {
        appState.weightTarget = 70.0;
      } else if (!Number.isFinite(Number(appState.weightTarget))) {
        appState.weightTarget = 70.0;
      } else {
        appState.weightTarget = Number(appState.weightTarget);
      }
      if (!Array.isArray(appState.weightLogs)) {
        appState.weightLogs = [];
      }
      if (!Array.isArray(appState.favorites)) {
        appState.favorites = [];
      }
      if (!isPlainObj(appState.collapsedCats)) {
        appState.collapsedCats = {};
      }
      if (!Array.isArray(appState.coachHistory)) {
        appState.coachHistory = [];
      }
      if (!Array.isArray(appState.coachChats)) {
        appState.coachChats = [];
      }
      if (!Array.isArray(appState.coachMemories)) {
        appState.coachMemories = [];
      }
      if (appState.coachMemoryEnabled === undefined) {
        appState.coachMemoryEnabled = true;
      }
      ensurePlanState();
      migrateCoachChats();
    } catch (e) {
      // Raw řetězec napřed do zálohy — resetState() hned přepíše fitai_state a
      // poškozená (ale třeba ručně opravitelná) data by byla nenávratně pryč.
      try { localStorage.setItem('fitai_state_backup', saved); } catch (_) {}
      console.error("Chyba při načítání stavu z localStorage, resetuji...", e);
      resetState();
    }
  } else {
    resetState();
  }
}

function resetState() {
  appState = {
    apiKey: DEFAULT_API_KEY,
    goals: {
      calories: 2000,
      protein: 130,
      carbs: 220,
      fat: 65
    },
    logs: {},
    water: {},
    weight: 75.6,
    weightTarget: 70.0,
    weightLogs: [],
    favorites: [],
    collapsedCats: {},
    coachHistory: [],
    coachChats: [],
    coachMemories: [],
    coachMemoryEnabled: true,
    profile: {},
    workoutPlan: null,
    mealPlan: null,
    workoutLogs: {},
    mealChecks: {},
    onboardingDone: false,
    onboardingChat: [],
    mealLocks: [],
    shoppingBought: [],
    exerciseLogs: {},
    miniApps: [],
    activeSession: null,
    sessionHistory: []
  };
  saveState();
}

// Guarantee the coach-plan properties exist on a state loaded from an older
// build (or pulled from the cloud before these features shipped).
function ensurePlanState() {
  if (!appState.profile || typeof appState.profile !== 'object') appState.profile = {};
  if (appState.workoutPlan === undefined) appState.workoutPlan = null;
  if (appState.mealPlan === undefined) appState.mealPlan = null;
  if (!appState.workoutLogs || typeof appState.workoutLogs !== 'object') appState.workoutLogs = {};
  if (!appState.mealChecks || typeof appState.mealChecks !== 'object') appState.mealChecks = {};
  if (appState.onboardingDone === undefined) appState.onboardingDone = false;
  if (!Array.isArray(appState.onboardingChat)) appState.onboardingChat = [];
  if (!Array.isArray(appState.mealLocks)) appState.mealLocks = [];
  if (!appState.exerciseLogs || typeof appState.exerciseLogs !== 'object') appState.exerciseLogs = {};
  if (!Array.isArray(appState.shoppingBought)) appState.shoppingBought = [];
  if (!Array.isArray(appState.miniApps)) appState.miniApps = [];
  if (appState.activeSession === undefined) appState.activeSession = null;
  if (appState.activeSession && !sessionLooksUsable(appState.activeSession)) {
    appState.activeSession = null;
  }
  if (!Array.isArray(appState.sessionHistory)) appState.sessionHistory = [];
  if (appState.calorieMode === undefined) appState.calorieMode = null;
  // Collections written by the coach's newer tools. Anyone upgrading from an
  // older build has none of these, so they are created empty rather than left
  // undefined for every reader to guard against.
  ['measurements', 'cardioLogs', 'sleepLogs', 'moodLogs', 'injuries'].forEach((k) => {
    if (!Array.isArray(appState[k])) appState[k] = [];
  });
  ['dayNotes', 'steps'].forEach((k) => {
    if (!appState[k] || typeof appState[k] !== 'object') appState[k] = {};
  });
  expireCalorieMode();
}

// A temporary calorie mode has to end on its own — the user is on holiday, not
// watching for a prompt to switch back, and a "temporary" boost that silently
// became the new normal is exactly the failure this feature exists to avoid.
// Called on load and again whenever the dashboard renders, so it also fires on
// an app that was left open across midnight.
function expireCalorieMode() {
  const mode = appState.calorieMode;
  if (!mode || !mode.until) return false;
  if (getTodayDateString() <= mode.until) return false;

  if (mode.baseTargets && Number(mode.baseTargets.calories)) {
    appState.goals = {
      calories: Math.round(mode.baseTargets.calories),
      protein: Math.round(mode.baseTargets.protein),
      carbs: Math.round(mode.baseTargets.carbs),
      fat: Math.round(mode.baseTargets.fat)
    };
  }
  appState.calorieMode = null;
  return true;
}

// ==========================================================================
// UTILITY FUNCTIONS
// ==========================================================================
function getTodayDateString() {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getDateString(d) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// The day currently being viewed/edited. Defaults to today when no past
// day has been selected from the calendar.
function getActiveDateString() {
  return selectedDate || getTodayDateString();
}

function getFoodCategory(item) {
  if (item.category) return item.category;
  
  if (item.time) {
    const [hourStr] = item.time.split(':');
    const hour = parseInt(hourStr);
    if (!isNaN(hour)) {
      if (hour >= 5 && hour < 10) return 'Breakfast';
      if (hour >= 10 && hour < 11) return 'Morning snack';
      if (hour >= 11 && hour < 15) return 'Lunch';
      if (hour >= 15 && hour < 18) return 'Afternoon snack';
      if (hour >= 18 && hour < 22) return 'Dinner';
      return 'Second dinner';
    }
  }
  return 'Breakfast';
}

// Number of past days shown in the scrollable calendar strip (~5 weeks).
const CALENDAR_DAYS_BACK = 34;

function updateCalendarRow() {
  const calendarRow = document.querySelector('.calendar-row');
  if (!calendarRow) return;

  const today = new Date();
  const todayStr = getDateString(today);
  const activeStr = getActiveDateString();

  // getDay(): 0 = Sunday ... 6 = Saturday
  const dayLabels = ['Ne', 'Po', 'Út', 'St', 'Čt', 'Pá', 'So'];

  let html = '';

  // Render from oldest -> today so today sits at the right edge of the strip.
  for (let i = CALENDAR_DAYS_BACK; i >= 0; i--) {
    const dayDate = new Date(today);
    dayDate.setDate(today.getDate() - i);

    const dateStr = getDateString(dayDate);
    const dayNum = dayDate.getDate();
    const isToday = dateStr === todayStr;
    const isSelected = dateStr === activeStr;

    // Calories eaten that day
    const dayFood = appState.logs[dateStr] || [];
    let dayCal = 0;
    dayFood.forEach(item => dayCal += Number(item.calories || 0));

    const selectedClass = isSelected ? ' selected' : '';

    if (isToday) {
      const goalCal = appState.goals.calories || 2000;
      const percent = Math.min(100, Math.round((dayCal / goalCal) * 100));
      const strokeDashoffset = 100 - percent;

      html += `
        <div class="cal-day current${selectedClass}" data-date="${dateStr}">
          <span class="cal-current-label">Dnes</span>
          <div class="cal-circle current-day">
            <svg class="cal-arc" viewBox="0 0 36 36">
              <circle class="arc-bg" cx="18" cy="18" r="16"></circle>
              <circle class="arc-fill" cx="18" cy="18" r="16" stroke-dasharray="100" stroke-dashoffset="${strokeDashoffset}"></circle>
            </svg>
            <span class="cal-date">${dayNum}</span>
          </div>
        </div>`;
    } else {
      // Green when within the daily calorie limit, red when over it.
      const goalCal = appState.goals.calories || 2000;
      let circleClass = 'future';
      if (dayCal > 0) {
        circleClass = dayCal > goalCal ? 'over-limit' : 'under-limit';
      }
      html += `
        <div class="cal-day${selectedClass}" data-date="${dateStr}">
          <span>${dayLabels[dayDate.getDay()]}</span>
          <div class="cal-circle ${circleClass}">${dayNum}</div>
        </div>`;
    }
  }

  calendarRow.innerHTML = html;

  // Bind day-tap handling once (innerHTML swaps children, not the row itself).
  if (!calendarRow.dataset.bound) {
    calendarRow.dataset.bound = '1';
    calendarRow.addEventListener('click', (e) => {
      const dayEl = e.target.closest('.cal-day');
      if (!dayEl) return;
      const date = dayEl.getAttribute('data-date');
      if (!date) return;
      selectedDate = (date === getTodayDateString()) ? null : date;
      renderDashboard();
    });
  }

  // Center the selected day (or today) in the scroll viewport.
  const selectedEl = calendarRow.querySelector('.cal-day.selected') ||
                     calendarRow.querySelector('.cal-day.current');
  if (selectedEl) {
    const rowRect = calendarRow.getBoundingClientRect();
    const selRect = selectedEl.getBoundingClientRect();
    calendarRow.scrollLeft += (selRect.left - rowRect.left) - (rowRect.width - selRect.width) / 2;
  }

  // Show the "go back to today" button only when viewing a past day.
  const backBtn = document.getElementById('btn-back-to-today');
  if (backBtn) {
    const viewingPast = activeStr !== todayStr;
    backBtn.style.display = viewingPast ? 'flex' : 'none';
    const label = document.getElementById('viewing-day-label');
    if (label) {
      label.style.display = viewingPast ? 'block' : 'none';
      if (viewingPast) label.innerText = `Prohlížíš: ${formatCzechDate(activeStr)}`;
    }
  }
}

function showWizardStep(stepNum) {
  const step1 = document.getElementById('add-wizard-step-1');
  const step2 = document.getElementById('add-wizard-step-2');
  if (step1 && step2) {
    if (stepNum === 1) {
      step1.classList.add('active');
      step2.classList.remove('active');
      resetManualFoodForm();
    } else {
      step2.classList.add('active');
      step1.classList.remove('active');
      renderFavoritesList();
    }
  }
}

// ==========================================================================
// FAVORITES (scan menu)
// ==========================================================================
function guessMealCategoryByTime() {
  const hour = new Date().getHours();
  if (hour >= 5  && hour < 10) return 'Breakfast';
  if (hour >= 10 && hour < 11) return 'Morning snack';
  if (hour >= 11 && hour < 15) return 'Lunch';
  if (hour >= 15 && hour < 18) return 'Afternoon snack';
  if (hour >= 18 && hour < 22) return 'Dinner';
  return 'Second dinner';
}

// Renders the favorites list into a given container. `opts.category` is a
// function resolving the meal category to use when quick-adding; `opts.afterAdd`
// runs after a favorite is added (e.g. close the food-log sheet).
function buildFavoritesList(container, opts) {
  if (!container) return;
  opts = opts || {};

  const favorites = appState.favorites || [];
  container.innerHTML = '';

  if (favorites.length === 0) {
    container.innerHTML = `<div class="favorites-empty">Zatím nemáš žádné oblíbené potraviny.<br>Přidej je přes „•••" u jídla na přehledu.</div>`;
    return;
  }

  favorites.forEach((fav, index) => {
    const row = document.createElement('div');
    row.className = 'favorite-row';
    row.innerHTML = `
      <div class="favorite-info">
        <span class="favorite-name">${fav.name}</span>
        <span class="favorite-details">${fav.calories} kcal • B:${fav.protein}g S:${fav.carbs}g T:${fav.fat}g (${fav.amount || '100g'})</span>
      </div>
      <div class="favorite-actions">
        <button type="button" class="favorite-add-btn" title="Přidat" data-index="${index}">+</button>
        <button type="button" class="favorite-remove-btn" title="Odebrat z oblíbených" data-remove="${index}">×</button>
      </div>`;
    container.appendChild(row);
  });

  // Bind handlers once via delegation on the persistent container.
  if (!container.dataset.bound) {
    container.dataset.bound = '1';
    container.addEventListener('click', (e) => {
      const addBtn = e.target.closest('.favorite-add-btn');
      if (addBtn) {
        const idx = parseInt(addBtn.getAttribute('data-index'), 10);
        const fav = (appState.favorites || [])[idx];
        if (fav) {
          const category = opts.category ? opts.category() : null;
          addFavoriteToActiveLog(fav, category);
          if (opts.afterAdd) opts.afterAdd();
        }
        return;
      }
      const removeBtn = e.target.closest('.favorite-remove-btn');
      if (removeBtn) {
        const idx = parseInt(removeBtn.getAttribute('data-remove'), 10);
        if (!isNaN(idx) && appState.favorites[idx]) {
          const removed = appState.favorites.splice(idx, 1)[0];
          saveState();
          refreshAllFavorites();
          showToast(`Odebráno z oblíbených: ${removed.name}`);
        }
      }
    });
  }
}

// Favorites inside the add-wizard (screen-add, step 2)
function renderFavoritesList() {
  buildFavoritesList(document.getElementById('favorites-list'), {
    category: () => {
      const sel = document.getElementById('input-food-category');
      return sel && sel.value ? sel.value : guessMealCategoryByTime();
    }
  });
}

// Favorites inside the food-log bottom sheet (the FAB "Přidat jídlo" scan menu)
function renderFlsFavorites() {
  buildFavoritesList(document.getElementById('fls-favorites-list'), {
    // Use the meal the user tapped "+" on; fall back to a time-based guess.
    category: () => window.flsSheetCategory || guessMealCategoryByTime(),
    afterAdd: () => { if (window.closeFoodLogSheet) window.closeFoodLogSheet(); }
  });
}

function refreshAllFavorites() {
  renderFavoritesList();
  renderFlsFavorites();
}

function addFavoriteToActiveLog(fav, category) {
  const categoryStr = category || guessMealCategoryByTime();

  const dateStr = getActiveDateString();
  if (!appState.logs[dateStr]) appState.logs[dateStr] = [];

  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  appState.logs[dateStr].push({
    id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
    time: timeStr,
    name: fav.name,
    amount: fav.amount || '100g',
    calories: Math.round(Number(fav.calories || 0)),
    protein: Math.round(Number(fav.protein || 0) * 10) / 10,
    carbs: Math.round(Number(fav.carbs || 0) * 10) / 10,
    fat: Math.round(Number(fav.fat || 0) * 10) / 10,
    category: categoryStr
  });

  saveState();
  renderDashboard();
  showToast(`Přidáno: ${fav.name} ⭐`);
}

function setWizardCategory(categoryId) {
  const categorySelect = document.getElementById('input-food-category');
  if (categorySelect) {
    categorySelect.value = categoryId;
  }
  
  const titleEl = document.getElementById('wizard-category-title');
  if (titleEl) {
    const categoryNames = {
      'Breakfast': 'Snídaně',
      'Morning snack': 'Dopolední svačina',
      'Lunch': 'Oběd',
      'Afternoon snack': 'Odpolední svačina',
      'Dinner': 'Večeře',
      'Second dinner': 'Druhá večeře'
    };
    titleEl.innerText = `Přidat do: ${categoryNames[categoryId] || categoryId}`;
  }
}

window.navigateToManualAddFood = function(categoryId) {
  // Otevři starý wizard (NE scan sheet) — používá se pro ruční/čárový kód
  if (window.switchAppScreen) {
    window.switchAppScreen('screen-add');
  }
  setWizardCategory(categoryId);
  showWizardStep(2);
};


function formatCzechDate(dateStr) {
  const [year, month, day] = dateStr.split('-');
  const dateObj = new Date(year, month - 1, day);
  
  const days = ['Neděle', 'Pondělí', 'Úterý', 'Středa', 'Čtvrtek', 'Pátek', 'Sobota'];
  const months = ['ledna', 'února', 'března', 'dubna', 'května', 'června', 'července', 'srpna', 'září', 'října', 'listopadu', 'prosince'];
  
  return `${days[dateObj.getDay()]}, ${dateObj.getDate()}. ${months[dateObj.getMonth()]}`;
}

function updateDateLabels() {
  const todayLabel = formatCzechDate(getTodayDateString());
  const dateEl = document.getElementById('today-date');
  if (dateEl) dateEl.innerText = todayLabel;
}

function showToast(message) {
  const toast = document.getElementById('toast-notification');
  toast.innerText = message;
  toast.classList.add('show');
  setTimeout(() => {
    toast.classList.remove('show');
  }, 2500);
}

// ==========================================================================
// UI RENDERING - DASHBOARD
// ==========================================================================
function renderDashboard() {
  // Catches an app left open across the day the mode ends.
  if (expireCalorieMode()) saveState();
  renderDailyBrief();
  renderPendingPhotoBanner();
  updateCalendarRow();
  // Food list/totals follow the day selected in the calendar (defaults to today).
  // Water tracking stays on the real "today".
  const todayStr = getTodayDateString();
  const activeStr = getActiveDateString();
  const todayFood = appState.logs[activeStr] || [];
  
  // Calculate Totals
  let totalCal = 0;
  let totalP = 0;
  let totalC = 0;
  let totalF = 0;
  
  todayFood.forEach(item => {
    totalCal += Number(item.calories || 0);
    totalP += Number(item.protein || 0);
    totalC += Number(item.carbs || 0);
    totalF += Number(item.fat || 0);
  });
  
  totalP = Math.round(totalP * 10) / 10;
  totalC = Math.round(totalC * 10) / 10;
  totalF = Math.round(totalF * 10) / 10;
  
  const goalCal = appState.goals.calories || 2000;
  const goalP = appState.goals.protein;
  const goalC = appState.goals.carbs;
  const goalF = appState.goals.fat;
  
  // ── Update Main Dashboard Stats ──────────────────────────────────────────
  const percent = Math.min(100, Math.round((totalCal / goalCal) * 100));

  // Center ring display
  document.getElementById('dash-current').innerText = totalCal;
  document.getElementById('dash-target').innerText  = `z ${goalCal}`;

  // Legend items
  document.getElementById('dash-eaten').innerText      = `${totalCal} kcal`;
  document.getElementById('dash-activities').innerText = `0 kcal`;
  const protLegend = document.getElementById('dash-protein-legend');
  if (protLegend) protLegend.innerText = `${totalP}g`;

  // Macros % badge
  const pctDisplay = document.getElementById('dash-pct-display');
  if (pctDisplay) pctDisplay.innerText = `${percent} %`;

  // Hidden old percent el (JS may reference it)
  const oldPercent = document.getElementById('dash-percent');
  if (oldPercent) oldPercent.innerText = `${percent} %`;

  // ── TWO ACTIVITY RINGS ─────────────────────────────────────────────────
  // Outer: Calories (circ 515, r=82)
  const ringPath = document.getElementById('dash-circle-path');
  if (ringPath) {
    const calRatio  = Math.min(1, totalCal / goalCal);
    ringPath.style.strokeDashoffset = 515 - (515 * calRatio);
  }

  // Inner: Protein (circ 364, r=58)
  const protPath = document.getElementById('ring-protein-path');
  if (protPath) {
    const pRatio = Math.min(1, totalP / (goalP || 1));
    protPath.style.strokeDashoffset = 364 - (364 * pRatio);
  }

  // ── MACROS — hidden SVG rings (backward compat) ───────────────────────────
  const pPct = Math.round((totalP / (goalP || 1)) * 100);
  const cPct = Math.round((totalC / (goalC || 1)) * 100);
  const fPct = Math.round((totalF / (goalF || 1)) * 100);

  document.getElementById('val-p-current').innerText = `${totalP} g`;
  document.getElementById('val-p-target').innerText  = `${goalP} g`;
  document.getElementById('val-p-pct').innerText     = `${Math.min(100, pPct)} %`;
  document.getElementById('bar-p-fill').style.strokeDashoffset = 100 - Math.min(100, pPct);

  document.getElementById('val-c-current').innerText = `${totalC} g`;
  document.getElementById('val-c-target').innerText  = `${goalC} g`;
  document.getElementById('val-c-pct').innerText     = `${Math.min(100, cPct)} %`;
  document.getElementById('bar-c-fill').style.strokeDashoffset = 100 - Math.min(100, cPct);

  document.getElementById('val-f-current').innerText = `${totalF} g`;
  document.getElementById('val-f-target').innerText  = `${goalF} g`;
  document.getElementById('val-f-pct').innerText     = `${Math.min(100, fPct)} %`;
  document.getElementById('bar-f-fill').style.strokeDashoffset = 100 - Math.min(100, fPct);

  // ── NEW Apple-style horizontal macro bars ─────────────────────────────────
  const pDisplay = document.getElementById('val-p-display');
  const cDisplay = document.getElementById('val-c-display');
  const fDisplay = document.getElementById('val-f-display');
  if (pDisplay) pDisplay.innerText = `${totalP} g`;
  if (cDisplay) cDisplay.innerText = `${totalC} g`;
  if (fDisplay) fDisplay.innerText = `${totalF} g`;

  const pGoalDisp = document.getElementById('val-p-goal-display');
  const cGoalDisp = document.getElementById('val-c-goal-display');
  const fGoalDisp = document.getElementById('val-f-goal-display');
  if (pGoalDisp) pGoalDisp.innerText = goalP;
  if (cGoalDisp) cGoalDisp.innerText = goalC;
  if (fGoalDisp) fGoalDisp.innerText = goalF;

  const barP = document.getElementById('bar-p-new');
  const barC = document.getElementById('bar-c-new');
  const barF = document.getElementById('bar-f-new');
  if (barP) barP.style.width = `${Math.min(100, pPct)}%`;
  if (barC) barC.style.width = `${Math.min(100, cPct)}%`;
  if (barF) barF.style.width = `${Math.min(100, fPct)}%`;
  
  // Render Food Timeline List
  const foodListContainer = document.getElementById('meals-list-container');
  foodListContainer.innerHTML = '';
  
  const categories = [
    { id: 'Breakfast', name: 'Snídaně', icon: '🥣' },
    { id: 'Morning snack', name: 'Dopolední svačina', icon: '🥪' },
    { id: 'Lunch', name: 'Oběd', icon: '🍛' },
    { id: 'Afternoon snack', name: 'Odpolední svačina', icon: '🥪' },
    { id: 'Dinner', name: 'Večeře', icon: '🍽️' },
    { id: 'Second dinner', name: 'Druhá večeře', icon: '🍽️' }
  ];
  
  categories.forEach(cat => {
    const catItems = todayFood.filter(item => getFoodCategory(item) === cat.id);
    
    // Calculate category totals
    let catCal = 0;
    let catP = 0;
    let catC = 0;
    let catF = 0;
    
    catItems.forEach(item => {
      catCal += Number(item.calories || 0);
      catP += Number(item.protein || 0);
      catC += Number(item.carbs || 0);
      catF += Number(item.fat || 0);
    });
    
    catCal = Math.round(catCal);
    catP = Math.round(catP * 10) / 10;
    catC = Math.round(catC * 10) / 10;
    catF = Math.round(catF * 10) / 10;
    
    // Macros string
    let macroStr = '';
    if (catItems.length > 0) {
      macroStr = `${catCal} kcal (B:${catP}g S:${catC}g T:${catF}g)`;
    }
    
    const isCollapsed = appState.collapsedCats && appState.collapsedCats[cat.id];
    const chevron = isCollapsed ? '▶' : '▼';
    
    const catWrapper = document.createElement('div');
    catWrapper.className = `meal-category-wrapper ${isCollapsed ? 'collapsed' : ''} ${catItems.length === 0 ? 'is-empty' : ''}`;
    catWrapper.setAttribute('data-category-id', cat.id);
    
    const catCard = document.createElement('div');
    catCard.className = 'meal-card category-header';
    catCard.style.cursor = 'pointer';
    
    const leftoverBtnHtml = catItems.length > 0
      ? `<button class="btn-leftover-cat" data-category="${cat.id}" title="Nedojedeno – zapsat zbytek">🥡</button>`
      : '';

    catCard.innerHTML = `
      <div class="meal-left">
        <div class="meal-icon">${cat.icon}</div>
        <div class="meal-details">
          <span class="meal-name">${cat.name} <span class="collapse-chevron" style="font-size:10px; color:var(--text-3); margin-left:4px;">${chevron}</span></span>
          <span class="meal-macros">${macroStr}</span>
        </div>
      </div>
      <div class="meal-actions">
        ${leftoverBtnHtml}
        <button class="btn-add-meal" onclick="window.openFoodLogSheet('${cat.id}')">+</button>
      </div>`;

    catCard.addEventListener('click', (e) => {
      if (e.target.closest('.btn-add-meal')) return;
      if (e.target.closest('.btn-leftover-cat')) {
        e.stopPropagation();
        window.startCategoryLeftoverCapture(getActiveDateString(), cat.id);
        return;
      }
      toggleCategoryCollapse(cat.id);
    });
    
    catWrapper.appendChild(catCard);
    
    const subItemsContainer = document.createElement('div');
    subItemsContainer.className = 'meal-sub-items-container';
    if (isCollapsed) {
      subItemsContainer.style.display = 'none';
    }
    
    if (catItems.length === 0) {
      const emptyDiv = document.createElement('div');
      emptyDiv.className = 'meal-sub-item empty-category-state';
      emptyDiv.style.color = 'var(--text-3)';
      emptyDiv.style.fontSize = '13px';
      emptyDiv.style.padding = '12px 16px';
      emptyDiv.style.borderTop = '0.5px solid var(--sep)';
      emptyDiv.innerText = 'Žádné jídlo';
      subItemsContainer.appendChild(emptyDiv);
    } else {
      catItems.forEach(item => {
        const subItem = document.createElement('div');
        subItem.className = 'meal-sub-item';
        
        const amountStr = item.amount ? ` • ${esc(item.amount)}` : '';

        if (window.combineModeActive) {
          const isChecked = window.combineSelectedIds && window.combineSelectedIds.has(item.id);
          const checkedClass = isChecked ? 'checked' : '';
          subItem.innerHTML = `
            <div class="combine-checkbox ${checkedClass}" data-id="${esc(item.id)}"></div>
            <div class="meal-sub-details" style="cursor: pointer; flex: 1;" data-id="${esc(item.id)}">
              <span class="meal-sub-name">${esc(item.name)}</span>
              <span class="meal-sub-macros">${esc(item.calories)} kcal${amountStr} (B:${esc(item.protein)}g S:${esc(item.carbs)}g T:${esc(item.fat)}g)</span>
            </div>`;
            
          subItem.addEventListener('click', () => {
            const checkbox = subItem.querySelector('.combine-checkbox');
            if (checkbox) {
              const isSel = checkbox.classList.toggle('checked');
              if (isSel) {
                window.combineSelectedIds.add(item.id);
              } else {
                window.combineSelectedIds.delete(item.id);
              }
              updateCombineFloatingBar();
            }
          });
        } else {
          const hasLeftovers = item.leftovers && item.leftovers.length > 0;
          let macrosHtml;
          if (hasLeftovers) {
            const orig = item.original || item;
            const left = sumLeftovers(item);
            macrosHtml = `
              <span class="meal-sub-macros"><span class="leftover-net-val">${esc(item.calories)} kcal</span>${amountStr} (B:${esc(item.protein)}g S:${esc(item.carbs)}g T:${esc(item.fat)}g)</span>
              <span class="meal-sub-leftover">Původně ${Math.round(orig.calories)} kcal · zbytek −${Math.round(left.calories)} kcal</span>`;
          } else {
            macrosHtml = `<span class="meal-sub-macros">${esc(item.calories)} kcal${amountStr} (B:${esc(item.protein)}g S:${esc(item.carbs)}g T:${esc(item.fat)}g)</span>`;
          }
          subItem.innerHTML = `
            <div class="meal-sub-details" style="cursor: pointer; flex: 1;" data-id="${esc(item.id)}" title="Klikni pro úpravu množství">
              <span class="meal-sub-name">${esc(item.name)}</span>
              ${macrosHtml}
            </div>
            <button class="btn-item-actions" data-id="${esc(item.id)}">›</button>`;
        }
        
        subItemsContainer.appendChild(subItem);
      });
    }
    
    catWrapper.appendChild(subItemsContainer);
    foodListContainer.appendChild(catWrapper);
  });
  
  // Clicks are handled via event delegation in initItemActionsHandlers()

  // Render Water Intake
  const todayWater = appState.water[todayStr] || 0;
  const targetWater = 3; // default target 3 liters
  const waterPct = Math.min(100, Math.round((todayWater / targetWater) * 100));
  
  const waterCurrentEl = document.querySelector('.water-current');
  const waterBarFillEl = document.querySelector('.water-bar-fill');
  if (waterCurrentEl) waterCurrentEl.innerText = `${todayWater.toFixed(2).replace('.', ',')} l`;
  if (waterBarFillEl) waterBarFillEl.style.width = `${waterPct}%`;

  // Render Weight
  const weightCurrentEl = document.querySelector('.weight-card .weight-current');
  const weightTargetEl = document.querySelector('.weight-card .weight-target');
  if (weightCurrentEl) weightCurrentEl.innerText = `${appState.weight.toString().replace('.', ',')} kg`;
  if (weightTargetEl) weightTargetEl.innerText = `cíl ${appState.weightTarget.toString().replace('.', ',')} kg`;

  // Today's workout + meal plan cards
  renderDashboardPlanCards();
  renderMiniAppCards();
}

// Fire/burn animace — spálí DOM element a po dokončení zavolá callback
function burnAndRemove(el, done) {
  if (!el || el.classList.contains('burning')) { if (done) done(); return; }
  el.classList.add('burning');

  const overlay = document.createElement('div');
  overlay.className = 'burn-overlay';

  // jazyky plamenů rovnoměrně po šířce
  const flameCount = 5;
  for (let i = 0; i < flameCount; i++) {
    const f = document.createElement('span');
    f.className = 'burn-flame';
    f.style.left = (10 + i * (80 / (flameCount - 1))) + '%';
    f.style.animationDelay = (i * 55) + 'ms';
    overlay.appendChild(f);
  }
  // odlétající jiskry
  for (let i = 0; i < 11; i++) {
    const e = document.createElement('span');
    e.className = 'burn-ember';
    e.style.left = (Math.random() * 100) + '%';
    e.style.animationDelay = (Math.random() * 380) + 'ms';
    e.style.setProperty('--dx', (Math.random() * 44 - 22).toFixed(0) + 'px');
    overlay.appendChild(e);
  }
  el.appendChild(overlay);

  setTimeout(() => { if (done) done(); }, 840);
}

function deleteFoodItem(id) {
  const todayStr = getActiveDateString();
  if (appState.logs[todayStr]) {
    const itemIndex = appState.logs[todayStr].findIndex(item => item.id === id);
    if (itemIndex !== -1) {
      const deletedName = appState.logs[todayStr][itemIndex].name;

      const finish = () => {
        appState.logs[todayStr].splice(itemIndex, 1);
        // Clean up empty day lists
        if (appState.logs[todayStr].length === 0) {
          delete appState.logs[todayStr];
        }
        saveState();
        renderDashboard();
        showToast(`🔥 Spáleno: ${deletedName}`);
      };

      // Najdi řádek jídla v DOMu a spal ho, pak teprve smaž data
      const ref = document.querySelector(`.meal-sub-item [data-id="${CSS.escape(String(id))}"]`);
      const row = ref ? ref.closest('.meal-sub-item') : null;
      if (row) {
        burnAndRemove(row, finish);
      } else {
        finish();
      }
    }
  }
}

// ==========================================================================
// LEFTOVERS ("Nedojedeno") — subtract the uneaten portion from a meal entry
// ==========================================================================
let pendingLeftoverMacros = null;
window.activeLeftover = null; // { date, categoryId }

function getCategoryName(catId) {
  const names = {
    'Breakfast': 'Snídaně',
    'Morning snack': 'Dopolední svačina',
    'Lunch': 'Oběd',
    'Afternoon snack': 'Odpolední svačina',
    'Dinner': 'Večeře',
    'Second dinner': 'Druhá večeře'
  };
  return names[catId] || catId;
}

function sumLeftovers(item) {
  const acc = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  (item.leftovers || []).forEach(l => {
    acc.calories += Number(l.calories || 0);
    acc.protein  += Number(l.protein  || 0);
    acc.carbs    += Number(l.carbs    || 0);
    acc.fat      += Number(l.fat      || 0);
  });
  acc.calories = Math.round(acc.calories);
  acc.protein  = Math.round(acc.protein * 10) / 10;
  acc.carbs    = Math.round(acc.carbs   * 10) / 10;
  acc.fat      = Math.round(acc.fat     * 10) / 10;
  return acc;
}

// Recompute the live (net) macros = original − all leftovers, clamped at 0.
// Returns true if leftovers exceed the original (net was clamped).
function recomputeItemNet(item) {
  if (!item.original) return false;
  const left = sumLeftovers(item);
  const exceeded =
    (item.original.calories - left.calories) < 0 ||
    (item.original.protein  - left.protein)  < 0 ||
    (item.original.carbs    - left.carbs)    < 0 ||
    (item.original.fat      - left.fat)      < 0;
  item.calories = Math.max(0, Math.round(item.original.calories - left.calories));
  item.protein  = Math.max(0, Math.round((item.original.protein - left.protein) * 10) / 10);
  item.carbs    = Math.max(0, Math.round((item.original.carbs   - left.carbs)   * 10) / 10);
  item.fat      = Math.max(0, Math.round((item.original.fat     - left.fat)     * 10) / 10);
  return exceeded;
}

// Pull a single {calories,protein,carbs,fat} total out of a Gemini response.
function parseLeftoverMacros(geminiData) {
  let t = null;
  if (geminiData) {
    if (geminiData.total) {
      t = geminiData.total;
    } else if (Array.isArray(geminiData.items) && geminiData.items.length) {
      t = geminiData.items.reduce((s, x) => ({
        calories: s.calories + Number(x.calories || 0),
        protein:  s.protein  + Number(x.protein  || 0),
        carbs:    s.carbs    + Number(x.carbs    || 0),
        fat:      s.fat      + Number(x.fat      || 0)
      }), { calories: 0, protein: 0, carbs: 0, fat: 0 });
    } else if (Array.isArray(geminiData.choices) && geminiData.choices[0]) {
      t = geminiData.choices[0].total || null;
    }
  }
  if (!t) return null;
  return {
    calories: Math.round(Number(t.calories || 0)),
    protein:  Math.round(Number(t.protein  || 0) * 10) / 10,
    carbs:    Math.round(Number(t.carbs    || 0) * 10) / 10,
    fat:      Math.round(Number(t.fat      || 0) * 10) / 10
  };
}

function getCategoryItems(date, categoryId) {
  return (appState.logs[date] || []).filter(i => getFoodCategory(i) === categoryId);
}

// "Original" calories the category was logged with (pre-leftovers).
function categoryOriginalCalories(items) {
  return items.reduce((s, i) => s + (i.original ? Number(i.original.calories || 0) : Number(i.calories || 0)), 0);
}

// Current net calories of the category.
function categoryNetCalories(items) {
  return items.reduce((s, i) => s + Number(i.calories || 0), 0);
}

// Entry point from the category header "leftover" button.
window.startCategoryLeftoverCapture = function(date, categoryId) {
  const items = getCategoryItems(date, categoryId);
  if (items.length === 0) { showToast('V této kategorii není žádné jídlo.'); return; }
  window.activeLeftover = { date, categoryId };
  openLeftoverSourceSheet();
};

function openLeftoverSourceSheet() {
  const sheet = document.getElementById('leftover-source-sheet');
  if (sheet) sheet.classList.add('active');
}

function closeLeftoverSourceSheet() {
  const sheet = document.getElementById('leftover-source-sheet');
  if (sheet) sheet.classList.remove('active');
}

function showLeftoverStage(name) {
  const analyzing = document.getElementById('leftover-analyzing');
  const result = document.getElementById('leftover-result');
  if (analyzing) analyzing.style.display = name === 'analyzing' ? 'flex' : 'none';
  if (result) result.style.display = name === 'result' ? 'block' : 'none';
}

function openLeftoverModal() {
  const modal = document.getElementById('leftover-modal');
  if (modal) modal.classList.add('active');
}

function closeLeftoverModal() {
  const modal = document.getElementById('leftover-modal');
  if (modal) modal.classList.remove('active');
  pendingLeftoverMacros = null;
}

async function analyzeLeftover(base64) {
  if (!window.activeLeftover) return;
  const { date, categoryId } = window.activeLeftover;
  const items = getCategoryItems(date, categoryId);
  if (items.length === 0) return;

  openLeftoverModal();
  showLeftoverStage('analyzing');
  const nameEl = document.getElementById('leftover-meal-name');
  if (nameEl) nameEl.innerText = getCategoryName(categoryId);

  try {
    const data = await callGeminiAPI(null, base64, { leftover: true });
    const macros = parseLeftoverMacros(data);
    if (!macros || macros.calories <= 0) {
      throw new Error('Na fotce se nepodařilo rozpoznat žádný zbytek jídla.');
    }
    pendingLeftoverMacros = macros;
    renderLeftoverResult(items, macros);
    showLeftoverStage('result');
  } catch (err) {
    closeLeftoverModal();
    showToast('Analýza zbytku selhala: ' + err.message);
  }
}

function renderLeftoverResult(items, macros) {
  const valuesEl = document.getElementById('leftover-values');
  if (valuesEl) {
    valuesEl.innerHTML =
      `<div class="leftover-big">−${macros.calories} kcal</div>
       <div class="leftover-macros-line">B: ${macros.protein} g · S: ${macros.carbs} g · T: ${macros.fat} g</div>`;
  }
  // Warn if the leftover exceeds what's currently left in the category.
  const wouldExceed = macros.calories > categoryNetCalories(items);
  const warn = document.getElementById('leftover-warning');
  if (warn) warn.style.display = wouldExceed ? 'block' : 'none';
}

function confirmLeftover() {
  if (!window.activeLeftover || !pendingLeftoverMacros) { closeLeftoverModal(); return; }
  const { date, categoryId } = window.activeLeftover;
  const items = getCategoryItems(date, categoryId);
  if (items.length === 0) { closeLeftoverModal(); return; }

  const catOrigCal = categoryOriginalCalories(items);
  if (catOrigCal <= 0) { closeLeftoverModal(); return; }

  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  let exceeded = false;

  // Distribute the leftover across the category's items, proportional to each
  // item's original share of the meal.
  items.forEach(item => {
    const itemOrigCal = item.original ? Number(item.original.calories || 0) : Number(item.calories || 0);
    const frac = itemOrigCal / catOrigCal;
    if (frac <= 0) return;

    if (!item.original) {
      item.original = {
        calories: Math.round(Number(item.calories || 0)),
        protein:  Math.round(Number(item.protein  || 0) * 10) / 10,
        carbs:    Math.round(Number(item.carbs    || 0) * 10) / 10,
        fat:      Math.round(Number(item.fat      || 0) * 10) / 10
      };
    }
    if (!Array.isArray(item.leftovers)) item.leftovers = [];
    item.leftovers.push({
      calories: Math.round(pendingLeftoverMacros.calories * frac),
      protein:  Math.round(pendingLeftoverMacros.protein * frac * 10) / 10,
      carbs:    Math.round(pendingLeftoverMacros.carbs   * frac * 10) / 10,
      fat:      Math.round(pendingLeftoverMacros.fat     * frac * 10) / 10,
      time: timeStr
    });
    if (recomputeItemNet(item)) exceeded = true;
  });

  saveState();
  renderDashboard();
  closeLeftoverModal();

  const newCatCal = Math.round(categoryNetCalories(getCategoryItems(date, categoryId)));
  window.activeLeftover = null;

  if (exceeded) {
    showToast(`⚠️ Zbytek překročil porci — čistý příjem omezen`);
  } else {
    showToast(`Čistý příjem upraven: ${newCatCal} kcal`);
  }
}

function initLeftoverHandlers() {
  const inputCamera = document.getElementById('leftover-input-camera');
  const inputPhoto  = document.getElementById('leftover-input-photo');
  const inputFile   = document.getElementById('leftover-input-file');

  [inputCamera, inputPhoto, inputFile].forEach(input => {
    if (!input) return;
    input.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file || !file.type.startsWith('image/')) return;
      const reader = new FileReader();
      reader.onload = ev => analyzeLeftover(ev.target.result);
      reader.readAsDataURL(file);
    });
  });

  // Source chooser (must click() the input within the same user gesture).
  const triggerInput = (input) => {
    closeLeftoverSourceSheet();
    if (input) { input.value = ''; input.click(); }
  };
  const btnCam = document.getElementById('btn-leftover-camera');
  const btnPhoto = document.getElementById('btn-leftover-photo');
  const btnFile = document.getElementById('btn-leftover-file');
  const btnSrcCancel = document.getElementById('btn-leftover-source-cancel');
  if (btnCam) btnCam.addEventListener('click', () => triggerInput(inputCamera));
  if (btnPhoto) btnPhoto.addEventListener('click', () => triggerInput(inputPhoto));
  if (btnFile) btnFile.addEventListener('click', () => triggerInput(inputFile));
  if (btnSrcCancel) btnSrcCancel.addEventListener('click', closeLeftoverSourceSheet);
  const srcSheet = document.getElementById('leftover-source-sheet');
  if (srcSheet) srcSheet.addEventListener('click', (e) => { if (e.target === srcSheet) closeLeftoverSourceSheet(); });

  const modal = document.getElementById('leftover-modal');
  const btnCancel = document.getElementById('leftover-cancel');
  const btnConfirm = document.getElementById('leftover-confirm');
  const btnClose = document.getElementById('leftover-close');
  if (btnCancel) btnCancel.addEventListener('click', closeLeftoverModal);
  if (btnClose) btnClose.addEventListener('click', closeLeftoverModal);
  if (btnConfirm) btnConfirm.addEventListener('click', confirmLeftover);
  if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) closeLeftoverModal(); });
}

// ==========================================================================
// UI RENDERING - HISTORY
// ==========================================================================
function renderHistory() {
  const historyContainer = document.getElementById('history-container');
  if (historyContainer) {
    historyContainer.innerHTML = '';
    
    // Sort log dates descending
    const dates = Object.keys(appState.logs).sort().reverse();
    
    if (dates.length === 0) {
      historyContainer.innerHTML = `
        <div class="empty-state" style="padding: 20px 0;">
          <div class="empty-icon">📅</div>
          <p>Žádná historie. Zapiš si první jídlo dnes!</p>
        </div>`;
    } else {
      dates.forEach(dateStr => {
        const dailyItems = appState.logs[dateStr] || [];
        
        let totalCal = 0;
        let totalP = 0;
        let totalC = 0;
        let totalF = 0;
        
        dailyItems.forEach(item => {
          totalCal += Number(item.calories || 0);
          totalP += Number(item.protein || 0);
          totalC += Number(item.carbs || 0);
          totalF += Number(item.fat || 0);
        });
        
        totalP = Math.round(totalP * 10) / 10;
        totalC = Math.round(totalC * 10) / 10;
        totalF = Math.round(totalF * 10) / 10;
        
        const card = document.createElement('div');
        card.className = 'dark-card history-day-card';
        
        // Check if it is today
        const displayName = dateStr === getTodayDateString() ? 'Dnes' : formatCzechDate(dateStr);
        
        let foodListHtml = '';
        dailyItems.forEach(item => {
          const amountStr = item.amount ? ` (${esc(item.amount)})` : '';
          foodListHtml += `
            <div class="history-food-item">
              <span class="history-food-name">${esc(item.name)}${amountStr}</span>
              <span class="history-food-cal">${esc(item.calories)} kcal</span>
            </div>`;
        });
        
        card.innerHTML = `
          <div class="history-day-header">
            <div class="history-day-info">
              <div class="history-day-title">${esc(displayName)}</div>
              <div class="history-day-summary-row">
                <div class="history-day-macros">
                  <span>B: ${totalP}g</span>
                  <span>S: ${totalC}g</span>
                  <span>T: ${totalF}g</span>
                </div>
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 12px;">
              <span class="history-day-cal">${totalCal} kcal</span>
              <span class="history-day-arrow">▶</span>
            </div>
          </div>
          <div class="history-day-details">
            ${foodListHtml}
          </div>`;
        
        // Click toggle expand
        card.querySelector('.history-day-header').addEventListener('click', () => {
          card.classList.toggle('expanded');
        });
        
        historyContainer.appendChild(card);
      });
    }
  }

  // Render workouts & exercise history in progress tab
  const workoutsContainer = document.getElementById('workouts-history-list');
  const openWorkoutsHistBtn = document.getElementById('btn-open-workouts-history');
  if (openWorkoutsHistBtn && !openWorkoutsHistBtn._bound) {
    openWorkoutsHistBtn._bound = true;
    openWorkoutsHistBtn.addEventListener('click', () => openWorkoutsModal({ mode: 'history' }));
  }
  if (workoutsContainer && typeof getAllKnownExercises === 'function') {
    const allEx = getAllKnownExercises();
    const withHistory = allEx.filter((e) => e.sessions.length > 0);
    if (!allEx.length) {
      workoutsContainer.innerHTML = `
        <div class="empty-state" style="padding: 16px 0; text-align: center;">
          <div class="empty-icon">🏋️</div>
          <p style="color: var(--text-secondary); font-size: 14px; margin-top: 8px;">Zatím žádné odjeté workouty ani cviky.</p>
        </div>`;
    } else {
      const listToShow = (withHistory.length ? withHistory : allEx).slice(0, 8);
      workoutsContainer.innerHTML = listToShow.map((ex) => {
        const last = ex.lastSession;
        const lastSets = last ? last.sets.map((s) => `${String(s.w).replace('.', ',')}×${s.r}`).join(' · ') : 'zatím bez zapsané váhy';
        const prTxt = ex.bestSet ? `Osobák ${formatSet(ex.bestSet)}` : '';
        return `
          <div class="weight-history-item" data-ex-name="${esc(ex.name)}" style="cursor:pointer; flex-direction:column; align-items:stretch; gap:4px;">
            <div style="display:flex; align-items:baseline; justify-content:space-between; gap:10px;">
              <span style="font-weight:700; color:var(--text-1); font-size:14.5px; min-width:0;">${esc(ex.name)}</span>
              <span style="font-size:12px; font-weight:700; color:var(--text-2); white-space:nowrap; flex-shrink:0;">${esc(prTxt || `${ex.targetSets}×${ex.targetReps}`)}</span>
            </div>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; font-size:12.5px; color:var(--text-3);">
              <span style="min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${last ? `Naposledy (${formatShortCzDate(last.date)}): ${esc(lastSets)}` : esc(lastSets)}</span>
              <span style="white-space:nowrap; flex-shrink:0;">${ex.totalSessions ? `${ex.totalSessions}×` : ''} ›</span>
            </div>
          </div>`;
      }).join('') + (allEx.length > 8
        ? `<button class="plan-day-action" type="button" id="btn-more-workouts-hist" style="width:100%; text-align:center; margin-top:4px;">Zobrazit všech ${allEx.length} workoutů</button>`
        : '');
      workoutsContainer.querySelectorAll('[data-ex-name]').forEach((row) => {
        row.addEventListener('click', () => openExerciseDetail(row.getAttribute('data-ex-name')));
      });
      const moreBtn = document.getElementById('btn-more-workouts-hist');
      if (moreBtn) moreBtn.addEventListener('click', () => openWorkoutsModal({ mode: 'history' }));
    }
  }

  // Render weight logs
  const weightContainer = document.getElementById('weight-history-list');
  if (weightContainer) {
    weightContainer.innerHTML = '';
    const weightLogs = appState.weightLogs || [];
    
    if (weightLogs.length === 0) {
      weightContainer.innerHTML = `
        <div class="empty-state" style="padding: 20px 0; text-align: center;">
          <div class="empty-icon">⚖️</div>
          <p style="color: var(--text-secondary); font-size: 14px; margin-top: 8px;">Zatím žádné záznamy o váze.</p>
        </div>`;
    } else {
      weightLogs.forEach((log, index) => {
        const item = document.createElement('div');
        item.className = 'weight-history-item';
        item.innerHTML = `
          <span class="weight-history-date">${esc(formatCzechDate(log.date))}</span>
          <div style="display: flex; align-items: center; gap: 12px;">
            <span class="weight-history-val">${esc(String(log.weight == null ? '' : log.weight).replace('.', ','))} kg</span>
            <button class="btn-delete-weight" data-index="${index}" style="background:none; border:none; color:var(--color-danger); cursor:pointer; font-size: 16px;">×</button>
          </div>
        `;
        
        item.querySelector('.btn-delete-weight').addEventListener('click', () => {
          if (confirm("Opravdu chceš smazat tento záznam o váze?")) {
            appState.weightLogs.splice(index, 1);
            if (index === 0) {
              appState.weight = appState.weightLogs.length > 0 ? appState.weightLogs[0].weight : 75.6;
            }
            saveState();
            renderDashboard();
            renderHistory();
            showToast("Záznam o váze smazán.");
          }
        });
        
        weightContainer.appendChild(item);
      });
    }
  }
}

// ==========================================================================
// UI RENDERING - SETTINGS
// ==========================================================================
function renderSettings() {
  const keyInput = document.getElementById('input-gemini-key');
  if (keyInput) {
    keyInput.value = appState.apiKey || '';
  }
  document.getElementById('input-goal-cal').value = appState.goals.calories || 2000;
  document.getElementById('input-goal-p').value = appState.goals.protein || 130;
  document.getElementById('input-goal-c').value = appState.goals.carbs || 220;
  document.getElementById('input-goal-f').value = appState.goals.fat || 65;
  if (typeof renderCoachMemorySettings === 'function') renderCoachMemorySettings();
  if (typeof syncUiPrefsControls === 'function') syncUiPrefsControls();
  renderTelegramStatus();
}

// ==========================================================================
// UI PREFERENCES, TABBED MEGA-SETTINGS & HOMEPAGE LAYOUT
// ==========================================================================
const UI_PREFS_KEY = 'fitai_ui_prefs_v1';
const DEFAULT_UI_PREFS = {
  layout: 'classic',
  theme: 'glass',
  glassBlur: 'standard',
  fontScale: 'normal',
  energyUnit: 'kcal',
  defaultRestSec: 90,
  weightStep: 2.5,
  coachStyle: 'bro',
  showCalendar: true,
  showBrief: true,
  showQuickActions: true,
  showPlanCards: true,
  showMacros: true,
  showMiniApps: true,
  motionSprings: true,
  ringTilt3D: true,
  haptics: true,
  liveCamera: true,
  compactMeals: false,
  alwaysThreeChoices: true,
  autoMealByTime: true,
  showEmptyMeals: true,
  showWorkoutGif: true,
  showWorkoutPR: true,
  autoStartRest: true,
  restSound: true,
  keepAwake: true
};

function loadUiPrefs() {
  try {
    const raw = localStorage.getItem(UI_PREFS_KEY);
    return Object.assign({}, DEFAULT_UI_PREFS, raw ? JSON.parse(raw) : {});
  } catch (_) {
    return Object.assign({}, DEFAULT_UI_PREFS);
  }
}

function saveUiPrefs(prefs) {
  window.fitaiUiPrefs = prefs;
  try { localStorage.setItem(UI_PREFS_KEY, JSON.stringify(prefs)); } catch (_) {}
}

function applyUiPrefs(prefs) {
  const p = prefs || loadUiPrefs();
  window.fitaiUiPrefs = p;

  document.body.classList.toggle('theme-oled', p.theme === 'oled');
  document.documentElement.classList.toggle('theme-oled', p.theme === 'oled');
  document.body.classList.toggle('compact-meals', !!p.compactMeals);
  document.body.classList.toggle('hide-empty-meals', p.showEmptyMeals === false);
  document.body.classList.toggle('hide-workout-gif', p.showWorkoutGif === false);
  document.body.classList.toggle('hide-workout-pr', p.showWorkoutPR === false);
  document.body.classList.toggle('disable-ring-tilt', p.ringTilt3D === false);

  document.body.classList.remove('blur-soft', 'blur-deep');
  if (p.glassBlur === 'soft') document.body.classList.add('blur-soft');
  if (p.glassBlur === 'deep') document.body.classList.add('blur-deep');

  document.body.classList.remove('layout-macros-top', 'layout-plan-top');
  if (p.layout === 'macros-top') document.body.classList.add('layout-macros-top');
  if (p.layout === 'plan-top') document.body.classList.add('layout-plan-top');

  const dash = document.getElementById('screen-dashboard');
  if (dash) {
    const toggleEl = (sel, show) => {
      const el = dash.querySelector(sel);
      if (el) el.style.display = show ? '' : 'none';
    };
    toggleEl('.calendar-row', p.showCalendar !== false);
    toggleEl('.quick-actions-bar', p.showQuickActions !== false);
    toggleEl('#dash-plan-cards', p.showPlanCards !== false);
    toggleEl('.macros-section', p.showMacros !== false);
    toggleEl('#dash-miniapps', p.showMiniApps !== false);
    const brief = document.getElementById('daily-brief');
    if (brief && p.showBrief === false) brief.style.display = 'none';
  }
}

function syncUiPrefsControls() {
  const p = loadUiPrefs();
  const bindSegState = (sel, attr, val) => {
    document.querySelectorAll(`${sel} .segment-btn`).forEach(btn => {
      btn.classList.toggle('active', String(btn.getAttribute(attr)) === String(val));
    });
  };
  bindSegState('#pref-layout-order', 'data-layout', p.layout);
  bindSegState('#pref-theme-mode', 'data-theme', p.theme);
  bindSegState('#pref-glass-blur', 'data-blur', p.glassBlur || 'standard');
  bindSegState('#pref-energy-unit', 'data-unit', p.energyUnit || 'kcal');
  bindSegState('#pref-default-rest', 'data-rest', p.defaultRestSec || 90);
  bindSegState('#pref-weight-step', 'data-step', p.weightStep || 2.5);
  bindSegState('#pref-coach-style', 'data-cstyle', p.coachStyle || 'bro');

  document.querySelectorAll('.ui-pref-toggle').forEach(btn => {
    const key = btn.getAttribute('data-pref');
    btn.setAttribute('aria-checked', p[key] !== false ? 'true' : 'false');
  });
}

function initUiPrefs() {
  const prefs = loadUiPrefs();
  applyUiPrefs(prefs);
  syncUiPrefsControls();

  // Settings horizontal category tabs
  document.querySelectorAll('#settings-tabs-bar .settings-tab-pill').forEach(tabBtn => {
    tabBtn.addEventListener('click', () => {
      const target = tabBtn.getAttribute('data-stab');
      document.querySelectorAll('#settings-tabs-bar .settings-tab-pill').forEach(b => {
        const isActive = b === tabBtn;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
      document.querySelectorAll('#screen-settings .settings-tab-pane').forEach(pane => {
        pane.classList.toggle('active', pane.getAttribute('data-spane') === target);
      });
      tabBtn.scrollIntoView({ inline: 'nearest' });
    });
  });

  function wireSegmentGroup(selector, attr, prefKey, toastMsg, parseNum) {
    document.querySelectorAll(`${selector} .segment-btn`).forEach(btn => {
      btn.addEventListener('click', () => {
        const p = loadUiPrefs();
        const raw = btn.getAttribute(attr);
        p[prefKey] = parseNum ? Number(raw) : raw;
        saveUiPrefs(p);
        applyUiPrefs(p);
        syncUiPrefsControls();
        if (toastMsg) showToast(toastMsg);
      });
    });
  }

  wireSegmentGroup('#pref-layout-order', 'data-layout', 'layout', 'Rozložení uloženo ✓');
  wireSegmentGroup('#pref-theme-mode', 'data-theme', 'theme');
  wireSegmentGroup('#pref-glass-blur', 'data-blur', 'glassBlur');
  wireSegmentGroup('#pref-energy-unit', 'data-unit', 'energyUnit', 'Jednotky uloženy ✓');
  wireSegmentGroup('#pref-default-rest', 'data-rest', 'defaultRestSec', 'Výchozí pauza uložena ✓', true);
  wireSegmentGroup('#pref-weight-step', 'data-step', 'weightStep', 'Krok váhy uložen ✓', true);
  wireSegmentGroup('#pref-coach-style', 'data-cstyle', 'coachStyle', 'Styl kouče uložen ✓');

  // Rychlé předvolby denních cílů (Hubnutí / Udržování / Nabírání)
  document.querySelectorAll('#pref-macro-preset .segment-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-preset');
      const map = {
        cut:      { cal: 1800, p: 150, c: 170, f: 58 },
        maintain: { cal: 2250, p: 145, c: 250, f: 75 },
        bulk:     { cal: 2750, p: 165, c: 330, f: 85 }
      }[preset];
      if (!map) return;
      document.querySelectorAll('#pref-macro-preset .segment-btn').forEach(b => b.classList.toggle('active', b === btn));
      const calEl = document.getElementById('input-goal-cal');
      const pEl = document.getElementById('input-goal-p');
      const cEl = document.getElementById('input-goal-c');
      const fEl = document.getElementById('input-goal-f');
      if (calEl) calEl.value = map.cal;
      if (pEl) pEl.value = map.p;
      if (cEl) cEl.value = map.c;
      if (fEl) fEl.value = map.f;
      showToast('Předvolba vyplněna — klepni na Uložit');
    });
  });

  document.querySelectorAll('.ui-pref-toggle').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-pref');
      if (!key) return;
      const p = loadUiPrefs();
      p[key] = !(p[key] !== false);
      saveUiPrefs(p);
      applyUiPrefs(p);
      syncUiPrefsControls();
      if (key === 'showBrief' && typeof renderDashboard === 'function') renderDashboard();
    });
  });

  // Export & Import JSON zálohy
  const exportBtn = document.getElementById('btn-export-json');
  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      try {
        const payload = JSON.stringify({ exportedAt: new Date().toISOString(), appState, uiPrefs: loadUiPrefs() }, null, 2);
        const blob = new Blob([payload], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `fitai-zaloha-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast('Záloha stažena ✓');
      } catch (e) {
        showToast('Export selhal');
      }
    });
  }

  const importBtn = document.getElementById('btn-import-json');
  const importInput = document.getElementById('input-import-json');
  if (importBtn && importInput) {
    importBtn.addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const parsed = JSON.parse(ev.target.result);
          const isPlainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
          if (!isPlainObj(parsed) || !isPlainObj(parsed.appState)) {
            showToast('Neplatný soubor zálohy');
            return;
          }

          // `__proto__` v libovolné hloubce odmítnout celý soubor — Object.assign
          // by jinak přes setter přepsal prototyp appState.
          let hasDangerousKey = false;
          (function scanKeys(node, depth) {
            if (hasDangerousKey || depth > 30 || !node || typeof node !== 'object') return;
            Object.keys(node).forEach((k) => {
              if (k === '__proto__') hasDangerousKey = true;
              else scanKeys(node[k], depth + 1);
            });
          })(parsed.appState, 0);
          if (hasDangerousKey) {
            showToast('Neplatný soubor zálohy');
            return;
          }

          if (!confirm('Obnovit zálohu? Aktuální data v appce budou přepsána zálohou ze souboru.')) {
            showToast('Import zrušen');
            return;
          }

          // Jen známá pole se správným typem; neznámé klíče (a apiKey) se zahodí.
          const objKeys = ['goals', 'logs', 'water', 'collapsedCats', 'profile', 'targets', 'calorieMode', 'workoutPlan', 'mealPlan', 'workoutLogs', 'mealChecks', 'exerciseLogs', 'dayNotes', 'steps'];
          const arrKeys = ['weightLogs', 'favorites', 'coachChats', 'coachHistory', 'coachMemories', 'coachLog', 'coachSummaries', 'sessionHistory', 'miniApps', 'measurements', 'cardioLogs', 'sleepLogs', 'moodLogs', 'injuries', 'mealLocks', 'shoppingBought', 'onboardingChat'];
          const cleanState = {};
          objKeys.forEach((k) => { if (isPlainObj(parsed.appState[k]) || parsed.appState[k] === null) cleanState[k] = parsed.appState[k]; });
          arrKeys.forEach((k) => { if (Array.isArray(parsed.appState[k])) cleanState[k] = parsed.appState[k]; });
          ['weight', 'weightTarget'].forEach((k) => { if (Number.isFinite(Number(parsed.appState[k]))) cleanState[k] = Number(parsed.appState[k]); });
          if (typeof parsed.appState.coachMemoryEnabled === 'boolean') cleanState.coachMemoryEnabled = parsed.appState.coachMemoryEnabled;
          if (typeof parsed.appState.onboardingDone === 'boolean') cleanState.onboardingDone = parsed.appState.onboardingDone;
          if (!Object.keys(cleanState).length) {
            showToast('Neplatný soubor zálohy');
            return;
          }

          Object.assign(appState, cleanState);
          appState.apiKey = DEFAULT_API_KEY;
          ensurePlanState();
          saveState();

          let importedPrefs = false;
          if (isPlainObj(parsed.uiPrefs)) {
            saveUiPrefs(Object.assign({}, DEFAULT_UI_PREFS, parsed.uiPrefs));
            applyUiPrefs();
            syncUiPrefsControls();
            importedPrefs = true;
          }
          renderDashboard();
          renderSettings();
          showToast('Záloha obnovena ✓' + (importedPrefs ? '' : ' (bez nastavení vzhledu)'));
        } catch (_) {
          showToast('Neplatný JSON soubor');
        } finally {
          importInput.value = '';
        }
      };
      reader.readAsText(file);
    });
  }
}

// ==========================================================================
// TELEGRAM CONNECT
// ==========================================================================
function renderTelegramStatus(connected) {
  const connStatus = document.getElementById('tg-connected-status');
  const connectWrap = document.getElementById('tg-connect-wrap');
  const disconnectWrap = document.getElementById('tg-disconnect-wrap');
  const codeBox = document.getElementById('tg-code-box');
  if (!connStatus) return;
  if (connected === true) {
    connStatus.style.display = '';
    connectWrap.style.display = 'none';
    disconnectWrap.style.display = '';
    if (codeBox) codeBox.style.display = 'none';
  } else if (connected === false) {
    connStatus.style.display = 'none';
    connectWrap.style.display = '';
    disconnectWrap.style.display = 'none';
  }
  // If connected === undefined, leave as-is (initial state, check in progress)
}

async function checkTelegramStatus() {
  const session = getSession();
  if (!session) return;
  try {
    const resp = await fetch(apiUrl('/api/telegram-connect'), {
      headers: { 'Authorization': `Bearer ${session.token}` }
    });
    const data = await resp.json();
    renderTelegramStatus(!!data.connected);
  } catch (e) { /* ignore */ }
}

async function connectTelegram() {
  const session = getSession();
  if (!session) return;
  const btn = document.getElementById('btn-tg-connect');
  if (btn) { btn.disabled = true; btn.textContent = 'Načítám...'; }
  try {
    const resp = await fetch(apiUrl('/api/telegram-connect'), {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${session.token}` }
    });
    const data = await resp.json();
    if (!resp.ok || !data.code) throw new Error(data.error || 'Chyba');

    const codeBox = document.getElementById('tg-code-box');
    const codeDisplay = document.getElementById('tg-code-display');
    const botLink = document.getElementById('tg-bot-link');
    if (codeBox) codeBox.style.display = '';
    if (codeDisplay) codeDisplay.textContent = data.code;
    if (botLink && data.botUsername) {
      botLink.href = `https://t.me/${data.botUsername}?start=${data.code}`;
    }
    const connectWrap = document.getElementById('tg-connect-wrap');
    if (connectWrap) connectWrap.style.display = 'none';
  } catch (e) {
    showToast('Chyba: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Pripojit Telegram'; }
  }
}

async function verifyTelegram() {
  const session = getSession();
  if (!session) return;
  const btn = document.getElementById('btn-tg-verify');
  if (btn) { btn.disabled = true; btn.textContent = 'Ověřuji...'; }
  try {
    const resp = await fetch(apiUrl('/api/telegram-connect'), {
      headers: { 'Authorization': `Bearer ${session.token}` }
    });
    const data = await resp.json();
    if (data.connected) {
      renderTelegramStatus(true);
      showToast('Telegram propojen!');
    } else {
      showToast('Ještě nepropojeno — otevři bota a tap Start');
    }
  } catch (e) {
    showToast('Chyba při ověřování');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Overit spojeni'; }
  }
}

async function disconnectTelegram() {
  const session = getSession();
  if (!session) return;
  try {
    await fetch(apiUrl('/api/telegram-connect'), {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${session.token}` }
    });
    renderTelegramStatus(false);
    showToast('Telegram odpojen');
  } catch (e) {
    showToast('Chyba při odpojování');
  }
}

function saveSettingsFromUI() {
  const keyInput = document.getElementById('input-gemini-key');
  const apiKey = keyInput ? keyInput.value.trim() : (appState.apiKey || DEFAULT_API_KEY);
  const cTarget = parseInt(document.getElementById('input-goal-cal').value) || 2000;
  const pTarget = parseInt(document.getElementById('input-goal-p').value) || 130;
  const cTargetMac = parseInt(document.getElementById('input-goal-c').value) || 220;
  const fTarget = parseInt(document.getElementById('input-goal-f').value) || 65;
  
  appState.apiKey = apiKey;
  appState.goals = {
    calories: cTarget,
    protein: pTarget,
    carbs: cTargetMac,
    fat: fTarget
  };
  
  saveState();
  renderDashboard();
  showToast("Nastavení uloženo!");
}

// ==========================================================================
// FOOD LOG BOTTOM SHEET
// ==========================================================================
function initFoodLogSheet() {
  const scrim   = document.getElementById('fls-scrim');
  const sheet   = document.getElementById('fls-sheet');
  const btnClose = document.getElementById('fls-close');

  const stageCapture   = document.getElementById('fls-stage-capture');
  const stageAnalyzing = document.getElementById('fls-stage-analyzing');
  const stageChoices   = document.getElementById('fls-stage-choices');
  const stageDetected  = document.getElementById('fls-stage-detected');
  const stageEmpty     = document.getElementById('fls-stage-empty');

  const shutter     = document.getElementById('fls-shutter');
  const btnGallery  = document.getElementById('fls-btn-gallery');
  const btnBarcode  = document.getElementById('fls-btn-barcode');
  const camInput    = document.getElementById('fls-camera-input');
  const galInput    = document.getElementById('fls-gallery-input');

  const capturePreview = document.getElementById('fls-capture-preview');
  const vfPlaceholder  = document.getElementById('fls-vf-placeholder');
  const liveVideo      = document.getElementById('fls-live-video');
  const analyzeImg     = document.getElementById('fls-analyze-img');

  const choicesList        = document.getElementById('fls-choices-list');
  const choicesThumb       = document.getElementById('fls-choices-thumb');
  const choicesRetake      = document.getElementById('fls-choices-retake');
  const choicesRefineInput = document.getElementById('fls-choices-refine-input');
  const choicesRefineBtn   = document.getElementById('fls-choices-refine-btn');
  const refineInput        = document.getElementById('fls-refine-input');
  const refineBtn          = document.getElementById('fls-refine-btn');
  const mealPicker     = document.getElementById('fls-meal-picker');
  const mealPickerWrap = document.getElementById('fls-meal-picker-wrap');

  const MEALS = [
    { id: 'Breakfast',       name: 'Snídaně',     icon: '🥣' },
    { id: 'Morning snack',   name: 'Dop. svačina', icon: '🥪' },
    { id: 'Lunch',           name: 'Oběd',        icon: '🍛' },
    { id: 'Afternoon snack', name: 'Odp. svačina', icon: '🍎' },
    { id: 'Dinner',          name: 'Večeře',      icon: '🍽️' },
    { id: 'Second dinner',   name: 'Druhá večeře', icon: '🌙' }
  ];

  function guessCategoryByTime() {
    const hour = new Date().getHours();
    if (hour >= 5  && hour < 10) return 'Breakfast';
    if (hour >= 10 && hour < 11) return 'Morning snack';
    if (hour >= 11 && hour < 15) return 'Lunch';
    if (hour >= 15 && hour < 18) return 'Afternoon snack';
    if (hour >= 18 && hour < 22) return 'Dinner';
    return 'Second dinner';
  }

  let flsPhotoBase64 = null;
  let flsItems = [];
  let flsChoices = [];
  let flsPresetCategory = null;  // přednastavená kategorie (z tlačítka u konkrétního jídla)
  let flsPickedCategory = null;  // kategorie vybraná uživatelem po skenu
  let flsPhotoTimer = null;      // timer pro časný analyzing stav (iOS photo delay)
  let flsCameraStream = null;    // živý náhled kamery přímo v hledáčku sheetu
  let flsCameraStarting = false;
  let flsRunId = 0;              // generační token — zneplatní výsledky AI volání po zavření/nové fotce
  let flsPickerPending = false;  // čekáme na výběr souboru v systémovém pickeru
  const vfPlaceholderText = vfPlaceholder ? vfPlaceholder.querySelector('span') : null;

  function setVfPlaceholderText(text) {
    if (vfPlaceholderText) vfPlaceholderText.textContent = text;
  }

  function resetFileInputs() {
    if (camInput) camInput.value = '';
    if (galInput) galInput.value = '';
  }

  async function startFlsCamera() {
    if (window.fitaiUiPrefs && window.fitaiUiPrefs.liveCamera === false) {
      setVfPlaceholderText('Kamera není dostupná — klepni na spoušť');
      return;
    }
    if (!liveVideo || flsCameraStream || flsCameraStarting) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setVfPlaceholderText('Kamera není dostupná — klepni na spoušť');
      return;
    }
    flsCameraStarting = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'environment',
          width: { ideal: 1280 },
          height: { ideal: 960 }
        },
        audio: false
      });
      // Uživatel mohl sheet během čekání na oprávnění zavřít nebo přepnout fázi
      if (!sheet.classList.contains('open') || stageCapture.style.display === 'none') {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      flsCameraStream = stream;
      liveVideo.srcObject = stream;
      liveVideo.setAttribute('playsinline', true);
      liveVideo.muted = true;
      await liveVideo.play().catch(() => {});
      liveVideo.style.display = 'block';
      vfPlaceholder.style.display = 'none';
    } catch (_) {
      // Pokud není kamera dostupná nebo povolená, zůstane fallback přes nativní input
      setVfPlaceholderText('Kamera není dostupná — klepni na spoušť');
      stopFlsCamera();
    } finally {
      flsCameraStarting = false;
    }
  }

  function stopFlsCamera() {
    if (liveVideo) {
      liveVideo.pause();
      liveVideo.srcObject = null;
      liveVideo.style.display = 'none';
    }
    if (flsCameraStream) {
      flsCameraStream.getTracks().forEach(t => t.stop());
      flsCameraStream = null;
    }
    if (!flsPhotoBase64 && vfPlaceholder) {
      vfPlaceholder.style.display = '';
    }
  }

  function captureFromLiveVideo() {
    if (!liveVideo || !flsCameraStream || !liveVideo.videoWidth) return false;
    const canvas = document.createElement('canvas');
    canvas.width = liveVideo.videoWidth || 1280;
    canvas.height = liveVideo.videoHeight || 960;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(liveVideo, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    stopFlsCamera();
    handlePhoto(dataUrl);
    return true;
  }

  function openSheet(presetCategory) {
    flsRunId++;
    clearTimeout(flsPhotoTimer);
    flsPickerPending = false;
    resetFileInputs();
    setVfPlaceholderText('namiř foto na jídlo');
    flsPresetCategory = (typeof presetCategory === 'string' && MEALS.some(m => m.id === presetCategory))
      ? presetCategory : null;
    // Expose for the favorites quick-add so it logs to the tapped meal.
    window.flsSheetCategory = flsPresetCategory;
    scrim.classList.add('open');
    sheet.classList.add('open');
    showStage('capture');
    flsPhotoBase64 = null;
    flsItems = [];
    flsChoices = [];
    flsPickedCategory = null;
    capturePreview.style.display = 'none';
    vfPlaceholder.style.display = '';
    renderFlsFavorites();
    startFlsCamera();
  }

  function renderMealPicker() {
    // Když je kategorie přednastavená (sken z konkrétního jídla), výběr neukazuj
    if (flsPresetCategory) {
      mealPickerWrap.style.display = 'none';
      return;
    }
    mealPickerWrap.style.display = 'block';
    if (!flsPickedCategory) flsPickedCategory = guessCategoryByTime();
    mealPicker.innerHTML = '';
    MEALS.forEach(m => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'fls-meal-chip' + (m.id === flsPickedCategory ? ' active' : '');
      chip.innerHTML = `<span>${m.icon}</span> ${m.name}`;
      chip.addEventListener('click', () => {
        flsPickedCategory = m.id;
        mealPicker.querySelectorAll('.fls-meal-chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
      });
      mealPicker.appendChild(chip);
    });
  }

  function closeSheet() {
    flsRunId++;
    flsPickerPending = false;
    clearTimeout(flsPhotoTimer);
    stopFlsCamera();
    scrim.classList.remove('open');
    sheet.classList.remove('open');
    camInput.value = '';
    galInput.value = '';
    if (refineInput) refineInput.value = '';
    if (choicesRefineInput) choicesRefineInput.value = '';
  }

  function showStage(name) {
    if (name !== 'capture') stopFlsCamera();
    stageCapture.style.display   = name === 'capture'   ? 'flex' : 'none';
    stageAnalyzing.style.display = name === 'analyzing' ? 'flex' : 'none';
    stageChoices.style.display   = name === 'choices'   ? 'flex' : 'none';
    stageDetected.style.display  = name === 'detected'  ? 'flex' : 'none';
    if (stageEmpty) stageEmpty.style.display = name === 'empty' ? 'flex' : 'none';
  }

  function retakeToCapture() {
    flsRunId++;
    flsPickerPending = false;
    clearTimeout(flsPhotoTimer);
    resetFileInputs();
    flsPhotoBase64 = null;
    flsItems = [];
    flsChoices = [];
    capturePreview.style.display = 'none';
    setVfPlaceholderText('namiř foto na jídlo');
    vfPlaceholder.style.display = '';
    showStage('capture');
    startFlsCamera();
  }

  function cancelAnalyzing() {
    flsRunId++;
    flsPickerPending = false;
    clearTimeout(flsPhotoTimer);
    resetFileInputs();
    showStage('capture');
    if (!flsPhotoBase64) {
      setVfPlaceholderText('namiř foto na jídlo');
      vfPlaceholder.style.display = '';
      startFlsCamera();
    }
  }

  function handlePhoto(dataUrl) {
    if (!sheet.classList.contains('open')) return;
    flsRunId++;
    flsPickerPending = false;
    clearTimeout(flsPhotoTimer);
    flsPhotoBase64 = dataUrl;
    capturePreview.src = dataUrl;
    capturePreview.style.display = 'block';
    vfPlaceholder.style.display = 'none';
    analyzeImg.src = dataUrl;
    showStage('analyzing');
    runAI();
  }

  async function runAI() {
    const myRun = flsRunId;
    try {
      const geminiData = await callGeminiAPI(null, flsPhotoBase64);
      if (myRun !== flsRunId) return;
      if (geminiData.type === 'image_choices' && geminiData.choices && geminiData.choices.length > 0) {
        // Vždy ukázat 3 možnosti, ze kterých si uživatel vybere tu správnou
        flsChoices = geminiData.choices;
        renderChoices();
        showStage('choices');
      } else if (Array.isArray(geminiData.items) && geminiData.items.length > 0) {
        // Textový výsledek nebo fallback — rovnou na detail
        const items = geminiData.items;
        flsItems = attachBaseValues(JSON.parse(JSON.stringify(items)));
        renderDetectedStage();
        showStage('detected');
      } else {
        flsItems = [];
        showToast('AI jídlo nerozpoznala — zkus jinou fotku.');
        showStage('empty');
      }
    } catch (err) {
      if (myRun !== flsRunId) return;
      // Losing the photo is the worst outcome: the food is eaten, the moment is
      // gone, and there is nothing to re-shoot. Offline it gets parked and
      // analysed by itself once there is a connection.
      const offline = navigator.onLine === false ||
        /fetch|network|failed|spojení|timeout/i.test(String(err && err.message));
      if (offline) {
        const n = addPendingPhoto(flsPhotoBase64, flsPresetCategory || flsPickedCategory);
        closeSheet();
        showToast(n ? `Nemám signál — fotku mám uloženou, rozeberu ji, až chytnu síť (${n})` : 'Fotka se nevešla do úložiště');
        return;
      }
      closeSheet();
      showToast('AI analýza selhala: ' + err.message);
    }
  }

  // Entry point for a parked photo: reopens the sheet either straight on the
  // finished result, or on the spinner if it still needs analysing.
  window.flsResumePending = function (pending) {
    if (!pending || !pending.dataUrl) return;
    openSheet(pending.category || null);
    flsPhotoBase64 = pending.dataUrl;
    capturePreview.src = pending.dataUrl;
    capturePreview.style.display = 'block';
    vfPlaceholder.style.display = 'none';
    analyzeImg.src = pending.dataUrl;

    const r = pending.result;
    if (r && r.type === 'image_choices' && Array.isArray(r.choices) && r.choices.length) {
      flsChoices = r.choices;
      renderChoices();
      showStage('choices');
    } else if (r && Array.isArray(r.items) && r.items.length) {
      flsItems = attachBaseValues(JSON.parse(JSON.stringify(r.items)));
      renderDetectedStage();
      showStage('detected');
    } else {
      showStage('analyzing');
      runAI();
    }
  };

  function renderChoices() {
    if (flsPhotoBase64) {
      choicesThumb.style.backgroundImage = `url(${flsPhotoBase64})`;
      choicesThumb.style.backgroundSize = 'cover';
      choicesThumb.style.backgroundPosition = 'center';
    }
    choicesList.innerHTML = '';
    flsChoices.forEach((choice, i) => {
      const count = (choice.items || []).length;
      const word = count === 1 ? 'položka' : (count < 5 ? 'položky' : 'položek');
      const kcal = choice.total && choice.total.calories != null
        ? choice.total.calories
        : (choice.items || []).reduce((s, x) => s + Number(x.calories || 0), 0);
      const card = document.createElement('div');
      card.className = 'fls-choice-card';
      card.style.animationDelay = `${i * 80}ms`;
      card.innerHTML = `
        <div class="fls-choice-info">
          <span class="fls-choice-name">${esc(choice.option_name || 'Varianta ' + (i + 1))}</span>
          <span class="fls-choice-sub">${count} ${word}</span>
        </div>
        <div class="fls-choice-right">
          <span class="fls-choice-kcal">${Math.round(kcal)} <span>kcal</span></span>
          <svg class="fls-choice-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        </div>`;
      card.addEventListener('click', () => selectChoice(i));
      choicesList.appendChild(card);
    });
  }

  function selectChoice(index) {
    const choice = flsChoices[index];
    flsItems = attachBaseValues(JSON.parse(JSON.stringify(choice.items || [])));
    if (refineInput) refineInput.value = '';
    renderDetectedStage();
    showStage('detected');
  }

  async function refineWithAI() {
    const request = refineInput.value.trim();
    if (!request) { refineInput.focus(); return; }
    if (flsItems.length === 0) { showToast('Není co upravovat.'); return; }

    setRefineLoading(true);
    const myRun = flsRunId;
    try {
      const cleanItems = flsItems.map(it => ({
        name: it.name, amount: it.amount,
        calories: it.calories, protein: it.protein, carbs: it.carbs, fat: it.fat
      }));
      const prompt = `Aktuální rozpoznané položky jídla (JSON): ${JSON.stringify(cleanItems)}. `
        + `Uživatel požaduje tuto úpravu: "${request}". `
        + `Aplikuj změnu, přepočítej hmotnosti i nutriční hodnoty a vrať CELÝ aktualizovaný seznam jako type "text_result".`;
      const data = await callGeminiAPI(prompt, flsPhotoBase64);
      if (myRun !== flsRunId) return;
      const newItems = (Array.isArray(data.items) && data.items.length > 0)
        ? data.items
        : (data.choices && data.choices[0] && Array.isArray(data.choices[0].items) ? data.choices[0].items : []);
      if (newItems.length === 0) {
        showToast('AI nevrátila žádné položky.');
      } else {
        flsItems = attachBaseValues(JSON.parse(JSON.stringify(newItems)));
        refineInput.value = '';
        renderDetectedStage();
        showToast('Upraveno ✓');
      }
    } catch (err) {
      if (myRun !== flsRunId) return;
      showToast('Úprava selhala: ' + err.message);
    } finally {
      setRefineLoading(false);
    }
  }

  async function refineChoicesWithAI() {
    if (!choicesRefineInput) return;
    const correction = choicesRefineInput.value.trim();
    if (!correction) { choicesRefineInput.focus(); return; }

    if (choicesRefineBtn) {
      choicesRefineBtn.disabled = true;
      choicesRefineBtn.innerHTML = '<span class="fls-refine-spin"></span>';
    }
    choicesRefineInput.disabled = true;

    const myRun = flsRunId;
    try {
      const prompt = `Uživatel vyfotil jídlo a opravuje/upřesňuje, co to ve skutečnosti je: "${correction}". `
        + `Podle fotky a tohoto upřesnění navrhni 3 nejpravděpodobnější varianty jídla s odhadem porcí a nutričních hodnot. `
        + `Vrať je POVINNĚ jako type "image_choices" s polem "choices" (3 možnosti).`;
      const data = await callGeminiAPI(prompt, flsPhotoBase64);
      if (myRun !== flsRunId) return;
      if (data.type === 'image_choices' && data.choices && data.choices.length > 0) {
        flsChoices = data.choices;
        choicesRefineInput.value = '';
        renderChoices();
      } else if (data.items && data.items.length > 0) {
        // Fallback pokud AI přesto vrátí jen položky
        flsItems = attachBaseValues(JSON.parse(JSON.stringify(data.items)));
        choicesRefineInput.value = '';
        renderDetectedStage();
        showStage('detected');
      } else {
        showToast('AI nevrátila žádné varianty.');
      }
    } catch (err) {
      if (myRun !== flsRunId) return;
      showToast('Oprava selhala: ' + err.message);
    } finally {
      choicesRefineInput.disabled = false;
      if (choicesRefineBtn) {
        choicesRefineBtn.disabled = false;
        choicesRefineBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
      }
    }
  }

  function setRefineLoading(on) {
    refineBtn.disabled = on;
    refineInput.disabled = on;
    refineBtn.innerHTML = on
      ? '<span class="fls-refine-spin"></span>'
      : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
  }

  function renderDetectedStage() {
    const header = document.getElementById('fls-detected-header');
    const list   = document.getElementById('fls-detected-list');
    const total  = document.getElementById('fls-total-card');

    const count = flsItems.length;
    const wordMap = [,'položka','položky','položky','položky'];
    const word = wordMap[count] || 'položek';

    const presetMeal = flsPresetCategory ? MEALS.find(m => m.id === flsPresetCategory) : null;
    const headerSub = presetMeal
      ? `${presetMeal.icon} ${presetMeal.name} · uprav porce dole ↓`
      : 'Uprav porce textem dole ↓';
    header.innerHTML = `
      <div class="fls-detected-header-thumb" id="fls-detected-thumb"></div>
      <div style="flex:1;">
        <div style="font-size:13px; font-weight:700; color:#34D399; display:flex; align-items:center; gap:5px;">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#34D399" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
          Rozpoznáno ${count} ${word}
        </div>
        <div style="font-size:13px; font-weight:500; color:rgba(255,255,255,0.5); margin-top:2px;">${headerSub}</div>
      </div>`;
    if (flsPhotoBase64) {
      const thumb = document.getElementById('fls-detected-thumb');
      if (thumb) {
        thumb.style.backgroundImage = `url(${flsPhotoBase64})`;
        thumb.style.backgroundSize = 'cover';
        thumb.style.backgroundPosition = 'center';
      }
    }

    list.innerHTML = '';
    flsItems.forEach((item, i) => {
      const div = document.createElement('div');
      div.className = 'fls-detected-item';
      div.style.animationDelay = `${i * 90}ms`;
      div.innerHTML = `
        <div class="fls-detected-item-info">
          <span class="fls-detected-item-name">${esc(item.name)}</span>
          <span class="fls-detected-item-macros">${esc(item.amount)} · B ${Math.round(item.protein)} · S ${Math.round(item.carbs)} · T ${Math.round(item.fat)}</span>
        </div>
        <span class="fls-detected-item-kcal">${Math.round(item.calories)} <span>kcal</span></span>
        <button class="fls-btn-remove" data-i="${i}" type="button">×</button>`;
      list.appendChild(div);
    });

    list.querySelectorAll('.fls-btn-remove').forEach(btn => {
      btn.addEventListener('click', e => {
        const i = parseInt(e.currentTarget.getAttribute('data-i'));
        const row = e.currentTarget.closest('.fls-detected-item');
        burnAndRemove(row, () => {
          flsItems.splice(i, 1);
          renderDetectedStage();
        });
      });
    });

    const totKcal = flsItems.reduce((s, x) => s + Number(x.calories || 0), 0);
    const totP    = flsItems.reduce((s, x) => s + Number(x.protein  || 0), 0);
    const totC    = flsItems.reduce((s, x) => s + Number(x.carbs    || 0), 0);
    const totF    = flsItems.reduce((s, x) => s + Number(x.fat      || 0), 0);
    total.innerHTML = `
      <span class="fls-total-label">Celkem</span>
      <div class="fls-total-right">
        <span class="fls-total-macros">B ${Math.round(totP)} · S ${Math.round(totC)} · T ${Math.round(totF)}</span>
        <span class="fls-total-kcal">${Math.round(totKcal)} <span>kcal</span></span>
      </div>`;

    const backBtn = document.getElementById('fls-detected-back');
    if (backBtn) backBtn.style.display = flsChoices.length ? '' : 'none';

    renderMealPicker();
  }

  function saveItems() {
    if (flsItems.length === 0) { showToast('Není co uložit — nejdřív vyber nebo vyfoť jídlo.'); return; }
    const todayStr = getActiveDateString();
    if (!appState.logs[todayStr]) appState.logs[todayStr] = [];
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    // Kategorie: přednastavená (sken z konkrétního jídla) → vybraná uživatelem → podle času
    const cat = flsPresetCategory || flsPickedCategory || guessCategoryByTime();

    flsItems.forEach(item => {
      appState.logs[todayStr].push({
        id: Date.now() + Math.random().toString(36).substr(2,5),
        time: timeStr,
        name: item.name,
        amount: item.amount || '',
        calories: Math.round(Number(item.calories || 0)),
        protein:  Math.round(Number(item.protein  || 0) * 10) / 10,
        carbs:    Math.round(Number(item.carbs    || 0) * 10) / 10,
        fat:      Math.round(Number(item.fat      || 0) * 10) / 10,
        category: cat
      });
    });

    const count = flsItems.length;
    const totKcal = Math.round(flsItems.reduce((s,x) => s + Number(x.calories||0), 0));
    const mealName = (MEALS.find(m => m.id === cat) || {}).name || '';
    saveState();
    renderDashboard();
    closeSheet();
    const word = count === 1 ? 'položka' : (count < 5 ? 'položky' : 'položek');
    showToast(`✅ ${mealName}: ${count} ${word} · ${totKcal} kcal`);
  }

  function scheduleEarlyAnalyzing(delayMs) {
    clearTimeout(flsPhotoTimer);
    const myRun = flsRunId;
    // Show analyzing stage early — covers iOS photo-processing delay so user
    // sees feedback immediately instead of staring at the frozen capture screen.
    // Nesmí přepnout bez fotky/pickeru: zrušený picker nechá věčný spinner.
    flsPhotoTimer = setTimeout(() => {
      if (myRun !== flsRunId || !flsPickerPending) return;
      if (!sheet.classList.contains('open')) return;
      if (document.hidden) { scheduleEarlyAnalyzing(400); return; }
      if (stageCapture.style.display !== 'none') showStage('analyzing');
    }, delayMs);
  }

  // Návrat fokusu z pickeru bez výběru = zrušení; jinak zůstane analyzing bez fotky.
  window.addEventListener('focus', () => {
    if (!flsPickerPending) return;
    setTimeout(() => {
      if (!flsPickerPending || flsPhotoBase64) return;
      flsPickerPending = false;
      clearTimeout(flsPhotoTimer);
      resetFileInputs();
      if (sheet.classList.contains('open')) showStage('capture');
    }, 350);
  });

  function handleFile(file) {
    flsPickerPending = false;
    clearTimeout(flsPhotoTimer);
    if (!file || !file.type.startsWith('image/')) {
      // User cancelled or picked non-image — go back to capture stage.
      showStage('capture');
      return;
    }
    const reader = new FileReader();
    reader.onload = e => handlePhoto(e.target.result);
    reader.readAsDataURL(file);
  }

  scrim.addEventListener('click', closeSheet);
  btnClose.addEventListener('click', closeSheet);
  shutter.addEventListener('click', () => {
    if (captureFromLiveVideo()) return;
    camInput.value = '';
    flsPickerPending = true;
    camInput.click();
    scheduleEarlyAnalyzing(400);
  });
  btnGallery.addEventListener('click', () => {
    galInput.value = '';
    flsPickerPending = true;
    galInput.click();
    scheduleEarlyAnalyzing(1200);
  });
  btnBarcode.addEventListener('click', () => {
    const cat = flsPresetCategory || flsPickedCategory;
    closeSheet();
    if (cat) {
      const catSelect = document.getElementById('input-food-category');
      if (catSelect && Array.from(catSelect.options).some(o => o.value === cat)) catSelect.value = cat;
    }
    document.getElementById('btn-wizard-scan-barcode')?.click();
  });

  const btnLidar = document.getElementById('fls-btn-lidar');
  const lidarPlugin = window.Capacitor?.Plugins?.NativeLidar || window.Capacitor?.Plugins?.NativeLidarPlugin;
  if (lidarPlugin && btnLidar) {
    btnLidar.style.display = 'inline-flex';
    btnLidar.addEventListener('click', async () => {
      let res;
      try {
        showToast("Spouštím LiDAR 3D skener objemu...");
        res = await lidarPlugin.scanVolume();
      } catch (err) {
        console.error("LiDAR scan error:", err);
        const msg = (err && err.message) ? String(err.message) : '';
        showToast(msg.includes('zrušil') ? "LiDAR sken zrušen." : "LiDAR sken se nepovedl. Zkus to znovu.");
        showStage('capture');
        return;
      }
      const volumeMl = res.volumeMl || 300;
      const foodDesc = res.foodDescription || "Talíř s jídlem";
      const lidarPhoto = res.imageBase64 ? `data:image/jpeg;base64,${res.imageBase64}` : null;

      stopFlsCamera();
      showStage('analyzing');
      const currentRun = ++flsRunId;
      flsPhotoBase64 = lidarPhoto;

      const prompt = lidarPhoto
        ? `Zde je nativní LiDAR 3D sken z iPhone a fotečka toho, co bylo skenováno:\n- Naměřený objem: ${volumeMl} ml (orientační údaj — použij ho jako vodítko pro velikost porce).\n- Popis ze skeneru: ${foodDesc}\n\nNejdřív podle fotky poznej, CO to je. Pokud je to jen voda, čaj nebo jiný nekalorický nápoj, vrať položku s 0 kcal. Pokud je to jídlo, odhadni hmotnost a makra s přihlédnutím k objemu ${volumeMl} ml. Vrať standardní JSON strukturu pro analýzu jídla.`
        : `Zde je nativní LiDAR 3D sken porce jídla z iPhone:\n- Detekovaný objekt / popis: ${foodDesc}\n- Naměřený objem: ${volumeMl} ml.\n\nSpočti rozpis kalorií, bílkovin, sacharidů a tuků pro toto jídlo o objemu ${volumeMl} ml. Vrať standardní JSON strukturu pro analýzu jídla.`;

      try {
        const aiData = await callGeminiAPI(prompt, lidarPhoto);
        if (currentRun !== flsRunId) return;

        let items = [];
        if (aiData && aiData.type === 'image_choices' && Array.isArray(aiData.choices) && aiData.choices.length > 0) {
          flsChoices = aiData.choices;
          flsPhotoBase64 = lidarPhoto;
          items = aiData.choices[0].items || [];
        } else if (aiData && Array.isArray(aiData.items)) {
          items = aiData.items;
        }
        if (items.length > 0) {
          flsItems = attachBaseValues(JSON.parse(JSON.stringify(items)));
          renderDetectedStage();
          showStage('detected');
        } else {
          showStage('empty');
        }
      } catch (err) {
        if (currentRun !== flsRunId) return;
        console.error("LiDAR AI analysis error:", err);
        showStage('capture');
        showToast(`Analýza jídla selhala: ${(err && err.message) || 'neznámá chyba'}`);
      }
    });
  }
  camInput.addEventListener('change', e => { const f = e.target.files[0]; handleFile(f); e.target.value = ''; });
  galInput.addEventListener('change', e => { const f = e.target.files[0]; handleFile(f); e.target.value = ''; });
  document.getElementById('fls-btn-save').addEventListener('click', saveItems);

  const analyzingCancel = document.getElementById('fls-analyzing-cancel');
  if (analyzingCancel) analyzingCancel.addEventListener('click', cancelAnalyzing);

  const emptyRetake = document.getElementById('fls-empty-retake');
  if (emptyRetake) emptyRetake.addEventListener('click', retakeToCapture);
  const emptyClose = document.getElementById('fls-empty-close');
  if (emptyClose) emptyClose.addEventListener('click', closeSheet);

  const detectedRetake = document.getElementById('fls-detected-retake');
  if (detectedRetake) detectedRetake.addEventListener('click', retakeToCapture);
  const detectedBack = document.getElementById('fls-detected-back');
  if (detectedBack) detectedBack.addEventListener('click', () => {
    if (!flsChoices.length) return;
    renderChoices();
    showStage('choices');
  });

  choicesRetake.addEventListener('click', retakeToCapture);

  if (choicesRefineBtn && choicesRefineInput) {
    choicesRefineBtn.addEventListener('click', refineChoicesWithAI);
    choicesRefineInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); refineChoicesWithAI(); }
    });
  }

  refineBtn.addEventListener('click', refineWithAI);
  refineInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); refineWithAI(); }
  });

  window.openFoodLogSheet = openSheet;
  window.closeFoodLogSheet = closeSheet;
}

// ==========================================================================
// TAB NAVIGATION & SCREEN SWITCHER
// ==========================================================================
function initNavigation() {
  const tabs = document.querySelectorAll('.nav-item');
  const screens = document.querySelectorAll('.app-screen');
  const fab = document.querySelector('.nav-fab');
  const navContainer = document.querySelector('.nav-items-container');
  const navBar = document.querySelector('.bottom-nav');
  const navPill = document.querySelector('.nav-active-pill');

  let isTouchDragging = false;
  let hoveredTab = null;

  // Posouvá vnitřní Liquid Glass pilulku za aktuálně aktivní záložkou
  function syncNavPill() {
    if (!navContainer || !navPill) return;
    const target = (isTouchDragging && hoveredTab)
      ? hoveredTab
      : navContainer.querySelector('.nav-item.active');
    if (!target || target.offsetWidth === 0) {
      navPill.style.opacity = '0';
      return;
    }
    navPill.style.width = `${target.offsetWidth}px`;
    navPill.style.transform = `translateX(${target.offsetLeft}px)`;
    navPill.style.opacity = '1';
  }

  if (navContainer && navPill) {
    const observer = new MutationObserver(() => {
      if (!isTouchDragging) requestAnimationFrame(syncNavPill);
    });
    tabs.forEach(t => observer.observe(t, { attributes: true, attributeFilter: ['class'] }));
    window.addEventListener('resize', syncNavPill);
    requestAnimationFrame(syncNavPill);

    // Gesturní drag / slide prstem napříč tab barem — pilulka plynule sleduje prst po pixelech
    const selectableTabs = Array.from(tabs);

    function getTabAtClientX(clientX) {
      for (const tab of selectableTabs) {
        const r = tab.getBoundingClientRect();
        if (clientX >= r.left && clientX <= r.right) return tab;
      }
      return null;
    }

    function movePillToClientX(clientX) {
      if (!navContainer || !navPill) return;
      const rect = navContainer.getBoundingClientRect();
      const pillW = navPill.offsetWidth || 72;
      const rawX = clientX - rect.left - pillW / 2;
      const clampedX = Math.max(0, Math.min(rect.width - pillW, rawX));
      navPill.style.transform = `translateX(${clampedX}px)`;
      navPill.style.opacity = '1';
    }

    function onTouchDragMove(e) {
      if (!isTouchDragging) return;
      if (e.cancelable) e.preventDefault();
      const touch = e.touches ? e.touches[0] : e;
      if (!touch) return;
      movePillToClientX(touch.clientX);
      const tabUnder = getTabAtClientX(touch.clientX);
      if (tabUnder) hoveredTab = tabUnder;
    }

    function onTouchDragEnd() {
      if (!isTouchDragging) return;
      isTouchDragging = false;
      if (navBar) navBar.classList.remove('is-dragging');
      window.removeEventListener('touchmove', onTouchDragMove);
      window.removeEventListener('touchend', onTouchDragEnd);
      window.removeEventListener('touchcancel', onTouchDragEnd);

      if (hoveredTab) {
        const finalTab = hoveredTab;
        hoveredTab = null;
        finalTab.click();
      }
      requestAnimationFrame(syncNavPill);
    }

    navContainer.addEventListener('touchstart', (e) => {
      const touch = e.touches[0];
      const tabUnder = getTabAtClientX(touch.clientX);
      if (!tabUnder) return;
      isTouchDragging = true;
      hoveredTab = tabUnder;
      if (navBar) navBar.classList.add('is-dragging');
      navPill.style.width = `${tabUnder.offsetWidth}px`;
      movePillToClientX(touch.clientX);
      window.addEventListener('touchmove', onTouchDragMove, { passive: false });
      window.addEventListener('touchend', onTouchDragEnd);
      window.addEventListener('touchcancel', onTouchDragEnd);
    }, { passive: true });
  }
  
  // History screen inner tabs
  const tabHistoryMeals = document.getElementById('tab-history-meals');
  const tabHistoryProgress = document.getElementById('tab-history-progress');
  const viewHistoryMeals = document.getElementById('history-meals-view');
  const viewHistoryProgress = document.getElementById('history-progress-view');
  const historyTitle = document.getElementById('history-screen-title');

  function showHistoryTab(tabType) {
    if (!tabHistoryMeals || !tabHistoryProgress) return;
    if (tabType === 'meals') {
      tabHistoryMeals.classList.add('active');
      tabHistoryProgress.classList.remove('active');
      if (viewHistoryMeals) {
        viewHistoryMeals.classList.add('active');
        viewHistoryMeals.style.display = 'block';
      }
      if (viewHistoryProgress) {
        viewHistoryProgress.classList.remove('active');
        viewHistoryProgress.style.display = 'none';
      }
      if (historyTitle) historyTitle.innerText = "Moje historie";
    } else {
      tabHistoryProgress.classList.add('active');
      tabHistoryMeals.classList.remove('active');
      if (viewHistoryProgress) {
        viewHistoryProgress.classList.add('active');
        viewHistoryProgress.style.display = 'block';
      }
      if (viewHistoryMeals) {
        viewHistoryMeals.classList.remove('active');
        viewHistoryMeals.style.display = 'none';
      }
      if (historyTitle) historyTitle.innerText = "Vývoj váhy";
    }
  }

  if (tabHistoryMeals && tabHistoryProgress) {
    tabHistoryMeals.addEventListener('click', () => showHistoryTab('meals'));
    tabHistoryProgress.addEventListener('click', () => showHistoryTab('progress'));
  }
  
  function switchScreen(targetScreenId, tabType) {
    // Update Tab active states
    tabs.forEach(t => t.classList.remove('active'));
    
    // Find the corresponding tab and activate it, if any
    let matchingTab;
    if (targetScreenId === 'screen-history') {
      matchingTab = document.getElementById(tabType === 'progress' ? 'nav-progres' : 'nav-jidla');
    } else {
      matchingTab = document.querySelector(`.nav-item[data-screen="${targetScreenId.replace('screen-', '')}"]`);
    }
    if (matchingTab) matchingTab.classList.add('active');
    
    // Update Screen active states
    screens.forEach(screen => {
      if (screen.id === targetScreenId) {
        screen.classList.add('active');
        // Perform screen-specific refresh
        if (targetScreenId === 'screen-dashboard') {
          renderDashboard();
        } else if (targetScreenId === 'screen-plan') {
          renderPlanScreen();
        } else if (targetScreenId === 'screen-coach') {
          if (typeof hideCoachChatList === 'function') hideCoachChatList();
          if (typeof activeCoachChat === 'undefined' || !activeCoachChat) {
            if (typeof newCoachChat === 'function') newCoachChat();
          } else if (typeof renderActiveCoachChat === 'function') {
            renderActiveCoachChat();
          }
        } else if (targetScreenId === 'screen-history') {
          showHistoryTab(tabType || 'meals');
          renderHistory();
        } else if (targetScreenId === 'screen-settings') {
          renderSettings();
          checkTelegramStatus();
        } else if (targetScreenId === 'screen-add') {
          showWizardStep(1);
        }
      } else {
        screen.classList.remove('active');
      }
    });
  }

  // Vystav pro ostatní moduly (čárový kód, ruční přidání)
  window.switchAppScreen = switchScreen;

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const screenAttr = tab.getAttribute('data-screen');
      if (screenAttr) {
        const tabType = tab.id === 'nav-progres' ? 'progress' : 'meals';
        switchScreen(`screen-${screenAttr}`, tabType);
      }
    });
  });
  
  // Floating Action Button — opens the new food log sheet
  if (fab) {
    fab.addEventListener('click', () => {
      if (window.openFoodLogSheet) {
        window.openFoodLogSheet();
      } else {
        switchScreen('screen-add');
      }
    });
  }
  
  // Dashboard Quick Action Links
  const qaAdd = document.getElementById('qa-add');
  const qaCamera = document.getElementById('qa-camera');
  const qaMic = document.getElementById('qa-mic');
  
  if (qaAdd) qaAdd.addEventListener('click', () => {
    const now = new Date();
    const hour = now.getHours();
    let categoryId = 'Breakfast';
    if (hour >= 5 && hour < 10) categoryId = 'Breakfast';
    else if (hour >= 10 && hour < 12) categoryId = 'Morning snack';
    else if (hour >= 12 && hour < 15) categoryId = 'Lunch';
    else if (hour >= 15 && hour < 18) categoryId = 'Afternoon snack';
    else if (hour >= 18 && hour < 22) categoryId = 'Dinner';
    else categoryId = 'Second dinner';
    
    switchScreen('screen-add');
    setWizardCategory(categoryId);
    showWizardStep(2);
  });
  
  if (qaCamera) qaCamera.addEventListener('click', () => {
    if (window.openFoodLogSheet) {
      window.openFoodLogSheet();
    } else {
      startCustomCamera();
    }
  });
  
  const qaHistory = document.getElementById('qa-history');
  if (qaHistory) qaHistory.addEventListener('click', () => switchScreen('screen-history', 'meals'));

  if (qaMic) qaMic.addEventListener('click', () => {
    const now = new Date();
    const hour = now.getHours();
    let categoryId = 'Breakfast';
    if (hour >= 5 && hour < 10) categoryId = 'Breakfast';
    else if (hour >= 10 && hour < 12) categoryId = 'Morning snack';
    else if (hour >= 12 && hour < 15) categoryId = 'Lunch';
    else if (hour >= 15 && hour < 18) categoryId = 'Afternoon snack';
    else if (hour >= 18 && hour < 22) categoryId = 'Dinner';
    else categoryId = 'Second dinner';
    
    switchScreen('screen-add');
    setWizardCategory(categoryId);
    showWizardStep(2);
    
    const textInput = document.getElementById('ai-text-input');
    if (textInput) textInput.focus();
  });
  
  // Settings view Toggle Gemini key visibility
  const btnToggleKey = document.getElementById('btn-toggle-key');
  const inputKey = document.getElementById('input-gemini-key');
  if (btnToggleKey && inputKey) {
    btnToggleKey.addEventListener('click', () => {
      if (inputKey.type === 'password') {
        inputKey.type = 'text';
        btnToggleKey.innerText = 'Skrýt';
      } else {
        inputKey.type = 'password';
        btnToggleKey.innerText = 'Zobrazit';
      }
    });
  }
}

// ==========================================================================
// CAMERA & PHOTO UPLOAD LOGIC
// ==========================================================================
let cameraStream = null;

async function startCustomCamera() {
  const modal = document.getElementById('custom-camera-modal');
  const video = document.getElementById('camera-video');
  if (modal) modal.classList.add('active');
  
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "environment",
        width: { ideal: 1280 },
        height: { ideal: 960 }
      },
      audio: false
    });
    if (video) {
      video.srcObject = cameraStream;
      video.setAttribute('playsinline', true); // Critical for iOS Safari
      video.play();
    }
  } catch (err) {
    console.error("Camera access error:", err);
    alert("Nepodařilo se spustit fotoaparát. Ujisti se, že jsi povolil(a) přístup ke kameře.");
    stopCustomCamera();
  }
}

function stopCustomCamera() {
  const modal = document.getElementById('custom-camera-modal');
  if (modal) modal.classList.remove('active');
  const video = document.getElementById('camera-video');
  if (video) video.srcObject = null;
  if (cameraStream) {
    cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
  }
}

function captureCustomCameraPhoto() {
  const video = document.getElementById('camera-video');
  if (!video || !cameraStream) return;
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  currentPhotoBase64 = dataUrl;
  
  const previewArea = document.getElementById('photo-preview-area');
  const previewImg = document.getElementById('photo-preview-img');
  const photoTrigger = document.getElementById('btn-photo-trigger');
  const galleryContainer = document.getElementById('gallery-trigger-container');
  
  if (previewImg) previewImg.src = currentPhotoBase64;
  if (previewArea) previewArea.style.display = 'block';
  if (photoTrigger) photoTrigger.style.display = 'none';
  if (galleryContainer) galleryContainer.style.display = 'none';
  
  stopCustomCamera();
  showToast("Fotka zachycena! 📸");
}

function initPhotoHandlers() {
  const photoTrigger = document.getElementById('btn-photo-trigger');
  const galleryTrigger = document.getElementById('btn-gallery-trigger');
  const galleryContainer = document.getElementById('gallery-trigger-container');
  const cameraInput = document.getElementById('camera-input');
  const galleryInput = document.getElementById('gallery-input');
  
  const previewArea = document.getElementById('photo-preview-area');
  const previewImg = document.getElementById('photo-preview-img');
  const clearPhotoBtn = document.getElementById('btn-clear-photo');
  
  // Custom camera listeners
  const btnCloseCustomCamera = document.getElementById('btn-close-custom-camera');
  if (btnCloseCustomCamera) {
    btnCloseCustomCamera.addEventListener('click', stopCustomCamera);
  }
  
  const btnCameraCapture = document.getElementById('btn-camera-capture');
  if (btnCameraCapture) {
    btnCameraCapture.addEventListener('click', captureCustomCameraPhoto);
  }

  // Clicking the main trigger opens custom camera directly
  if (photoTrigger) {
    photoTrigger.addEventListener('click', () => {
      startCustomCamera();
    });
  }
  
  // Clicking the gallery link opens gallery picker
  if (galleryTrigger) {
    galleryTrigger.addEventListener('click', () => {
      galleryInput.click();
    });
  }
  
  // Handle image files selection
  function handleImageFile(file) {
    if (!file) return;
    
    if (!file.type.startsWith('image/')) {
      alert('Zvol prosím soubor obrázku.');
      return;
    }
    
    const reader = new FileReader();
    reader.onload = function(event) {
      currentPhotoBase64 = event.target.result;
      
      // Update UI Preview
      previewImg.src = currentPhotoBase64;
      previewArea.style.display = 'block';
      photoTrigger.style.display = 'none';
      if (galleryContainer) galleryContainer.style.display = 'none';
    };
    reader.readAsDataURL(file);
  }
  
  cameraInput.addEventListener('change', (e) => handleImageFile(e.target.files[0]));
  galleryInput.addEventListener('change', (e) => handleImageFile(e.target.files[0]));
  
  // Clear preview photo
  clearPhotoBtn.addEventListener('click', () => {
    currentPhotoBase64 = null;
    previewImg.src = '';
    previewArea.style.display = 'none';
    photoTrigger.style.display = 'flex';
    if (galleryContainer) galleryContainer.style.display = 'block';
    cameraInput.value = '';
    galleryInput.value = '';
  });
}

// ==========================================================================
// GEMINI AI SERVICE INTEGRATION
// ==========================================================================

// Downscale a data-URL image to at most maxDim on its longest side and
// re-encode as JPEG. Keeps the request small enough for the serverless proxy
// and speeds up analysis without hurting recognition quality.
function downscaleImage(dataUrl, maxDim = 1024, quality = 0.8) {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round(height * (maxDim / width));
            width = maxDim;
          } else {
            width = Math.round(width * (maxDim / height));
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => resolve(dataUrl); // fall back to original on error
      img.src = dataUrl;
    } catch (e) {
      resolve(dataUrl);
    }
  });
}

// Match AI-detected foods against foods the user already knows — both
// favorites AND anything previously logged — and swap in the saved values, so
// a known item like "Proteinové kafe" uses the numbers the user already
// entered instead of a fresh AI estimate.
function normalizeFoodName(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // strip diacritics
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Collect known foods: favorites first (curated → priority), then previously
// logged entries (most recent first), deduped by normalized name. For logged
// items with leftovers, use the original (full-portion) values.
function getKnownFoods(limit = 100) {
  const map = new Map();
  const add = (f) => {
    if (!f || !f.name) return;
    const key = normalizeFoodName(f.name);
    if (!key || map.has(key)) return;
    const src = f.original || f; // prefer the as-logged original portion
    map.set(key, {
      name: f.name,
      amount: f.amount || src.amount || '100g',
      calories: Number(src.calories) || 0,
      protein: Number(src.protein) || 0,
      carbs: Number(src.carbs) || 0,
      fat: Number(src.fat) || 0
    });
  };
  (appState.favorites || []).forEach(add);
  const dates = Object.keys(appState.logs || {}).sort((a, b) => b.localeCompare(a));
  for (const d of dates) {
    const items = appState.logs[d] || [];
    for (let i = items.length - 1; i >= 0; i--) {
      add(items[i]);
      if (map.size >= limit) break;
    }
    if (map.size >= limit) break;
  }
  return Array.from(map.values());
}

function matchKnownFood(name, known) {
  const n = normalizeFoodName(name);
  if (!n) return null;
  // 1) exact normalized match
  let hit = known.find((f) => normalizeFoodName(f.name) === n);
  if (hit) return hit;
  // 2) one name contained in the other (only for sufficiently specific names)
  hit = known.find((f) => {
    const fn = normalizeFoodName(f.name);
    if (fn.length < 5) return false;
    return fn.includes(n) || n.includes(fn);
  });
  return hit || null;
}

function applyKnownFoodToItem(item, known) {
  if (!item || !item.name) return item;
  const fav = matchKnownFood(item.name, known);
  if (!fav) return item;
  item.name = fav.name; // canonical saved name
  item.amount = fav.amount || item.amount;
  item.calories = Number(fav.calories) || 0;
  item.protein = Number(fav.protein) || 0;
  item.carbs = Number(fav.carbs) || 0;
  item.fat = Number(fav.fat) || 0;
  item.fromFavorite = true;
  return item;
}

function sumItemsTotal(items) {
  return (items || []).reduce((t, x) => ({
    calories: Math.round(t.calories + (Number(x.calories) || 0)),
    protein: Math.round((t.protein + (Number(x.protein) || 0)) * 10) / 10,
    carbs: Math.round((t.carbs + (Number(x.carbs) || 0)) * 10) / 10,
    fat: Math.round((t.fat + (Number(x.fat) || 0)) * 10) / 10
  }), { calories: 0, protein: 0, carbs: 0, fat: 0 });
}

// Walk a Gemini result (choices or items) and substitute known foods.
function applyKnownFoods(geminiData) {
  if (!geminiData) return geminiData;
  const known = getKnownFoods();
  if (known.length === 0) return geminiData;
  if (Array.isArray(geminiData.choices)) {
    geminiData.choices.forEach((ch) => {
      if (Array.isArray(ch.items)) {
        ch.items.forEach((it) => applyKnownFoodToItem(it, known));
        ch.total = sumItemsTotal(ch.items);
      }
    });
  }
  if (Array.isArray(geminiData.items)) {
    geminiData.items.forEach((it) => applyKnownFoodToItem(it, known));
    geminiData.total = sumItemsTotal(geminiData.items);
  }
  return geminiData;
}

async function callGeminiAPI(textPrompt, imageBase64, options = {}) {
  const isLeftover = options.leftover === true;

  // Shrink the photo before sending it through the backend proxy. Smaller =
  // faster for the model to process (less likely to time out when Gemini is
  // busy); 768px is still plenty for food recognition.
  if (imageBase64) {
    imageBase64 = await downscaleImage(imageBase64, 768, 0.72);
  }

  let systemInstructionText = `Jsi PROFESIONÁLNÍ NUTRIČNÍ SPECIALISTA a přesný měřič kalorií s mnohaletou praxí v odhadu velikosti porcí z fotografií. Tvým úkolem je analyzovat vstup uživatele a vrátit přesná, realistická data o jídlech a jejich nutričních hodnotách v JSON formátu.

KLÍČOVÁ PRAVIDLA PRO ODHAD HMOTNOSTI (nejdůležitější!):
- NIKDY nepoužívej 100 g jako automatickou výchozí hodnotu. 100 g je špatný "kulatý" odhad — vždy spočítej skutečnou hmotnost podle počtu kusů nebo vizuální velikosti.
- POČÍTEJ KUSY: pokud je potravina kusová/plátková (plátky šunky, sýra, krajíce chleba, vejce, sušenky), urči POČET kusů a vynásob ho hmotností jednoho kusu. Příklad: "2 plátky šunky" = 2 × 20 g = 40 g (NE 100 g!).
- Referenční hmotnost JEDNOHO kusu:
  • plátek šunky/salámu (na chleba) ~15–25 g, prosciutto/tenký plátek ~10–15 g
  • plátek taveného/eidamu ~20–30 g, plátek toustového chleba ~25 g
  • krajíc chleba (běžný) ~40–50 g, rohlík ~43 g, houska ~50 g
  • vejce M ~55–60 g, lžíce (oleje/medu) ~10–15 g, lžička ~5 g
  • plátek rajčete ~15 g, kolečko okurky ~5 g, sušenka ~8–12 g, čtverečka čokolády ~5 g
- Referenční velikost PORCE (na váhu): kuřecí prso 120–180 g, příloha rýže/těstovin 150–250 g (vařené), brambory 200–300 g, příloha zeleniny 80–150 g, jogurt 150 g, kopeček zmrzliny ~50 g.
- Referenční velikost ČESKÝCH JÍDEL: smažený řízek domácí 80–150 g (1 kus, tenký), smažený řízek restaurační 150–250 g; bramborová kaše 150–200 g jako příloha; svíčková omáčka 100–150 ml; guláš 200–250 g; knedlík houskový 1 kus ~60–70 g (2 knedlíky = 120–140 g).
- KALORICKÁ HUSTOTA smažených jídel: smažený vepřový/kuřecí řízek ~230–270 kcal/100 g (ne 400+!); bramborová kaše ~90–110 kcal/100 g; hranolky ~280–320 kcal/100 g.
- POZOR: AI má tendenci NADHODNOCOVAT VELIKOST PORCÍ. Domácí porce jsou typicky MENŠÍ než restaurační. Polévková miska je malá (~400–500 ml), talíř ~26 cm. Pokud jídlo vypadá jako domácí nebo malá porce — odhadni hmotnost NIŽŠÍ ze svého rozsahu.
- Vždy zohledni REALISTICKOU velikost na fotce (referenční objekty: talíř ~26 cm, příbor, ruka). Při pochybnostech raději odhadni MENŠÍ, realističtější hmotnost než nadhodnotit.
- Nutriční hodnoty (calories, protein, carbs, fat) MUSÍ matematicky odpovídat uvedené hmotnosti "amount". Nejdřív urči hmotnost, pak z ní spočítej makra a kalorie.
- Kalorie ověř vztahem: calories ≈ protein*4 + carbs*4 + fat*9 (s tolerancí ±10 %). Hodnoty musí být vnitřně konzistentní.
- Pole "amount" uváděj vždy v gramech ve formátu "40g" (u tekutin "250ml"). U kusových potravin můžeš uvést i počet kusů, ale gramáž musí sedět (např. "2 plátky (40g)").

Pravidla pro výstup:
1. Musíš vrátit pouze validní JSON objekt. Žádný doprovodný text, žádné markdown obaly (nepoužívej \`\`\`json ... \`\`\`).
2. Pokud uživatel zadal POUZE TEXT, odhadni nutriční hodnoty a uveď seznam jídel v poli "items" (formát type "text_result"):
{
  "type": "text_result",
  "items": [
    {
      "name": "český název jídla/suroviny",
      "amount": "100g",
      "calories": 120,
      "protein": 5.5,
      "carbs": 12.0,
      "fat": 3.2
    }
  ],
  "total": {
    "calories": 120,
    "protein": 5.5,
    "carbs": 12.0,
    "fat": 3.2
  }
}

3. Pokud uživatel nahrál OBRÁZEK, postupuj v tomto pořadí:
   a) Identifikuj VŠECHNY viditelné složky jídla — základ/podklad (talíř, miska, chléb, cereálie, rýže…), hlavní ingredience, přílohy, omáčky, nápoje. Nepřehlédni nic!
   b) Navrhni přesně 3 NEJPRAVDĚPODOBNĚJŠÍ varianty celého jídla. KAŽDÁ varianta MUSÍ zahrnovat VŠECHNY viditelné složky — varianty se liší jen v těch prvcích, kde si nejsi jistý (např. druh cereálií, druh ovoce, způsob přípravy masa). Složky, které jsou jasně viditelné, zahrň do KAŽDÉ varianty bez výjimky.
   c) U každé varianty odhadni hmotnost každé složky co nejpřesněji.
   Vrať JSON v tomto formátu (formát type "image_choices"):
{
  "type": "image_choices",
  "choices": [
    {
      "option_name": "Název 1. varianty (např. Grilované kuřecí prso s rýží a salátem)",
      "items": [
        { "name": "Kuřecí prsa grilovaná", "amount": "150g", "calories": 165, "protein": 31.0, "carbs": 0.0, "fat": 3.6 }
      ],
      "total": { "calories": 165, "protein": 31.0, "carbs": 0.0, "fat": 3.6 }
    },
    {
      "option_name": "Název 2. varianty (např. Smažený kuřecí řízek s bramborovou kaší)",
      "items": [ ... ],
      "total": { ... }
    },
    {
      "option_name": "Název 3. varianty (např. Kuřecí na kari se smetanou a rýží)",
      "items": [ ... ],
      "total": { ... }
    }
  ]
}

4. Pokud uživatel chce UPRAVIT už rozpoznané jídlo (pošle aktuální seznam položek a popis změny, např. "kuřecí dej na 200g" nebo "přidej lžíci oleje"), aplikuj požadovanou změnu, přepočítej hmotnosti a nutriční hodnoty a vrať CELÝ aktualizovaný seznam ve formátu type "text_result". Zachovej položky, kterých se změna netýká.

Pokud nelze jídlo vůbec identifikovat nebo je vstup nesmyslný, vrať prázdný text_result s nulovými hodnotami.`;

  if (isLeftover) {
    systemInstructionText += `

REŽIM ZBYTKY (DŮLEŽITÉ): Tato fotka ukazuje ZBYTEK porce jídla, který NEBYL snězen — tedy to, co po jídle ZBYLO na talíři. NEPŘEDPOKLÁDEJ, že jde o nové, celé jídlo. Odhadni kalorie a makra POUZE toho, co je viditelné na fotce (nedojedený zbytek). Vrať VŽDY JSON typu "text_result" s jednou nebo více položkami a polem "total" (součet zbytku). Nevracej "image_choices" ani 3 varianty.`;
  } else {
    // Tell the model about the user's known foods (favorites + previously
    // logged) so it labels a recognised item with the exact saved name — we
    // then swap in the saved values.
    const knownNames = getKnownFoods().map((f) => f.name).filter(Boolean).slice(0, 80);
    if (knownNames.length) {
      systemInstructionText += `

ZNÁMÁ JÍDLA UŽIVATELE (jeho oblíbená a dříve zadaná jídla):
${knownNames.map((n) => `- ${n}`).join('\n')}
Pokud rozpoznané jídlo odpovídá některému z těchto známých jídel uživatele, POUŽIJ PŘESNĚ jeho název (stejný zápis) jako "name" alespoň v jedné z variant. Tím se spáruje s jeho uloženými nutričními hodnotami.`;
    }
  }

  // Assemble Gemini Parts
  const parts = [];
  
  if (textPrompt) {
    parts.push({ text: `Uživatelův popis jídla: ${textPrompt}` });
  } else if (!imageBase64) {
    throw new Error("Musíš zadat buď textový popis jídla, vyfotit jídlo, nebo obojí.");
  }
  
  if (imageBase64) {
    // Extract base64 format metadata
    const mimeMatch = imageBase64.match(/^data:(image\/[a-zA-Z+]+);base64,/);
    if (!mimeMatch) {
      throw new Error("Neplatný formát obrázku.");
    }
    const mimeType = mimeMatch[1];
    const rawData = imageBase64.split(',')[1];
    
    parts.push({
      inlineData: {
        mimeType: mimeType,
        data: rawData
      }
    });
    
    if (isLeftover) {
      parts.push({ text: "Tato fotka ukazuje ZBYTEK (nedojedenou část) jídla. Odhadni kalorie a makra POUZE toho, co je na fotce vidět, a vrať jeden výsledek typu text_result s polem total." });
    } else {
      parts.push({ text: "Identifikuj VŠECHNY viditelné složky jídla (základ, hlavní ingredience, přílohy, omáčky). Pak navrhni 3 nejpravděpodobnější varianty — každá musí obsahovat VŠECHNY viditelné složky, liší se jen tam, kde si nejsi jistý. Rozepiš je podle pravidel." });
    }
  }

  const payload = {
    systemInstruction: {
      parts: [
        { text: systemInstructionText }
      ]
    },
    contents: [
      {
        parts: parts
      }
    ],
    generationConfig: {
      response_mime_type: "application/json"
    }
  };

  // Route through the backend proxy so the API key stays server-side.
  const session = getSession();
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 30000;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  let response;
  try {
    response = await fetch(apiUrl('/api/gemini'), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${session ? session.token : ''}`
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (err) {
    if (timedOut) throw new Error('AI neodpověděla včas (timeout)');
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    const message = errData.error?.message || `Chyba API: ${response.status}`;
    throw new Error(message);
  }

  const resData = await response.json();
  let resultText = resData.candidates?.[0]?.content?.parts?.[0]?.text;
  
  if (!resultText) {
    throw new Error("AI nevrátila žádný text. Zkus to znovu.");
  }

  // Sanitize Markdown JSON wrapping if any
  resultText = resultText.trim();
  if (resultText.startsWith('```json')) {
    resultText = resultText.substring(7);
  }
  if (resultText.startsWith('```')) {
    resultText = resultText.substring(3);
  }
  if (resultText.endsWith('```')) {
    resultText = resultText.substring(0, resultText.length - 3);
  }

  try {
    const parsed = JSON.parse(resultText.trim());
    // Swap in saved values for foods the user already knows (not in leftover mode).
    return isLeftover ? parsed : applyKnownFoods(parsed);
  } catch (e) {
    console.error("Neplatná JSON odpověď od AI: ", resultText);
    throw new Error("AI odpověď se nepodařilo zpracovat jako JSON.");
  }
}

// ==========================================================================
// AI REVIEW MODAL CONTROLS
// ==========================================================================
function attachBaseValues(items) {
  items.forEach(item => {
    if (!item._baseAmountUnit) {
      const parsed = parseQuantity(item.amount || '100g');
      item._baseAmountVal = parsed.value || 1; // prevent div by zero
      item._baseAmountUnit = parsed.unit;
      
      item._baseCal = (Number(item.calories) || 0) / item._baseAmountVal;
      item._baseP = (Number(item.protein) || 0) / item._baseAmountVal;
      item._baseC = (Number(item.carbs) || 0) / item._baseAmountVal;
      item._baseF = (Number(item.fat) || 0) / item._baseAmountVal;
    }
  });
  return items;
}

function openReviewModal(geminiData) {
  currentGeminiData = geminiData;
  selectedOptionIndex = 0;
  
  const optionsContainer = document.getElementById('ai-options-container');
  const modalSubtitle = document.getElementById('ai-modal-subtitle');
  
  if (geminiData.type === 'image_choices' && geminiData.choices && geminiData.choices.length > 0) {
    optionsContainer.style.display = 'flex';
    optionsContainer.innerHTML = '';
    
    // Set subtitle text
    modalSubtitle.innerText = "Vyber si jednu ze 3 variant odhadu AI a zkontroluj ji:";
    
    // Initialize with first choice's items (deep clone)
    tempDetectedItems = attachBaseValues(JSON.parse(JSON.stringify(geminiData.choices[0].items)));
    
    // Render options list cards
    geminiData.choices.forEach((choice, index) => {
      const card = document.createElement('div');
      card.className = `option-card${index === 0 ? ' active' : ''}`;
      card.setAttribute('data-index', index);
      
      const itemWord = choice.items.length === 1 ? 'položka' : (choice.items.length < 5 ? 'položky' : 'položek');
      
      card.innerHTML = `
        <div class="option-card-left">
          <span class="option-card-title">${choice.option_name}</span>
          <span class="option-card-subtitle">${choice.items.length} ${itemWord}</span>
        </div>
        <span class="option-card-cal">${choice.total.calories} kcal</span>
      `;
      
      card.addEventListener('click', () => {
        selectedOptionIndex = index;
        
        // Toggle active class on cards
        optionsContainer.querySelectorAll('.option-card').forEach((c, idx) => {
          c.classList.toggle('active', idx === index);
        });
        
        // Load items of chosen option
        tempDetectedItems = attachBaseValues(JSON.parse(JSON.stringify(geminiData.choices[index].items)));
        
        // Re-render items
        renderReviewModal();
      });
      
      optionsContainer.appendChild(card);
    });
  } else {
    // Hide option selector if it is a text-only scan
    optionsContainer.style.display = 'none';
    modalSubtitle.innerText = "Prověř a uprav položky, které AI rozpoznala:";
    
    // Use simple items array
    tempDetectedItems = attachBaseValues(JSON.parse(JSON.stringify(geminiData.items || [])));
  }
  
  renderReviewModal();
  document.getElementById('ai-review-modal').classList.add('active');
}

function updateAiModalTotals() {
  let totalCal = 0;
  let totalP = 0;
  let totalC = 0;
  let totalF = 0;
  
  tempDetectedItems.forEach(item => {
    totalCal += Number(item.calories || 0);
    totalP += Number(item.protein || 0);
    totalC += Number(item.carbs || 0);
    totalF += Number(item.fat || 0);
  });
  
  document.getElementById('modal-summary-cal').innerText = `${totalCal} kcal`;
  document.getElementById('modal-summary-p').innerText = Math.round(totalP * 10) / 10;
  document.getElementById('modal-summary-c').innerText = Math.round(totalC * 10) / 10;
  document.getElementById('modal-summary-f').innerText = Math.round(totalF * 10) / 10;
}

function renderReviewModal() {
  const listContainer = document.getElementById('ai-detected-list');
  listContainer.innerHTML = '';

  if (tempDetectedItems.length === 0) {
    listContainer.innerHTML = `<p class="empty-state">AI nerozpoznala žádná jídla. Zkus jiný popis/fotku.</p>`;
  } else {
    tempDetectedItems.forEach((item, index) => {
      const div = document.createElement('div');
      div.className = 'detected-item';
      div.innerHTML = `
        <div class="detected-item-left">
          <span class="detected-item-name">${item.name}</span>
          <input type="text" class="detected-item-amount-input" data-index="${index}" value="${item.amount || '100g'}" style="background: rgba(255,255,255,0.06); border: 1px solid var(--border-glass); color: #fff; border-radius: 6px; padding: 4px 8px; font-size: 13px; width: 80px; margin-top: 4px; margin-bottom: 4px;">
          <span class="detected-item-macros" id="ai-macro-${index}">B: ${item.protein}g • S: ${item.carbs}g • T: ${item.fat}g</span>
        </div>
        <div class="detected-item-right">
          <span class="detected-item-cal" id="ai-cal-${index}">${item.calories} kcal</span>
          <button class="btn-remove-detected" data-index="${index}">×</button>
        </div>`;
      
      listContainer.appendChild(div);
    });

    listContainer.querySelectorAll('.btn-remove-detected').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const index = parseInt(e.target.getAttribute('data-index'));
        tempDetectedItems.splice(index, 1);
        renderReviewModal();
      });
    });

    listContainer.querySelectorAll('.detected-item-amount-input').forEach(input => {
      input.addEventListener('input', (e) => {
        const idx = parseInt(e.target.getAttribute('data-index'));
        const item = tempDetectedItems[idx];
        const newVal = e.target.value;
        item.amount = newVal;
        
        const parsed = parseQuantity(newVal, item._baseAmountUnit);
        
        item.calories = Math.round(item._baseCal * parsed.value);
        item.protein = Math.round(item._baseP * parsed.value * 10) / 10;
        item.carbs = Math.round(item._baseC * parsed.value * 10) / 10;
        item.fat = Math.round(item._baseF * parsed.value * 10) / 10;
        
        document.getElementById(`ai-cal-${idx}`).innerText = `${item.calories} kcal`;
        document.getElementById(`ai-macro-${idx}`).innerText = `B: ${item.protein}g • S: ${item.carbs}g • T: ${item.fat}g`;
        
        updateAiModalTotals();
      });
    });
  }

  // Update totals in Modal
  updateAiModalTotals();
}

function saveReviewedItemsToLog() {
  if (tempDetectedItems.length === 0) {
    showToast("Žádná jídla k uložení.");
    closeModal();
    return;
  }
  
  const todayStr = getActiveDateString();
  if (!appState.logs[todayStr]) {
    appState.logs[todayStr] = [];
  }

  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  const categorySelect = document.getElementById('input-food-category');
  const categoryStr = categorySelect ? categorySelect.value : 'Breakfast';

  tempDetectedItems.forEach(item => {
    appState.logs[todayStr].push({
      id: Date.now() + Math.random().toString(36).substr(2, 5),
      time: timeStr,
      name: item.name,
      amount: item.amount || '',
      calories: Math.round(Number(item.calories || 0)),
      protein: Math.round(Number(item.protein || 0) * 10) / 10,
      carbs: Math.round(Number(item.carbs || 0) * 10) / 10,
      fat: Math.round(Number(item.fat || 0) * 10) / 10,
      category: categoryStr
    });
  });
  
  const numAdded = tempDetectedItems.length;
  
  saveState();
  closeModal();
  
  // Reset fields in scanner view
  document.getElementById('ai-text-input').value = '';
  document.getElementById('btn-clear-photo').click();
  
  // Go to Dashboard
  const dashTab = document.querySelector('.nav-item[data-screen="dashboard"]');
  if (dashTab) dashTab.click();
  
  showToast(`${numAdded} jídel přidáno!`);
}

function closeModal() {
  document.getElementById('ai-review-modal').classList.remove('active');
  tempDetectedItems = [];
}

// ==========================================================================
// SUBMIT FORMS & USER ACTIONS
// ==========================================================================
function initFormHandlers() {
  const manualForm = document.getElementById('manual-food-form');
  const settingsSaveBtn = document.getElementById('btn-save-settings');
  const dataResetBtn = document.getElementById('btn-reset-data');
  const aiAnalyzeBtn = document.getElementById('btn-ai-analyze');
  
  // Modal buttons
  document.getElementById('btn-close-modal').addEventListener('click', closeModal);
  document.getElementById('btn-modal-cancel').addEventListener('click', closeModal);
  document.getElementById('btn-modal-confirm').addEventListener('click', saveReviewedItemsToLog);
  
  // Amount change input listener for auto-recalculation
  const inputFoodAmount = document.getElementById('input-food-amount');
  if (inputFoodAmount) {
    inputFoodAmount.addEventListener('input', () => {
      if (!currentFormBaseValues) return;
      
      const amountVal = inputFoodAmount.value.trim();
      const multiplier = getQuantityMultiplier(amountVal, currentFormBaseValues.baseUnit);
      
      if (!isNaN(multiplier) && multiplier > 0) {
        document.getElementById('input-food-cal').value = Math.round(currentFormBaseValues.calories * multiplier);
        document.getElementById('input-food-p').value = Math.round(currentFormBaseValues.protein * multiplier * 10) / 10;
        document.getElementById('input-food-c').value = Math.round(currentFormBaseValues.carbs * multiplier * 10) / 10;
        document.getElementById('input-food-f').value = Math.round(currentFormBaseValues.fat * multiplier * 10) / 10;
      }
    });
  }
  
  // Unlock Form Fields Button
  const btnUnlockForm = document.getElementById('btn-unlock-form');
  if (btnUnlockForm) {
    btnUnlockForm.addEventListener('click', () => {
      lockManualFormFields(false);
      btnUnlockForm.style.display = 'none';
    });
  }
  
  const saveManualFormItem = (redirectToDashboard = true) => {
    const name = document.getElementById('input-food-name').value.trim();
    if (!name) return;
    
    const calories = parseInt(document.getElementById('input-food-cal').value) || 0;
    const category = document.getElementById('input-food-category').value;
    const amount = document.getElementById('input-food-amount').value.trim() || '';
    const protein = parseFloat(document.getElementById('input-food-p').value) || 0;
    const carbs = parseFloat(document.getElementById('input-food-c').value) || 0;
    const fat = parseFloat(document.getElementById('input-food-f').value) || 0;
    
    const todayStr = getActiveDateString();
    if (!appState.logs[todayStr]) {
      appState.logs[todayStr] = [];
    }

    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    appState.logs[todayStr].push({
      id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
      time: timeStr,
      name,
      amount,
      calories,
      protein,
      carbs,
      fat,
      category
    });
    
    saveState();
    resetManualFoodForm();
    
    showToast(`Přidáno: ${name} ➕`);
    
    if (redirectToDashboard) {
      const dashTab = document.querySelector('.nav-item[data-screen="dashboard"]');
      if (dashTab) dashTab.click();
    }
  };

  // Handle Manual Log Submission
  manualForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveManualFormItem(true);
  });
  
  // Handle Add and Write Next Button Click
  const btnSubmitAndNext = document.getElementById('btn-submit-and-next');
  if (btnSubmitAndNext) {
    btnSubmitAndNext.addEventListener('click', () => {
      if (manualForm.reportValidity()) {
        saveManualFormItem(false);
      }
    });
  }
  
  // Save Settings Click
  settingsSaveBtn.addEventListener('click', saveSettingsFromUI);
  
  // Reset Data Click
  dataResetBtn.addEventListener('click', () => {
    if (confirm("Opravdu chceš smazat všechna data v aplikaci? Tuto akci nelze vrátit.")) {
      resetState();
      renderDashboard();
      renderSettings();
      showToast("Data aplikace byla vymazána.");
      
      // Navigate to dashboard
      const dashTab = document.querySelector('.nav-item[data-screen="dashboard"]');
      if (dashTab) dashTab.click();
    }
  });

  // AI Scan Trigger
  aiAnalyzeBtn.addEventListener('click', async () => {
    const textPrompt = document.getElementById('ai-text-input').value.trim();
    const imageBase64 = currentPhotoBase64;
    
    if (!textPrompt && !imageBase64) {
      alert("Napiš co jsi jedl(a) nebo přidej fotku jídla.");
      return;
    }
    
    // Set loading state
    aiAnalyzeBtn.disabled = true;
    const btnText = aiAnalyzeBtn.querySelector('.btn-text');
    const spinner = aiAnalyzeBtn.querySelector('.spinner');
    
    btnText.innerText = "Analyzuji pomocí AI...";
    spinner.style.display = 'inline-block';
    
    try {
      const responseJSON = await callGeminiAPI(textPrompt, imageBase64);
      openReviewModal(responseJSON);
    } catch (err) {
      console.error(err);
      alert(`Nepodařilo se analyzovat jídlo:\n${err.message}`);
    } finally {
      // Restore button state
      aiAnalyzeBtn.disabled = false;
      btnText.innerText = "Analyzovat s AI";
      spinner.style.display = 'none';
    }
  });
}

// ==========================================================================
// AUTHENTICATION & CLOUD SYNC
// ==========================================================================
let authMode = 'login'; // 'login' or 'register'

function getSession() {
  const username = localStorage.getItem('fitai_username');
  const token = localStorage.getItem('fitai_token');
  if (username && token) return { username, token };
  return null;
}

function setSession(username, token) {
  localStorage.setItem('fitai_username', username);
  localStorage.setItem('fitai_token', token);
}

function clearSession() {
  localStorage.removeItem('fitai_username');
  localStorage.removeItem('fitai_token');
}

function showAuthError(msg) {
  const el = document.getElementById('auth-error');
  el.innerText = msg;
  el.style.display = 'block';
}

function hideAuthError() {
  document.getElementById('auth-error').style.display = 'none';
}

function initAuthHandlers() {
  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const submitBtn = document.getElementById('btn-auth-submit');
  const btnText = document.getElementById('auth-btn-text');

  tabLogin.addEventListener('click', () => {
    authMode = 'login';
    tabLogin.classList.add('active');
    tabRegister.classList.remove('active');
    btnText.innerText = 'Přihlásit se';
    hideAuthError();
  });

  tabRegister.addEventListener('click', () => {
    authMode = 'register';
    tabRegister.classList.add('active');
    tabLogin.classList.remove('active');
    btnText.innerText = 'Zaregistrovat se';
    hideAuthError();
  });

  submitBtn.addEventListener('click', async () => {
    const username = document.getElementById('auth-username').value.trim();
    const password = document.getElementById('auth-password').value;
    const spinner = document.getElementById('auth-spinner');
    const btnTextEl = document.getElementById('auth-btn-text');

    hideAuthError();

    if (!username || !password) {
      showAuthError('Vyplň uživatelské jméno a heslo');
      return;
    }

    submitBtn.disabled = true;
    btnTextEl.innerText = authMode === 'login' ? 'Přihlašuji...' : 'Registruji...';
    spinner.style.display = 'inline-block';

    try {
      // Localhost dev bypass — skip real API. Goes through isLocalDev() so the
      // native build (capacitor://localhost) is not mistaken for dev.
      if (isLocalDev()) {
        setSession(username, 'dev-token');
        showAppAfterLogin();
        showToast(`Vítej, ${username}! 👋`);
        return;
      }

      const endpoint = authMode === 'login' ? '/api/login' : '/api/register';
      const resp = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });

      const data = await resp.json();

      if (!resp.ok) {
        showAuthError(data.error || 'Něco se pokazilo');
        return;
      }

      // Success! Save session
      setSession(data.username, data.token);

      // Restore everything the cloud has, not just food and weight — see
      // applyCloudState. login already returns the full snapshot, so this
      // costs no extra round trip.
      if (data.appData) {
        applyCloudState(data.appData);
        saveState(true);
      }

      // Switch to dashboard
      showAppAfterLogin();
      showToast(`Vítej, ${data.username}! 👋`);

    } catch (err) {
      console.error('Auth error:', err);
      showAuthError('Chyba připojení k serveru');
    } finally {
      submitBtn.disabled = false;
      btnTextEl.innerText = authMode === 'login' ? 'Přihlásit se' : 'Zaregistrovat se';
      spinner.style.display = 'none';
    }
  });

  // Allow Enter key to submit
  document.getElementById('auth-password').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitBtn.click();
  });
}

// Capacitor serves the bundled app from capacitor://localhost, so a bare
// hostname check called that "local dev" and switched the whole app into the
// offline no-API mode: login faked a session without ever contacting the
// server, and both sync directions returned early. The native build is
// production, so it has to be excluded explicitly.
function isLocalDev() {
  if (isNativeApp()) return false;
  return location.hostname === 'localhost' || location.hostname === '127.0.0.1';
}

// Server odmítl token. Od chvíle, kdy jsou tokeny podepsané, se to stane
// každému, kdo měl uloženou starou (nepodepsanou) přihlášku — jednorázově,
// při prvním spuštění po aktualizaci.
//
// Data se ZÁMĚRNĚ nemažou: leží v localStorage, patří uživateli a po
// opětovném přihlášení se prostě zase nahrají. doLogout() by je smazal, proto
// se tu nepoužívá.
let expiredSessionHandled = false;
function handleExpiredSession() {
  if (expiredSessionHandled) return;
  expiredSessionHandled = true;

  clearSession();
  document.querySelectorAll('.app-screen').forEach((s) => s.classList.remove('active'));
  const login = document.getElementById('screen-login');
  if (login) login.classList.add('active');
  const nav = document.querySelector('.bottom-nav');
  if (nav) nav.style.display = 'none';
  showToast('Přihlaš se prosím znovu — kvůli bezpečnosti');
}

async function syncToCloud() {
  const session = getSession();
  if (!session) return;
  if (isLocalDev()) return; // localhost nemá API — jen lokální stav

  try {
    const dataToSync = {
      goals: appState.goals,
      logs: appState.logs,
      water: appState.water,
      weight: appState.weight,
      weightTarget: appState.weightTarget,
      weightLogs: appState.weightLogs,
      favorites: appState.favorites,
      coachChats: appState.coachChats,
      coachMemories: appState.coachMemories,
      coachMemoryEnabled: appState.coachMemoryEnabled,
      coachLog: appState.coachLog,
      coachSummaries: appState.coachSummaries,
      // The whole plan layer used to live only in this browser's localStorage —
      // clear site data or pick up another device and the plan, every logged
      // weight and the entire training history were simply gone.
      profile: appState.profile,
      targets: appState.targets,
      calorieMode: appState.calorieMode,
      workoutPlan: appState.workoutPlan,
      mealPlan: appState.mealPlan,
      workoutLogs: appState.workoutLogs,
      mealChecks: appState.mealChecks,
      exerciseLogs: appState.exerciseLogs,
      sessionHistory: appState.sessionHistory,
      miniApps: appState.miniApps,
      measurements: appState.measurements,
      cardioLogs: appState.cardioLogs,
      sleepLogs: appState.sleepLogs,
      moodLogs: appState.moodLogs,
      injuries: appState.injuries,
      dayNotes: appState.dayNotes,
      steps: appState.steps,
      planSavedAt: Date.now()
      // activeSession stays local on purpose — resuming a half-finished
      // workout on a different device would be nonsense.
    };

    const resp = await fetch(apiUrl('/api/sync'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.token}`
      },
      body: JSON.stringify(dataToSync)
    });
    if (resp.status === 401) { handleExpiredSession(); return; }
    if (!resp.ok) throw new Error('sync HTTP ' + resp.status);
    appState.planSavedAt = dataToSync.planSavedAt;
    setSyncPending(false);
    localStorage.setItem('fitai_state', JSON.stringify(appState)); // no re-sync loop
  } catch (err) {
    // Offline or the request failed. Nothing is lost — it is all still in
    // localStorage — but it has to be pushed again once there is a connection.
    setSyncPending(true, session.username);
    console.error('Cloud sync error:', err);
  }
}

// A save made offline used to sit in localStorage forever: syncToCloud only
// ever ran off the next saveState, so if the user just closed the app after
// their last set, the cloud never heard about it.
// Příznak (i s majitelem) se ukládá do localStorage, aby přežil i zavření
// appky. Jméno uživatele je v něm proto, že po odhlášení/přihlášení jiného
// účtu by se jinak lokální stav předchozího uživatele nahrál cizímu účtu.
let syncPending = false;
try { syncPending = localStorage.getItem('fitai_sync_pending') === '1' || (localStorage.getItem('fitai_sync_pending') || '').startsWith('1:'); } catch (_) {}

function setSyncPending(v, username) {
  syncPending = !!v;
  try {
    if (v) localStorage.setItem('fitai_sync_pending', username ? '1:' + username : '1');
    else localStorage.removeItem('fitai_sync_pending');
  } catch (_) {}
}

function flushPendingSync() {
  if (!syncPending) return;
  const session = getSession();
  if (!session || isLocalDev()) return;
  try {
    const raw = localStorage.getItem('fitai_sync_pending') || '';
    if (raw.startsWith('1:') && raw.slice(2) !== session.username) {
      setSyncPending(false);
      return;
    }
  } catch (_) {}
  return syncToCloud();
}

// Folds the cloud's plan layer into the local one. Date-keyed and id-keyed
// collections merge key by key so nothing is lost either way; the single-object
// ones (plan, profile, targets) can't merge, so the newer write wins — and if
// this device has never synced, whatever the cloud holds is strictly better
// than nothing.
function mergePlanFromCloud(cloud) {
  if (!cloud) return;

  const mergeByKey = (localObj, cloudObj) => {
    if (!cloudObj || typeof cloudObj !== 'object') return localObj || {};
    const out = Object.assign({}, localObj || {});
    Object.keys(cloudObj).forEach((k) => { if (!(k in out)) out[k] = cloudObj[k]; });
    return out;
  };

  const mergeById = (localArr, cloudArr, cap) => {
    const out = Array.isArray(localArr) ? localArr.slice() : [];
    const seen = new Set(out.map((x) => x && x.id).filter(Boolean));
    (Array.isArray(cloudArr) ? cloudArr : []).forEach((x) => {
      if (x && x.id && !seen.has(x.id)) { out.push(x); seen.add(x.id); }
    });
    out.sort((a, b) => String((b && b.date) || '').localeCompare(String((a && a.date) || '')));
    return cap ? out.slice(0, cap) : out;
  };

  // The chat log merges by timestamp so two devices interleave rather than one
  // erasing the other's conversations.
  if (Array.isArray(cloud.coachLog) && cloud.coachLog.length) {
    const seen = new Set(getCoachLog().map((m) => m.ts + '|' + m.role + '|' + m.text));
    const merged = getCoachLog().concat(
      cloud.coachLog.filter((m) => m && !seen.has(m.ts + '|' + m.role + '|' + m.text))
    );
    merged.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    appState.coachLog = merged.slice(-COACH_LOG_CAP);
  }

  if (Array.isArray(cloud.coachSummaries) && cloud.coachSummaries.length) {
    const seen = new Set(getCoachSummaries().map((x) => x.id));
    const merged = getCoachSummaries().concat(cloud.coachSummaries.filter((x) => x && !seen.has(x.id)));
    merged.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    appState.coachSummaries = merged.slice(-26);
  }

  appState.workoutLogs = mergeByKey(appState.workoutLogs, cloud.workoutLogs);
  appState.mealChecks = mergeByKey(appState.mealChecks, cloud.mealChecks);
  appState.dayNotes = mergeByKey(appState.dayNotes, cloud.dayNotes);
  appState.steps = mergeByKey(appState.steps, cloud.steps);

  // Date-stamped health logs merge by date so two devices interleave instead
  // of one erasing the other's entries.
  const mergeByDate = (localArr, cloudArr) => {
    const byDate = new Map();
    (Array.isArray(cloudArr) ? cloudArr : []).forEach((x) => { if (x && x.date) byDate.set(x.date, x); });
    (Array.isArray(localArr) ? localArr : []).forEach((x) => { if (x && x.date) byDate.set(x.date, x); });
    return Array.from(byDate.values()).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  };
  ['measurements', 'sleepLogs', 'moodLogs'].forEach((k) => {
    if (Array.isArray(cloud[k])) appState[k] = mergeByDate(appState[k], cloud[k]);
  });
  // These carry their own ids and several can share one date, so they merge
  // by id like sessionHistory rather than collapsing to one per day.
  appState.cardioLogs = mergeById(appState.cardioLogs, cloud.cardioLogs, 400);
  appState.injuries = mergeById(appState.injuries, cloud.injuries, 100);
  appState.exerciseLogs = mergeExerciseLogsMap(cloud.exerciseLogs, appState.exerciseLogs);
  appState.sessionHistory = mergeById(appState.sessionHistory, cloud.sessionHistory, 60);
  appState.miniApps = mergeById(appState.miniApps, cloud.miniApps, 20);

  const cloudAt = Number(cloud.planSavedAt) || 0;
  const localAt = Number(appState.planSavedAt) || 0;
  const takeCloud = (localValue) => !localValue || cloudAt > localAt;

  if (cloud.calorieMode !== undefined && cloudAt > localAt) appState.calorieMode = cloud.calorieMode;
  if (cloud.workoutPlan && takeCloud(appState.workoutPlan)) appState.workoutPlan = cloud.workoutPlan;
  if (cloud.mealPlan && takeCloud(appState.mealPlan)) appState.mealPlan = cloud.mealPlan;
  if (cloud.profile && takeCloud(appState.profile)) appState.profile = cloud.profile;
  if (cloud.targets && takeCloud(appState.targets)) appState.targets = cloud.targets;
  if (cloudAt > localAt) appState.planSavedAt = cloudAt;
}

// Folds a cloud snapshot into local state. Shared by syncFromCloud and by
// login, which used to carry its own shorter copy of this — it restored only
// goals, logs, water and weight, so signing in on a fresh device (every
// install of the iOS build is one) left the workout plan, meal plan, profile,
// exercise history, favourites and coach chats behind. Keeping one
// implementation is what stops the two from drifting apart again.
function applyCloudState(cloudState) {
  if (!cloudState) return;
  if (cloudState.goals) appState.goals = cloudState.goals;
  // Never pull apiKey from cloud — it's a build secret (see loadState).
  if (cloudState.logs) {
    Object.keys(cloudState.logs).forEach(dateKey => {
      appState.logs[dateKey] = cloudState.logs[dateKey];
    });
  }
  if (cloudState.water) {
    Object.keys(cloudState.water).forEach(dateKey => {
      appState.water[dateKey] = cloudState.water[dateKey];
    });
  }
  if (cloudState.weight !== undefined) appState.weight = cloudState.weight;
  if (cloudState.weightTarget !== undefined) appState.weightTarget = cloudState.weightTarget;
  if (cloudState.weightLogs) appState.weightLogs = cloudState.weightLogs;
  if (Array.isArray(cloudState.favorites)) appState.favorites = cloudState.favorites;
  if (Array.isArray(cloudState.coachHistory)) appState.coachHistory = cloudState.coachHistory;
  if (Array.isArray(cloudState.coachChats)) appState.coachChats = cloudState.coachChats;
  if (Array.isArray(cloudState.coachMemories)) appState.coachMemories = cloudState.coachMemories;
  if (cloudState.coachMemoryEnabled !== undefined) appState.coachMemoryEnabled = cloudState.coachMemoryEnabled;

  mergePlanFromCloud(cloudState);
  migrateCoachChats();
}

async function syncFromCloud(opts) {
  const silent = !!(opts && opts.silent);
  const session = getSession();
  if (!session) return;
  if (isLocalDev()) return; // localhost nemá API — jen lokální stav

  // Nejdřív pushnout lokálně pending změny, teprve pak pull — jinak by pull
  // mohl přepsat lokální stav, který cloud ještě nikdy neviděl. Pokrývá i
  // start appky (init volá syncFromCloud přímo), ne jen catch-up po offline.
  await flushPendingSync();

  try {
    const resp = await fetch(apiUrl('/api/sync'), {
      headers: { 'Authorization': `Bearer ${session.token}` }
    });
    if (resp.status === 401) { handleExpiredSession(); return; }
    const data = await resp.json();

    if (data.success && data.appData) {
      applyCloudState(data.appData);
      saveState(true);
      renderDashboard();
      refreshAllFavorites();
      // If the coach is open, re-point the active chat to the synced copy and
      // refresh the list (the array objects were just replaced).
      const coachScreen = document.getElementById('screen-coach');
      if (coachScreen && coachScreen.classList.contains('active')) {
        if (activeCoachChat) {
          const synced = getCoachChats().find((c) => c.id === activeCoachChat.id);
          if (synced) { activeCoachChat = synced; renderActiveCoachChat(); }
        }
        renderCoachChatList();
      }
      // Refresh the memory settings panel if it's on screen.
      if (typeof renderCoachMemorySettings === 'function') renderCoachMemorySettings();
      if (!silent) showToast('☁️ Data synchronizována z cloudu');
    }
  } catch (err) {
    console.error('Cloud load error:', err);
  }
}

function doLogout() {
  clearSession();
  resetState(); // Vyčistí lokální stav a localStorage, cloud sync se nespustí kvůli clearSession
  // Show login, hide everything else
  document.querySelectorAll('.app-screen').forEach(s => s.classList.remove('active'));
  document.getElementById('screen-login').classList.add('active');
  document.querySelector('.bottom-nav').style.display = 'none';
  document.getElementById('auth-username').value = '';
  document.getElementById('auth-password').value = '';
}

function showAppAfterLogin() {
  const session = getSession();

  // Update username display
  const usernameDisplay = document.getElementById('display-username');
  if (usernameDisplay && session) {
    usernameDisplay.innerText = session.username;
  }

  // Switch screens
  document.querySelectorAll('.app-screen').forEach(s => s.classList.remove('active'));
  document.getElementById('screen-dashboard').classList.add('active');
  document.querySelector('.bottom-nav').style.display = 'flex';

  // Reset nav active state
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const dashNav = document.querySelector('.nav-item[data-screen="dashboard"]');
  if (dashNav) dashNav.classList.add('active');

  renderDashboard();

  // A workout left running survives a reload — pick it back up.
  if (hasActiveSession()) setTimeout(resumeSessionIfAny, 400);

  // First run: let the coach do the setup conversation instead of a form.
  if (onboardingNeeded()) {
    setTimeout(() => startOnboarding(false), 600);
  }
}

// ==========================================================================
// SCREEN WAKE LOCK — udrží displej rozsvícený, dokud je aplikace otevřená
// ==========================================================================
let wakeLock = null;

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return; // nepodporováno (starší prohlížeč)
  if (document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (err) {
    // Např. nízká baterie nebo zamítnuto systémem — tiše ignoruj.
    wakeLock = null;
  }
}

function initWakeLock() {
  if (!('wakeLock' in navigator)) return;
  requestWakeLock();
  // Wake lock se uvolní, když se stránka skryje — po návratu ho obnov.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wakeLock === null) {
      requestWakeLock();
    }
  });
}

// Catching up on offline work must NOT hang off initWakeLock: that function
// bails out early on any browser without the Wake Lock API, which used to take
// every connectivity listener down with it. It is also its own concern.
//
// This also used to be push-only, so a food logged via Telegram (or any
// other device) while this tab sat backgrounded would never show up here —
// syncFromCloud only ever ran once, on cold start. Any pending local change
// gets flushed first so the pull below sees a merged, not stale, cloud copy.
async function catchUpAfterOffline() {
  await flushPendingSync();
  flushCoachQueue();
  flushPendingPhotos();
  syncFromCloud({ silent: true });
}

// Deliberately late and silent: it is housekeeping, not something the user is
// waiting for, and it must never compete with painting the app.
function scheduleWeeklySummary() {
  setTimeout(() => { maybeMakeWeeklySummary(); }, 8000);
}

// Photos saved by an older build still sit inline in localStorage, which is
// exactly the pressure this change removes. Move them across once, then drop
// any blob nothing points at any more.
async function migrateMediaToIdb() {
  try {
    let moved = 0;
    for (const x of getPendingPhotos()) {
      if (!x.dataUrl) continue;
      const key = x.blobKey || ('ph_' + x.id);
      await mediaPut(key, x.dataUrl);
      x.blobKey = key;
      delete x.dataUrl;
      moved++;
    }
    for (const x of getCoachQueue()) {
      if (!x.image) continue;
      const key = x.blobKey || ('q_' + x.id);
      await mediaPut(key, x.image);
      x.blobKey = key;
      delete x.image;
      moved++;
    }
    if (moved) {
      saveState();
      console.log(`Přesunuto ${moved} obrázků z localStorage do IndexedDB`);
    }
    await mediaSweep();
  } catch (e) {
    /* the inline copies still work, so a failed migration is not fatal */
  }
}

function initConnectivity() {
  // Neither 'online' nor 'visibilitychange' fires on a cold start, so without
  // this a parked photo would sit there until the user happened to background
  // the app and come back.
  catchUpAfterOffline();
  window.addEventListener('online', catchUpAfterOffline);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') catchUpAfterOffline();
  });
}

// ==========================================================================
// APPLICATION INITIALIZATION
// ==========================================================================
function init() {
  loadState();
  updateDateLabels();
  initFoodLogSheet();
  initNavigation();
  initPhotoHandlers();
  initFormHandlers();
  initAuthHandlers();
  initBarcodeAndSearch();
  initWizard();
  initItemActionsHandlers();
  initLeftoverHandlers();
  initWakeLock();
  initConnectivity();
  scheduleWeeklySummary();
  setTimeout(migrateMediaToIdb, 2500);

  // Calendar "go back to today" button
  const backToTodayBtn = document.getElementById('btn-back-to-today');
  if (backToTodayBtn) {
    backToTodayBtn.addEventListener('click', () => {
      selectedDate = null;
      renderDashboard();
    });
  }

  // Logout button
  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) logoutBtn.addEventListener('click', doLogout);

  // Manual sync button
  const syncBtn = document.getElementById('btn-sync-cloud');
  if (syncBtn) syncBtn.addEventListener('click', syncFromCloud);

  // Telegram connect buttons
  const btnTgConnect = document.getElementById('btn-tg-connect');
  if (btnTgConnect) btnTgConnect.addEventListener('click', connectTelegram);
  const btnTgVerify = document.getElementById('btn-tg-verify');
  if (btnTgVerify) btnTgVerify.addEventListener('click', verifyTelegram);
  const btnTgDisconnect = document.getElementById('btn-tg-disconnect');
  if (btnTgDisconnect) btnTgDisconnect.addEventListener('click', disconnectTelegram);

  // Water Intake add button
  const waterAddBtn = document.querySelector('.water-add');
  if (waterAddBtn) {
    waterAddBtn.addEventListener('click', () => {
      const todayStr = getTodayDateString();
      if (!appState.water[todayStr]) {
        appState.water[todayStr] = 0;
      }
      appState.water[todayStr] += 0.25;
      saveState();
      renderDashboard();
      showToast("Voda přidána (+250 ml) 💧");
    });
  }

  // Weight edit button
  const weightEditBtn = document.querySelector('.weight-card .btn-edit-extra');
  const weightModal = document.getElementById('weight-update-modal');
  const btnCloseWeight = document.getElementById('btn-close-weight');
  const inputCurrentWeight = document.getElementById('input-current-weight');
  const btnSaveWeight = document.getElementById('btn-save-weight');

  if (weightEditBtn && weightModal) {
    weightEditBtn.addEventListener('click', () => {
      inputCurrentWeight.value = appState.weight;
      weightModal.classList.add('active');
    });

    const closeWeightModal = () => weightModal.classList.remove('active');
    if (btnCloseWeight) btnCloseWeight.addEventListener('click', closeWeightModal);

    if (btnSaveWeight) btnSaveWeight.addEventListener('click', () => {
      const parsedCurrent = parseFloat(inputCurrentWeight.value);
      if (!isNaN(parsedCurrent) && parsedCurrent > 0) {
        appState.weight = parsedCurrent;

        const todayStr = getTodayDateString();
        appState.weightLogs = appState.weightLogs.filter(log => log.date !== todayStr);
        appState.weightLogs.push({ date: todayStr, weight: parsedCurrent });
        appState.weightLogs.sort((a, b) => b.date.localeCompare(a.date));

        saveState();
        renderDashboard();
        showToast("Váha aktualizována! ⚖️");
        closeWeightModal();
      } else {
        alert("Zadejte platnou váhu.");
      }
    });
  }


  // AI Coach chat
  initCoachHandlers();
  initOnboardingHandlers();
  initPlanHandlers();
  initMealCheckHandlers();
  initShoppingHandlers();
  initExerciseDetailHandlers();
  initWorkoutsModalHandlers();
  initMealChatHandlers();
  initMiniAppHandlers();
  initSessionHandlers();

  // Check if already logged in
  const session = getSession();
  if (session) {
    showAppAfterLogin();
    // Background cloud sync
    syncFromCloud();
  } else {
    // Show login screen, hide nav
    document.querySelector('.bottom-nav').style.display = 'none';
  }


  // Start Service Worker registration
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js')
        .then((reg) => console.log('PWA Service Worker úspěšně registrován!', reg.scope))
        .catch((err) => console.error('Registrace Service Workeru selhala:', err));
    });
  }

  requestPersistentStorage();
}

// Asks the browser not to silently clear this origin's storage under disk
// pressure. This does not raise the quota — there is no API for that, it is
// tied to actual free disk space — but "persisted" storage is exempt from the
// browser's automatic eviction of least-recently-used origins, which is the
// realistic way data gets lost long before any real limit is hit.
async function requestPersistentStorage() {
  try {
    if (!navigator.storage || !navigator.storage.persist) return;
    const already = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    if (!already) await navigator.storage.persist();
  } catch (e) { /* not fatal — the app works the same either way */ }
}

// ==========================================================================
// OPEN FOOD FACTS API INTEGRATION
// ==========================================================================
let currentFormBaseValues = null;

function isLiquidProduct(p) {
  if (!p) return false;
  const name = (p.product_name_cs || p.product_name || "").toLowerCase();
  const quantity = (p.quantity || "").toLowerCase();
  const categories = (p.categories || "").toLowerCase();
  const categoryTags = p.categories_tags || [];
  
  if (quantity.includes('ml') || quantity.includes('cl') || quantity.includes('dl') || quantity.includes(' l') || quantity.endsWith('l')) {
    return true;
  }
  
  if (categoryTags.some(t => t.includes('beverage') || t.includes('drink') || t.includes('napoje') || t.includes('juice') || t.includes('milk'))) {
    return true;
  }
  
  const liquidKeywords = ['ml', 'napoj', 'nápoj', 'džus', 'dzus', 'pivo', 'víno', 'vino', 'voda', 'limonáda', 'limonada', 'cola', 'kefír', 'kefir', 'mléko', 'mleko', 'syrovátka', 'caj', 'čaj', 'sirup', 'smoothie', 'šťáva', 'stava'];
  if (liquidKeywords.some(kw => name.includes(kw) || categories.includes(kw))) {
    const dryKeywords = ['sušené', 'susene', 'prášek', 'prasek', 'zrnková', 'zrnkova', 'mletá', 'mleta', 'koncentrát', 'koncentrat'];
    if (dryKeywords.some(dkw => name.includes(dkw))) {
      return false;
    }
    return true;
  }
  
  return false;
}

// Native prompt() is blocked on iOS PWA standalone mode. Use this instead.
function showAmountDialog(label, defaultValue, onConfirm) {
  const dialog = document.getElementById('amount-edit-dialog');
  const labelEl = document.getElementById('amount-edit-label');
  const input = document.getElementById('amount-edit-input');
  const cancelBtn = document.getElementById('amount-edit-cancel');
  const confirmBtn = document.getElementById('amount-edit-confirm');
  if (!dialog) { onConfirm(defaultValue); return; }

  labelEl.textContent = label;
  input.value = defaultValue || '';
  dialog.style.display = 'flex';
  setTimeout(() => { input.focus(); input.select(); }, 80);

  const close = () => { dialog.style.display = 'none'; cleanup(); };
  const submit = () => {
    const v = input.value.trim();
    close();
    if (v) onConfirm(v);
  };

  const onKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
  input.addEventListener('keydown', onKey);
  cancelBtn.onclick = close;
  confirmBtn.onclick = submit;
  dialog.onclick = (e) => { if (e.target === dialog) close(); };

  function cleanup() {
    input.removeEventListener('keydown', onKey);
    cancelBtn.onclick = null;
    confirmBtn.onclick = null;
    dialog.onclick = null;
  }
}

function parseQuantity(quantityStr, defaultUnit = 'g') {
  if (!quantityStr) return { value: 100, unit: defaultUnit };
  
  const cleaned = quantityStr.replace(',', '.').trim();
  const match = cleaned.match(/^([\d.]+)\s*([a-zA-Z]*)/);
  if (!match) return { value: 100, unit: defaultUnit };
  
  let value = parseFloat(match[1]);
  if (isNaN(value)) value = 100;
  let unit = match[2].toLowerCase();
  
  if (!unit) {
    unit = defaultUnit;
  }
  
  // Normalize units to base grams (g) or milliliters (ml)
  if (unit === 'kg') {
    value *= 1000;
    unit = 'g';
  } else if (unit === 'l') {
    value *= 1000;
    unit = 'ml';
  } else if (unit === 'dl' || unit === 'dcl') {
    value *= 100;
    unit = 'ml';
  } else if (unit === 'cl') {
    value *= 10;
    unit = 'ml';
  }
  
  return { value, unit };
}

function getQuantityMultiplier(quantityStr, baseUnit = 'g') {
  const parsed = parseQuantity(quantityStr, baseUnit);
  return parsed.value / 100;
}

function lockManualFormFields(shouldLock) {
  // Pozn.: 'input-food-amount' (množství/hmotnost) ZÁMĚRNĚ NENÍ uzamčeno —
  // jde o krok, kde uživatel zadává snědené množství; změna spustí přepočet
  // kalorií a maker (viz listener na 'input' u #input-food-amount).
  const fields = ['input-food-name', 'input-food-cal', 'input-food-p', 'input-food-c', 'input-food-f'];
  fields.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.readOnly = shouldLock;
      if (shouldLock) {
        el.classList.add('readonly-field');
      } else {
        el.classList.remove('readonly-field');
      }
    }
  });
}

function resetManualFoodForm() {
  const form = document.getElementById('manual-food-form');
  if (form) {
    form.reset();
  }
  currentFormBaseValues = null;
  lockManualFormFields(false);
  const unlockBtn = document.getElementById('btn-unlock-form');
  if (unlockBtn) {
    unlockBtn.style.display = 'none';
  }
}

async function fetchProductByBarcode(barcode) {
  const url = `/api/barcode?code=${encodeURIComponent(barcode)}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Chyba sítě při dotazu do databáze (${response.status})`);
  }
  const data = await response.json();
  if (data.status !== 1 || !data.product) {
    throw new Error("Produkt nebyl v databázi nalezen.");
  }
  
  const p = data.product;
  const name = p.product_name_cs || p.product_name || "Neznámý produkt";
  const brand = p.brands ? ` (${p.brands})` : "";
  
  const isLiquid = isLiquidProduct(p);
  const baseUnit = isLiquid ? 'ml' : 'g';
  const amount = `100${baseUnit}`;
  
  // Nutrients per 100g (or 100ml)
  const calories = Math.round(Number(
    p.nutriments?.['energy-kcal_100g'] || 
    p.nutriments?.['energy-kcal_100ml'] || 
    p.nutriments?.['energy-kcal_value'] || 0
  ));
  const protein = Math.round(Number(p.nutriments?.proteins_100g || p.nutriments?.proteins_100ml || 0) * 10) / 10;
  const carbs = Math.round(Number(p.nutriments?.carbohydrates_100g || p.nutriments?.carbohydrates_100ml || 0) * 10) / 10;
  const fat = Math.round(Number(p.nutriments?.fat_100g || p.nutriments?.fat_100ml || 0) * 10) / 10;
  
  return {
    name: name + brand,
    calories,
    protein,
    carbs,
    fat,
    amount,
    baseUnit
  };
}

async function searchFoodDatabase(query, signal) {
  const url = `/api/search?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error("Chyba vyhledávání v databázi.");
  }
  const data = await response.json();
  if (!data.products || data.products.length === 0) {
    return [];
  }
  
  return data.products.map(p => {
    const name = p.product_name_cs || p.product_name || "Neznámý produkt";
    const brand = p.brands ? ` (${p.brands})` : "";
    
    const isLiquid = isLiquidProduct(p);
    const baseUnit = isLiquid ? 'ml' : 'g';
    const amount = `100${baseUnit}`;
    
    const calories = Math.round(Number(
      p.nutriments?.['energy-kcal_100g'] || 
      p.nutriments?.['energy-kcal_100ml'] || 
      p.nutriments?.['energy-kcal_value'] || 0
    ));
    const protein = Math.round(Number(p.nutriments?.proteins_100g || p.nutriments?.proteins_100ml || 0) * 10) / 10;
    const carbs = Math.round(Number(p.nutriments?.carbohydrates_100g || p.nutriments?.carbohydrates_100ml || 0) * 10) / 10;
    const fat = Math.round(Number(p.nutriments?.fat_100g || p.nutriments?.fat_100ml || 0) * 10) / 10;
    
    return {
      name: name + brand,
      calories,
      protein,
      carbs,
      fat,
      amount,
      baseUnit
    };
  });
}

// ==========================================================================
// BARCODE SCANNER WORKFLOW
// ==========================================================================
let html5QrScanner = null;
// Guard proti opakovanému vyvolání success callbacku. Knihovna html5-qrcode
// volá callback pro KAŽDÝ snímek (cca 10×/s), dokud se kamera fyzicky nezastaví.
// Bez tohoto zámku se barcode zpracoval vícekrát: každé volání znovu načetlo
// produkt a znovu předvyplnilo formulář, čímž přepsalo hmotnost, kterou si
// uživatel právě zadal, zpět na výchozích 100 g (= "krok s hmotností přeskočen").
let barcodeScanHandled = false;

function startBarcodeScanner() {
  const modal = document.getElementById('barcode-scanner-modal');
  if (modal) {
    modal.classList.add('active');
  }

  const errorEl = document.getElementById('barcode-error');
  if (errorEl) errorEl.style.display = 'none';

  const manualInput = document.getElementById('input-manual-barcode');
  if (manualInput) manualInput.value = '';

  if (typeof Html5Qrcode === 'undefined') {
    if (errorEl) {
      errorEl.innerText = 'Skener čárových kódů není dostupný — zadej kód ručně.';
      errorEl.style.display = 'block';
    }
    return;
  }

  // Povolit zpracování prvního naskenovaného kódu v této relaci skeneru
  barcodeScanHandled = false;

  // Clear any existing scanner — clear() vyhodí výjimku, pokud sken stále běží,
  // proto obalíme do try/catch, ať nezablokujeme nový start.
  if (html5QrScanner) {
    try {
      html5QrScanner.clear();
    } catch (err) {
      console.warn("Could not clear previous scanner", err);
    }
  }

  html5QrScanner = new Html5Qrcode("reader");
  
  const config = {
    fps: 10,
    qrbox: function(width, height) {
      // Return a horizontal rectangle optimized for barcodes
      return { width: Math.round(width * 0.7), height: Math.round(height * 0.4) };
    }
  };
  
  html5QrScanner.start(
    { facingMode: "environment" },
    config,
    async (decodedText, decodedResult) => {
      // Barcode detected! Zpracuj POUZE první úspěšný sken — další snímky ignoruj.
      if (barcodeScanHandled) return;
      barcodeScanHandled = true;

      // Počkej, až se kamera skutečně zastaví, než budeme pokračovat
      await stopBarcodeScanner();

      showToast("Kód naskenován: " + decodedText + " 🔍");

      try {
        const product = await fetchProductByBarcode(decodedText);
        prefillManualFoodForm(product, true);
      } catch (err) {
        console.error(err);
        alert(`Produkt se čárovým kódem ${decodedText} nebyl nalezen nebo došlo k chybě připojení.\nMůžeš ho zapsat ručně.`);
        // Při chybě povol opětovné skenování
        barcodeScanHandled = false;
      }
    },
    (errorMessage) => {
      // Quiet fail for scan frame failures
    }
  ).catch(err => {
    console.error("Camera start error", err);
    const errorEl = document.getElementById('barcode-error');
    if (errorEl) {
      errorEl.innerText = "Chyba přístupu ke kameře. Zadej kód ručně.";
      errorEl.style.display = 'block';
    }
  });
}

async function stopBarcodeScanner() {
  const modal = document.getElementById('barcode-scanner-modal');
  if (modal) {
    modal.classList.remove('active');
  }

  if (html5QrScanner) {
    try {
      // Vrácený Promise je nutné awaitnout, jinak kamera dál běží a stále
      // generuje další úspěšné callbacky (zdroj race condition / duplicit).
      await html5QrScanner.stop();
      console.log("Scanner stopped.");
    } catch (err) {
      console.warn("Error stopping scanner", err);
    }
  }
}

function prefillManualFoodForm(product, askAmount = false) {
  // Preserve category
  const categorySelect = document.getElementById('input-food-category');
  const currentCat = categorySelect ? categorySelect.value : 'Breakfast';

  // Switch to Add Screen (step 2)
  if (window.navigateToManualAddFood) {
    window.navigateToManualAddFood(currentCat);
  } else {
    const fab = document.querySelector('.nav-fab');
    if (fab) fab.click();
    showWizardStep(2);
  }
  
  // Set values (s ochranou proti chybějícím elementům, aby případný null
  // nepřerušil předvyplnění uprostřed a nezanechal formulář v půlstavu)
  const setFieldValue = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.value = value;
  };
  setFieldValue('input-food-name', product.name);
  setFieldValue('input-food-cal', product.calories);
  setFieldValue('input-food-amount', product.amount);
  setFieldValue('input-food-p', product.protein);
  setFieldValue('input-food-c', product.carbs);
  setFieldValue('input-food-f', product.fat);

  currentFormBaseValues = {
    calories: product.calories,
    protein: product.protein,
    carbs: product.carbs,
    fat: product.fat,
    baseUnit: product.baseUnit || (String(product.amount).endsWith('ml') ? 'ml' : 'g')
  };
  
  lockManualFormFields(true);
  
  const unlockBtn = document.getElementById('btn-unlock-form');
  if (unlockBtn) {
    unlockBtn.style.display = 'inline-block';
  }

  // KROK S HMOTNOSTÍ: po naskenování/načtení čárového kódu se uživatele výslovně
  // zeptáme na snědené množství a podle něj přepočítáme kalorie i makra. Bez
  // tohoto kroku se jídlo logovalo ve výchozích 100 g (= "krok s hmotností přeskočen").
  if (askAmount) {
    promptForScannedAmount(product.baseUnit || 'g');
  }

  // Pro jistotu zaměříme pole množství, ať je krok vždy na očích.
  const amountEl = document.getElementById('input-food-amount');
  if (amountEl) {
    try { amountEl.focus({ preventScroll: false }); amountEl.select(); } catch (e) {}
  }

  showToast("Zadej snědené množství a ulož. ⚖️");
}

// Zeptá se uživatele na snědené množství a přepočítá pole formuláře podle
// základních hodnot (na 100 g/ml), které drží currentFormBaseValues.
function promptForScannedAmount(baseUnit) {
  if (!currentFormBaseValues) return;
  const unit = baseUnit || currentFormBaseValues.baseUnit || 'g';
  const label = `Kolik ${unit === 'ml' ? 'mililitrů (ml)' : 'gramů (g)'} jsi snědl/a?`;
  showAmountDialog(label, `100${unit}`, (answer) => {
    const trimmed = String(answer).trim();
    if (!trimmed) return;
    const multiplier = getQuantityMultiplier(trimmed, unit);
    if (isNaN(multiplier) || multiplier <= 0) {
      showToast('Neplatné množství – ponechávám 100' + unit);
      return;
    }
    const parsed = parseQuantity(trimmed, unit);
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setVal('input-food-amount', `${parsed.value}${parsed.unit}`);
    setVal('input-food-cal', Math.round(currentFormBaseValues.calories * multiplier));
    setVal('input-food-p', Math.round(currentFormBaseValues.protein * multiplier * 10) / 10);
    setVal('input-food-c', Math.round(currentFormBaseValues.carbs * multiplier * 10) / 10);
    setVal('input-food-f', Math.round(currentFormBaseValues.fat * multiplier * 10) / 10);
  });
}

function initBarcodeAndSearch() {
  // Barcode quick action trigger
  const qaBarcode = document.getElementById('qa-barcode');
  if (qaBarcode) {
    qaBarcode.addEventListener('click', () => {
      const now = new Date();
      const hour = now.getHours();
      let categoryId = 'Breakfast';
      if (hour >= 5 && hour < 10) categoryId = 'Breakfast';
      else if (hour >= 10 && hour < 12) categoryId = 'Morning snack';
      else if (hour >= 12 && hour < 15) categoryId = 'Lunch';
      else if (hour >= 15 && hour < 18) categoryId = 'Afternoon snack';
      else if (hour >= 18 && hour < 22) categoryId = 'Dinner';
      else categoryId = 'Second dinner';
      
      setWizardCategory(categoryId);
      startBarcodeScanner();
    });
  }
  
  // Scanner Modal close buttons
  const btnCloseScanner = document.getElementById('btn-close-scanner');
  if (btnCloseScanner) {
    btnCloseScanner.addEventListener('click', stopBarcodeScanner);
  }
  
  // Manual EAN search inside scanner modal
  const btnSearchBarcode = document.getElementById('btn-search-barcode');
  const inputManualBarcode = document.getElementById('input-manual-barcode');
  const errorEl = document.getElementById('barcode-error');
  
  if (btnSearchBarcode && inputManualBarcode) {
    const handleBarcodeSearch = async () => {
      const barcode = inputManualBarcode.value.trim();
      if (!barcode) {
        alert("Zadej čárový kód.");
        return;
      }
      
      console.log('Vyhledávám čárový kód:', barcode);
      if (errorEl) errorEl.style.display = 'none';
      btnSearchBarcode.disabled = true;
      btnSearchBarcode.innerText = "Hledám...";
      
      try {
        const product = await fetchProductByBarcode(barcode);
        console.log('Produkt nalezen:', product);
        await stopBarcodeScanner();
        prefillManualFoodForm(product, true);
      } catch (err) {
        console.error('Chyba vyhledávání čárového kódu:', err);
        alert("Chyba vyhledávání čárového kódu: " + err.message);
        if (errorEl) {
          errorEl.innerText = err.message || "Chyba při vyhledávání.";
          errorEl.style.display = 'block';
        }
      } finally {
        btnSearchBarcode.disabled = false;
        btnSearchBarcode.innerText = "Hledat";
      }
    };
    
    btnSearchBarcode.addEventListener('click', handleBarcodeSearch);
    inputManualBarcode.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleBarcodeSearch();
      }
    });
  }
  
  // Database search inside manual form
  const inputDbSearch = document.getElementById('input-db-search');
  const btnDbSearch = document.getElementById('btn-db-search');
  const dbResultsContainer = document.getElementById('db-search-results');
  
  const LOCAL_COMMON_FOODS = [
    // --- Ovoce ---
    { name: "Jablko (čerstvé)", calories: 52, protein: 0.3, carbs: 14, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Banán (čerstvý)", calories: 89, protein: 1.1, carbs: 23, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Pomeranč (čerstvý)", calories: 47, protein: 0.9, carbs: 12, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Mandarinka (čerstvá)", calories: 53, protein: 0.8, carbs: 13.3, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Jahody (čerstvé)", calories: 32, protein: 0.7, carbs: 7.7, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Borůvky (čerstvé)", calories: 57, protein: 0.7, carbs: 14, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Maliny (čerstvé)", calories: 52, protein: 1.2, carbs: 12, fat: 0.7, amount: "100g", baseUnit: "g" },
    { name: "Hroznové víno", calories: 69, protein: 0.7, carbs: 18, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Broskev (čerstvá)", calories: 39, protein: 0.9, carbs: 10, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Meruňka (čerstvá)", calories: 48, protein: 1.4, carbs: 11, fat: 0.4, amount: "100g", baseUnit: "g" },
    { name: "Švestka (čerstvá)", calories: 46, protein: 0.7, carbs: 11.4, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Citron (čerstvý)", calories: 29, protein: 1.1, carbs: 9, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Avokádo (čerstvé)", calories: 160, protein: 2, carbs: 8.5, fat: 14.7, amount: "100g", baseUnit: "g" },
    { name: "Hruška (čerstvá)", calories: 57, protein: 0.4, carbs: 15, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Kiwi (čerstvé)", calories: 61, protein: 1.1, carbs: 15, fat: 0.5, amount: "100g", baseUnit: "g" },
    { name: "Meloun vodní", calories: 30, protein: 0.6, carbs: 8, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Grapefruit", calories: 42, protein: 0.8, carbs: 11, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Ananas (čerstvý)", calories: 50, protein: 0.5, carbs: 13, fat: 0.1, amount: "100g", baseUnit: "g" },

    // --- Zelenina ---
    { name: "Okurka hadová (čerstvá)", calories: 15, protein: 0.7, carbs: 2.6, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Rajče (čerstvé)", calories: 18, protein: 0.9, carbs: 3.9, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Paprika červená (čerstvá)", calories: 31, protein: 1, carbs: 6, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Paprika zelená (čerstvá)", calories: 20, protein: 0.9, carbs: 4.6, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Paprika žlutá (čerstvá)", calories: 27, protein: 1, carbs: 6.3, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Ledový salát", calories: 14, protein: 0.9, carbs: 3, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Špenát čerstvý", calories: 23, protein: 2.9, carbs: 3.6, fat: 0.4, amount: "100g", baseUnit: "g" },
    { name: "Mrkev (čerstvá)", calories: 41, protein: 0.9, carbs: 9.6, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Brokolice (syrová)", calories: 34, protein: 2.8, carbs: 7, fat: 0.4, amount: "100g", baseUnit: "g" },
    { name: "Květák (syrový)", calories: 25, protein: 1.9, carbs: 5, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Cibule (čerstvá)", calories: 40, protein: 1.1, carbs: 9.3, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Česnek", calories: 149, protein: 6.4, carbs: 33, fat: 0.5, amount: "100g", baseUnit: "g" },
    { name: "Cuketa (čerstvá)", calories: 17, protein: 1.2, carbs: 3.1, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Lilek (čerstvý)", calories: 25, protein: 1, carbs: 6, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Celer řapíkatý", calories: 16, protein: 0.7, carbs: 3, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Celer kořenový", calories: 42, protein: 1.5, carbs: 9, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Hrášek (zelený, čerstvý/mražený)", calories: 81, protein: 5.4, carbs: 14.5, fat: 0.4, amount: "100g", baseUnit: "g" },
    { name: "Kukuřice sladká (konzerva)", calories: 86, protein: 3.2, carbs: 19, fat: 1.2, amount: "100g", baseUnit: "g" },
    { name: "Ředkvičky", calories: 16, protein: 0.7, carbs: 3.4, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Zelí hlávkové bílé", calories: 25, protein: 1.3, carbs: 5.8, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Zelí kysané (bez nálevu)", calories: 19, protein: 0.9, carbs: 4.3, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Žampiony čerstvé", calories: 22, protein: 3.1, carbs: 3.3, fat: 0.3, amount: "100g", baseUnit: "g" },

    // --- Maso a Drůbež ---
    { name: "Kuřecí prsa (syrová)", calories: 120, protein: 22.5, carbs: 0, fat: 2.6, amount: "100g", baseUnit: "g" },
    { name: "Kuřecí prsa (vařená/pečená)", calories: 165, protein: 31, carbs: 0, fat: 3.6, amount: "100g", baseUnit: "g" },
    { name: "Kuřecí stehno bez kůže (pečené)", calories: 184, protein: 24, carbs: 0, fat: 9, amount: "100g", baseUnit: "g" },
    { name: "Kuřecí stehno s kůží (pečené)", calories: 232, protein: 23, carbs: 0, fat: 15, amount: "100g", baseUnit: "g" },
    { name: "Hovězí maso zadní (syrové)", calories: 134, protein: 21, carbs: 0, fat: 5.5, amount: "100g", baseUnit: "g" },
    { name: "Hovězí maso mleté (10% tuku, syrové)", calories: 176, protein: 20, carbs: 0, fat: 10, amount: "100g", baseUnit: "g" },
    { name: "Hovězí maso mleté (20% tuku, syrové)", calories: 254, protein: 17, carbs: 0, fat: 20, amount: "100g", baseUnit: "g" },
    { name: "Hovězí svíčková (syrová)", calories: 143, protein: 21.5, carbs: 0, fat: 6, amount: "100g", baseUnit: "g" },
    { name: "Vepřová panenka (syrová)", calories: 120, protein: 21, carbs: 0, fat: 4, amount: "100g", baseUnit: "g" },
    { name: "Vepřová kýta (syrová)", calories: 125, protein: 21, carbs: 0, fat: 4.5, amount: "100g", baseUnit: "g" },
    { name: "Vepřová krkovice (syrová)", calories: 196, protein: 18.5, carbs: 0, fat: 13.5, amount: "100g", baseUnit: "g" },
    { name: "Krůtí prsa (syrová)", calories: 110, protein: 24, carbs: 0, fat: 1.5, amount: "100g", baseUnit: "g" },
    { name: "Krůtí prsa (pečená)", calories: 135, protein: 30, carbs: 0, fat: 1.8, amount: "100g", baseUnit: "g" },
    { name: "Kachní prsa bez kůže (syrová)", calories: 125, protein: 20, carbs: 0, fat: 5, amount: "100g", baseUnit: "g" },

    // --- Ryby a Mořské plody ---
    { name: "Losos filet (čerstvý, syrový)", calories: 208, protein: 20, carbs: 0, fat: 13, amount: "100g", baseUnit: "g" },
    { name: "Tuňák ve vlastní šťávě (konzerva)", calories: 116, protein: 26, carbs: 0, fat: 1, amount: "100g", baseUnit: "g" },
    { name: "Tuňák v oleji (konzerva)", calories: 198, protein: 24, carbs: 0, fat: 11, amount: "100g", baseUnit: "g" },
    { name: "Treska obecná filet (syrová)", calories: 82, protein: 18, carbs: 0, fat: 0.7, amount: "100g", baseUnit: "g" },
    { name: "Pstruh duhový filet (syrový)", calories: 141, protein: 20, carbs: 0, fat: 6.2, amount: "100g", baseUnit: "g" },
    { name: "Makrela uzená", calories: 262, protein: 20.5, carbs: 0, fat: 20, amount: "100g", baseUnit: "g" },
    { name: "Krevety (vařené)", calories: 99, protein: 24, carbs: 0.2, fat: 0.3, amount: "100g", baseUnit: "g" },

    // --- Šunky a Uzeniny ---
    { name: "Šunka nejvyšší jakosti (vepřová)", calories: 110, protein: 19, carbs: 1, fat: 3, amount: "100g", baseUnit: "g" },
    { name: "Šunka výběrová (vepřová)", calories: 115, protein: 18, carbs: 1, fat: 4.5, amount: "100g", baseUnit: "g" },
    { name: "Šunka nejvyšší jakosti (kuřecí/krůtí)", calories: 98, protein: 19, carbs: 1, fat: 2, amount: "100g", baseUnit: "g" },
    { name: "Párek kuřecí standardní", calories: 230, protein: 11, carbs: 3, fat: 19, amount: "100g", baseUnit: "g" },
    { name: "Vepřový párek výběrový", calories: 280, protein: 13, carbs: 1.5, fat: 25, amount: "100g", baseUnit: "g" },
    { name: "Slanina (anglická slanina)", calories: 320, protein: 16, carbs: 1, fat: 28, amount: "100g", baseUnit: "g" },

    // --- Vejce ---
    { name: "Vejce (slepičí, vařené)", calories: 155, protein: 13, carbs: 1.1, fat: 11, amount: "100g", baseUnit: "g" },
    { name: "Vejce (slepičí, 1 kus ~ 50g)", calories: 78, protein: 6.5, carbs: 0.6, fat: 5.5, amount: "50g", baseUnit: "g" },
    { name: "Vaječný bílek (100g)", calories: 52, protein: 11, carbs: 0.7, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Vaječný bílek (1 kus ~ 33g)", calories: 17, protein: 3.6, carbs: 0.2, fat: 0.1, amount: "33g", baseUnit: "g" },
    { name: "Vaječný žloutek (100g)", calories: 322, protein: 16, carbs: 3.6, fat: 27, amount: "100g", baseUnit: "g" },

    // --- Mléčné výrobky ---
    { name: "Máslo (82% tuku)", calories: 717, protein: 0.8, carbs: 0.1, fat: 81, amount: "100g", baseUnit: "g" },
    { name: "Polotučné mléko (1.5% tuku)", calories: 47, protein: 3.3, carbs: 4.8, fat: 1.5, amount: "100ml", baseUnit: "ml" },
    { name: "Plnotučné mléko (3.5% tuku)", calories: 64, protein: 3.2, carbs: 4.7, fat: 3.5, amount: "100ml", baseUnit: "ml" },
    { name: "Odtučněné mléko (0.5% tuku)", calories: 35, protein: 3.4, carbs: 4.9, fat: 0.5, amount: "100ml", baseUnit: "ml" },
    { name: "Smetana na šlehání (31% tuku)", calories: 292, protein: 2.2, carbs: 3.2, fat: 31, amount: "100ml", baseUnit: "ml" },
    { name: "Smetana na vaření (12% tuku)", calories: 136, protein: 2.8, carbs: 4, fat: 12, amount: "100ml", baseUnit: "ml" },
    { name: "Tvaroh polotučný (ve vaničce)", calories: 104, protein: 11, carbs: 4, fat: 3.5, amount: "100g", baseUnit: "g" },
    { name: "Tvaroh odtučněný (ve vaničce)", calories: 68, protein: 12, carbs: 4, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Tvaroh tučný (ve vaničce)", calories: 141, protein: 9.5, carbs: 3.5, fat: 9, amount: "100g", baseUnit: "g" },
    { name: "Tvaroh měkký odtučněný (v alobalu)", calories: 68, protein: 12, carbs: 4, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Bílý jogurt Klasik (2.7% tuku)", calories: 62, protein: 4.2, carbs: 5.2, fat: 2.7, amount: "100g", baseUnit: "g" },
    { name: "Řecký jogurt 0% tuku", calories: 57, protein: 10, carbs: 3.6, fat: 0, amount: "100g", baseUnit: "g" },
    { name: "Řecký jogurt 5% tuku", calories: 95, protein: 9, carbs: 3.5, fat: 5, amount: "100g", baseUnit: "g" },
    { name: "Skyr bílý neochucený", calories: 60, protein: 11, carbs: 3.5, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Cottage sýr (bílý, ve smetaně)", calories: 98, protein: 11, carbs: 3, fat: 4.5, amount: "100g", baseUnit: "g" },
    { name: "Kefírové mléko nízkotučné", calories: 38, protein: 3.2, carbs: 4.4, fat: 0.8, amount: "100ml", baseUnit: "ml" },
    { name: "Kysaná smetana (15% tuku)", calories: 158, protein: 2.6, carbs: 3.8, fat: 15, amount: "100g", baseUnit: "g" },

    // --- Sýry ---
    { name: "Eidamský sýr 30% t.v.s.", calories: 270, protein: 30, carbs: 1.5, fat: 15, amount: "100g", baseUnit: "g" },
    { name: "Eidamský sýr 45% t.v.s.", calories: 340, protein: 26, carbs: 1.5, fat: 25, amount: "100g", baseUnit: "g" },
    { name: "Sýr Gouda 48% t.v.s.", calories: 356, protein: 23, carbs: 0, fat: 29, amount: "100g", baseUnit: "g" },
    { name: "Mozzarella (125g standard)", calories: 247, protein: 18, carbs: 1, fat: 19, amount: "125g", baseUnit: "g" },
    { name: "Mozzarella light (125g)", calories: 165, protein: 20, carbs: 1, fat: 9, amount: "125g", baseUnit: "g" },
    { name: "Hermelín standard (100g)", calories: 320, protein: 19, carbs: 1, fat: 27, amount: "100g", baseUnit: "g" },
    { name: "Olomoucké tvarůžky", calories: 127, protein: 28, carbs: 1, fat: 0.5, amount: "100g", baseUnit: "g" },
    { name: "Lučina (čerstvý sýr)", calories: 280, protein: 6, carbs: 2.5, fat: 27, amount: "100g", baseUnit: "g" },
    { name: "Žervé Klasik", calories: 230, protein: 8, carbs: 3, fat: 20, amount: "100g", baseUnit: "g" },
    { name: "Parmazán (Grana Padano)", calories: 398, protein: 33, carbs: 0, fat: 29, amount: "100g", baseUnit: "g" },

    // --- Přílohy, Obiloviny a Pečivo ---
    { name: "Rýže basmati (vařená)", calories: 130, protein: 2.7, carbs: 28, fat: 0.3, amount: "100g", baseUnit: "g" },
    { name: "Rýže basmati (suchý stav)", calories: 350, protein: 7.5, carbs: 77, fat: 1, amount: "100g", baseUnit: "g" },
    { name: "Rýže jasmínová (vařená)", calories: 128, protein: 2.5, carbs: 28, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Brambory (vařené bez slupky)", calories: 87, protein: 1.9, carbs: 20, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Brambory (pečené s olejem)", calories: 140, protein: 2.2, carbs: 21, fat: 5, amount: "100g", baseUnit: "g" },
    { name: "Batáty (sladké brambory, vařené)", calories: 86, protein: 1.6, carbs: 20, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Těstoviny pšeničné standard (suchý stav)", calories: 360, protein: 12.5, carbs: 72, fat: 1.5, amount: "100g", baseUnit: "g" },
    { name: "Těstoviny pšeničné standard (vařené)", calories: 158, protein: 5.8, carbs: 31, fat: 0.9, amount: "100g", baseUnit: "g" },
    { name: "Těstoviny celozrnné (suchý stav)", calories: 345, protein: 13, carbs: 67, fat: 2.2, amount: "100g", baseUnit: "g" },
    { name: "Ovesné vločky jemné", calories: 372, protein: 13, carbs: 59, fat: 7, amount: "100g", baseUnit: "g" },
    { name: "Rohlík bílý standardní (1 ks ~ 43g)", calories: 135, protein: 4, carbs: 25.5, fat: 1.5, amount: "43g", baseUnit: "g" },
    { name: "Rohlík celozrnný (1 ks ~ 50g)", calories: 145, protein: 5.2, carbs: 26, fat: 1.8, amount: "50g", baseUnit: "g" },
    { name: "Chléb Šumava pšenično-žitný", calories: 247, protein: 7.2, carbs: 50, fat: 1.2, amount: "100g", baseUnit: "g" },
    { name: "Chléb celozrnný tmavý žitný", calories: 218, protein: 6.5, carbs: 41, fat: 1.5, amount: "100g", baseUnit: "g" },
    { name: "Toustový chléb světlý", calories: 260, protein: 8, carbs: 50, fat: 2.5, amount: "100g", baseUnit: "g" },
    { name: "Toustový chléb máslový", calories: 275, protein: 8, carbs: 49, fat: 4.8, amount: "100g", baseUnit: "g" },
    { name: "Kuskus (suchý stav)", calories: 356, protein: 12.8, carbs: 72, fat: 1.1, amount: "100g", baseUnit: "g" },
    { name: "Kuskus (vařený)", calories: 112, protein: 3.8, carbs: 23, fat: 0.2, amount: "100g", baseUnit: "g" },
    { name: "Bulgur (suchý stav)", calories: 342, protein: 12, carbs: 63, fat: 1.3, amount: "100g", baseUnit: "g" },
    { name: "Quinoa (suchý stav)", calories: 368, protein: 14, carbs: 64, fat: 6, amount: "100g", baseUnit: "g" },
    { name: "Pohanka loupaná (suchý stav)", calories: 343, protein: 12, carbs: 70, fat: 3.4, amount: "100g", baseUnit: "g" },
    { name: "Rýžové chlebíčky racio natural", calories: 380, protein: 8, carbs: 80, fat: 3, amount: "100g", baseUnit: "g" },
    { name: "Knäckebrot žitný", calories: 330, protein: 10, carbs: 62, fat: 1.5, amount: "100g", baseUnit: "g" },

    // --- Luštěniny ---
    { name: "Čočka hnědá (suchý stav)", calories: 343, protein: 24, carbs: 54, fat: 1.5, amount: "100g", baseUnit: "g" },
    { name: "Čočka červená loupaná (suchý stav)", calories: 350, protein: 25, carbs: 53, fat: 1.2, amount: "100g", baseUnit: "g" },
    { name: "Cizrna (suchý stav)", calories: 364, protein: 19, carbs: 57, fat: 6, amount: "100g", baseUnit: "g" },
    { name: "Fazole bílé (konzerva)", calories: 95, protein: 6, carbs: 15, fat: 0.5, amount: "100g", baseUnit: "g" },

    // --- Ořechy, Semínka a Oleje ---
    { name: "Mandle (přírodní)", calories: 579, protein: 21, carbs: 22, fat: 49, amount: "100g", baseUnit: "g" },
    { name: "Vlašské ořechy", calories: 654, protein: 15, carbs: 14, fat: 65, amount: "100g", baseUnit: "g" },
    { name: "Kešu ořechy (nepražené)", calories: 553, protein: 18, carbs: 30, fat: 44, amount: "100g", baseUnit: "g" },
    { name: "Arašídy (pražené, nesolené)", calories: 567, protein: 25.8, carbs: 16, fat: 49, amount: "100g", baseUnit: "g" },
    { name: "Chia semínka", calories: 486, protein: 16.5, carbs: 30.7, fat: 30.7, amount: "100g", baseUnit: "g" },
    { name: "Lněná semínka", calories: 534, protein: 18.3, carbs: 29, fat: 42, amount: "100g", baseUnit: "g" },
    { name: "Slunečnicová semínka loupaná", calories: 584, protein: 20.8, carbs: 20, fat: 51, amount: "100g", baseUnit: "g" },
    { name: "Dýňová semínka loupaná", calories: 559, protein: 30, carbs: 10.7, fat: 49, amount: "100g", baseUnit: "g" },
    { name: "Arašídové máslo (100% arašídy)", calories: 588, protein: 25, carbs: 13, fat: 50, amount: "100g", baseUnit: "g" },
    { name: "Olivový olej extra panenský", calories: 884, protein: 0, carbs: 0, fat: 100, amount: "100g", baseUnit: "g" },
    { name: "Olej řepkový", calories: 884, protein: 0, carbs: 0, fat: 100, amount: "100g", baseUnit: "g" },
    { name: "Olej slunečnicový", calories: 884, protein: 0, carbs: 0, fat: 100, amount: "100g", baseUnit: "g" },
    { name: "Kokosový olej", calories: 862, protein: 0, carbs: 0, fat: 100, amount: "100g", baseUnit: "g" },
    { name: "Vepřové sádlo", calories: 900, protein: 0, carbs: 0, fat: 100, amount: "100g", baseUnit: "g" },

    // --- Sladidla, Dochucovadla a Ostatní ---
    { name: "Med včelí", calories: 304, protein: 0.3, carbs: 82, fat: 0, amount: "100g", baseUnit: "g" },
    { name: "Med včelí (1 čajová lžička ~ 9g)", calories: 27, protein: 0, carbs: 7.4, fat: 0, amount: "9g", baseUnit: "g" },
    { name: "Cukr bílý krupice", calories: 400, protein: 0, carbs: 100, fat: 0, amount: "100g", baseUnit: "g" },
    { name: "Džem ovocný jahoda", calories: 250, protein: 0.5, carbs: 60, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Javorový sirup", calories: 260, protein: 0, carbs: 67, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Whey Protein 80% (syrovátkový protein)", calories: 390, protein: 80, carbs: 6, fat: 5, amount: "100g", baseUnit: "g" },
    { name: "Kečup sladký", calories: 102, protein: 1.5, carbs: 23, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Hořčice plnotučná", calories: 95, protein: 4.6, carbs: 6, fat: 5.5, amount: "100g", baseUnit: "g" },
    { name: "Majonéza standard (70% tuku)", calories: 680, protein: 1, carbs: 3, fat: 74, amount: "100g", baseUnit: "g" },
    { name: "Tatarská omáčka", calories: 460, protein: 1, carbs: 5, fat: 49, amount: "100g", baseUnit: "g" },
    { name: "Sójová omáčka", calories: 60, protein: 9, carbs: 6, fat: 0.1, amount: "100g", baseUnit: "g" },
    { name: "Droždí sušené", calories: 325, protein: 40, carbs: 35, fat: 5, amount: "100g", baseUnit: "g" },

    // --- Nápoje ---
    { name: "Voda kohoutková/balená", calories: 0, protein: 0, carbs: 0, fat: 0, amount: "100ml", baseUnit: "ml" },
    { name: "Káva černá (bez mléka a cukru)", calories: 2, protein: 0.1, carbs: 0, fat: 0, amount: "100ml", baseUnit: "ml" },
    { name: "Čaj ovocný / zelený / černý (neslazený)", calories: 1, protein: 0, carbs: 0.2, fat: 0, amount: "100ml", baseUnit: "ml" },
    { name: "Coca-Cola / Pepsi standard", calories: 42, protein: 0, carbs: 10.6, fat: 0, amount: "100ml", baseUnit: "ml" },
    { name: "Coca-Cola Zero / Pepsi Max", calories: 0.3, protein: 0, carbs: 0, fat: 0, amount: "100ml", baseUnit: "ml" },
    { name: "Pivo světlé výčepní (10°)", calories: 37, protein: 0.3, carbs: 3.1, fat: 0, amount: "100ml", baseUnit: "ml" },
    { name: "Pivo světlý ležák (12°)", calories: 44, protein: 0.4, carbs: 3.8, fat: 0, amount: "100ml", baseUnit: "ml" },
    { name: "Birell nealkoholické pivo světlé", calories: 21, protein: 0.2, carbs: 4.7, fat: 0, amount: "100ml", baseUnit: "ml" },
    { name: "Víno bílé suché", calories: 73, protein: 0.1, carbs: 2, fat: 0, amount: "100ml", baseUnit: "ml" },
    { name: "Víno červené suché", calories: 79, protein: 0.1, carbs: 2.6, fat: 0, amount: "100ml", baseUnit: "ml" }
  ];

  if (btnDbSearch && inputDbSearch && dbResultsContainer) {
    let activeSearchController = null;
    let currentLocalMatches = [];

    const debounce = (func, wait) => {
      let timeout;
      return (...args) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => func(...args), wait);
      };
    };

    const removeDiacritics = (str) => {
      return str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    };

    const addFoodItemDirectly = (product) => {
      const categorySelect = document.getElementById('input-food-category');
      const categoryStr = categorySelect ? categorySelect.value : 'Breakfast';
      
      const todayStr = getActiveDateString();
      if (!appState.logs[todayStr]) {
        appState.logs[todayStr] = [];
      }

      const now = new Date();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

      appState.logs[todayStr].push({
        id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
        time: timeStr,
        name: product.name,
        amount: product.amount || '100g',
        calories: Math.round(Number(product.calories || 0)),
        protein: Math.round(Number(product.protein || 0) * 10) / 10,
        carbs: Math.round(Number(product.carbs || 0) * 10) / 10,
        fat: Math.round(Number(product.fat || 0) * 10) / 10,
        category: categoryStr
      });
      
      saveState();
      showToast(`Přidáno: ${product.name} (${product.amount || '100g'}) ➕`);
    };

    const renderSearchResults = (localItems, apiItems, showApiError = false) => {
      dbResultsContainer.innerHTML = '';
      
      if (localItems.length === 0 && apiItems.length === 0) {
        if (showApiError) {
          dbResultsContainer.innerHTML = `<div style="padding:16px; text-align:center; color:var(--color-danger); font-size:14px;">Chyba při komunikaci s online databází.</div>`;
        } else {
          dbResultsContainer.innerHTML = `<div style="padding:16px; text-align:center; color:var(--text-secondary); font-size:14px;">Nebyly nalezeny žádné potraviny.</div>`;
        }
        return;
      }
      
      // Render local items
      if (localItems.length > 0) {
        localItems.forEach(p => {
          const item = document.createElement('div');
          item.className = 'search-result-item';
          item.style.borderLeft = '3px solid var(--color-primary)';
          item.innerHTML = `
            <div class="search-result-info">
              <span class="search-result-title" style="font-weight:700;">⭐ ${p.name}</span>
              <span class="search-result-details">${p.calories} kcal • B:${p.protein}g S:${p.carbs}g T:${p.fat}g (na ${p.amount || '100g'})</span>
            </div>
            <button type="button" class="btn-quick-add-food" title="Rychlé přidání">+</button>
          `;
          item.addEventListener('click', () => {
            prefillManualFoodForm(p);
            dbResultsContainer.style.display = 'none';
            inputDbSearch.value = '';
          });
          const quickAddBtn = item.querySelector('.btn-quick-add-food');
          if (quickAddBtn) {
            quickAddBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              addFoodItemDirectly(p);
            });
          }
          dbResultsContainer.appendChild(item);
        });
      }
      
      // Render API items
      if (apiItems.length > 0) {
        const localNames = new Set(localItems.map(l => removeDiacritics(l.name)));
        const uniqueApi = apiItems.filter(a => !localNames.has(removeDiacritics(a.name)));
        
        if (uniqueApi.length > 0) {
          if (localItems.length > 0) {
            const divider = document.createElement('div');
            divider.style.padding = '8px 16px 4px';
            divider.style.fontSize = '11px';
            divider.style.fontWeight = '700';
            divider.style.color = 'var(--text-muted)';
            divider.style.textTransform = 'uppercase';
            divider.style.letterSpacing = '0.5px';
            divider.innerText = "Další výsledky z databáze";
            dbResultsContainer.appendChild(divider);
          }
          
          uniqueApi.forEach(p => {
            const item = document.createElement('div');
            item.className = 'search-result-item';
            item.innerHTML = `
              <div class="search-result-info">
                <span class="search-result-title">${p.name}</span>
                <span class="search-result-details">${p.calories} kcal • B:${p.protein}g S:${p.carbs}g T:${p.fat}g (na ${p.amount || '100g'})</span>
              </div>
              <button type="button" class="btn-quick-add-food" title="Rychlé přidání">+</button>
            `;
            item.addEventListener('click', () => {
              prefillManualFoodForm(p);
              dbResultsContainer.style.display = 'none';
              inputDbSearch.value = '';
            });
            const quickAddBtn = item.querySelector('.btn-quick-add-food');
            if (quickAddBtn) {
              quickAddBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                addFoodItemDirectly(p);
              });
            }
            dbResultsContainer.appendChild(item);
          });
        }
      }
    };

    const performSearch = async (query, forceImmediate = false) => {
      const trimmed = query.trim();
      if (!trimmed) {
        dbResultsContainer.style.display = 'none';
        dbResultsContainer.innerHTML = '';
        currentLocalMatches = [];
        return;
      }
      
      const normQuery = removeDiacritics(trimmed);
      currentLocalMatches = LOCAL_COMMON_FOODS.filter(item => 
        removeDiacritics(item.name).includes(normQuery)
      );
      
      // Instantly show local results
      renderSearchResults(currentLocalMatches, []);
      dbResultsContainer.style.display = 'block';
      
      if (trimmed.length < 2) {
        return;
      }
      
      // Abort active fetch if any
      if (activeSearchController) {
        activeSearchController.abort();
      }
      activeSearchController = new AbortController();
      const { signal } = activeSearchController;
      
      if (!forceImmediate) {
        btnDbSearch.innerText = "Hledám...";
      } else {
        btnDbSearch.disabled = true;
        btnDbSearch.innerText = "Hledám...";
      }
      
      try {
        const products = await searchFoodDatabase(trimmed, signal);
        renderSearchResults(currentLocalMatches, products, false);
      } catch (err) {
        if (err.name === 'AbortError') return;
        console.error('API Error:', err);
        // Only show error if we have ZERO local matches
        renderSearchResults(currentLocalMatches, [], currentLocalMatches.length === 0);
      } finally {
        btnDbSearch.disabled = false;
        btnDbSearch.innerText = "Hledat";
      }
    };

    const debouncedSearch = debounce((q) => performSearch(q, false), 300);

    inputDbSearch.addEventListener('input', (e) => {
      const q = e.target.value;
      debouncedSearch(q);
    });

    const showFavorites = () => {
      const q = inputDbSearch.value.trim();
      if (q) return;

      dbResultsContainer.innerHTML = '';
      const favorites = appState.favorites || [];
      if (favorites.length === 0) {
        dbResultsContainer.innerHTML = `<div style="padding:16px; text-align:center; color:var(--text-3); font-size:13px;">Zatím nemáš žádné oblíbené potraviny. Přidej je pomocí "•••" u jídla na přehledu.</div>`;
      } else {
        favorites.forEach(p => {
          const item = document.createElement('div');
          item.className = 'search-result-item';
          item.style.borderLeft = '3px solid var(--ios-orange)';
          item.innerHTML = `
            <div class="search-result-info">
              <span class="search-result-title" style="font-weight:700;">⭐ ${p.name}</span>
              <span class="search-result-details">${p.calories} kcal • B:${p.protein}g S:${p.carbs}g T:${p.fat}g (na ${p.amount || '100g'})</span>
            </div>
            <button type="button" class="btn-quick-add-food" title="Rychlé přidání">+</button>
          `;
          item.addEventListener('click', () => {
            prefillManualFoodForm(p);
            dbResultsContainer.style.display = 'none';
            inputDbSearch.value = '';
          });
          const quickAddBtn = item.querySelector('.btn-quick-add-food');
          if (quickAddBtn) {
            quickAddBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              addFoodItemDirectly(p);
            });
          }
          dbResultsContainer.appendChild(item);
        });
      }
      dbResultsContainer.style.display = 'block';
    };

    inputDbSearch.addEventListener('focus', showFavorites);
    inputDbSearch.addEventListener('click', showFavorites);

    const handleImmediateSearch = () => {
      const q = inputDbSearch.value;
      performSearch(q, true);
    };

    btnDbSearch.addEventListener('click', handleImmediateSearch);
    inputDbSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleImmediateSearch();
      }
    });
    
    // Hide results when clicking outside
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#input-db-search') && !e.target.closest('#btn-db-search') && !e.target.closest('#db-search-results')) {
        dbResultsContainer.style.display = 'none';
      }
    });
  }
}

function initWizard() {
  // Category Wizard Buttons
  const categoryWizardBtns = document.querySelectorAll('.category-wizard-btn');
  categoryWizardBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const categoryId = btn.getAttribute('data-category');
      setWizardCategory(categoryId);
      showWizardStep(2);
    });
  });

  // Wizard Back Button
  const btnWizardBack = document.getElementById('btn-wizard-back');
  if (btnWizardBack) {
    btnWizardBack.addEventListener('click', () => {
      showWizardStep(1);
    });
  }

  // Wizard Barcode Scanner Button
  const btnWizardScanBarcode = document.getElementById('btn-wizard-scan-barcode');
  if (btnWizardScanBarcode) {
    btnWizardScanBarcode.addEventListener('click', () => {
      startBarcodeScanner();
    });
  }
}

// ==========================================================================
// FOOD ACTIONS & COLLAPSE HELPERS
// ==========================================================================

function toggleCategoryCollapse(categoryId) {
  if (!appState.collapsedCats) {
    appState.collapsedCats = {};
  }
  appState.collapsedCats[categoryId] = !appState.collapsedCats[categoryId];
  saveState();
  renderDashboard();
}

function openItemActionsSheet(item) {
  window.activeActionItem = item;
  
  const titleEl = document.getElementById('action-sheet-title');
  if (titleEl) {
    titleEl.innerText = `${item.name} (${item.amount || '100g'})`;
  }
  
  const sheet = document.getElementById('item-actions-sheet');
  if (sheet) {
    sheet.classList.add('active');
  }
}

function closeItemActionsSheet() {
  const sheet = document.getElementById('item-actions-sheet');
  if (sheet) {
    sheet.classList.remove('active');
  }
  window.activeActionItem = null;
}

function updateCombineFloatingBar() {
  const bar = document.getElementById('combine-floating-bar');
  const countSpan = document.getElementById('combine-count');
  if (bar && countSpan) {
    const count = window.combineSelectedIds ? window.combineSelectedIds.size : 0;
    countSpan.innerText = count;
    if (window.combineModeActive) {
      bar.style.display = 'flex';
    } else {
      bar.style.display = 'none';
    }
  }
}

function initItemActionsHandlers() {
  const sheet = document.getElementById('item-actions-sheet');
  const btnActCombine = document.getElementById('btn-act-combine');
  const btnActCopy = document.getElementById('btn-act-copy');
  const btnActMove = document.getElementById('btn-act-move');
  const btnActFavorite = document.getElementById('btn-act-favorite');
  const btnActDelete = document.getElementById('btn-act-delete');
  const btnActCancel = document.getElementById('btn-act-cancel');
  
  const copyMoveModal = document.getElementById('copy-move-modal');
  const btnCloseCopyMove = document.getElementById('btn-close-copy-move');
  const btnSaveCopyMove = document.getElementById('btn-save-copy-move');
  const copyMoveDate = document.getElementById('copy-move-date');
  const copyMoveCategory = document.getElementById('copy-move-category');
  
  const btnCombineCancel = document.getElementById('btn-combine-cancel');
  const btnCombineSubmit = document.getElementById('btn-combine-submit');

  // Event delegation for all food list interactions
  const foodListContainer = document.getElementById('meals-list-container');
  if (foodListContainer) {
    foodListContainer.addEventListener('click', (e) => {
      // 1. Actions button click (circle / chevron)
      const actionBtn = e.target.closest('.btn-item-actions');
      if (actionBtn) {
        e.stopPropagation();
        const foodId = actionBtn.getAttribute('data-id');
        const todayStr = getActiveDateString();
        const logs = appState.logs[todayStr] || [];
        const item = logs.find(i => i.id === foodId);
        if (item) {
          openItemActionsSheet(item);
        }
        return;
      }
      
      // 2. Combine checkmark click or item click in combine mode
      if (window.combineModeActive) {
        const subItem = e.target.closest('.meal-sub-item');
        if (subItem) {
          const checkbox = subItem.querySelector('.combine-checkbox');
          if (checkbox) {
            const foodId = checkbox.getAttribute('data-id');
            const isSel = checkbox.classList.toggle('checked');
            if (isSel) {
              window.combineSelectedIds.add(foodId);
            } else {
              window.combineSelectedIds.delete(foodId);
            }
            updateCombineFloatingBar();
          }
        }
        return;
      }
      
      // 3. Edit amount click (meal sub details)
      const subDetails = e.target.closest('.meal-sub-details');
      if (subDetails) {
        const foodId = subDetails.getAttribute('data-id');
        const todayStr = getActiveDateString();
        const logs = appState.logs[todayStr] || [];
        const item = logs.find(i => i.id === foodId);
        if (!item) return;
        
        showAmountDialog(`Upravit množství: ${item.name}`, item.amount || '100g', (newAmountStr) => {
          const oldParsed = parseQuantity(item.amount || '100g');
          const newParsed = parseQuantity(newAmountStr, oldParsed.unit);
          if (oldParsed.value > 0 && newParsed.value >= 0) {
            const ratio = newParsed.value / oldParsed.value;
            item.amount = newAmountStr.trim();
            if (item.original && item.leftovers && item.leftovers.length) {
              const scale = (m) => {
                m.calories = Math.round(m.calories * ratio);
                m.protein = Math.round(m.protein * ratio * 10) / 10;
                m.carbs = Math.round(m.carbs * ratio * 10) / 10;
                m.fat = Math.round(m.fat * ratio * 10) / 10;
              };
              scale(item.original);
              item.leftovers.forEach(scale);
              recomputeItemNet(item);
            } else {
              item.calories = Math.round(item.calories * ratio);
              item.protein = Math.round(item.protein * ratio * 10) / 10;
              item.carbs = Math.round(item.carbs * ratio * 10) / 10;
              item.fat = Math.round(item.fat * ratio * 10) / 10;
            }
            saveState();
            renderDashboard();
            showToast('Množství upraveno ✏️');
          } else {
            showToast('Neplatné množství');
          }
        });
        return;
      }
    });
  }

  // Cancel action sheet
  if (btnActCancel) {
    btnActCancel.addEventListener('click', closeItemActionsSheet);
  }
  
  // Close action sheet when clicking on overlay background
  if (sheet) {
    sheet.addEventListener('click', (e) => {
      if (e.target === sheet) {
        closeItemActionsSheet();
      }
    });
  }

  // Delete item from action sheet
  if (btnActDelete) {
    btnActDelete.addEventListener('click', () => {
      if (window.activeActionItem) {
        deleteFoodItem(window.activeActionItem.id);
        closeItemActionsSheet();
      }
    });
  }

  // Favorite item from action sheet
  if (btnActFavorite) {
    btnActFavorite.addEventListener('click', () => {
      const item = window.activeActionItem;
      if (!item) return;
      
      if (!appState.favorites) {
        appState.favorites = [];
      }
      
      const exists = appState.favorites.some(f => f.name.toLowerCase() === item.name.toLowerCase());
      if (exists) {
        showToast(`"${item.name}" již je v oblíbených! ⭐`);
        closeItemActionsSheet();
        return;
      }
      
      appState.favorites.push({
        name: item.name,
        calories: item.calories,
        protein: item.protein,
        carbs: item.carbs,
        fat: item.fat,
        amount: item.amount || '100g'
      });
      
      saveState();
      showToast(`Přidáno do oblíbených! ⭐`);
      closeItemActionsSheet();
    });
  }

  // Copy item from action sheet
  if (btnActCopy) {
    btnActCopy.addEventListener('click', () => {
      const item = window.activeActionItem;
      if (!item) return;
      window.copyMoveActionType = 'copy';
      window.copyMoveItem = item; // preserve before the sheet clears activeActionItem
      closeItemActionsSheet();

      // Open copy/move modal
      if (copyMoveModal) {
        const titleEl = document.getElementById('copy-move-modal-title');
        if (titleEl) titleEl.innerText = 'Zkopírovat jídlo';

        // Prefill date/category
        if (copyMoveDate) copyMoveDate.value = getActiveDateString();
        if (copyMoveCategory) copyMoveCategory.value = getFoodCategory(item) || 'Breakfast';

        copyMoveModal.classList.add('active');
      }
    });
  }

  // Move item from action sheet
  if (btnActMove) {
    btnActMove.addEventListener('click', () => {
      const item = window.activeActionItem;
      if (!item) return;
      window.copyMoveActionType = 'move';
      window.copyMoveItem = item; // preserve before the sheet clears activeActionItem
      closeItemActionsSheet();

      // Open copy/move modal
      if (copyMoveModal) {
        const titleEl = document.getElementById('copy-move-modal-title');
        if (titleEl) titleEl.innerText = 'Přemístit na jiný den';

        // Prefill date/category
        if (copyMoveDate) copyMoveDate.value = getActiveDateString();
        if (copyMoveCategory) copyMoveCategory.value = getFoodCategory(item) || 'Breakfast';

        copyMoveModal.classList.add('active');
      }
    });
  }

  // Close copy/move modal
  if (btnCloseCopyMove) {
    btnCloseCopyMove.addEventListener('click', () => {
      if (copyMoveModal) copyMoveModal.classList.remove('active');
    });
  }
  
  if (copyMoveModal) {
    copyMoveModal.addEventListener('click', (e) => {
      if (e.target === copyMoveModal) {
        copyMoveModal.classList.remove('active');
      }
    });
  }

  // Confirm copy/move
  if (btnSaveCopyMove) {
    btnSaveCopyMove.addEventListener('click', () => {
      const item = window.copyMoveItem;
      if (!item) return;

      const targetDate = copyMoveDate.value;
      const targetCategory = copyMoveCategory.value;
      
      if (!targetDate) {
        alert("Zadej datum.");
        return;
      }
      
      if (window.copyMoveActionType === 'copy') {
        // Clone item
        const newItem = {
          ...item,
          id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
          category: targetCategory
        };
        
        if (!appState.logs[targetDate]) {
          appState.logs[targetDate] = [];
        }
        appState.logs[targetDate].push(newItem);
        
        saveState();
        showToast("Jídlo zkopírováno! 📋");
      } else if (window.copyMoveActionType === 'move') {
        // Find and remove original item from logs
        let originalDate = null;
        for (const dStr in appState.logs) {
          const idx = appState.logs[dStr].findIndex(i => i.id === item.id);
          if (idx !== -1) {
            originalDate = dStr;
            appState.logs[dStr].splice(idx, 1);
            break;
          }
        }
        
        // Update item category and push to target date logs
        item.category = targetCategory;
        if (!appState.logs[targetDate]) {
          appState.logs[targetDate] = [];
        }
        appState.logs[targetDate].push(item);
        
        saveState();
        showToast("Jídlo přemístěno! ➡️");
      }
      
      if (copyMoveModal) copyMoveModal.classList.remove('active');
      renderDashboard();
    });
  }

  // Combine food trigger from action sheet
  if (btnActCombine) {
    btnActCombine.addEventListener('click', () => {
      const item = window.activeActionItem;
      if (!item) return;
      
      closeItemActionsSheet();
      
      window.combineModeActive = true;
      window.combineSelectedIds = new Set();
      window.combineSelectedIds.add(item.id);
      
      renderDashboard();
      updateCombineFloatingBar();
    });
  }

  // Combine floating bar - Cancel
  if (btnCombineCancel) {
    btnCombineCancel.addEventListener('click', () => {
      window.combineModeActive = false;
      window.combineSelectedIds.clear();
      renderDashboard();
      updateCombineFloatingBar();
    });
  }

  // Combine floating bar - Submit
  if (btnCombineSubmit) {
    btnCombineSubmit.addEventListener('click', () => {
      const selectedIds = window.combineSelectedIds;
      if (!selectedIds || selectedIds.size < 2) {
        alert("Vyber alespoň 2 položky pro sloučení.");
        return;
      }
      
      const todayStr = getActiveDateString();
      const todayFood = appState.logs[todayStr] || [];
      const selectedFoods = todayFood.filter(f => selectedIds.has(f.id));
      
      if (selectedFoods.length === 0) return;
      
      // Prompt for name
      const defaultName = selectedFoods.map(f => f.name).join(" + ");
      let combinedName = prompt("Zadej název pro sloučené jídlo:", defaultName);
      if (combinedName === null) return; // cancelled
      combinedName = combinedName.trim() || "Sloučené jídlo";
      
      // Sum nutrients
      let totalCal = 0;
      let totalP = 0;
      let totalC = 0;
      let totalF = 0;
      let totalWeightG = 0;
      let totalWeightMl = 0;
      let hasMixedUnits = false;
      
      selectedFoods.forEach(food => {
        totalCal += Number(food.calories || 0);
        totalP += Number(food.protein || 0);
        totalC += Number(food.carbs || 0);
        totalF += Number(food.fat || 0);
        
        const parsed = parseQuantity(food.amount || '');
        if (parsed.value > 0) {
          if (parsed.unit === 'ml') {
            totalWeightMl += parsed.value;
          } else if (parsed.unit === 'g') {
            totalWeightG += parsed.value;
          } else {
            hasMixedUnits = true;
          }
        } else {
          hasMixedUnits = true;
        }
      });
      
      let combinedAmount = "";
      if (!hasMixedUnits) {
        if (totalWeightG > 0 && totalWeightMl === 0) {
          combinedAmount = `${Math.round(totalWeightG)}g`;
        } else if (totalWeightMl > 0 && totalWeightG === 0) {
          combinedAmount = `${Math.round(totalWeightMl)}ml`;
        } else {
          combinedAmount = "1 ks";
        }
      } else {
        combinedAmount = "1 ks";
      }
      
      const firstFood = selectedFoods[0];
      const categoryStr = getFoodCategory(firstFood);
      
      // Delete the original items from logs
      appState.logs[todayStr] = todayFood.filter(f => !selectedIds.has(f.id));
      
      // Add the combined item
      const now = new Date();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      
      appState.logs[todayStr].push({
        id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
        time: timeStr,
        name: combinedName,
        amount: combinedAmount,
        calories: Math.round(totalCal),
        protein: Math.round(totalP * 10) / 10,
        carbs: Math.round(totalC * 10) / 10,
        fat: Math.round(totalF * 10) / 10,
        category: categoryStr
      });
      
      window.combineModeActive = false;
      window.combineSelectedIds.clear();
      
      saveState();
      renderDashboard();
      updateCombineFloatingBar();
      showToast("Jídla sloučena! 🍲");
    });
  }
}

// ==========================================================================
// AI COACH CHAT
// ==========================================================================
// Master switch for the coach's memory (conversation + manual facts).
function coachMemoryOn() {
  return appState.coachMemoryEnabled !== false;
}

// Conversations are stored as a list of chats. Each chat:
//   { id, title, messages: [{role, text}], createdAt, updatedAt }
// When memory is ON they live in appState.coachChats (persisted + synced).
// When OFF, the active chat is ephemeral and never saved.
let activeCoachChat = null;

function genCoachId() {
  return Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
}

function getCoachChats() {
  if (!Array.isArray(appState.coachChats)) appState.coachChats = [];
  return appState.coachChats;
}

// One-time migration: fold a legacy single coachHistory into a chat.
function migrateCoachChats() {
  if (!Array.isArray(appState.coachChats)) appState.coachChats = [];
  if (appState.coachChats.length === 0 && Array.isArray(appState.coachHistory) && appState.coachHistory.length) {
    const firstUser = appState.coachHistory.find((m) => m && m.role === 'user');
    appState.coachChats.push({
      id: genCoachId(),
      title: (firstUser ? firstUser.text : 'Chat').slice(0, 40),
      messages: appState.coachHistory.slice(),
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    appState.coachHistory = [];
  }
}

// ---- Společný deník všech chatů ----
// Every surface the coach talks on used to keep its own scrollback and nothing
// else: the main chat saved into coachChats, the meal chat lived and died with
// its card, and the workout chat was thrown away when the workout ended. So the
// coach could not remember Monday's conversation on Tuesday, let alone what you
// told it in a meal chat while you were standing in the gym. This is one log
// across all of them.
const COACH_LOG_CAP = 400;   // kept locally
const COACH_LOG_SEND = 250;  // handed to the model each request

function getCoachLog() {
  if (!Array.isArray(appState.coachLog)) appState.coachLog = [];
  const clean = appState.coachLog.filter((m) => m && typeof m.text === 'string');
  if (clean.length !== appState.coachLog.length) appState.coachLog = clean;
  return appState.coachLog;
}

function logCoachTurn(where, role, text) {
  if (!coachMemoryOn()) return;            // memory off means memory off
  const clean = String(text || '').trim();
  if (!clean) return;
  if (/^\[?nic\]?$/i.test(clean)) return;  // the coach's "stay silent" sentinel
  if (/^\(trénink běží/.test(clean)) return; // internal ping, not a real message

  const log = getCoachLog();
  const last = log[log.length - 1];
  if (last && last.role === role && last.text === clean && Date.now() - last.ts < 60000) return;

  log.push({ ts: Date.now(), where, role, text: clean.slice(0, 500) });
  if (log.length > COACH_LOG_CAP) appState.coachLog = log.slice(-COACH_LOG_CAP);
}

// What actually travels to the model: recent turns, trimmed.
function buildCoachLogPayload() {
  if (!coachMemoryOn()) return [];
  return getCoachLog().slice(-COACH_LOG_SEND).map((m) => ({
    ts: m.ts, where: m.where, role: m.role, text: String(m.text).slice(0, 300)
  }));
}

// ---- Manual memories (facts the user wants the coach to always know) ----
function getCoachMemories() {
  if (!Array.isArray(appState.coachMemories)) appState.coachMemories = [];
  return appState.coachMemories;
}

function addCoachMemory() {
  const input = document.getElementById('coach-memory-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  getCoachMemories().push({
    id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
    text
  });
  input.value = '';
  saveState();
  renderCoachMemorySettings();
  showToast('Přidáno do paměti ✓');
}

function removeCoachMemory(id) {
  appState.coachMemories = getCoachMemories().filter((m) => m.id !== id);
  saveState();
  renderCoachMemorySettings();
}

function toggleCoachMemory() {
  appState.coachMemoryEnabled = !coachMemoryOn();
  saveState();
  renderCoachMemorySettings();
  showToast(coachMemoryOn() ? 'Paměť zapnuta' : 'Paměť vypnuta');
}

// Paint the memory settings panel (toggle state, chat count, fact list).
function renderCoachMemorySettings() {
  const toggle = document.getElementById('btn-toggle-coach-memory');
  if (toggle) toggle.setAttribute('aria-checked', coachMemoryOn() ? 'true' : 'false');

  const stats = document.getElementById('coach-memory-stats');
  if (stats) {
    const chats = getCoachChats();
    const msgs = chats.reduce((s, c) => s + (Array.isArray(c.messages) ? c.messages.length : 0), 0);
    stats.textContent = coachMemoryOn()
      ? `Uloženo ${chats.length} chatů (${msgs} zpráv)`
      : 'Paměť je vypnutá — chaty se neukládají';
  }

  const list = document.getElementById('coach-memory-list');
  if (list) {
    const mems = getCoachMemories();
    list.innerHTML = '';
    if (mems.length === 0) {
      list.innerHTML = '<div class="mem-empty">Zatím žádná uložená fakta.</div>';
    } else {
      mems.forEach((m) => {
        const row = document.createElement('div');
        row.className = 'mem-item';
        const txt = document.createElement('div');
        txt.className = 'mem-item-text';
        txt.textContent = m.text;
        const del = document.createElement('button');
        del.className = 'mem-item-del';
        del.textContent = '×';
        del.setAttribute('aria-label', 'Odstranit');
        del.addEventListener('click', () => removeCoachMemory(m.id));
        row.appendChild(txt);
        row.appendChild(del);
        list.appendChild(row);
      });
    }
  }
}

function openCoach() {
  if (typeof window.switchAppScreen === 'function') {
    window.switchAppScreen('screen-coach');
  }
}

function closeCoach() {
  if (typeof window.switchAppScreen === 'function') {
    window.switchAppScreen('screen-dashboard');
  }
}

window.openCoach = openCoach;
window.closeCoach = closeCoach;

function renderCoachEmpty() {
  const box = document.getElementById('coach-messages');
  if (!box) return;
  box.innerHTML = `<div class="coach-empty">čau bro, jsem tvůj kouč<br>vidím celej tvůj plán, jídlo i váhy z tréninku<br><br>klidně se ptej:<br>„jak na tom dnes jsem"<br>„co si dát k večeři"<br>„jak mi roste bench"</div>`;
}

// Start a brand-new (empty, not-yet-saved) chat as the active one.
function newCoachChat() {
  activeCoachChat = {
    id: genCoachId(),
    title: '',
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  hideCoachChatList();
  renderActiveCoachChat();
}

// Repaint the active chat's messages (no animation — instant).
function renderActiveCoachChat() {
  const box = document.getElementById('coach-messages');
  if (!box) return;
  if (!activeCoachChat || activeCoachChat.messages.length === 0) { renderCoachEmpty(); return; }
  box.innerHTML = '';
  activeCoachChat.messages.forEach((m) => appendCoachBubble(m.text, m.role === 'assistant' ? 'assistant' : 'user', false));
  box.scrollTop = box.scrollHeight;
}

// Load a saved chat by id and make it active.
function loadCoachChat(id) {
  const chat = getCoachChats().find((c) => c.id === id);
  if (!chat) return;
  activeCoachChat = chat;
  hideCoachChatList();
  renderActiveCoachChat();
}

function deleteCoachChat(id) {
  if (!confirm('Smazat tento chat?')) return;
  appState.coachChats = getCoachChats().filter((c) => c.id !== id);
  if (activeCoachChat && activeCoachChat.id === id) {
    newCoachChat();
  }
  saveState();
  renderCoachChatList();
  if (typeof renderCoachMemorySettings === 'function') renderCoachMemorySettings();
}

// ---- Chat list drawer ----
function showCoachChatList() {
  renderCoachChatList();
  const drawer = document.getElementById('coach-chatlist');
  const scrim = document.getElementById('coach-chatlist-scrim');
  if (drawer) drawer.classList.add('active');
  if (scrim) scrim.classList.add('active');
}

function hideCoachChatList() {
  const drawer = document.getElementById('coach-chatlist');
  const scrim = document.getElementById('coach-chatlist-scrim');
  if (drawer) drawer.classList.remove('active');
  if (scrim) scrim.classList.remove('active');
}

function toggleCoachChatList() {
  const drawer = document.getElementById('coach-chatlist');
  if (drawer && drawer.classList.contains('active')) hideCoachChatList();
  else showCoachChatList();
}

function renderCoachChatList() {
  const items = document.getElementById('coach-chatlist-items');
  if (!items) return;
  const chats = getCoachChats().slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  items.innerHTML = '';
  if (chats.length === 0) {
    items.innerHTML = '<div class="coach-chatlist-empty">Zatím žádné uložené chaty.<br>Napiš zprávu a chat se uloží.</div>';
    return;
  }
  chats.forEach((chat) => {
    const row = document.createElement('div');
    row.className = 'coach-chat-item' + (activeCoachChat && activeCoachChat.id === chat.id ? ' active' : '');
    const title = document.createElement('div');
    title.className = 'coach-chat-item-title';
    title.textContent = chat.title || 'Nový chat';
    title.addEventListener('click', () => loadCoachChat(chat.id));
    const del = document.createElement('button');
    del.className = 'coach-chat-item-del';
    del.textContent = '×';
    del.setAttribute('aria-label', 'Smazat chat');
    del.addEventListener('click', (e) => { e.stopPropagation(); deleteCoachChat(chat.id); });
    row.appendChild(title);
    row.appendChild(del);
    items.appendChild(row);
  });
}

// Clear ALL chats (used by the Memory settings "clear history" button).
function clearCoachHistoryAll() {
  if (!confirm('Smazat všechny chaty s AI Koučem?')) return;
  appState.coachChats = [];
  appState.coachHistory = [];
  newCoachChat();
  saveState();
  if (typeof renderCoachMemorySettings === 'function') renderCoachMemorySettings();
  showToast('Všechny chaty smazány');
}

// Render the AI's light markdown (bold/italic/bullets) safely as HTML.
function formatCoachText(text) {
  const esc = String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return esc
    // **bold**
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    // *italic* and _italic_ (not touching ** which is already handled)
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>')
    // bullet markers at line start -> •
    .replace(/^[ \t]*[-*][ \t]+/gm, '• ');
}

// Wrap each word inside a line element in a span that pops in, keeping any
// markdown tags (<strong>/<em>) intact. Returns the running word index so the
// stagger continues across lines. Reveals line by line, word by word.
function wrapCoachWords(lineEl, startIndex, box) {
  const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT, null);
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);

  let i = startIndex;
  textNodes.forEach((node) => {
    const parts = node.textContent.split(/(\s+)/); // keep whitespace chunks
    const frag = document.createDocumentFragment();
    parts.forEach((part) => {
      if (part === '' || /^\s+$/.test(part)) {
        frag.appendChild(document.createTextNode(part));
      } else {
        const span = document.createElement('span');
        span.className = 'coach-word';
        span.textContent = part;
        span.style.animationDelay = (i * 0.04) + 's';
        // Scroll to follow the reveal as each word appears.
        if (box) span.addEventListener('animationstart', () => { box.scrollTop = box.scrollHeight; });
        i++;
        frag.appendChild(span);
      }
    });
    node.parentNode.replaceChild(frag, node);
  });
  return i;
}

// Reveal an assistant reply progressively: lines are ADDED to the DOM over
// time (so the bubble grows from the top down and scrolls — "posunuje"), and
// within each line the words pop in one after another. Adding lines over time
// (instead of rendering them all invisible up front) avoids the giant empty
// box that reserved space for not-yet-revealed text.
const COACH_WORD_STEP_MS = 40; // delay between words within a line
const COACH_LINE_GAP_MS = 110; // extra pause between lines

function renderCoachLines(el, text, box) {
  el.innerHTML = '';
  const lines = String(text).split('\n').filter((l) => l.trim() !== '');
  let lineDelay = 0;
  el._coachTimers = el._coachTimers || [];

  lines.forEach((line) => {
    const wordCount = line.trim().split(/\s+/).length;
    const t = setTimeout(() => {
      const lineEl = document.createElement('div');
      lineEl.className = 'coach-line';
      lineEl.innerHTML = formatCoachText(line);
      // Word delays restart per line (the line itself is already time-offset).
      wrapCoachWords(lineEl, 0, box);
      el.appendChild(lineEl);
      if (box) box.scrollTop = box.scrollHeight;
    }, lineDelay);
    el._coachTimers.push(t);
    lineDelay += wordCount * COACH_WORD_STEP_MS + COACH_LINE_GAP_MS;
  });
}

function appendCoachBubble(text, role, animate, imageDataUrl) {
  const box = document.getElementById('coach-messages');
  if (!box) return null;
  const empty = box.querySelector('.coach-empty');
  if (empty) empty.remove();
  const div = document.createElement('div');
  div.className = `coach-bubble ${role}`;
  // Optional attached image (user messages).
  if (imageDataUrl) {
    const img = document.createElement('img');
    img.className = 'coach-bubble-img';
    img.src = imageDataUrl;
    div.appendChild(img);
  }
  // Assistant replies may contain markdown; render it. User text stays literal.
  if (role === 'assistant') {
    if (animate) {
      renderCoachLines(div, text, box);
    } else {
      div.innerHTML = formatCoachText(text);
    }
  } else if (text) {
    // User text — append as a text node so any image thumbnail is preserved.
    div.appendChild(document.createTextNode(text));
  }
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
  return div;
}

// Build the food/calorie context for the currently viewed day.
function buildFoodContext() {
  const date = getActiveDateString();
  const items = (appState.logs[date] || []).map(i => ({
    id: i.id,
    name: i.name,
    amount: i.amount,
    category: getCategoryName(getFoodCategory(i)),
    calories: i.calories,
    protein: i.protein,
    carbs: i.carbs,
    fat: i.fat
  }));
  const totals = items.reduce((s, i) => ({
    calories: s.calories + Number(i.calories || 0),
    protein: s.protein + Number(i.protein || 0),
    carbs: s.carbs + Number(i.carbs || 0),
    fat: s.fat + Number(i.fat || 0)
  }), { calories: 0, protein: 0, carbs: 0, fat: 0 });
  totals.calories = Math.round(totals.calories);
  totals.protein = Math.round(totals.protein * 10) / 10;
  totals.carbs = Math.round(totals.carbs * 10) / 10;
  totals.fat = Math.round(totals.fat * 10) / 10;

  // Recent days, so "to samé co včera" can be looked up instead of guessed.
  // Without this the coach only ever saw the active date and invented an
  // amount for anything the user referred back to.
  const recentDays = [];
  const base = new Date(date + 'T12:00:00Z');
  for (let back = 1; back <= 7; back++) {
    const d = new Date(base.getTime() - back * 86400000).toISOString().slice(0, 10);
    const dayItems = appState.logs[d] || [];
    if (!dayItems.length) continue;
    recentDays.push({
      date: d,
      items: dayItems.map(i => ({
        id: i.id,
        name: i.name,
        amount: i.amount,
        category: getCategoryName(getFoodCategory(i)),
        calories: i.calories,
        protein: i.protein,
        carbs: i.carbs,
        fat: i.fat
      }))
    });
  }

  return {
    date,
    goals: appState.goals,
    totals,
    items,
    recentDays,
    weight: appState.weight
  };
}

async function sendCoachMessage() {
  const input = document.getElementById('coach-input');
  const sendBtn = document.getElementById('coach-send');
  if (!input) return;
  const message = input.value.trim();
  const image = coachPendingImage; // may be null
  if (!message && !image) return;

  const session = getSession();
  if (!session || !session.token) {
    showToast('Chyba: Nejste přihlášen');
    return;
  }

  input.value = '';
  clearCoachImage();
  if (sendBtn) sendBtn.disabled = true;
  const memOn = coachMemoryOn();
  if (!activeCoachChat) newCoachChat();
  const chat = activeCoachChat;
  const isFirstMessage = chat.messages.length === 0;

  // User bubble: image thumbnail (if any) + text.
  appendCoachBubble(message, 'user', false, image);
  const storedText = image ? (message ? message + ' 📷' : '📷 (fotka)') : message;
  chat.messages.push({ role: 'user', text: storedText });
  logCoachTurn('chat', 'user', storedText);
  chat.updatedAt = Date.now();
  if (isFirstMessage) {
    chat.title = (storedText || 'Fotka').slice(0, 40);
    if (memOn && !getCoachChats().some((c) => c.id === chat.id)) {
      getCoachChats().unshift(chat);
    }
  }
  if (memOn) saveState();

  const typing = appendCoachBubble('Píše…', 'assistant');
  if (typing) typing.classList.add('typing');

  // /api/chat gives the model real tools (profile, targets, workout plan,
  // meal plan) on top of the food-log actions the older /api/chat handled.
  const payload = buildCoachPayload(message, {
    image: image || undefined,
    history: chat.messages.slice(0, -1).slice(-20)
  });

  let data = null;
  let netError = false;
  try {
    data = await callCoachAPI(payload);
  } catch (error) {
    console.error('Coach fetch error:', error);
    netError = true;
  }

  try {
    if (typing) typing.remove();

    if (data && data.success && data.reply) {
      if (data.newMemories) applyNewMemories(data.newMemories);
      // Plan edits are applied immediately; food-log edits still go through
      // the confirmation card below.
      if (data.planChanged || Array.isArray(data.miniApps)) {
        applyCoachPlanUpdate(data);
        showToast(data.newMiniAppId ? 'Appka je hotová ✓' : 'Plán upraven ✓');
      }
      // Safeguard: never show a raw action block even if the backend missed it.
      const replyText = String(data.reply).replace(/\[\[ACTION\]\][\s\S]*$/, '').trim() || 'mám to';
      // The coach may split a reply into several short texts with ||| — show each
      // as its own bubble like a human firing off quick messages.
      const bubbles = replyText.split(/\s*\|\|\|\s*/).map((s) => s.trim()).filter(Boolean).slice(0, 3);
      const parts = bubbles.length ? bubbles : [replyText];
      parts.forEach((b, i) => {
        setTimeout(() => appendCoachBubble(b, 'assistant', true), i * 500);
      });
      chat.messages.push({ role: 'assistant', text: parts.join('\n') });
      logCoachTurn('chat', 'assistant', parts.join(' '));
      chat.updatedAt = Date.now();
      if (chat.messages.length > 200) chat.messages = chat.messages.slice(-200);
      if (memOn) saveState();
      // If the coach proposed a food change, ask the user to confirm it.
      if (data.action && typeof data.action === 'object') {
        renderCoachActionCard(data.action);
      }
      if (data.newMiniAppId) {
        setTimeout(() => renderMiniAppChatCard(data.newMiniAppId), parts.length * 500 + 200);
      }
    } else if (netError) {
      const local = offlineCoachAnswer(message);
      if (local) {
        appendCoachBubble(local + ' (offline, tohle vím z tvých dat)', 'assistant');
      } else {
        const n = queueCoachMessage('chat', message, image);
        appendCoachBubble(`nemám signál — uložil jsem si to (${n} ve frontě) a odpovím, až chytnu síť`, 'assistant');
      }
    } else {
      appendCoachBubble((data && data.error) || 'sorry, jsem teď dost cooked, zkus to za chvíli', 'assistant');
    }
  } finally {
    if (sendBtn) sendBtn.disabled = false;
    input.focus();
  }
}

// ---- Coach image attachment ----
let coachPendingImage = null;

async function handleCoachImageFile(file) {
  if (!file) return;
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
    coachPendingImage = await downscaleImage(dataUrl, 1024, 0.8);
    const preview = document.getElementById('coach-image-preview');
    const thumb = document.getElementById('coach-image-thumb');
    if (thumb) thumb.src = coachPendingImage;
    if (preview) preview.style.display = 'flex';
  } catch (e) {
    showToast('Nepodařilo se načíst obrázek');
  }
}

function clearCoachImage() {
  coachPendingImage = null;
  const preview = document.getElementById('coach-image-preview');
  const fileInput = document.getElementById('coach-image-input');
  if (preview) preview.style.display = 'none';
  if (fileInput) fileInput.value = '';
}

// ---- Coach food-management actions (proposed by AI, confirmed by user) ----
function czCategoryToId(cz) {
  const n = normalizeFoodName(cz);
  const map = {
    'snidane': 'Breakfast', 'breakfast': 'Breakfast',
    'dopoledni svacina': 'Morning snack', 'morning snack': 'Morning snack',
    'obed': 'Lunch', 'lunch': 'Lunch',
    'odpoledni svacina': 'Afternoon snack', 'afternoon snack': 'Afternoon snack',
    'vecere': 'Dinner', 'dinner': 'Dinner',
    'druha vecere': 'Second dinner', 'second dinner': 'Second dinner'
  };
  return map[n] || 'Breakfast';
}

function shiftDateString(base, deltaDays) {
  const dt = new Date(base + 'T00:00:00');
  dt.setDate(dt.getDate() + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function resolveActionDate(action) {
  const raw = action && action.date != null ? String(action.date).trim() : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  if (raw) {
    // Fallback: resolve common relative keywords against the real today.
    const today = getTodayDateString();
    const n = normalizeFoodName(raw); // lowercased, diacritics stripped
    if (n === 'dnes' || n === 'today') return today;
    if (n === 'zitra' || n === 'tomorrow') return shiftDateString(today, 1);
    if (n === 'pozitri') return shiftDateString(today, 2);
    if (n === 'vcera' || n === 'yesterday') return shiftDateString(today, -1);
    if (n === 'predevcirem') return shiftDateString(today, -2);
  }
  return getActiveDateString();
}

// A short "📅 Po 25.6." label when an action targets a day other than the
// currently viewed one (so the user sees which day will change).
function actionDateNote(action) {
  const date = resolveActionDate(action);
  if (date === getActiveDateString()) return '';
  const dt = new Date(date + 'T00:00:00');
  const days = ['Ne', 'Po', 'Út', 'St', 'Čt', 'Pá', 'So'];
  const today = getTodayDateString();
  let rel = '';
  if (date === today) rel = ' (dnes)';
  else if (date === shiftDateString(today, 1)) rel = ' (zítra)';
  else if (date === shiftDateString(today, -1)) rel = ' (včera)';
  return `\n📅 ${days[dt.getDay()]} ${dt.getDate()}.${dt.getMonth() + 1}.${rel}`;
}

// Find a logged item by id across all days (returns {date, item} or null).
function findLoggedItemById(id) {
  for (const d of Object.keys(appState.logs || {})) {
    const it = (appState.logs[d] || []).find((x) => x.id === id);
    if (it) return { date: d, item: it };
  }
  return null;
}

// Human-readable summary of a proposed action (no mutation).
function describeCoachAction(action) {
  if (!action || !action.type) return 'Neznámá akce.';
  if (action.type === 'add') {
    const cat = getCategoryName(czCategoryToId(action.category));
    const items = (action.items || []).map((i) => `${i.name} (${i.amount || ''}, ${Math.round(Number(i.calories) || 0)} kcal)`);
    const head = action.replacesPlannedMeal
      ? `➕ Zapsat do „${cat}" to, co jsi fakt snědl${action._note ? ` (${action._note})` : ''}:`
      : `➕ Přidat do „${cat}":${actionDateNote(action)}`;
    return `${head}\n${items.map((t) => '• ' + t).join('\n')}`;
  }
  if (action.type === 'delete') {
    if (Array.isArray(action.ids) && action.ids.length) {
      const names = action.ids.map((id) => {
        const f = findLoggedItemById(id);
        return f ? f.item.name : id;
      });
      return `🗑️ Smazat: ${names.join(', ')}`;
    }
    if (action.category) {
      const catId = czCategoryToId(action.category);
      const date = resolveActionDate(action);
      const count = (appState.logs[date] || []).filter((i) => getFoodCategory(i) === catId).length;
      return `🗑️ Smazat celou kategorii „${getCategoryName(catId)}" (${count} položek)${actionDateNote(action)}`;
    }
    return '🗑️ Smazat jídlo';
  }
  if (action.type === 'edit') {
    const f = findLoggedItemById(action.id);
    const name = f ? f.item.name : 'položku';
    const ch = action.changes || {};
    const parts = [];
    if (ch.amount != null) parts.push(`množství → ${ch.amount}`);
    if (ch.calories != null) parts.push(`${Math.round(Number(ch.calories))} kcal`);
    if (ch.name != null) parts.push(`název → ${ch.name}`);
    return `✏️ Upravit „${name}": ${parts.join(', ') || 'změny'}`;
  }
  return 'Neznámá akce.';
}

// Apply a confirmed action to the logs. Returns a short result string.
function executeCoachAction(action) {
  if (!action || !action.type) return 'Nic se nestalo.';

  if (action.type === 'add') {
    const date = resolveActionDate(action);
    if (!appState.logs[date]) appState.logs[date] = [];
    const catId = czCategoryToId(action.category);

    // Logging what was actually eaten from a planned meal supersedes whatever
    // that meal wrote earlier, so ticking then correcting can't double-count.
    if (action.replacesPlannedMeal) {
      appState.logs[date] = appState.logs[date].filter((i) => i.fromPlan !== action.replacesPlannedMeal);
      const checks = getMealChecks(date);
      if (!checks.includes(action.replacesPlannedMeal)) checks.push(action.replacesPlannedMeal);
    }
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    let n = 0;
    (action.items || []).forEach((it) => {
      if (!it || !it.name) return;
      appState.logs[date].push({
        id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
        time: timeStr,
        name: it.name,
        amount: it.amount || '100g',
        calories: Math.round(Number(it.calories) || 0),
        protein: Math.round((Number(it.protein) || 0) * 10) / 10,
        carbs: Math.round((Number(it.carbs) || 0) * 10) / 10,
        fat: Math.round((Number(it.fat) || 0) * 10) / 10,
        category: catId,
        fromPlan: action.replacesPlannedMeal || undefined
      });
      n++;
    });
    return `Přidáno ${n} ${n === 1 ? 'jídlo' : 'jídel'}.`;
  }

  if (action.type === 'delete') {
    let removed = 0;
    if (Array.isArray(action.ids) && action.ids.length) {
      const idset = new Set(action.ids);
      Object.keys(appState.logs).forEach((d) => {
        const before = appState.logs[d].length;
        appState.logs[d] = appState.logs[d].filter((i) => !idset.has(i.id));
        removed += before - appState.logs[d].length;
      });
    } else if (action.category) {
      const catId = czCategoryToId(action.category);
      const date = resolveActionDate(action);
      const before = (appState.logs[date] || []).length;
      appState.logs[date] = (appState.logs[date] || []).filter((i) => getFoodCategory(i) !== catId);
      removed = before - (appState.logs[date] || []).length;
    }
    return `Smazáno ${removed} ${removed === 1 ? 'položka' : 'položek'}.`;
  }

  if (action.type === 'edit') {
    const f = findLoggedItemById(action.id);
    if (!f) return 'Položka nenalezena.';
    const ch = action.changes || {};
    const it = f.item;
    if (ch.name != null) it.name = ch.name;
    if (ch.amount != null) it.amount = ch.amount;
    if (ch.calories != null) it.calories = Math.round(Number(ch.calories) || 0);
    if (ch.protein != null) it.protein = Math.round((Number(ch.protein) || 0) * 10) / 10;
    if (ch.carbs != null) it.carbs = Math.round((Number(ch.carbs) || 0) * 10) / 10;
    if (ch.fat != null) it.fat = Math.round((Number(ch.fat) || 0) * 10) / 10;
    // Editing overrides any prior leftover bookkeeping.
    delete it.original;
    delete it.leftovers;
    return 'Upraveno.';
  }

  return 'Neznámá akce.';
}

// Render a confirmation card for a proposed action with Confirm / Cancel.
function renderCoachActionCard(action) {
  const box = document.getElementById('coach-messages');
  if (!box) return;
  const card = document.createElement('div');
  card.className = 'coach-action-card';

  const summary = document.createElement('div');
  summary.className = 'coach-action-summary';
  summary.textContent = describeCoachAction(action);
  card.appendChild(summary);

  const ask = document.createElement('div');
  ask.className = 'coach-action-ask';
  ask.textContent = 'Můžu to provést?';
  card.appendChild(ask);

  const row = document.createElement('div');
  row.className = 'coach-action-buttons';
  const yes = document.createElement('button');
  yes.className = 'coach-action-btn confirm';
  yes.textContent = '✓ Potvrdit';
  const no = document.createElement('button');
  no.className = 'coach-action-btn cancel';
  no.textContent = '✕ Zrušit';
  row.appendChild(no);
  row.appendChild(yes);
  card.appendChild(row);

  const finish = (noteText) => {
    card.remove();
    appendCoachBubble(noteText, 'assistant', false);
    if (activeCoachChat) {
      activeCoachChat.messages.push({ role: 'assistant', text: noteText });
      logCoachTurn('chat', 'assistant', noteText);
      activeCoachChat.updatedAt = Date.now();
      if (coachMemoryOn()) saveState();
    }
  };

  yes.addEventListener('click', () => {
    const result = executeCoachAction(action);
    saveState();
    renderDashboard();
    finish(`done, ${result.toLowerCase()}`);
    showToast('Jídelníček upraven ✓');
  });
  no.addEventListener('click', () => finish('ok, nechávám to bejt'));

  box.appendChild(card);
  box.scrollTop = box.scrollHeight;
}

function initCoachHandlers() {
  const openBtn = document.getElementById('btn-open-coach');
  const closeBtn = document.getElementById('btn-close-coach');
  const chatsBtn = document.getElementById('btn-coach-chats');
  const newChatBtn = document.getElementById('btn-new-coach-chat');
  const newChatTopBtn = document.getElementById('btn-new-coach-chat-top');
  const chatlistScrim = document.getElementById('coach-chatlist-scrim');
  const sendBtn = document.getElementById('coach-send');
  const input = document.getElementById('coach-input');
  const attachBtn = document.getElementById('coach-attach');
  const imageInput = document.getElementById('coach-image-input');
  const imageRemove = document.getElementById('coach-image-remove');

  if (openBtn) openBtn.addEventListener('click', openCoach);
  if (closeBtn) closeBtn.addEventListener('click', closeCoach);
  if (chatsBtn) chatsBtn.addEventListener('click', toggleCoachChatList);
  if (newChatBtn) newChatBtn.addEventListener('click', newCoachChat);
  if (newChatTopBtn) newChatTopBtn.addEventListener('click', newCoachChat);
  if (chatlistScrim) chatlistScrim.addEventListener('click', hideCoachChatList);
  if (sendBtn) sendBtn.addEventListener('click', sendCoachMessage);
  if (attachBtn && imageInput) {
    attachBtn.addEventListener('click', () => imageInput.click());
    imageInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleCoachImageFile(file);
    });
  }
  if (imageRemove) imageRemove.addEventListener('click', clearCoachImage);
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); sendCoachMessage(); }
    });
  }

  // ---- Memory settings (in the Settings screen) ----
  const memToggle = document.getElementById('btn-toggle-coach-memory');
  const memAddBtn = document.getElementById('btn-add-coach-memory');
  const memInput = document.getElementById('coach-memory-input');
  const histClearBtn = document.getElementById('btn-clear-coach-history');

  if (memToggle) memToggle.addEventListener('click', toggleCoachMemory);
  if (memAddBtn) memAddBtn.addEventListener('click', addCoachMemory);
  if (memInput) {
    memInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addCoachMemory(); }
    });
  }
  if (histClearBtn) histClearBtn.addEventListener('click', clearCoachHistoryAll);

  // ---- Manual update check (iOS only — sideloaded app has no App Store) ----
  // Dřív se řádek zobrazil, jen když se plugin stihl zaregistrovat — pokud
  // selhal (např. regrese v nativním buildu), tlačítko prostě zmizelo beze
  // stopy a vypadalo to, že tam nikdy nebylo. Teď se ukáže vždycky na
  // nativní appce a chybu řekne nahlas, ať je co ladit.
  const updateCheckRow = document.getElementById('ios-update-check-row');
  const updateCheckBtn = document.getElementById('btn-check-update');
  if (isNativeApp() && updateCheckRow && updateCheckBtn) {
    updateCheckRow.style.display = '';
    updateCheckBtn.addEventListener('click', () => {
      const plugin = window.Capacitor?.Plugins?.UpdateChecker;
      if (!plugin) {
        alert('Plugin pro kontrolu aktualizací se v tomhle buildu nenačetl. Zkus appku úplně zavřít a znovu otevřít; pokud to nepomůže, je potřeba nový build.');
        return;
      }
      plugin.checkNow().catch((err) => {
        alert('Kontrola aktualizace selhala: ' + (err?.message || err));
      });
    });
  }

  // ---- Diagnostika Live Activity ----
  // Live Activity umí selhat několika způsoby, které jsou zvenčí k nerozeznání
  // (widget odstraněný při sideloadu, vypnuté Live Activities v Nastavení iOS,
  // starý iOS). Bez tohohle by se to muselo hádat z toho, že "nic nenaskočí".
  const liveActivityBtn = document.getElementById('btn-check-liveactivity');
  if (isNativeApp() && liveActivityBtn) {
    liveActivityBtn.addEventListener('click', () => {
      const plugin = nativePlugin('WorkoutLiveActivity');
      if (!plugin || !plugin.status) {
        alert('Widget pro Live Activity v téhle instalaci chybí.\n\nNejčastější příčina: při sideloadu se odstranily app extensions. V Sideloadly nech "Remove app extensions" VYPNUTÉ a instaluj znovu.');
        return;
      }
      plugin.status().then((res) => {
        if (!res.supported) { alert('Live Activity nejde použít: ' + (res.reason || 'nepodporovaný iOS')); return; }
        if (!res.enabled) {
          alert('Live Activities jsou pro FitAI vypnuté.\n\nZapni je v Nastavení iOS → FitAI → Živé aktivity.');
          return;
        }
        alert('Live Activity je připravená ✓\n\nWidget je nainstalovaný a povolený. Právě běží aktivit: ' + res.running + '\n\nSpusť trénink a zamkni telefon — má se objevit na zamykačce.');
      }).catch((err) => {
        alert('Diagnostika selhala: ' + liveActivityErrorText(err));
      });
    });
  }
}

// Run app init

window.addEventListener('DOMContentLoaded', () => {
  init();
  initUiPrefs();
});

// ==========================================================================
// COACH PLAN LAYER — profil, tréninkový plán, jídelníček
// ==========================================================================
// The plan itself is generated and edited by the AI coach through Gemini
// function calling (see api/chat.js). Everything below is the client side:
// rendering the plan, tracking what was ticked off, and handing the coach the
// context it needs.

const PLAN_DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const PLAN_DAY_CZ = {
  mon: 'Pondělí', tue: 'Úterý', wed: 'Středa', thu: 'Čtvrtek',
  fri: 'Pátek', sat: 'Sobota', sun: 'Neděle'
};
const PLAN_DAY_SHORT = { mon: 'Po', tue: 'Út', wed: 'St', thu: 'Čt', fri: 'Pá', sat: 'So', sun: 'Ne' };

let planViewTab = 'workout';   // 'workout' | 'meals'
let planViewDay = null;        // null = today

// Weekday key for a YYYY-MM-DD string (Monday-first, matching the backend).
function dayKeyForDateStr(dateStr) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')
    ? new Date(`${dateStr}T12:00:00Z`)
    : new Date();
  return PLAN_DAY_KEYS[(d.getUTCDay() + 6) % 7];
}

function getTodayDayKey() {
  return dayKeyForDateStr(getTodayDateString());
}

function getActiveDayKey() {
  return planViewDay || dayKeyForDateStr(getActiveDateString());
}

function getWorkoutForDay(dayKey) {
  const plan = appState.workoutPlan;
  if (!plan || !plan.days) return null;
  return plan.days[dayKey] || null;
}

function getMealsForDay(dayKey) {
  const plan = appState.mealPlan;
  if (!plan || !plan.days || !plan.days[dayKey]) return [];
  return plan.days[dayKey].meals || [];
}

function hasPlan() {
  return !!(appState.workoutPlan || appState.mealPlan);
}

// ---- Completion tracking (per calendar date, not per weekday) ----

function getWorkoutLog(date) {
  const d = date || getActiveDateString();
  if (!appState.workoutLogs[d]) appState.workoutLogs[d] = { done: [] };
  if (!Array.isArray(appState.workoutLogs[d].done)) appState.workoutLogs[d].done = [];
  return appState.workoutLogs[d];
}

function toggleExerciseDone(exId, date) {
  const log = getWorkoutLog(date);
  const i = log.done.indexOf(exId);
  if (i === -1) log.done.push(exId); else log.done.splice(i, 1);
  saveState();
}

function getMealChecks(date) {
  const d = date || getActiveDateString();
  if (!appState.mealChecks || typeof appState.mealChecks !== 'object' ||
      Array.isArray(appState.mealChecks)) {
    appState.mealChecks = {};
  }
  if (!Array.isArray(appState.mealChecks[d])) appState.mealChecks[d] = [];
  return appState.mealChecks[d];
}

// Ticking a planned meal also writes it into the real food log, so the rings
// and the coach see it like any other logged food.
function togglePlannedMeal(meal, date) {
  const d = date || getActiveDateString();
  const checks = getMealChecks(d);
  const idx = checks.indexOf(meal.id);

  if (idx === -1) {
    checks.push(meal.id);
    if (!appState.logs[d]) appState.logs[d] = [];
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const catId = czCategoryToId(meal.category);
    (meal.items || []).forEach((it) => {
      appState.logs[d].push({
        id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
        time: timeStr,
        name: it.name,
        amount: it.amount || '100g',
        calories: Math.round(Number(it.calories) || 0),
        protein: Math.round((Number(it.protein) || 0) * 10) / 10,
        carbs: Math.round((Number(it.carbs) || 0) * 10) / 10,
        fat: Math.round((Number(it.fat) || 0) * 10) / 10,
        category: catId,
        fromPlan: meal.id
      });
    });
    showToast(`${meal.name} zapsáno ✓`);
  } else {
    checks.splice(idx, 1);
    // Remove exactly the entries this meal created.
    appState.logs[d] = (appState.logs[d] || []).filter((i) => i.fromPlan !== meal.id);
    showToast('Odškrtnuto');
  }
  saveState();
  renderPlanScreen();
  renderDashboard();
}

// Short text summary of today's training, handed to the coach as context.
function buildWorkoutStatus() {
  const dayKey = getTodayDayKey();
  const w = getWorkoutForDay(dayKey);
  if (!w) return 'Tréninkový plán zatím neexistuje.';
  if (w.rest) return `Dnes (${PLAN_DAY_CZ[dayKey]}) je volno.`;
  const log = getWorkoutLog(getTodayDateString());
  const total = w.exercises.length;
  const done = w.exercises.filter((e) => log.done.includes(e.id)).length;
  const rest = w.exercises.filter((e) => !log.done.includes(e.id)).map((e) => e.name);
  return `Dnes (${PLAN_DAY_CZ[dayKey]}): ${w.title} — hotovo ${done}/${total} cviků.` +
    (rest.length ? ` Zbývá: ${rest.join(', ')}` : ' Trénink dokončen.');
}

// ==========================================================================
// PLAN SCREEN — Trénink / Jídelníček
// ==========================================================================

function renderPlanDayStrip() {
  const strip = document.getElementById('plan-day-strip');
  if (!strip) return;
  const todayKey = getTodayDayKey();
  const activeKey = getActiveDayKey();
  strip.innerHTML = '';
  PLAN_DAY_KEYS.forEach((k) => {
    const btn = document.createElement('button');
    btn.className = 'plan-day-chip' + (k === activeKey ? ' active' : '') + (k === todayKey ? ' today' : '');
    btn.type = 'button';
    btn.textContent = PLAN_DAY_SHORT[k];
    btn.addEventListener('click', () => {
      planViewDay = k;
      renderPlanScreen();
    });
    strip.appendChild(btn);
  });
}

function renderWorkoutView() {
  const box = document.getElementById('plan-workout-view');
  if (!box) return;
  const dayKey = getActiveDayKey();
  const isToday = dayKey === getTodayDayKey();
  const date = isToday ? getTodayDateString() : null;
  const w = getWorkoutForDay(dayKey);

  const knownCount = getAllKnownExercises().length;
  const wkBtnLabel = `🏋️ Workouty & historie vah${knownCount ? ` (${knownCount})` : ''}`;

  if (!appState.workoutPlan) {
    box.innerHTML = `
      <div class="plan-empty">
        <div class="plan-empty-title">Zatím žádný tréninkový plán</div>
        <div class="plan-empty-sub">Řekni si o něj kouči — vygeneruje ti split na míru</div>
        <button class="plan-empty-btn" type="button" id="plan-ask-workout">Chci plán</button>
        <div style="margin-top:10px;">
          <button class="plan-workouts-btn" type="button" id="plan-workouts-btn">${wkBtnLabel}</button>
        </div>
      </div>`;
    const b = document.getElementById('plan-ask-workout');
    if (b) b.addEventListener('click', () => askCoach('vygeneruj mi tréninkový plán'));
    const wb = document.getElementById('plan-workouts-btn');
    if (wb) wb.addEventListener('click', () => openWorkoutsModal({ mode: 'history' }));
    return;
  }

  if (!w || w.rest) {
    box.innerHTML = `
      <div class="plan-rest-card">
        <div class="plan-rest-icon">😴</div>
        <div class="plan-rest-title">${PLAN_DAY_CZ[dayKey]} — volno</div>
        <div class="plan-rest-sub">Regenerace je součást plánu</div>
        <button class="plan-workouts-btn" type="button" id="plan-workouts-btn" style="margin-top:12px;">${wkBtnLabel}</button>
      </div>`;
    const wb = document.getElementById('plan-workouts-btn');
    if (wb) wb.addEventListener('click', () => openWorkoutsModal({ mode: 'plan', dayKey }));
    return;
  }

  const log = isToday ? getWorkoutLog(date) : { done: [] };
  const doneCount = w.exercises.filter((e) => log.done.includes(e.id)).length;
  const pct = w.exercises.length ? Math.round((doneCount / w.exercises.length) * 100) : 0;

  box.innerHTML = `
    <div class="plan-section-head">
      <div>
        <div class="plan-section-title">${w.title}</div>
        <div class="plan-section-sub">${w.focus || appState.workoutPlan.split}</div>
      </div>
      ${isToday ? `<div class="plan-progress-pill">${doneCount}/${w.exercises.length}</div>` : ''}
    </div>
    ${isToday ? `<div class="plan-progress-bar"><div class="plan-progress-fill" style="width:${pct}%"></div></div>` : ''}
    ${isToday ? `<button class="ses-start-btn" id="ses-start" type="button">${hasActiveSession() ? '▶  Pokračovat v tréninku' : '▶  Spustit trénink'}</button>` : ''}
    <button class="plan-workouts-btn" id="plan-workouts-btn" type="button">${wkBtnLabel}</button>
    <div class="plan-ex-list" id="plan-ex-list"></div>`;

  const startBtn = document.getElementById('ses-start');
  if (startBtn) startBtn.addEventListener('click', () => {
    if (hasActiveSession()) resumeSessionIfAny(); else startWorkoutSession(dayKey);
  });
  const wkBtn = document.getElementById('plan-workouts-btn');
  if (wkBtn) wkBtn.addEventListener('click', () => openWorkoutsModal({ mode: 'plan', dayKey }));

  const list = document.getElementById('plan-ex-list');
  w.exercises.forEach((ex) => {
    const done = log.done.includes(ex.id);
    const row = document.createElement('div');
    row.className = 'plan-ex-row' + (done ? ' done' : '');

    const last = getLastExerciseSession(ex.name, date || getTodayDateString());
    const lastTop = sessionTopSet(last);
    const suggestion = suggestNextLoad(ex.name, ex.reps);
    const stalled = isExerciseStalled(ex.name);
    const hasHistory = getExerciseHistory(ex.name).length > 0;

    let lastLine = '';
    if (lastTop) {
      lastLine = `<div class="plan-ex-last">minule ${formatSet(lastTop)}` +
        (suggestion ? ` · <b>zkus ${String(suggestion).replace('.', ',')} kg</b>` : '') +
        (stalled ? ' · <span class="ex-stall">stojí to</span>' : '') + '</div>';
    }

    row.innerHTML = `
      <div class="plan-ex-main">
        <button class="plan-ex-check${done ? ' checked' : ''}" type="button" aria-label="Hotovo">${done ? '✓' : ''}</button>
        <div class="plan-ex-body">
          <div class="plan-ex-name">${ex.name}</div>
          <div class="plan-ex-meta">${ex.sets} × ${ex.reps} · pauza ${ex.restSec}s${ex.note ? ' · ' + ex.note : ''}</div>
          ${lastLine}
        </div>
        ${hasHistory ? '<button class="plan-ex-chart" type="button" aria-label="Historie cviku">📈</button>' : ''}
      </div>`;

    if (isToday) {
      row.appendChild(buildSetInputs(ex, date));
      row.querySelector('.plan-ex-check').addEventListener('click', () => {
        // Ticking the exercise commits whatever is in the inputs — including
        // values still showing as prefilled — so "just confirm" really is one tap.
        commitSetInputs(ex, date, row);
        toggleExerciseDone(ex.id, date);
        renderPlanScreen();
      });
    } else {
      row.querySelector('.plan-ex-check').disabled = true;
    }

    const chartBtn = row.querySelector('.plan-ex-chart');
    if (chartBtn) chartBtn.addEventListener('click', () => openExerciseDetail(ex.name));

    list.appendChild(row);
  });
}

// One kg/reps input pair per planned set, prefilled from the last session so
// an unchanged workout is a single tap.
function buildSetInputs(ex, date) {
  const wrap = document.createElement('div');
  wrap.className = 'plan-ex-sets';

  const today = getSessionForDate(ex.name, date);
  const last = getLastExerciseSession(ex.name, date);
  const count = Math.max(1, Math.min(12, Number(ex.sets) || 3));

  for (let i = 0; i < count; i++) {
    const saved = today && today.sets[i];
    const prev = last && last.sets[i];
    const w = saved ? saved.w : (prev ? prev.w : '');
    const r = saved ? saved.r : (prev ? prev.r : '');

    const line = document.createElement('div');
    line.className = 'ex-set-row' + (saved ? ' filled' : '');
    line.innerHTML = `
      <span class="ex-set-idx">${i + 1}.</span>
      <input class="ex-set-w" type="number" inputmode="decimal" step="0.5" min="0" max="600"
             placeholder="kg" value="${w === '' ? '' : w}" aria-label="Váha série ${i + 1}">
      <span class="ex-set-x">×</span>
      <input class="ex-set-r" type="number" inputmode="numeric" step="1" min="0" max="100"
             placeholder="op." value="${r === '' ? '' : r}" aria-label="Opakování série ${i + 1}">`;
    wrap.appendChild(line);
  }

  // Persist as soon as a value changes, so nothing is lost if the app is closed.
  wrap.addEventListener('change', () => {
    commitSetInputs(ex, date, wrap.parentElement || wrap);
    wrap.querySelectorAll('.ex-set-row').forEach((r) => {
      const w = r.querySelector('.ex-set-w').value;
      const rep = r.querySelector('.ex-set-r').value;
      r.classList.toggle('filled', !!(w && rep));
    });
  });

  return wrap;
}

function commitSetInputs(ex, date, root) {
  if (!root) return;
  const sets = [...root.querySelectorAll('.ex-set-row')].map((r) => ({
    w: parseFloat(String(r.querySelector('.ex-set-w').value).replace(',', '.')),
    r: parseInt(r.querySelector('.ex-set-r').value, 10)
  }));
  logExerciseSession(ex.name, date, sets);
}

function renderMealsView() {
  const box = document.getElementById('plan-meals-view');
  if (!box) return;
  const dayKey = getActiveDayKey();
  const isToday = dayKey === getTodayDayKey();
  const date = isToday ? getTodayDateString() : null;
  const meals = getMealsForDay(dayKey);

  if (!appState.mealPlan) {
    box.innerHTML = `
      <div class="plan-empty">
        <div class="plan-empty-title">Zatím žádný jídelníček</div>
        <div class="plan-empty-sub">Kouč ti ho vygeneruje podle tvých cílů a chutí</div>
        <button class="plan-empty-btn" type="button" id="plan-ask-meals">Chci jídelníček</button>
      </div>`;
    const b = document.getElementById('plan-ask-meals');
    if (b) b.addEventListener('click', () => askCoach('vygeneruj mi jídelníček'));
    return;
  }

  if (!meals.length) {
    box.innerHTML = `<div class="plan-empty"><div class="plan-empty-sub">Pro ${PLAN_DAY_CZ[dayKey]} zatím není naplánované jídlo</div></div>`;
    return;
  }

  const tot = meals.reduce((s, m) => ({
    calories: s.calories + m.calories, protein: s.protein + m.protein,
    carbs: s.carbs + m.carbs, fat: s.fat + m.fat
  }), { calories: 0, protein: 0, carbs: 0, fat: 0 });
  const g = appState.goals || {};

  const drift = dayTargetDrift(dayKey);
  const driftWarn = (drift != null && Math.abs(drift) > 10)
    ? `<div class="plan-drift ${drift > 0 ? 'over' : 'under'}">Den je ${drift > 0 ? 'o ' + drift + ' % nad' : 'o ' + Math.abs(drift) + ' % pod'} cílem</div>`
    : '';

  const week = weekSummary();
  const rem = isToday ? remainingToday() : null;

  box.innerHTML = `
    <div class="plan-section-head">
      <div>
        <div class="plan-section-title">${PLAN_DAY_CZ[dayKey]}</div>
        <div class="plan-section-sub">${Math.round(tot.calories)} kcal z ${g.calories || '—'} · B ${Math.round(tot.protein)} g</div>
      </div>
    </div>
    ${driftWarn}
    ${rem ? `<div class="plan-remaining">Do cíle zbývá <b>${rem.calories} kcal</b> a <b>${rem.protein} g</b> bílkovin</div>` : ''}
    <div class="plan-day-actions">
      <button class="plan-day-action" data-act="regen" type="button">Přegenerovat den</button>
      ${isToday ? '<button class="plan-day-action" data-act="eaten" type="button">Vše snědeno</button>' : ''}
      <button class="plan-day-action" data-act="shop" type="button">Nákupní seznam</button>
      <button class="plan-day-action" data-act="share" type="button">Sdílet</button>
    </div>
    <div class="plan-meal-list" id="plan-meal-list"></div>
    ${week ? `<div class="plan-week-summary">
      <span class="plan-week-title">Průměr týdne (${week.days} dní)</span>
      <span class="plan-week-val">${week.avgCalories} kcal · B ${week.avgProtein} g · S ${week.avgCarbs} g · T ${week.avgFat} g</span>
    </div>` : ''}`;

  box.querySelectorAll('.plan-day-action').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.getAttribute('data-act');
      if (act === 'regen') askCoach(`přegeneruj mi celý jídelníček na ${PLAN_DAY_CZ[dayKey].toLowerCase()}`);
      else if (act === 'eaten') markDayEaten(dayKey);
      else if (act === 'shop') openShoppingList();
      else if (act === 'share') shareMealPlan();
    });
  });

  const checks = isToday ? getMealChecks(date) : [];
  const list = document.getElementById('plan-meal-list');
  meals.forEach((m) => {
    const eaten = checks.includes(m.id);
    const card = document.createElement('div');
    card.className = 'plan-meal-card' + (eaten ? ' eaten' : '');
    const locked = isMealLocked(m.id);
    if (locked) card.classList.add('locked');
    card.innerHTML = `
      <div class="plan-meal-head">
        <button class="plan-meal-check${eaten ? ' checked' : ''}" type="button" aria-label="Snědeno">${eaten ? '✓' : ''}</button>
        <div class="plan-meal-titles">
          <div class="plan-meal-cat">${m.category}</div>
          <div class="plan-meal-name">${m.name}</div>
        </div>
        <button class="plan-meal-lock${locked ? ' on' : ''}" type="button" aria-label="${locked ? 'Odemknout' : 'Zamknout'}">${locked ? '🔒' : '🔓'}</button>
        <div class="plan-meal-kcal">${m.calories}<span>kcal</span></div>
      </div>
      <div class="plan-meal-items">${(m.items || []).map((i) => `<span>${i.name} ${i.amount}</span>`).join('')}</div>
      <div class="plan-meal-macros">B ${m.protein} g · S ${m.carbs} g · T ${m.fat} g</div>
      <div class="plan-meal-btns">
        ${isToday ? '<button class="plan-meal-btn" data-act="check" type="button">📷 Sedí to?</button>' : ''}
        <button class="plan-meal-btn" data-act="chat" type="button">💬 Domluvit</button>
        <button class="plan-meal-btn" data-act="copy" type="button">Kopírovat</button>
      </div>`;

    const chk = card.querySelector('.plan-meal-check');
    if (isToday) {
      chk.addEventListener('click', () => togglePlannedMeal(m, date));
    } else {
      chk.disabled = true;
    }
    card.querySelector('.plan-meal-lock').addEventListener('click', () => toggleMealLock(m.id));
    card.querySelectorAll('.plan-meal-btn').forEach((b) => {
      b.addEventListener('click', () => {
        const act = b.getAttribute('data-act');
        if (act === 'check') openMealCheck(m, dayKey);
        else if (act === 'chat') openMealChatSheet(m, dayKey);
        else if (act === 'copy') askCoach(`zkopíruj mi ${m.name} z ${PLAN_DAY_CZ[dayKey].toLowerCase()} i na další dny`);
      });
    });
    list.appendChild(card);
  });
}

function renderPlanScreen() {
  const screen = document.getElementById('screen-plan');
  if (!screen) return;
  renderPlanDayStrip();

  const wTab = document.getElementById('plan-tab-workout');
  const mTab = document.getElementById('plan-tab-meals');
  const wView = document.getElementById('plan-workout-view');
  const mView = document.getElementById('plan-meals-view');
  const showWorkout = planViewTab === 'workout';

  if (wTab) wTab.classList.toggle('active', showWorkout);
  if (mTab) mTab.classList.toggle('active', !showWorkout);
  if (wView) wView.style.display = showWorkout ? 'block' : 'none';
  if (mView) mView.style.display = showWorkout ? 'none' : 'block';

  if (showWorkout) renderWorkoutView(); else renderMealsView();
}

function openPlanScreen(tab) {
  if (tab) planViewTab = tab;
  planViewDay = null;
  if (window.switchAppScreen) window.switchAppScreen('screen-plan');
}

// ==========================================================================
// DASHBOARD PLAN CARDS
// ==========================================================================

function renderDashboardPlanCards() {
  const wrap = document.getElementById('dash-plan-cards');
  if (!wrap) return;

  if (!hasPlan()) {
    wrap.innerHTML = `
      <button class="dash-plan-cta" type="button" id="dash-plan-cta">
        <div class="dash-plan-cta-title">Nemáš ještě plán</div>
        <div class="dash-plan-cta-sub">Nech si od kouče sestavit trénink a jídelníček</div>
      </button>`;
    const c = document.getElementById('dash-plan-cta');
    if (c) c.addEventListener('click', () => startOnboarding(true));
    return;
  }

  const dayKey = getTodayDayKey();
  const date = getTodayDateString();
  const w = getWorkoutForDay(dayKey);
  const meals = getMealsForDay(dayKey);

  let workoutHtml = '';
  if (w && !w.rest) {
    const log = getWorkoutLog(date);
    const done = w.exercises.filter((e) => log.done.includes(e.id)).length;
    const pct = w.exercises.length ? Math.round((done / w.exercises.length) * 100) : 0;
    workoutHtml = `
      <button class="dash-plan-card" type="button" data-tab="workout">
        <div class="dash-plan-card-head">
          <span class="dash-plan-card-label">Dnešní trénink</span>
          <span class="dash-plan-card-badge">${done}/${w.exercises.length}</span>
        </div>
        <div class="dash-plan-card-title">${w.title}</div>
        <div class="dash-plan-bar"><div class="dash-plan-bar-fill" style="width:${pct}%"></div></div>
      </button>`;
  } else if (w) {
    workoutHtml = `
      <button class="dash-plan-card" type="button" data-tab="workout">
        <div class="dash-plan-card-head"><span class="dash-plan-card-label">Dnešní trénink</span></div>
        <div class="dash-plan-card-title">Volno 😴</div>
        <div class="dash-plan-card-sub">Regenerace</div>
      </button>`;
  }

  let mealsHtml = '';
  if (meals.length) {
    const checks = getMealChecks(date);
    const eaten = meals.filter((m) => checks.includes(m.id)).length;
    const kcal = meals.reduce((s, m) => s + m.calories, 0);
    mealsHtml = `
      <button class="dash-plan-card" type="button" data-tab="meals">
        <div class="dash-plan-card-head">
          <span class="dash-plan-card-label">Dnešní jídelníček</span>
          <span class="dash-plan-card-badge">${eaten}/${meals.length}</span>
        </div>
        <div class="dash-plan-card-title">${kcal} kcal</div>
        <div class="dash-plan-card-sub">${meals.map((m) => m.category).join(' · ')}</div>
      </button>`;
  }

  wrap.innerHTML = workoutHtml + mealsHtml;
  wrap.querySelectorAll('.dash-plan-card').forEach((el) => {
    el.addEventListener('click', () => openPlanScreen(el.getAttribute('data-tab')));
  });
}

// ==========================================================================
// COACH — unified endpoint with Gemini function calling
// ==========================================================================

// Merge whatever the coach changed back into local state.
function applyCoachPlanUpdate(data) {
  let changed = false;
  if (data.profile && typeof data.profile === 'object') {
    appState.profile = data.profile;
    changed = true;
  }
  if (data.targets && data.targets.calories) {
    appState.goals = {
      calories: Math.round(data.targets.calories),
      protein: Math.round(data.targets.protein),
      carbs: Math.round(data.targets.carbs),
      fat: Math.round(data.targets.fat)
    };
    changed = true;
  }
  // A temporary mode arrives alongside targets. `null` is meaningful here —
  // it's how clear_calorie_mode says the mode ended — so only `undefined`
  // (the tool was never called) leaves the current one alone.
  if (data.calorieMode !== undefined) {
    appState.calorieMode = data.calorieMode || null;
    changed = true;
  }
  if (data.workoutPlan) { appState.workoutPlan = data.workoutPlan; changed = true; }
  if (data.exerciseLogs && typeof data.exerciseLogs === 'object') {
    appState.exerciseLogs = mergeExerciseLogsMap(appState.exerciseLogs, data.exerciseLogs);
    changed = true;
  }
  if (Array.isArray(data.miniApps)) {
    appState.miniApps = data.miniApps;
    changed = true;
  }
  if (data.mealPlan) { appState.mealPlan = data.mealPlan; changed = true; }

  // Collections the newer tool modules write to. Date-keyed maps are merged
  // key by key rather than replaced: the server only ever saw a 90-day window
  // (see COACH_HISTORY_DAYS), so assigning its copy wholesale would delete
  // everything older than that. Arrays come back whole and can be assigned.
  const mergeDateMap = (localObj, incoming) => {
    const out = Object.assign({}, localObj || {});
    Object.keys(incoming || {}).forEach((k) => { out[k] = incoming[k]; });
    return out;
  };

  if (data.logs && typeof data.logs === 'object') {
    appState.logs = mergeDateMap(appState.logs, data.logs);
    changed = true;
  }
  if (data.water && typeof data.water === 'object') {
    appState.water = mergeDateMap(appState.water, data.water);
    changed = true;
  }
  if (data.workoutLogs && typeof data.workoutLogs === 'object') {
    appState.workoutLogs = mergeDateMap(appState.workoutLogs, data.workoutLogs);
    changed = true;
  }
  if (data.dayNotes && typeof data.dayNotes === 'object') {
    appState.dayNotes = mergeDateMap(appState.dayNotes, data.dayNotes);
    changed = true;
  }
  if (data.steps && typeof data.steps === 'object') {
    appState.steps = mergeDateMap(appState.steps, data.steps);
    changed = true;
  }

  [
    'weightLogs', 'measurements', 'cardioLogs', 'sleepLogs',
    'moodLogs', 'injuries', 'favorites'
  ].forEach((key) => {
    if (Array.isArray(data[key])) { appState[key] = data[key]; changed = true; }
  });

  // The prefs tools (forget_fact, update_fact…) mutate the full {id,text}
  // list directly, unlike remember_fact's newMemories path below, which only
  // ever appends. When they ran, the server's copy is the source of truth.
  if (Array.isArray(data.coachMemories)) {
    appState.coachMemories = data.coachMemories;
    changed = true;
  }

  // Weight is shown from a scalar in several places, so keep it pointed at the
  // newest entry after a tool has written one.
  if (Array.isArray(data.weightLogs) && data.weightLogs.length) {
    const newest = data.weightLogs[0];
    if (newest && Number.isFinite(Number(newest.weight))) appState.weight = Number(newest.weight);
  }

  if (changed) {
    saveState();
    renderDashboard();
    renderPlanScreen();
  }
  return changed;
}

// The coach's tools operate on real history — copying a day of food, spotting
// patterns, computing a real TDEE. That needs more than the formatted summary
// in foodContext, but sending the entire archive on every single message would
// be a needless upload on mobile data, so it is capped to a window that covers
// every tool we actually have.
const COACH_HISTORY_DAYS = 90;

function sliceRecentDays(obj, days) {
  if (!obj || typeof obj !== 'object') return {};
  const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const out = {};
  Object.keys(obj).forEach((date) => { if (date >= cutoff) out[date] = obj[date]; });
  return out;
}

// Everything the coach needs to answer with full awareness of the app.
function buildCoachPayload(message, opts = {}) {
  return {
    message,
    mode: opts.mode || 'coach',
    image: opts.image || undefined,
    history: opts.history || [],
    profile: appState.profile || {},
    targets: appState.goals || null,
    calorieMode: appState.calorieMode || null,
    // History the tools work over (see COACH_HISTORY_DAYS above).
    logs: sliceRecentDays(appState.logs, COACH_HISTORY_DAYS),
    water: sliceRecentDays(appState.water, COACH_HISTORY_DAYS),
    workoutLogs: sliceRecentDays(appState.workoutLogs, COACH_HISTORY_DAYS),
    dayNotes: sliceRecentDays(appState.dayNotes, COACH_HISTORY_DAYS),
    steps: sliceRecentDays(appState.steps, COACH_HISTORY_DAYS),
    weightLogs: appState.weightLogs || [],
    measurements: appState.measurements || [],
    cardioLogs: appState.cardioLogs || [],
    sleepLogs: appState.sleepLogs || [],
    moodLogs: appState.moodLogs || [],
    injuries: appState.injuries || [],
    favorites: appState.favorites || [],
    coachMemories: getCoachMemories(),
    workoutPlan: appState.workoutPlan || null,
    mealPlan: appState.mealPlan || null,
    lockedMeals: getMealLocks(),
    exerciseLogs: getExerciseLogs(),
    exerciseHistory: buildExerciseContext(),
    appSnapshot: buildAppSnapshot(),
    miniApps: getMiniApps(),
    sessionHistory: (appState.sessionHistory || []).slice(0, 5),
    foodContext: buildFoodContext(),
    workoutStatus: buildWorkoutStatus(),
    memories: coachMemoryOn() ? getCoachMemories().map((m) => m.text) : [],
    coachLog: buildCoachLogPayload(),
    coachSummaries: coachMemoryOn()
      ? getCoachSummaries().slice(-8).map((x) => ({ from: x.from, to: x.to, text: x.text }))
      : [],
    today: getTodayDateString(),
    nowTime: (() => {
      const n = new Date();
      return `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`;
    })()
  };
}

// Single place that talks to /api/chat, with the same retry behaviour the
// food coach already uses.
async function callCoachAPI(payload) {
  const session = getSession();
  if (!session || !session.token) throw new Error('Nejste přihlášen');

  const body = JSON.stringify(payload);
  let data = null;
  let netError = false;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(apiUrl('/api/chat'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.token}`
        },
        body
      });
      data = await resp.json().catch(() => ({}));
      netError = false;
      if (data && data.success) break;
      if (resp.status === 503 && attempt < 1) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      break;
    } catch (e) {
      console.error('Coach fetch error:', e);
      netError = true;
      if (attempt < 1) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
    }
  }
  if (netError) throw new Error('spojení vypadlo bro, zkus to ještě jednou');
  return data;
}

// Open the coach and send a message on the user's behalf (used by the plan
// screen's "Vyměnit jídlo" / "Chci plán" buttons).
function askCoach(text) {
  openCoach();
  const input = document.getElementById('coach-input');
  if (input) {
    input.value = text;
    sendCoachMessage();
  }
}

// ==========================================================================
// ONBOARDING — chat s koučem místo formuláře
// ==========================================================================
// The coach drives the whole thing: it asks one question at a time and calls
// save_profile / compute_targets / set_workout_plan / set_meal_plan through
// Gemini function calling. There is no form and no fixed question order.

let onboardingBusy = false;

const ONBOARDING_OPENER = 'ahoj, jsem tvůj kouč. pojďme si to nastavit ||| co chceš dokázat — zpevnit, zhubnout, nebo nabrat?';

function onboardingNeeded() {
  return !appState.onboardingDone && !hasPlan();
}

function appendOnboardingBubble(text, role, animate) {
  const box = document.getElementById('onb-messages');
  if (!box) return null;
  const el = document.createElement('div');
  el.className = `coach-bubble ${role}`;
  box.appendChild(el);
  if (animate && role === 'assistant') {
    renderCoachLines(el, text, box);
  } else {
    el.innerHTML = formatCoachText(text);
  }
  box.scrollTop = box.scrollHeight;
  return el;
}

function renderOnboardingHistory() {
  const box = document.getElementById('onb-messages');
  if (!box) return;
  box.innerHTML = '';
  (appState.onboardingChat || []).forEach((m) => {
    m.text.split(/\s*\|\|\|\s*/).filter(Boolean).forEach((part) => {
      appendOnboardingBubble(part, m.role, false);
    });
  });
}

function startOnboarding(force) {
  const overlay = document.getElementById('onboarding-overlay');
  if (!overlay) return;
  if (force) appState.onboardingDone = false;
  overlay.classList.add('active');
  document.body.style.overflow = 'hidden';

  if (!appState.onboardingChat.length) {
    ONBOARDING_OPENER.split(/\s*\|\|\|\s*/).forEach((part, i) => {
      setTimeout(() => appendOnboardingBubble(part.trim(), 'assistant', true), i * 700);
    });
    appState.onboardingChat.push({ role: 'assistant', text: ONBOARDING_OPENER });
    saveState();
  } else {
    renderOnboardingHistory();
  }
  setTimeout(() => {
    const inp = document.getElementById('onb-input');
    if (inp) inp.focus();
  }, 400);
}

function finishOnboarding() {
  const overlay = document.getElementById('onboarding-overlay');
  appState.onboardingDone = true;
  saveState();
  if (overlay) overlay.classList.remove('active');
  document.body.style.overflow = '';
  renderDashboard();
  renderPlanScreen();
}

// Progress hint under the header — purely informative, the coach decides flow.
function updateOnboardingProgress() {
  const el = document.getElementById('onb-progress');
  if (!el) return;
  const p = appState.profile || {};
  const fields = ['goal', 'sex', 'age', 'heightCm', 'weightKg', 'trainingDaysPerWeek', 'equipment', 'experience'];
  const filled = fields.filter((f) => p[f] != null && p[f] !== '').length;
  const pct = Math.round((filled / fields.length) * 100);
  el.querySelector('.onb-progress-fill').style.width = `${pct}%`;
  const label = el.querySelector('.onb-progress-label');
  if (hasPlan()) {
    label.textContent = 'plán hotový';
  } else if (filled >= fields.length) {
    label.textContent = 'skládám ti plán…';
  } else {
    label.textContent = `${filled}/${fields.length} zjištěno`;
  }
}

async function sendOnboardingMessage() {
  const input = document.getElementById('onb-input');
  const sendBtn = document.getElementById('onb-send');
  if (!input || onboardingBusy) return;
  const message = input.value.trim();
  if (!message) return;

  input.value = '';
  onboardingBusy = true;
  if (sendBtn) sendBtn.disabled = true;

  appendOnboardingBubble(message, 'user', false);
  appState.onboardingChat.push({ role: 'user', text: message });
  saveState();

  const typing = appendOnboardingBubble('Píše…', 'assistant');
  if (typing) typing.classList.add('typing');

  try {
    const payload = buildCoachPayload(message, {
      mode: 'onboarding',
      history: appState.onboardingChat.slice(0, -1).slice(-20)
    });
    const data = await callCoachAPI(payload);
    if (typing) typing.remove();

    if (data && data.success && data.reply) {
      applyCoachPlanUpdate(data);
      updateOnboardingProgress();

      const parts = String(data.reply).split(/\s*\|\|\|\s*/).map((s) => s.trim()).filter(Boolean).slice(0, 3);
      parts.forEach((b, i) => setTimeout(() => appendOnboardingBubble(b, 'assistant', true), i * 600));
      appState.onboardingChat.push({ role: 'assistant', text: parts.join(' ||| ') });
      saveState();

      // Once the coach has produced both plans, offer the way out.
      if (appState.workoutPlan && appState.mealPlan) {
        setTimeout(() => showOnboardingDone(), parts.length * 600 + 400);
      }
    } else {
      appendOnboardingBubble((data && data.error) || 'sorry, jsem teď dost cooked, zkus to za chvíli', 'assistant');
    }
  } catch (e) {
    if (typing) typing.remove();
    appendOnboardingBubble(e.message || 'něco se pokazilo, zkus to znovu', 'assistant');
  } finally {
    onboardingBusy = false;
    if (sendBtn) sendBtn.disabled = false;
    input.focus();
  }
}

function showOnboardingDone() {
  const box = document.getElementById('onb-messages');
  if (!box || document.getElementById('onb-done-card')) return;
  const g = appState.goals || {};
  const card = document.createElement('div');
  card.className = 'coach-action-card';
  card.id = 'onb-done-card';
  card.innerHTML = `
    <div class="coach-action-summary">✅ Plán je hotový\n${g.calories} kcal denně · B ${g.protein} g · S ${g.carbs} g · T ${g.fat} g\nSplit: ${appState.workoutPlan.split}</div>
    <div class="coach-action-ask">Můžeš se na něj mrknout a kdykoliv mi napsat o změnu.</div>
    <div class="coach-action-buttons">
      <button class="coach-action-btn confirm" id="onb-go">Ukázat plán</button>
    </div>`;
  box.appendChild(card);
  box.scrollTop = box.scrollHeight;
  document.getElementById('onb-go').addEventListener('click', () => {
    finishOnboarding();
    openPlanScreen('workout');
  });
}

function initOnboardingHandlers() {
  const input = document.getElementById('onb-input');
  const sendBtn = document.getElementById('onb-send');
  const skipBtn = document.getElementById('onb-skip');
  const restartBtn = document.getElementById('btn-restart-onboarding');

  if (sendBtn) sendBtn.addEventListener('click', sendOnboardingMessage);
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); sendOnboardingMessage(); }
    });
  }
  if (skipBtn) {
    skipBtn.addEventListener('click', () => {
      appState.onboardingDone = true;
      saveState();
      const overlay = document.getElementById('onboarding-overlay');
      if (overlay) overlay.classList.remove('active');
      document.body.style.overflow = '';
    });
  }
  if (restartBtn) {
    restartBtn.addEventListener('click', () => {
      if (!confirm('Začít nastavení s koučem znovu? Tvůj profil a plán se přepíšou.')) return;
      appState.onboardingChat = [];
      appState.onboardingDone = false;
      saveState();
      startOnboarding(true);
    });
  }
}

// ==========================================================================
// PLAN SCREEN HANDLERS
// ==========================================================================

function initPlanHandlers() {
  const wTab = document.getElementById('plan-tab-workout');
  const mTab = document.getElementById('plan-tab-meals');
  const coachBtn = document.getElementById('plan-coach-btn');

  if (wTab) wTab.addEventListener('click', () => { planViewTab = 'workout'; renderPlanScreen(); });
  if (mTab) mTab.addEventListener('click', () => { planViewTab = 'meals'; renderPlanScreen(); });
  if (coachBtn) coachBtn.addEventListener('click', () => openCoach());
}

// ==========================================================================
// KONTROLA JÍDLA PODLE PLÁNU — vyfoť talíř, appka řekne jestli sedí
// ==========================================================================
// The user photographs what is actually on the plate; the AI compares it with
// the planned meal and says whether to eat more, less, or that it is fine.
// "Ukaž mi to" then renders the corrected plate with the image model.

let mealCheckState = null; // { meal, dayKey, photo, verdict }

const MEAL_CHECK_MODEL_IMAGE = 'gemini-2.5-flash-image';

function plannedMealSummary(meal) {
  const items = (meal.items || []).map((i) => `${i.name} ${i.amount}`).join(', ');
  return `${meal.name} (${items}) — ${meal.calories} kcal, B ${meal.protein} g, S ${meal.carbs} g, T ${meal.fat} g`;
}

// Ask Gemini to compare the photo against the planned meal.
async function analyzePlannedMeal(photoBase64, meal) {
  const session = getSession();
  if (!session) throw new Error('Nejste přihlášen');

  const small = await downscaleImage(photoBase64, 768, 0.72);
  const m = /^data:(image\/[a-zA-Z+]+);base64,(.+)$/.exec(small);
  if (!m) throw new Error('Neplatná fotka');

  const systemInstruction = `Jsi nutriční specialista. Uživatel má naplánované jídlo a vyfotil, co má reálně na talíři. Porovnej fotku s plánem a řekni, jestli to sedí.

PLÁNOVANÉ JÍDLO:
${plannedMealSummary(meal)}

POSTUP:
1. Identifikuj VŠECHNY viditelné složky na fotce a odhadni jejich hmotnost. Domácí porce bývají MENŠÍ než restaurační — při pochybnostech odhadni méně.
2. Spočítej skutečné kalorie a makra toho, co je na fotce.
3. Porovnej s plánem a rozhodni:
   - "ok" = kalorie jsou do ±12 % plánu
   - "more" = na talíři je VÝRAZNĚ MÍŇ, než má být → user má sníst ještě něco
   - "less" = na talíři je VÝRAZNĚ VÍC → user má ubrat
4. V "advice" napiš JEDNU krátkou větu česky, neformálně, malým písmenem, bez tečky na konci. Konkrétně kolik gramů čeho ubrat/přidat.
5. V "adjustments" uveď konkrétní úpravy (co a kolik gramů). Když je verdikt "ok", nech pole prázdné.

Vrať POUZE validní JSON, žádný markdown:
{
  "detected": [{"name":"český název","amount":"150g","calories":200,"protein":20,"carbs":10,"fat":5}],
  "total": {"calories":200,"protein":20,"carbs":10,"fat":5},
  "verdict": "ok" | "more" | "less",
  "diffCalories": -120,
  "advice": "sněz ještě asi 60 g rýže",
  "adjustments": [{"action":"add"|"remove","item":"rýže","grams":60}]
}`;

  const payload = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{
      role: 'user',
      parts: [
        { text: 'Porovnej tuhle fotku s plánovaným jídlem podle pravidel.' },
        { inlineData: { mimeType: m[1], data: m[2] } }
      ]
    }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 2048 }
  };

  const resp = await fetch(apiUrl('/api/gemini'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.token}` },
    body: JSON.stringify(payload)
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error((data.error && data.error.message) || 'AI je teď vytížená, zkus to za chvíli');

  const cand = data.candidates && data.candidates[0];
  const text = cand && cand.content && Array.isArray(cand.content.parts)
    ? cand.content.parts.map((p) => p.text || '').join('').trim()
    : '';
  if (!text) throw new Error('AI nevrátila odpověď');

  const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    const s = cleaned.indexOf('{');
    const en = cleaned.lastIndexOf('}');
    if (s === -1 || en === -1) throw new Error('AI vrátila nečitelnou odpověď');
    parsed = JSON.parse(cleaned.slice(s, en + 1));
  }
  if (!['ok', 'more', 'less'].includes(parsed.verdict)) parsed.verdict = 'ok';
  return parsed;
}

// Render the corrected plate with the image model ("nano banana").
async function renderCorrectedPlate(photoBase64, verdict, meal) {
  const session = getSession();
  if (!session) throw new Error('Nejste přihlášen');

  const small = await downscaleImage(photoBase64, 768, 0.8);
  const m = /^data:(image\/[a-zA-Z+]+);base64,(.+)$/.exec(small);
  if (!m) throw new Error('Neplatná fotka');

  const adj = (verdict.adjustments || [])
    .map((a) => `${a.action === 'add' ? 'přidej' : 'uber'} ${a.grams} g — ${a.item}`)
    .join('; ');

  const prompt = verdict.verdict === 'ok'
    ? `Uprav tuhle fotku jídla tak, aby vypadala jako ideální porce podle plánu: ${plannedMealSummary(meal)}. Zachovej stejný talíř, úhel i osvětlení, jen dolaď množství. Fotorealisticky.`
    : `Uprav tuhle fotku jídla podle instrukcí: ${adj}. Zachovej PŘESNĚ stejný talíř, stejný úhel pohledu, stejné osvětlení i pozadí — změň jen množství jídla na talíři, ať je vidět, jak má porce správně vypadat. Fotorealisticky, žádný text ani popisky v obrázku.`;

  const payload = {
    __model: MEAL_CHECK_MODEL_IMAGE,
    contents: [{
      role: 'user',
      parts: [{ text: prompt }, { inlineData: { mimeType: m[1], data: m[2] } }]
    }],
    generationConfig: { responseModalities: ['IMAGE'] }
  };

  const resp = await fetch(apiUrl('/api/gemini'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.token}` },
    body: JSON.stringify(payload)
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error((data.error && data.error.message) || 'Obrázek se nepovedlo vygenerovat');

  const cand = data.candidates && data.candidates[0];
  const parts = (cand && cand.content && Array.isArray(cand.content.parts)) ? cand.content.parts : [];
  const img = parts.find((p) => p.inlineData && p.inlineData.data);
  if (!img) throw new Error('Model nevrátil obrázek');
  return `data:${img.inlineData.mimeType || 'image/png'};base64,${img.inlineData.data}`;
}

// ---- Meal check UI ----

function openMealCheck(meal, dayKey) {
  mealCheckState = { meal, dayKey, photo: null, verdict: null };
  const input = document.getElementById('meal-check-input');
  if (input) { input.value = ''; input.click(); }
}

function closeMealCheck() {
  const modal = document.getElementById('meal-check-modal');
  if (modal) modal.classList.remove('active');
  mealCheckState = null;
  mealChat = null;
}

function showMealCheckModal() {
  const modal = document.getElementById('meal-check-modal');
  if (modal) modal.classList.add('active');
}

function renderMealCheckBody(html) {
  const body = document.getElementById('meal-check-body');
  if (body) body.innerHTML = html;
}

async function handleMealCheckPhoto(file) {
  if (!file || !mealCheckState) return;
  const dataUrl = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  }).catch(() => null);
  if (!dataUrl) { showToast('Nepodařilo se načíst fotku'); return; }

  mealCheckState.photo = dataUrl;
  showMealCheckModal();
  renderMealCheckBody(`
    <div class="mc-photo-wrap"><img src="${dataUrl}" alt="tvoje jídlo"></div>
    <div class="mc-loading"><div class="mc-spinner"></div><span>porovnávám s plánem…</span></div>`);

  try {
    const verdict = await analyzePlannedMeal(dataUrl, mealCheckState.meal);
    if (!mealCheckState) return; // user closed it meanwhile
    mealCheckState.verdict = verdict;
    renderMealCheckVerdict();
  } catch (e) {
    renderMealCheckBody(`
      <div class="mc-photo-wrap"><img src="${dataUrl}" alt="tvoje jídlo"></div>
      <div class="mc-error">${e.message || 'Nepovedlo se to vyhodnotit'}</div>
      <button class="mc-btn secondary" id="mc-retry" type="button">Zkusit znovu</button>`);
    const r = document.getElementById('mc-retry');
    if (r) r.addEventListener('click', () => handleMealCheckPhoto(file));
  }
}

function renderMealCheckVerdict() {
  const { meal, verdict, photo } = mealCheckState;
  const badge = { ok: 'Sedí to', more: 'Sněz ještě', less: 'Uber trochu' }[verdict.verdict];
  const tone = { ok: 'good', more: 'warn', less: 'warn' }[verdict.verdict];
  const t = verdict.total || {};
  const diff = Math.round(Number(verdict.diffCalories) || 0);
  const diffTxt = diff === 0 ? '' : (diff > 0 ? `+${diff}` : `${diff}`) + ' kcal oproti plánu';

  renderMealCheckBody(`
    <div class="mc-photo-wrap"><img src="${photo}" alt="tvoje jídlo"></div>
    <div class="mc-verdict ${tone}">
      <div class="mc-verdict-badge">${badge}</div>
      <div class="mc-verdict-advice">${verdict.advice || ''}</div>
      ${diffTxt ? `<div class="mc-verdict-diff">${diffTxt}</div>` : ''}
    </div>
    <div class="mc-compare">
      <div class="mc-compare-col">
        <span class="mc-compare-label">Na talíři</span>
        <span class="mc-compare-val">${Math.round(t.calories || 0)} kcal</span>
        <span class="mc-compare-sub">B ${Math.round(t.protein || 0)} · S ${Math.round(t.carbs || 0)} · T ${Math.round(t.fat || 0)}</span>
      </div>
      <div class="mc-compare-col">
        <span class="mc-compare-label">Plán</span>
        <span class="mc-compare-val">${meal.calories} kcal</span>
        <span class="mc-compare-sub">B ${Math.round(meal.protein)} · S ${Math.round(meal.carbs)} · T ${Math.round(meal.fat)}</span>
      </div>
    </div>
    ${(verdict.detected || []).length ? `<div class="mc-detected">${verdict.detected.map((d) => `<span>${d.name} ${d.amount}</span>`).join('')}</div>` : ''}
    <div id="mc-image-slot"></div>
    <div class="mc-actions">
      ${verdict.verdict !== 'ok' ? '<button class="mc-btn secondary" id="mc-visualize" type="button">Ukaž mi to</button>' : ''}
      <button class="mc-btn primary" id="mc-log" type="button">Zapsat, co mám na talíři</button>
    </div>
    <div class="mc-chat-divider"><span>nebo se domluv s koučem</span></div>
    <div id="mc-chat-slot"></div>`);

  const viz = document.getElementById('mc-visualize');
  if (viz) viz.addEventListener('click', visualizeCorrectedPlate);

  const log = document.getElementById('mc-log');
  if (log) log.addEventListener('click', logDetectedMeal);

  // Same contextual chat as the meal card, but it also knows the photo verdict.
  const slot = document.getElementById('mc-chat-slot');
  if (slot) mountMealChat(slot, { meal, dayKey: mealCheckState.dayKey, verdict, photo });
}

async function visualizeCorrectedPlate() {
  const btn = document.getElementById('mc-visualize');
  const slot = document.getElementById('mc-image-slot');
  if (!btn || !slot || !mealCheckState) return;
  btn.disabled = true;
  slot.innerHTML = '<div class="mc-loading"><div class="mc-spinner"></div><span>kreslím, jak to má vypadat…</span></div>';
  try {
    const url = await renderCorrectedPlate(mealCheckState.photo, mealCheckState.verdict, mealCheckState.meal);
    slot.innerHTML = `
      <div class="mc-generated">
        <span class="mc-generated-label">Takhle by to mělo vypadat</span>
        <img src="${url}" alt="upravená porce">
      </div>`;
  } catch (e) {
    slot.innerHTML = `<div class="mc-error">${e.message || 'Obrázek se nepovedlo vygenerovat'}</div>`;
    btn.disabled = false;
  }
}

// Log what is actually on the plate (not the planned meal) into the diary.
function logDetectedMeal() {
  if (!mealCheckState || !mealCheckState.verdict) return;
  const { meal, verdict } = mealCheckState;
  const items = verdict.detected || [];
  if (!items.length) { showToast('Nebylo co zapsat'); return; }

  const date = getTodayDateString();
  if (!appState.logs[date]) appState.logs[date] = [];
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const catId = czCategoryToId(meal.category);

  // Replace anything this planned meal already wrote, so checking after
  // ticking doesn't double-count.
  appState.logs[date] = appState.logs[date].filter((i) => i.fromPlan !== meal.id);
  items.forEach((it) => {
    appState.logs[date].push({
      id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
      time: timeStr,
      name: it.name,
      amount: it.amount || '100g',
      calories: Math.round(Number(it.calories) || 0),
      protein: Math.round((Number(it.protein) || 0) * 10) / 10,
      carbs: Math.round((Number(it.carbs) || 0) * 10) / 10,
      fat: Math.round((Number(it.fat) || 0) * 10) / 10,
      category: catId,
      fromPlan: meal.id
    });
  });
  const checks = getMealChecks(date);
  if (!checks.includes(meal.id)) checks.push(meal.id);

  saveState();
  renderDashboard();
  renderPlanScreen();
  closeMealCheck();
  showToast('Zapsáno podle fotky ✓');
}

function initMealCheckHandlers() {
  const input = document.getElementById('meal-check-input');
  const closeBtn = document.getElementById('meal-check-close');
  const modal = document.getElementById('meal-check-modal');

  if (input) input.addEventListener('change', (e) => handleMealCheckPhoto(e.target.files[0]));
  if (closeBtn) closeBtn.addEventListener('click', closeMealCheck);
  if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) closeMealCheck(); });
}

// ==========================================================================
// MALÉ FUNKCE JÍDELNÍČKU
// ==========================================================================

// ---- Zámek jídla: uzamčené jídlo kouč při přegenerování nemá měnit ----
function getMealLocks() {
  if (!Array.isArray(appState.mealLocks)) appState.mealLocks = [];
  if (!appState.exerciseLogs || typeof appState.exerciseLogs !== 'object') appState.exerciseLogs = {};
  return appState.mealLocks;
}

function isMealLocked(mealId) {
  return getMealLocks().includes(mealId);
}

function toggleMealLock(mealId) {
  const locks = getMealLocks();
  const i = locks.indexOf(mealId);
  if (i === -1) { locks.push(mealId); showToast('Jídlo zamčeno 🔒'); }
  else { locks.splice(i, 1); showToast('Jídlo odemčeno'); }
  saveState();
  renderPlanScreen();
}

// ---- Denní souhrn a odchylka od cílů ----
function dayTotals(dayKey) {
  return getMealsForDay(dayKey).reduce((s, m) => ({
    calories: s.calories + m.calories,
    protein: s.protein + m.protein,
    carbs: s.carbs + m.carbs,
    fat: s.fat + m.fat
  }), { calories: 0, protein: 0, carbs: 0, fat: 0 });
}

// How far a day's plan is from the calorie target, as a signed percentage.
function dayTargetDrift(dayKey) {
  const goal = (appState.goals && appState.goals.calories) || 0;
  if (!goal) return null;
  const kcal = dayTotals(dayKey).calories;
  if (!kcal) return null;
  return Math.round(((kcal - goal) / goal) * 100);
}

function weekSummary() {
  const days = PLAN_DAY_KEYS.filter((k) => getMealsForDay(k).length);
  if (!days.length) return null;
  const sum = days.reduce((s, k) => {
    const t = dayTotals(k);
    return {
      calories: s.calories + t.calories,
      protein: s.protein + t.protein,
      carbs: s.carbs + t.carbs,
      fat: s.fat + t.fat
    };
  }, { calories: 0, protein: 0, carbs: 0, fat: 0 });
  return {
    days: days.length,
    avgCalories: Math.round(sum.calories / days.length),
    avgProtein: Math.round(sum.protein / days.length),
    avgCarbs: Math.round(sum.carbs / days.length),
    avgFat: Math.round(sum.fat / days.length)
  };
}

// ---- Kolik ještě zbývá do dnešního cíle ----
function remainingToday() {
  const date = getTodayDateString();
  const eaten = (appState.logs[date] || []).reduce((s, i) => ({
    calories: s.calories + (Number(i.calories) || 0),
    protein: s.protein + (Number(i.protein) || 0)
  }), { calories: 0, protein: 0 });
  const g = appState.goals || {};
  return {
    calories: Math.max(0, Math.round((g.calories || 0) - eaten.calories)),
    protein: Math.max(0, Math.round((g.protein || 0) - eaten.protein))
  };
}

// ---- Nákupní seznam: sečte suroviny přes celý týden ----
function buildShoppingList() {
  const totals = {};
  PLAN_DAY_KEYS.forEach((k) => {
    getMealsForDay(k).forEach((m) => {
      (m.items || []).forEach((it) => {
        const key = normalizeFoodName(it.name);
        const grams = parseFloat(String(it.amount).replace(',', '.')) || 0;
        const unit = /ml/i.test(it.amount || '') ? 'ml' : 'g';
        if (!totals[key]) totals[key] = { name: it.name, grams: 0, unit };
        totals[key].grams += grams;
      });
    });
  });
  return Object.values(totals)
    .sort((a, b) => b.grams - a.grams)
    .map((x) => ({ name: x.name, amount: `${Math.round(x.grams)} ${x.unit}` }));
}

function openShoppingList() {
  const list = buildShoppingList();
  const modal = document.getElementById('shopping-modal');
  const body = document.getElementById('shopping-body');
  if (!modal || !body) return;

  if (!list.length) {
    body.innerHTML = '<div class="plan-empty-sub" style="padding:24px 0;text-align:center;">Jídelníček je prázdný</div>';
  } else {
    const bought = new Set(Array.isArray(appState.shoppingBought) ? appState.shoppingBought : []);
    body.innerHTML = list.map((x, i) => `
      <label class="shop-row${bought.has(x.name) ? ' bought' : ''}">
        <input type="checkbox" data-name="${x.name.replace(/"/g, '&quot;')}"${bought.has(x.name) ? ' checked' : ''}>
        <span class="shop-name">${x.name}</span>
        <span class="shop-amount">${x.amount}</span>
      </label>`).join('');
    body.querySelectorAll('input[type=checkbox]').forEach((cb) => {
      cb.addEventListener('change', () => {
        if (!Array.isArray(appState.shoppingBought)) appState.shoppingBought = [];
  if (!Array.isArray(appState.miniApps)) appState.miniApps = [];
  if (appState.activeSession === undefined) appState.activeSession = null;
  if (appState.activeSession && !sessionLooksUsable(appState.activeSession)) {
    appState.activeSession = null;
  }
  if (!Array.isArray(appState.sessionHistory)) appState.sessionHistory = [];
        const n = cb.getAttribute('data-name');
        const idx = appState.shoppingBought.indexOf(n);
        if (cb.checked && idx === -1) appState.shoppingBought.push(n);
        if (!cb.checked && idx !== -1) appState.shoppingBought.splice(idx, 1);
        cb.closest('.shop-row').classList.toggle('bought', cb.checked);
        saveState();
      });
    });
  }
  modal.classList.add('active');
}

// ---- Označit celý den jako snědený ----
function markDayEaten(dayKey) {
  const meals = getMealsForDay(dayKey);
  if (!meals.length) return;
  const date = getTodayDateString();
  const checks = getMealChecks(date);
  const pending = meals.filter((m) => !checks.includes(m.id));
  if (!pending.length) { showToast('Už je odškrtnuto všechno'); return; }
  pending.forEach((m) => togglePlannedMealSilent(m, date));
  saveState();
  renderPlanScreen();
  renderDashboard();
  showToast(`Zapsáno ${pending.length} jídel ✓`);
}

// Same as togglePlannedMeal but without the per-meal toast / re-render, so
// marking a whole day doesn't fire six toasts and six full re-renders.
function togglePlannedMealSilent(meal, date) {
  const checks = getMealChecks(date);
  if (checks.includes(meal.id)) return;
  checks.push(meal.id);
  if (!appState.logs[date]) appState.logs[date] = [];
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const catId = czCategoryToId(meal.category);
  (meal.items || []).forEach((it) => {
    appState.logs[date].push({
      id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
      time: timeStr,
      name: it.name,
      amount: it.amount || '100g',
      calories: Math.round(Number(it.calories) || 0),
      protein: Math.round((Number(it.protein) || 0) * 10) / 10,
      carbs: Math.round((Number(it.carbs) || 0) * 10) / 10,
      fat: Math.round((Number(it.fat) || 0) * 10) / 10,
      category: catId,
      fromPlan: meal.id
    });
  });
}

// ---- Export jídelníčku jako text ----
function mealPlanAsText() {
  const g = appState.goals || {};
  const lines = [`Můj jídelníček — ${g.calories} kcal, B ${g.protein} g, S ${g.carbs} g, T ${g.fat} g`, ''];
  PLAN_DAY_KEYS.forEach((k) => {
    const meals = getMealsForDay(k);
    if (!meals.length) return;
    const t = dayTotals(k);
    lines.push(`${PLAN_DAY_CZ[k]} (${Math.round(t.calories)} kcal):`);
    meals.forEach((m) => {
      lines.push(`  ${m.category}: ${m.name} — ${m.calories} kcal`);
      (m.items || []).forEach((i) => lines.push(`    · ${i.name} ${i.amount}`));
    });
    lines.push('');
  });
  return lines.join('\n');
}

async function shareMealPlan() {
  const text = mealPlanAsText();
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Můj jídelníček', text });
      return;
    }
    await navigator.clipboard.writeText(text);
    showToast('Jídelníček zkopírován ✓');
  } catch (e) {
    if (e && e.name === 'AbortError') return; // user dismissed the share sheet
    showToast('Nepodařilo se sdílet');
  }
}

function initShoppingHandlers() {
  const modal = document.getElementById('shopping-modal');
  const closeBtn = document.getElementById('shopping-close');
  const clearBtn = document.getElementById('shopping-clear');
  if (closeBtn) closeBtn.addEventListener('click', () => modal.classList.remove('active'));
  if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('active'); });
  if (clearBtn) clearBtn.addEventListener('click', () => {
    appState.shoppingBought = [];
    saveState();
    openShoppingList();
  });
}

// ==========================================================================
// LOGOVÁNÍ VAH U CVIKŮ — progressive overload
// ==========================================================================
// History is keyed by the NORMALISED EXERCISE NAME, not by the exercise id.
// The coach regenerates the workout plan (and with it every exercise id)
// whenever it rebuilds a day, so an id-keyed history would be wiped on the
// first "přegeneruj mi trénink". Names survive that.

function normalizeExerciseName(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')  // strip diacritics
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function getExerciseLogs() {
  if (!appState.exerciseLogs || typeof appState.exerciseLogs !== 'object') {
    appState.exerciseLogs = {};
  }
  return appState.exerciseLogs;
}

// Sloučí dvě mapy historie cviků po jednotlivých datech, aby při cloud syncu
// nebo odpovědi kouče nikdy nezmizely starší odjeté tréninky.
function mergeExerciseLogsMap(base, incoming) {
  const out = {};
  const addSource = (src) => {
    if (!src || typeof src !== 'object') return;
    Object.keys(src).forEach((rawKey) => {
      const entry = src[rawKey];
      if (!entry || typeof entry !== 'object') return;
      const name = String(entry.name || rawKey).trim();
      const key = normalizeExerciseName(name || rawKey);
      if (!key) return;
      if (!out[key]) out[key] = { name: name || rawKey, byDate: {} };
      if (name) out[key].name = name;
      if (Array.isArray(entry.sessions)) {
        entry.sessions.forEach((s) => {
          if (s && s.date && Array.isArray(s.sets) && s.sets.length) {
            out[key].byDate[s.date] = { date: s.date, sets: s.sets };
          }
        });
      }
    });
  };
  addSource(base);
  addSource(incoming);
  const finalMap = {};
  Object.keys(out).forEach((key) => {
    const sessions = Object.values(out[key].byDate)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-200);
    finalMap[key] = { name: out[key].name, sessions };
  });
  return finalMap;
}

function formatShortCzDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  const [y, m, d] = parts;
  const curYear = String(new Date().getFullYear());
  return y === curYear ? `${Number(d)}. ${Number(m)}.` : `${Number(d)}. ${Number(m)}. ${y}`;
}

// All sessions for an exercise, newest first.
function getExerciseHistory(name) {
  const entry = getExerciseLogs()[normalizeExerciseName(name)];
  if (!entry || !Array.isArray(entry.sessions)) return [];
  return entry.sessions.slice().sort((a, b) => b.date.localeCompare(a.date));
}

// The most recent session BEFORE the given date (so today's own entry doesn't
// become its own "last time").
function getLastExerciseSession(name, beforeDate) {
  const hist = getExerciseHistory(name);
  if (!beforeDate) return hist[0] || null;
  return hist.find((s) => s.date < beforeDate) || null;
}

function getSessionForDate(name, date) {
  return getExerciseHistory(name).find((s) => s.date === date) || null;
}

// Total volume of a session: Σ weight × reps.
function sessionVolume(session) {
  if (!session || !Array.isArray(session.sets)) return 0;
  return session.sets.reduce((s, x) => s + (Number(x.w) || 0) * (Number(x.r) || 0), 0);
}

// Heaviest set of a session (the number people actually track).
function sessionTopSet(session) {
  if (!session || !Array.isArray(session.sets) || !session.sets.length) return null;
  return session.sets.reduce((best, x) => {
    const w = Number(x.w) || 0;
    const bw = Number(best.w) || 0;
    if (w > bw) return x;
    if (w === bw && (Number(x.r) || 0) > (Number(best.r) || 0)) return x;
    return best;
  }, session.sets[0]);
}

function formatSet(set) {
  if (!set) return '';
  const w = Number(set.w) || 0;
  const r = Number(set.r) || 0;
  const wTxt = Number.isInteger(w) ? String(w) : String(w).replace('.', ',');
  return `${wTxt} kg × ${r}`;
}

// Write (or overwrite) one day's sets for an exercise. Empty sets clear the day.
function logExerciseSession(name, date, sets) {
  const logs = getExerciseLogs();
  const key = normalizeExerciseName(name);
  if (!key) return;
  if (!logs[key]) logs[key] = { name, sessions: [] };
  logs[key].name = name; // keep the prettiest spelling we have seen

  const clean = (sets || [])
    .map((s) => ({ w: Math.round((Number(s.w) || 0) * 10) / 10, r: Math.round(Number(s.r) || 0) }))
    .filter((s) => s.w > 0 && s.r > 0);

  logs[key].sessions = logs[key].sessions.filter((s) => s.date !== date);
  if (clean.length) logs[key].sessions.push({ date, sets: clean });
  logs[key].sessions.sort((a, b) => a.date.localeCompare(b.date));
  // A year of history per exercise is plenty and keeps the blob small.
  if (logs[key].sessions.length > 200) {
    logs[key].sessions = logs[key].sessions.slice(-200);
  }
  saveState();
}

// Is the exercise stalled? True when the top-set weight hasn't improved across
// the last `n` sessions (and there are at least that many).
function isExerciseStalled(name, n = 3) {
  const hist = getExerciseHistory(name).slice(0, n);
  if (hist.length < n) return false;
  const weights = hist.map((s) => { const t = sessionTopSet(s); return t ? Number(t.w) || 0 : 0; });
  return Math.max(...weights) <= weights[weights.length - 1];
}

// Suggest the next top set: nudge up when the last session hit its rep target.
function suggestNextLoad(name, targetReps) {
  const last = getLastExerciseSession(name);
  const top = sessionTopSet(last);
  if (!top) return null;
  const w = Number(top.w) || 0;
  const r = Number(top.r) || 0;
  // "8-12" → 12 ; "5" → 5
  const goal = parseInt(String(targetReps || '').split(/[-–]/).pop(), 10);
  if (!goal || r < goal) return null;
  const step = w >= 60 ? 5 : 2.5;
  return Math.round((w + step) * 10) / 10;
}

// Sjednotí všechny cviky, které uživatel kdy odjel nebo má v plánu / aktivním
// tréninku, a ke každému připojí kompletní historii zvednutých vah a sérií.
function getAllKnownExercises() {
  const map = {};
  const ensure = (rawName) => {
    const name = String(rawName || '').trim();
    const key = normalizeExerciseName(name);
    if (!key) return null;
    if (!map[key]) {
      map[key] = {
        key,
        name,
        byDate: {},
        targetSets: 3,
        targetReps: '8-12',
        restSec: 90,
        note: '',
        planDays: []
      };
    } else if (name && name.length >= map[key].name.length) {
      map[key].name = name;
    }
    return map[key];
  };

  // 1. Zapsaná historie vah v exerciseLogs
  const logs = getExerciseLogs();
  Object.keys(logs).forEach((k) => {
    const entry = logs[k];
    if (!entry) return;
    const item = ensure(entry.name || k);
    if (!item || !Array.isArray(entry.sessions)) return;
    entry.sessions.forEach((s) => {
      if (s && s.date && Array.isArray(s.sets) && s.sets.length) {
        item.byDate[s.date] = {
          date: s.date,
          sets: s.sets.map((x) => ({ w: Number(x.w) || 0, r: Number(x.r) || 0 })).filter((x) => x.w > 0 && x.r > 0)
        };
      }
    });
  });

  // 2. Historie celých tréninků (sessionHistory) — pojistka, kdyby některý záznam nebyl v exerciseLogs
  if (Array.isArray(appState.sessionHistory)) {
    appState.sessionHistory.forEach((ses) => {
      if (!ses || !ses.date || !Array.isArray(ses.exercises)) return;
      ses.exercises.forEach((ex) => {
        if (!ex || !ex.name) return;
        const item = ensure(ex.name);
        if (!item) return;
        if (Array.isArray(ex.sets) && ex.sets.length && !item.byDate[ses.date]) {
          const clean = ex.sets
            .map((x) => ({ w: Number(x.w) || 0, r: Number(x.r) || 0 }))
            .filter((x) => x.w > 0 && x.r > 0);
          if (clean.length) item.byDate[ses.date] = { date: ses.date, sets: clean };
        }
      });
    });
  }

  // 3. Aktuální tréninkový plán (abychom znali i cílové série/opakování a dny)
  if (appState.workoutPlan && appState.workoutPlan.days) {
    PLAN_DAY_KEYS.forEach((dKey) => {
      const day = appState.workoutPlan.days[dKey];
      if (!day || day.rest || !Array.isArray(day.exercises)) return;
      day.exercises.forEach((ex) => {
        if (!ex || !ex.name) return;
        const item = ensure(ex.name);
        if (!item) return;
        if (ex.sets) item.targetSets = Number(ex.sets) || 3;
        if (ex.reps) item.targetReps = String(ex.reps);
        if (ex.restSec) item.restSec = Number(ex.restSec) || 90;
        if (ex.note && !item.note) item.note = String(ex.note);
        const dayCz = PLAN_DAY_CZ[dKey] || dKey;
        if (!item.planDays.includes(dayCz)) item.planDays.push(dayCz);
      });
    });
  }

  // 4. Právě běžící trénink (activeSession)
  const active = appState.activeSession;
  const activeDate = (active && !active.endedAt && active.date) ? active.date : null;
  if (active && Array.isArray(active.exercises)) {
    active.exercises.forEach((ex) => {
      if (!ex || !ex.name) return;
      const item = ensure(ex.name);
      if (!item) return;
      if (ex.targetSets) item.targetSets = Number(ex.targetSets) || item.targetSets;
      if (ex.targetReps) item.targetReps = String(ex.targetReps);
      if (ex.restSec) item.restSec = Number(ex.restSec) || item.restSec;
      if (ex.note && !item.note) item.note = String(ex.note);
      if (active.date && Array.isArray(ex.sets) && ex.sets.length) {
        const clean = ex.sets
          .map((x) => ({ w: Number(x.w) || 0, r: Number(x.r) || 0 }))
          .filter((x) => x.w > 0 && x.r > 0);
        if (clean.length) item.byDate[active.date] = { date: active.date, sets: clean };
      }
    });
  }

  const list = Object.values(map).map((item) => {
    const sessions = Object.values(item.byDate)
      .filter((s) => s.sets && s.sets.length)
      .sort((a, b) => b.date.localeCompare(a.date));
    // Pokud právě běží trénink a dnes už je zapsaná rozcvičková série, ukazujeme
    // jako „Naposledy“ předchozí trénink, aby uživatel nepřicházel o referenci z minula.
    const lastSession = (activeDate && sessions.find((s) => s.date < activeDate)) || sessions[0] || null;
    const lastTop = sessionTopSet(lastSession);
    const bestSet = sessions.reduce((best, s) => {
      const t = sessionTopSet(s);
      if (!t) return best;
      if (!best) return t;
      if ((Number(t.w) || 0) > (Number(best.w) || 0)) return t;
      if ((Number(t.w) || 0) === (Number(best.w) || 0) && (Number(t.r) || 0) > (Number(best.r) || 0)) return t;
      return best;
    }, null);
    const totalVolume = sessions.reduce((acc, s) => acc + sessionVolume(s), 0);

    return {
      key: item.key,
      name: item.name,
      sessions,
      totalSessions: sessions.length,
      lastSession,
      lastTop,
      bestSet,
      totalVolume: Math.round(totalVolume),
      stalled: isExerciseStalled(item.name),
      targetSets: item.targetSets,
      targetReps: item.targetReps,
      restSec: item.restSec,
      note: item.note,
      planDays: item.planDays
    };
  });

  // Řazení: nejprve cviky s historií (od naposledy odjetých), poté cviky jen v plánu
  list.sort((a, b) => {
    if (a.totalSessions > 0 && b.totalSessions === 0) return -1;
    if (a.totalSessions === 0 && b.totalSessions > 0) return 1;
    const da = a.sessions[0] ? a.sessions[0].date : '';
    const db = b.sessions[0] ? b.sessions[0].date : '';
    if (da !== db) return db.localeCompare(da);
    if (b.totalSessions !== a.totalSessions) return b.totalSessions - a.totalSessions;
    return a.name.localeCompare(b.name, 'cs');
  });

  return list;
}

// Vrátí seznam všech odjetých tréninků (sessions) seřazený od nejnovějšího.
// Spojuje záznamy ze živého tréninku (sessionHistory) i dny zrekonstruované
// z exerciseLogs, takže uživatel vidí i tréninky odškrtané přímo v plánu.
function getAllPastWorkouts() {
  const out = [];
  const coveredDates = new Set();

  if (Array.isArray(appState.sessionHistory)) {
    appState.sessionHistory.forEach((h) => {
      if (!h || !h.date) return;
      coveredDates.add(h.date);
      const durMin = h.durationMin || (h.durationMs ? Math.max(1, Math.round(h.durationMs / 60000)) : null);
      const totSets = h.totalSets || h.sets || (Array.isArray(h.exercises) ? h.exercises.reduce((s, e) => s + ((e.sets && e.sets.length) || 0), 0) : 0);
      const totVol = h.totalVolume || h.volume || (Array.isArray(h.exercises) ? Math.round(h.exercises.reduce((s, e) => s + sessionVolume(e), 0)) : 0);
      out.push({
        id: h.id || ('sh_' + h.date),
        date: h.date,
        title: h.title || 'Trénink',
        durationMin: durMin,
        totalSets: totSets,
        totalVolume: totVol,
        exercises: (h.exercises || []).map((e) => ({
          name: e.name,
          sets: (e.sets || []).map((x) => ({ w: Number(x.w) || 0, r: Number(x.r) || 0 }))
        })).filter((e) => e.sets.length > 0)
      });
    });
  }

  // Doplníme dny z exerciseLogs, které nejsou v sessionHistory
  const byDate = {};
  const logs = getExerciseLogs();
  Object.keys(logs).forEach((k) => {
    const entry = logs[k];
    if (!entry || !Array.isArray(entry.sessions)) return;
    entry.sessions.forEach((s) => {
      if (!s || !s.date || coveredDates.has(s.date) || !Array.isArray(s.sets) || !s.sets.length) return;
      if (!byDate[s.date]) byDate[s.date] = [];
      byDate[s.date].push({
        name: entry.name || k,
        sets: s.sets.map((x) => ({ w: Number(x.w) || 0, r: Number(x.r) || 0 }))
      });
    });
  });

  Object.keys(byDate).forEach((date) => {
    const exList = byDate[date];
    const totalSets = exList.reduce((s, e) => s + e.sets.length, 0);
    const totalVolume = Math.round(exList.reduce((s, e) => s + sessionVolume(e), 0));
    const exKeys = new Set(exList.map((e) => normalizeExerciseName(e.name)));

    // Název odvodíme z plánu pouze tehdy, když se aspoň jeden odjetý cvik
    // shoduje s tímto dnem v plánu — jinak trénink pojmenujeme podle hlavních cviků.
    let title = '';
    if (appState.workoutPlan && appState.workoutPlan.days) {
      const dt = new Date(date + 'T12:00:00');
      if (!isNaN(dt.getTime())) {
        const dayMap = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
        const dKey = dayMap[dt.getDay()];
        const planned = appState.workoutPlan.days[dKey];
        if (planned && planned.title && !planned.rest && Array.isArray(planned.exercises)) {
          const overlaps = planned.exercises.some((pe) => exKeys.has(normalizeExerciseName(pe.name)));
          if (overlaps) title = planned.title;
        }
      }
      if (!title) {
        PLAN_DAY_KEYS.forEach((dKey) => {
          if (title) return;
          const planned = appState.workoutPlan.days[dKey];
          if (planned && planned.title && !planned.rest && Array.isArray(planned.exercises)) {
            const overlaps = planned.exercises.some((pe) => exKeys.has(normalizeExerciseName(pe.name)));
            if (overlaps) title = planned.title;
          }
        });
      }
    }
    if (!title) {
      title = exList.length <= 2
        ? exList.map((e) => e.name).join(', ')
        : `${exList.slice(0, 2).map((e) => e.name).join(', ')} +${exList.length - 2}`;
    }

    out.push({
      id: 'log_' + date,
      date,
      title,
      durationMin: null,
      totalSets,
      totalVolume,
      exercises: exList
    });
  });

  out.sort((a, b) => b.date.localeCompare(a.date));
  return out;
}

// Compact history for the coach's context: all known exercises + recent sessions.
function buildExerciseContext() {
  const all = getAllKnownExercises();
  return all.slice(0, 60).map((ex) => {
    const recent = ex.sessions.slice(0, 5).map((s) => ({
      date: s.date,
      sets: s.sets.map((x) => `${x.w}kg×${x.r}`).join(', '),
      volume: Math.round(sessionVolume(s)),
      top: formatSet(sessionTopSet(s))
    }));
    return {
      name: ex.name,
      best: ex.bestSet ? formatSet(ex.bestSet) : null,
      totalSessions: ex.totalSessions,
      defaultTarget: `${ex.targetSets}×${ex.targetReps}`,
      stalled: ex.stalled,
      recent
    };
  });
}

// ---- Detail cviku: graf vývoje váhy + objem ----

// Inline SVG line chart of top-set weight over time, with volume bars behind.
// Inline so it works under the app's CSP with no charting library.
function exerciseChartSvg(sessions) {
  const W = 320, H = 130, padL = 30, padR = 8, padT = 12, padB = 22;
  const pts = sessions.map((s) => ({
    date: s.date,
    w: Number((sessionTopSet(s) || {}).w) || 0,
    vol: sessionVolume(s)
  }));
  if (pts.length < 2) return '';

  const ws = pts.map((p) => p.w);
  const minW = Math.min(...ws);
  const maxW = Math.max(...ws);
  const span = (maxW - minW) || 1;
  const lo = minW - span * 0.15;
  const hi = maxW + span * 0.15;
  const maxVol = Math.max(...pts.map((p) => p.vol)) || 1;

  const x = (i) => padL + (i * (W - padL - padR)) / (pts.length - 1);
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);

  const bars = pts.map((p, i) => {
    const bw = Math.max(4, (W - padL - padR) / pts.length * 0.42);
    const bh = (p.vol / maxVol) * (H - padT - padB) * 0.55;
    return `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${(H - padB - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="rgba(255,255,255,0.10)"/>`;
  }).join('');

  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.w).toFixed(1)}`).join(' ');
  const dots = pts.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.w).toFixed(1)}" r="3.2" fill="#fff"/>`).join('');

  const fmtDate = (d) => { const [, m, dd] = d.split('-'); return `${Number(dd)}.${Number(m)}.`; };
  const labels = [0, pts.length - 1].map((i) =>
    `<text x="${x(i).toFixed(1)}" y="${H - 6}" fill="rgba(255,255,255,0.4)" font-size="9" text-anchor="${i === 0 ? 'start' : 'end'}">${fmtDate(pts[i].date)}</text>`
  ).join('');
  const yLabels = [maxW, minW].map((v) =>
    `<text x="2" y="${(y(v) + 3).toFixed(1)}" fill="rgba(255,255,255,0.4)" font-size="9">${String(v).replace('.', ',')}</text>`
  ).join('');

  return `<svg class="ex-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Vývoj váhy v čase">
    ${bars}
    <path d="${line}" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    ${dots}${labels}${yLabels}
  </svg>`;
}

function openExerciseDetail(name) {
  const modal = document.getElementById('exercise-modal');
  const body = document.getElementById('exercise-body');
  const title = document.getElementById('exercise-title');
  if (!modal || !body) return;

  const normKey = normalizeExerciseName(name);
  const known = getAllKnownExercises().find((e) => e.key === normKey);
  const hist = known ? known.sessions : getExerciseHistory(name); // newest first
  const chrono = hist.slice().reverse();                          // oldest first, for the chart
  if (title) title.textContent = name;

  const canAddSession = hasActiveSession();
  const activeSes = getSession_();
  const inSessionIdx = (canAddSession && activeSes && Array.isArray(activeSes.exercises))
    ? activeSes.exercises.findIndex((e) => normalizeExerciseName(e.name) === normKey)
    : -1;
  const isCurrentSessionEx = canAddSession && activeSes && inSessionIdx === activeSes.idx;

  let sessionBtnHtml = '';
  if (canAddSession && known && !isCurrentSessionEx) {
    sessionBtnHtml = inSessionIdx >= 0
      ? `<button class="mc-btn" id="ex-add-to-session" type="button" style="margin-top:10px;">🎯 Přepnout na cvik v tréninku (${inSessionIdx + 1}.)</button>`
      : `<button class="mc-btn" id="ex-add-to-session" type="button" style="margin-top:10px;">+ Přidat cvik do dnešního tréninku</button>`;
  }

  const bindSessionBtn = () => {
    const addBtn = document.getElementById('ex-add-to-session');
    if (!addBtn || !known) return;
    addBtn.addEventListener('click', () => {
      modal.classList.remove('active');
      closeWorkoutsModal();
      const cur = getSession_();
      if (inSessionIdx >= 0 && cur && cur.exercises[inSessionIdx]) {
        cur.idx = inSessionIdx;
        sessionEditingSet = -1;
        saveState();
        closeSessionSheet();
        renderSession();
        pingSessionCoach('exercise_change');
      } else {
        addWorkoutExerciseToSession(known, true);
      }
    });
  };

  if (!hist.length) {
    body.innerHTML = `
      <div class="plan-empty-sub" style="padding:24px 0;text-align:center;">U tohoto cviku zatím nemáš zapsané žádné odjeté série.</div>
      ${sessionBtnHtml}
    `;
    bindSessionBtn();
    modal.classList.add('active');
    return;
  }

  const best = hist.reduce((b, s) => {
    const t = sessionTopSet(s);
    return (t && (!b || t.w > b.w)) ? t : b;
  }, null);
  const totalVol = hist.reduce((s, x) => s + sessionVolume(x), 0);
  const first = sessionTopSet(chrono[0]);
  const rawLatest = sessionTopSet(hist[0]);
  const prevCompleted = (canAddSession && activeSes && hist.length > 1 && hist[0].date === activeSes.date)
    ? sessionTopSet(hist[1])
    : null;
  const isWarmupInProgress = !!(prevCompleted && rawLatest && rawLatest.w < prevCompleted.w);
  const latest = isWarmupInProgress ? prevCompleted : rawLatest;
  const chartChrono = (isWarmupInProgress && chrono.length > 2) ? chrono.slice(0, -1) : chrono;
  const gain = (first && latest) ? Math.round((latest.w - first.w) * 10) / 10 : 0;

  body.innerHTML = `
    <div class="ex-stats">
      <div class="ex-stat"><span class="ex-stat-label">Osobák</span><span class="ex-stat-val">${best ? formatSet(best) : '—'}</span></div>
      <div class="ex-stat"><span class="ex-stat-label">Naposledy</span><span class="ex-stat-val">${latest ? formatSet(latest) : '—'}</span></div>
      <div class="ex-stat"><span class="ex-stat-label">Tréninků</span><span class="ex-stat-val">${hist.length}</span></div>
      <div class="ex-stat"><span class="ex-stat-label">Celkový objem</span><span class="ex-stat-val">${Math.round(totalVol).toLocaleString('cs-CZ')} kg</span></div>
    </div>
    ${gain !== 0 ? `<div class="ex-gain ${gain > 0 ? 'up' : 'down'}">${gain > 0 ? '+' : ''}${String(gain).replace('.', ',')} kg od začátku</div>` : ''}
    ${isExerciseStalled(name) ? '<div class="plan-drift over">Váha se 3 tréninky nehnula — řekni si kouči o deload</div>' : ''}
    ${exerciseChartSvg(chartChrono)}
    <div style="font-size:11px;font-weight:700;color:var(--text-3);text-transform:uppercase;letter-spacing:0.5px;margin:10px 0 6px;">Kompletní historie (${hist.length} záznamů)</div>
    <div class="ex-history" style="max-height:280px;overflow-y:auto;">
      ${hist.map((s) => {
        return `<div class="ex-hist-row">
          <span class="ex-hist-date">${formatShortCzDate(s.date)}</span>
          <span class="ex-hist-sets">${s.sets.map((x) => `${String(x.w).replace('.', ',')}×${x.r}`).join(' · ')}</span>
          <span class="ex-hist-vol">${Math.round(sessionVolume(s))} kg</span>
        </div>`;
      }).join('')}
    </div>
    ${sessionBtnHtml}
    <button class="mc-btn secondary" id="ex-ask-coach" type="button" style="margin-top:8px;">Zeptat se kouče na progres</button>`;

  bindSessionBtn();

  const ask = document.getElementById('ex-ask-coach');
  if (ask) ask.addEventListener('click', () => {
    modal.classList.remove('active');
    closeWorkoutsModal();
    if (hasActiveSession()) closeSessionOverlay();
    askCoach(`jak mi roste ${name} za poslední měsíc a co mám dělat dál?`);
  });

  modal.classList.add('active');
}

function initExerciseDetailHandlers() {
  const modal = document.getElementById('exercise-modal');
  const closeBtn = document.getElementById('exercise-close');
  if (closeBtn) closeBtn.addEventListener('click', () => modal.classList.remove('active'));
  if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('active'); });
}

// ==========================================================================
// KATALOG VŠECH WORKOUTŮ & HISTORIE VAH (#workouts-modal)
// ==========================================================================
// Umožňuje kdykoliv (přímo během živého tréninku, v plánu i v historii)
// zobrazit kompletní přehled všech cviků a odjetých tréninků včetně všech vah,
// které uživatel kdy zvedl, a jedním klepnutím cvik přidat do tréninku.

let workoutsModalState = {
  mode: 'history', // 'session' | 'plan' | 'history'
  dayKey: null,
  tab: 'exercises', // 'exercises' | 'sessions'
  query: '',
  expandedKeys: {}
};

function openWorkoutsModal(opts = {}) {
  const modal = document.getElementById('workouts-modal');
  if (!modal) return;
  workoutsModalState.mode = opts.mode || (hasActiveSession() ? 'session' : 'history');
  workoutsModalState.dayKey = opts.dayKey || (hasActiveSession() ? appState.activeSession.dayKey : getActiveDayKey());
  workoutsModalState.tab = opts.tab || 'exercises';
  workoutsModalState.query = '';
  workoutsModalState.expandedKeys = {};

  const searchInput = document.getElementById('workouts-search-input');
  if (searchInput) searchInput.value = '';

  renderWorkoutsModal();
  modal.classList.add('active');
}

function closeWorkoutsModal() {
  const modal = document.getElementById('workouts-modal');
  if (modal) modal.classList.remove('active');
}

function addWorkoutExerciseToSession(exData, switchNow = true) {
  const s = getSession_();
  if (!s || !exData) return;

  const insertIdx = Math.min(s.exercises.length, (typeof s.idx === 'number' ? s.idx + 1 : s.exercises.length));
  const newEx = {
    id: 'ex_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5),
    name: exData.name,
    targetSets: Number(exData.targetSets) || 3,
    targetReps: String(exData.targetReps || '8-12'),
    restSec: Number(exData.restSec) || 90,
    note: exData.note || '',
    sets: []
  };
  s.exercises.splice(insertIdx, 0, newEx);
  if (switchNow) s.idx = insertIdx;

  syncSessionToPlan();
  sessionEditingSet = -1;
  saveState();
  buzz(30);
  closeSessionSheet();
  renderSession();
  pingSessionCoach('exercise_change');
  showToast(`Přidáno do tréninku: ${exData.name}`);
}

function addWorkoutExerciseToPlanDay(exData, dayKey) {
  const targetDay = dayKey || getActiveDayKey();
  if (!appState.workoutPlan) {
    appState.workoutPlan = { split: 'Vlastní plán', days: {} };
  }
  if (!appState.workoutPlan.days) appState.workoutPlan.days = {};
  if (!appState.workoutPlan.days[targetDay]) {
    appState.workoutPlan.days[targetDay] = {
      title: `Trénink (${PLAN_DAY_CZ[targetDay] || targetDay})`,
      focus: 'Vlastní',
      rest: false,
      exercises: []
    };
  }
  const day = appState.workoutPlan.days[targetDay];
  day.rest = false;
  if (!day.title || day.title === 'Volno') {
    day.title = `Trénink (${PLAN_DAY_CZ[targetDay] || targetDay})`;
  }
  if (!Array.isArray(day.exercises)) day.exercises = [];

  day.exercises.push({
    id: 'ex_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5),
    name: exData.name,
    sets: Number(exData.targetSets) || 3,
    reps: String(exData.targetReps || '8-12'),
    restSec: Number(exData.restSec) || 90,
    note: exData.note || ''
  });

  saveState();
  buzz(30);
  renderPlanScreen();
  renderDashboardPlanCards();
  showToast(`Přidáno na ${(PLAN_DAY_CZ[targetDay] || targetDay).toLowerCase()}: ${exData.name}`);
}

function renderWorkoutsModal() {
  const body = document.getElementById('workouts-modal-body');
  const titleEl = document.getElementById('workouts-modal-title');
  const tabsWrap = document.getElementById('workouts-tabs');
  if (!body) return;

  const allExercises = getAllKnownExercises();
  const allSessions = getAllPastWorkouts();
  const inLiveSession = hasActiveSession();
  const activeSes = getSession_();
  const mode = workoutsModalState.mode;
  const q = normalizeExerciseName(workoutsModalState.query);

  if (titleEl) {
    titleEl.textContent = inLiveSession
      ? `🏋️ Moje workouty (${allExercises.length})`
      : `🏋️ Moje workouty a váhy (${allExercises.length})`;
  }

  if (tabsWrap) {
    tabsWrap.querySelectorAll('.wk-tab').forEach((btn) => {
      const t = btn.getAttribute('data-wk-tab');
      btn.classList.toggle('active', t === workoutsModalState.tab);
      if (t === 'exercises') btn.textContent = `Cviky & váhy (${allExercises.length})`;
      if (t === 'sessions') btn.textContent = `Odjeté tréninky (${allSessions.length})`;
    });
  }

  // Záložka 2: Odjeté tréninky (celé workouty podle data)
  if (workoutsModalState.tab === 'sessions') {
    const filteredSessions = q
      ? allSessions.filter((w) =>
          normalizeExerciseName(w.title).includes(q) ||
          w.date.includes(q) ||
          w.exercises.some((e) => normalizeExerciseName(e.name).includes(q))
        )
      : allSessions;

    if (!filteredSessions.length) {
      body.innerHTML = `<div class="wk-empty">Zatím tu nejsou žádné odjeté tréninky${q ? ' odpovídající hledání' : ''}. Jakmile v tréninku odjedeš první sérii, všechno se ti sem automaticky uloží.</div>`;
      return;
    }

    body.innerHTML = filteredSessions.map((w) => `
      <div class="wk-session-card">
        <div class="wk-session-head">
          <div>
            <div class="wk-session-title">${esc(w.title)}</div>
            <div class="wk-session-sub">${formatShortCzDate(w.date)}${w.durationMin ? ` · ${w.durationMin} min` : ''} · ${w.totalSets} sérií</div>
          </div>
          <div class="wk-session-badge">${(w.totalVolume || 0).toLocaleString('cs-CZ')} kg</div>
        </div>
        <div class="wk-session-exlist">
          ${w.exercises.map((e) => `
            <div class="wk-session-ex" data-open-ex="${esc(e.name)}" style="cursor:pointer;">
              <div class="wk-session-ex-name">${esc(e.name)}</div>
              <div class="wk-session-ex-sets">${e.sets.map((x) => `${String(x.w).replace('.', ',')}×${x.r}`).join(' · ')}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');

    body.querySelectorAll('[data-open-ex]').forEach((el) => {
      el.addEventListener('click', () => openExerciseDetail(el.getAttribute('data-open-ex')));
    });
    return;
  }

  // Záložka 1: Všechny cviky a jejich kompletní historie vah
  const filtered = q
    ? allExercises.filter((ex) =>
        ex.key.includes(q) ||
        normalizeExerciseName(ex.note).includes(q) ||
        ex.planDays.some((d) => normalizeExerciseName(d).includes(q))
      )
    : allExercises;

  if (!filtered.length) {
    body.innerHTML = `
      <div class="wk-empty">
        ${q ? `Žádný cvik neodpovídá „${esc(workoutsModalState.query)}“.` : 'Zatím nemáš uložené žádné cviky ani váhy. Odjeď svůj první trénink nebo si nech sestavit plán od kouče.'}
        ${inLiveSession ? `<div style="margin-top:12px;"><button class="wk-add-btn" id="wk-create-custom" type="button">+ Vytvořit nový cvik v tréninku</button></div>` : ''}
      </div>`;
    const customBtn = document.getElementById('wk-create-custom');
    if (customBtn) {
      customBtn.addEventListener('click', () => {
        const prefill = workoutsModalState.query.trim();
        closeWorkoutsModal();
        openExerciseEditor(-1);
        if (prefill) {
          setTimeout(() => {
            const inp = document.getElementById('sesf-name');
            if (inp) inp.value = prefill;
          }, 70);
        }
      });
    }
    return;
  }

  const dayKey = workoutsModalState.dayKey || getActiveDayKey();
  const dayCz = PLAN_DAY_CZ[dayKey] || 'plánu';

  body.innerHTML = filtered.map((ex, idx) => {
    const isExpanded = !!workoutsModalState.expandedKeys[ex.key];
    const visibleSessions = isExpanded ? ex.sessions : ex.sessions.slice(0, 4);
    const hasMore = ex.sessions.length > 4;

    // Zjistíme, zda už cvik je v právě běžícím tréninku
    const inSessionIdx = (inLiveSession && activeSes && Array.isArray(activeSes.exercises))
      ? activeSes.exercises.findIndex((sEx) => normalizeExerciseName(sEx.name) === ex.key)
      : -1;

    const dayPlan = getWorkoutForDay(dayKey);
    const inPlan = !!(dayPlan && !dayPlan.rest && Array.isArray(dayPlan.exercises) &&
      dayPlan.exercises.some((pe) => normalizeExerciseName(pe.name) === ex.key));

    let actionHtml = '';
    if (inLiveSession) {
      if (inSessionIdx >= 0) {
        actionHtml = `
          <div style="display:flex;gap:8px;margin-top:8px;">
            <button class="wk-add-btn in-session" data-wk-jump="${inSessionIdx}" type="button" style="margin-top:0;flex:1;">🎯 Přepnout v tréninku (${inSessionIdx + 1}.)</button>
            <button class="wk-add-btn" data-wk-add-ses="${idx}" type="button" style="margin-top:0;flex:0 0 auto;width:auto;padding:9px 12px;" title="Přidat do tréninku ještě jednou">+ Znovu</button>
          </div>`;
      } else {
        actionHtml = `<button class="wk-add-btn" data-wk-add-ses="${idx}" type="button">+ Přidat do dnešního tréninku</button>`;
      }
    } else if (mode === 'plan') {
      actionHtml = inPlan
        ? `<button class="wk-add-btn" data-wk-add-plan="${idx}" type="button" style="opacity:0.78;">✓ V plánu (${esc(dayCz)}) · Přidat znovu</button>`
        : `<button class="wk-add-btn" data-wk-add-plan="${idx}" type="button">+ Přidat do plánu (${esc(dayCz)})</button>`;
    }

    return `
      <div class="wk-card">
        <div class="wk-card-top">
          <div style="min-width:0;flex:1;">
            <div class="wk-card-name">${esc(ex.name)}</div>
            <div class="wk-card-sub">
              ${ex.targetSets} × ${esc(ex.targetReps)} · pauza ${ex.restSec}s
              ${ex.planDays.length ? ` · 📅 ${esc(ex.planDays.join(', '))}` : ''}
            </div>
          </div>
          <button class="wk-chart-btn" data-wk-detail="${idx}" type="button" title="Graf a kompletní detail">📈 Detail</button>
        </div>

        <div class="wk-badges">
          <span class="wk-badge pr">🏆 Osobák: ${ex.bestSet ? formatSet(ex.bestSet) : 'zatím bez váhy'}</span>
          ${ex.lastTop && ex.lastSession ? `<span class="wk-badge last">⏮ Naposledy (${formatShortCzDate(ex.lastSession.date)}): ${formatSet(ex.lastTop)}</span>` : ''}
          <span class="wk-badge">${ex.totalSessions}× odjeto</span>
          ${ex.stalled ? `<span class="wk-badge stall">⚠️ Stojí váha</span>` : ''}
        </div>

        ${ex.sessions.length ? `
          <div class="wk-hist-list">
            ${visibleSessions.map((s) => `
              <div class="wk-hist-line">
                <span class="wk-hist-date">${formatShortCzDate(s.date)}</span>
                <span class="wk-hist-sets">${s.sets.map((x) => `${String(x.w).replace('.', ',')}×${x.r}`).join(' · ')}</span>
                <span class="wk-hist-top">${formatSet(sessionTopSet(s))}</span>
              </div>
            `).join('')}
            ${hasMore ? `
              <button class="plan-day-action" data-wk-expand="${esc(ex.key)}" type="button" style="width:100%;margin-top:4px;font-size:11px;padding:5px 8px;">
                ${isExpanded ? 'Skrýt starší záznamy ▲' : `Zobrazit všech ${ex.sessions.length} tréninků ▼`}
              </button>
            ` : ''}
          </div>
        ` : `<div style="font-size:11.5px;color:var(--text-3);padding:4px 0;">Zatím žádné zapsané série — jen v tréninkovém plánu.</div>`}

        ${actionHtml}
      </div>
    `;
  }).join('');

  body.querySelectorAll('[data-wk-detail]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ex = filtered[Number(btn.getAttribute('data-wk-detail'))];
      if (ex) openExerciseDetail(ex.name);
    });
  });

  body.querySelectorAll('[data-wk-expand]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.getAttribute('data-wk-expand');
      workoutsModalState.expandedKeys[k] = !workoutsModalState.expandedKeys[k];
      renderWorkoutsModal();
    });
  });

  body.querySelectorAll('[data-wk-add-ses]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ex = filtered[Number(btn.getAttribute('data-wk-add-ses'))];
      if (!ex) return;
      closeWorkoutsModal();
      addWorkoutExerciseToSession(ex, true);
    });
  });

  body.querySelectorAll('[data-wk-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetIdx = Number(btn.getAttribute('data-wk-jump'));
      const cur = getSession_();
      if (!cur || isNaN(targetIdx) || !cur.exercises[targetIdx]) return;
      cur.idx = targetIdx;
      sessionEditingSet = -1;
      saveState();
      closeWorkoutsModal();
      closeSessionSheet();
      renderSession();
      pingSessionCoach('exercise_change');
    });
  });

  body.querySelectorAll('[data-wk-add-plan]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ex = filtered[Number(btn.getAttribute('data-wk-add-plan'))];
      if (!ex) return;
      addWorkoutExerciseToPlanDay(ex, dayKey);
      renderWorkoutsModal();
    });
  });
}

function initWorkoutsModalHandlers() {
  const modal = document.getElementById('workouts-modal');
  const closeBtn = document.getElementById('workouts-modal-close');
  const searchInput = document.getElementById('workouts-search-input');
  const tabsWrap = document.getElementById('workouts-tabs');

  if (closeBtn) closeBtn.addEventListener('click', closeWorkoutsModal);
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeWorkoutsModal();
    });
  }
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      workoutsModalState.query = searchInput.value || '';
      renderWorkoutsModal();
    });
  }
  if (tabsWrap) {
    tabsWrap.querySelectorAll('.wk-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        workoutsModalState.tab = btn.getAttribute('data-wk-tab') || 'exercises';
        renderWorkoutsModal();
      });
    });
  }
}

// ==========================================================================
// PLNÝ SNÍMEK APPKY PRO KOUČE
// ==========================================================================
// The coach used to only see today's food, so it asked things it could have
// looked up ("kolik kalorií ti chybí do cíle?"). This hands it everything the
// app knows, as compact summaries rather than raw state.

// Per-day rollup for the last `days` days: what was eaten, whether the plan
// was followed, and whether a workout happened.
function buildDayHistory(days = 14) {
  const out = [];
  const goal = (appState.goals && appState.goals.calories) || 0;
  for (let i = 0; i < days; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const date = getDateString(d);
    const items = appState.logs[date] || [];
    if (!items.length && !(appState.workoutLogs && appState.workoutLogs[date])) continue;

    const t = items.reduce((s, x) => ({
      calories: s.calories + (Number(x.calories) || 0),
      protein: s.protein + (Number(x.protein) || 0),
      carbs: s.carbs + (Number(x.carbs) || 0),
      fat: s.fat + (Number(x.fat) || 0)
    }), { calories: 0, protein: 0, carbs: 0, fat: 0 });

    const wl = (appState.workoutLogs && appState.workoutLogs[date]) || null;
    const dayKey = dayKeyForDateStr(date);
    const planned = getWorkoutForDay(dayKey);
    const plannedCount = planned && !planned.rest ? planned.exercises.length : 0;

    out.push({
      date,
      calories: Math.round(t.calories),
      protein: Math.round(t.protein),
      carbs: Math.round(t.carbs),
      fat: Math.round(t.fat),
      goalCalories: goal,
      items: items.length,
      trainedExercises: wl ? wl.done.length : 0,
      plannedExercises: plannedCount,
      water: Math.round(((appState.water && appState.water[date]) || 0) * 100) / 100
    });
  }
  return out;
}

// Consecutive days (ending today or yesterday) with at least one logged item.
function loggingStreak() {
  let streak = 0;
  for (let i = 0; i < 400; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const items = appState.logs[getDateString(d)] || [];
    if (items.length) { streak++; continue; }
    if (i === 0) continue; // today may simply not have started yet
    break;
  }
  return streak;
}

function trainingStreakDays() {
  const logs = appState.workoutLogs || {};
  return Object.keys(logs).filter((d) => (logs[d].done || []).length).length;
}

// How much of the planned menu the user actually ticked off, last 7 days.
function planAdherence7d() {
  let planned = 0, eaten = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const date = getDateString(d);
    const meals = getMealsForDay(dayKeyForDateStr(date));
    if (!meals.length) continue;
    planned += meals.length;
    const checks = (appState.mealChecks && appState.mealChecks[date]) || [];
    eaten += meals.filter((m) => checks.includes(m.id)).length;
  }
  return planned ? Math.round((eaten / planned) * 100) : null;
}

function buildAppSnapshot() {
  const history = buildDayHistory(14);
  const logged = history.filter((h) => h.items > 0);
  const avg = (key) => logged.length
    ? Math.round(logged.reduce((s, h) => s + h[key], 0) / logged.length)
    : 0;

  const weights = (appState.weightLogs || [])
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 10)
    .map((w) => ({ date: w.date, weight: w.weight }));

  const todayStr = getTodayDateString();
  const water7 = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(); d.setDate(d.getDate() - i);
    water7.push((appState.water && appState.water[getDateString(d)]) || 0);
  }

  return {
    today: todayStr,
    daysWithData: history.length,
    history,
    averages: { calories: avg('calories'), protein: avg('protein'), carbs: avg('carbs'), fat: avg('fat') },
    weight: {
      current: appState.weight,
      target: appState.weightTarget,
      recent: weights
    },
    water: {
      today: Math.round(((appState.water && appState.water[todayStr]) || 0) * 100) / 100,
      avg7: Math.round((water7.reduce((s, x) => s + x, 0) / 7) * 100) / 100
    },
    favorites: (appState.favorites || []).slice(0, 30).map((f) => f.name).filter(Boolean),
    knownFoods: getKnownFoods(40).map((f) => f.name).filter(Boolean),
    streaks: { loggingDays: loggingStreak(), workoutsLogged: trainingStreakDays() },
    planAdherence7d: planAdherence7d(),
    lockedMeals: getMealLocks().length,
    shoppingListSize: buildShoppingList().length
  };
}

// ==========================================================================
// DOMLUVA S KOUČEM U KONKRÉTNÍHO JÍDLA
// ==========================================================================
// A small chat bound to one meal, so the user doesn't have to explain which
// meal they mean. Reused in two places: as its own sheet from the meal card,
// and embedded inside the "Sedí to?" verdict.

let mealChat = null; // { meal, dayKey, messages: [], verdict, photo, container }

const MEAL_CHAT_CHIPS = [
  { label: 'nesnědl jsem to', local: 'untick' },
  { label: 'změň gramáž' },
  { label: 'vyměň za jiné' },
  { label: 'míň kalorií' },
  { label: 'víc bílkovin' }
];

function mealChatContextLine() {
  if (!mealChat) return '';
  const { meal, dayKey, verdict } = mealChat;
  const parts = [
    `Jídlo: ${meal.category} — ${meal.name} (${PLAN_DAY_CZ[dayKey]})`,
    `Plán: ${meal.calories} kcal, B ${meal.protein} g, S ${meal.carbs} g, T ${meal.fat} g`,
    `Suroviny: ${(meal.items || []).map((i) => `${i.name} ${i.amount}`).join(', ')}`,
    `ID jídla pro nástroje: ${meal.id}`
  ];
  if (verdict) {
    const t = verdict.total || {};
    parts.push(`Z fotky talíře: ${Math.round(t.calories || 0)} kcal, B ${Math.round(t.protein || 0)} g — verdikt „${verdict.verdict}", rada „${verdict.advice || ''}"`);
    if ((verdict.detected || []).length) {
      parts.push(`Na talíři: ${verdict.detected.map((d) => `${d.name} ${d.amount}`).join(', ')}`);
    }
  }
  return parts.join('\n');
}

function renderMealChatMessages() {
  if (!mealChat) return;
  const box = mealChat.container.querySelector('.mchat-messages');
  if (!box) return;
  box.innerHTML = '';
  mealChat.messages.forEach((m) => {
    m.text.split(/\s*\|\|\|\s*/).filter(Boolean).forEach((part) => {
      const el = document.createElement('div');
      el.className = `coach-bubble ${m.role}`;
      el.innerHTML = formatCoachText(part.trim());
      box.appendChild(el);
    });
  });
  box.scrollTop = box.scrollHeight;
}

// Build the chat UI into any container. Works standalone or embedded.
function mountMealChat(container, ctx) {
  mealChat = {
    meal: ctx.meal,
    dayKey: ctx.dayKey,
    verdict: ctx.verdict || null,
    photo: ctx.photo || null,
    messages: [],
    container
  };

  container.innerHTML = `
    <div class="mchat">
      <div class="mchat-chips">
        ${MEAL_CHAT_CHIPS.map((c, i) => `<button class="mchat-chip" data-i="${i}" type="button">${c.label}</button>`).join('')}
      </div>
      <div class="mchat-messages"></div>
      <div class="mchat-input-row">
        <input type="text" class="mchat-input" placeholder="napiš, co s tím…" autocomplete="off">
        <button class="mchat-send" type="button" aria-label="Odeslat">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
        </button>
      </div>
    </div>`;

  container.querySelectorAll('.mchat-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const chip = MEAL_CHAT_CHIPS[Number(btn.getAttribute('data-i'))];
      if (chip.local === 'untick') {
        untickMealFromChat();
        return;
      }
      sendMealChatMessage(chip.label);
    });
  });

  const input = container.querySelector('.mchat-input');
  const send = container.querySelector('.mchat-send');
  if (send) send.addEventListener('click', () => sendMealChatMessage(input.value.trim()));
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); sendMealChatMessage(input.value.trim()); }
    });
  }
}

// "nesnědl jsem to" has an immediate local effect — undo the tick and pull the
// items back out of the diary — and then asks the coach what to do instead.
function untickMealFromChat() {
  if (!mealChat) return;
  const { meal } = mealChat;
  const date = getTodayDateString();
  const checks = getMealChecks(date);
  const i = checks.indexOf(meal.id);
  const wasTicked = i !== -1;
  if (wasTicked) checks.splice(i, 1);
  appState.logs[date] = (appState.logs[date] || []).filter((x) => x.fromPlan !== meal.id);
  saveState();
  renderDashboard();
  renderPlanScreen();
  appendMealChatBubble(wasTicked ? 'ok, odškrtnuto a smazáno z deníku' : 'ok, beru že jsi to nejedl', 'assistant');
  sendMealChatMessage('tohle jídlo jsem nesnědl, co s tím mám udělat se zbytkem dne?', { silent: true });
}

function appendMealChatBubble(text, role) {
  if (!mealChat) return;
  logCoachTurn('jídlo', role, text);
  mealChat.messages.push({ role, text });
  renderMealChatMessages();
}

async function sendMealChatMessage(text, opts = {}) {
  if (!mealChat || !text) return;
  const container = mealChat.container;
  const input = container.querySelector('.mchat-input');
  const send = container.querySelector('.mchat-send');
  if (input) input.value = '';
  if (send) send.disabled = true;

  if (!opts.silent) appendMealChatBubble(text, 'user');

  const typing = document.createElement('div');
  typing.className = 'coach-bubble assistant typing';
  typing.textContent = 'Píše…';
  const box = container.querySelector('.mchat-messages');
  if (box) { box.appendChild(typing); box.scrollTop = box.scrollHeight; }

  try {
    const payload = buildCoachPayload(text, {
      history: mealChat.messages.slice(0, -1).slice(-10)
    });
    payload.focus = {
      kind: 'meal',
      mealId: mealChat.meal.id,
      day: mealChat.dayKey,
      summary: mealChatContextLine()
    };
    const data = await callCoachAPI(payload);
    typing.remove();

    if (data && data.success && data.reply) {
      if (data.newMemories) applyNewMemories(data.newMemories);
      if (data.planChanged) {
        applyCoachPlanUpdate(data);
        // The meal object we hold may have been replaced by the coach.
        const fresh = getMealsForDay(mealChat.dayKey).find((m) => m.id === mealChat.meal.id);
        if (fresh) mealChat.meal = fresh;
        showToast('Plán upraven ✓');
      }
      appendMealChatBubble(String(data.reply), 'assistant');
      if (data.action && typeof data.action === 'object') {
        renderMealChatAction(data.action);
      }
      if (data.newMiniAppId) {
        renderMiniAppChatCard(data.newMiniAppId, mealChat.container.querySelector('.mchat-messages'));
      }
    } else {
      appendMealChatBubble((data && data.error) || 'sorry, zkus to ještě jednou', 'assistant');
    }
  } catch (e) {
    typing.remove();
    appendMealChatBubble(e.message || 'spojení vypadlo, zkus to znovu', 'assistant');
  } finally {
    if (send) send.disabled = false;
    if (input) input.focus();
  }
}

// Food-diary changes still need a yes/no, same as in the main coach chat.
function renderMealChatAction(action) {
  if (!mealChat) return;
  const box = mealChat.container.querySelector('.mchat-messages');
  if (!box) return;
  const card = document.createElement('div');
  card.className = 'coach-action-card';
  card.innerHTML = `
    <div class="coach-action-summary">${describeCoachAction(action)}</div>
    <div class="coach-action-buttons">
      <button class="coach-action-btn cancel" type="button">✕ Zrušit</button>
      <button class="coach-action-btn confirm" type="button">✓ Potvrdit</button>
    </div>`;
  const [no, yes] = card.querySelectorAll('.coach-action-btn');
  yes.addEventListener('click', () => {
    const result = executeCoachAction(action);
    saveState();
    renderDashboard();
    renderPlanScreen();
    card.remove();
    appendMealChatBubble(`done, ${result.toLowerCase()}`, 'assistant');
    showToast('Hotovo ✓');
  });
  no.addEventListener('click', () => {
    card.remove();
    appendMealChatBubble('ok, nechávám to bejt', 'assistant');
  });
  box.appendChild(card);
  box.scrollTop = box.scrollHeight;
}

// ---- Standalone sheet from the meal card ----

function openMealChatSheet(meal, dayKey) {
  const modal = document.getElementById('meal-chat-modal');
  const head = document.getElementById('meal-chat-head');
  const body = document.getElementById('meal-chat-body');
  if (!modal || !body) return;

  if (head) {
    head.innerHTML = `
      <div class="mchat-meal">
        <div class="mchat-meal-cat">${meal.category} · ${PLAN_DAY_CZ[dayKey]}</div>
        <div class="mchat-meal-name">${meal.name}</div>
        <div class="mchat-meal-macros">${meal.calories} kcal · B ${meal.protein} g · S ${meal.carbs} g · T ${meal.fat} g</div>
      </div>`;
  }
  mountMealChat(body, { meal, dayKey });
  modal.classList.add('active');
  setTimeout(() => {
    const i = body.querySelector('.mchat-input');
    if (i) i.focus();
  }, 250);
}

function closeMealChatSheet() {
  const modal = document.getElementById('meal-chat-modal');
  if (modal) modal.classList.remove('active');
  mealChat = null;
}

function initMealChatHandlers() {
  const modal = document.getElementById('meal-chat-modal');
  const closeBtn = document.getElementById('meal-chat-close');
  if (closeBtn) closeBtn.addEventListener('click', closeMealChatSheet);
  if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) closeMealChatSheet(); });
}

// ==========================================================================
// MINI APPKY OD KOUČE
// ==========================================================================
// The coach can build a small purpose-made screen for a situation the plan
// doesn't cover (restaurant tonight, a trip, a party). It sends a declarative
// spec — never code — and this renders it with the app's own components.

function getMiniApps() {
  if (!Array.isArray(appState.miniApps)) appState.miniApps = [];
  if (appState.activeSession === undefined) appState.activeSession = null;
  if (appState.activeSession && !sessionLooksUsable(appState.activeSession)) {
    appState.activeSession = null;
  }
  if (!Array.isArray(appState.sessionHistory)) appState.sessionHistory = [];
  return appState.miniApps;
}

function findMiniApp(id) {
  return getMiniApps().find((a) => a.id === id) || null;
}

function deleteMiniApp(id) {
  appState.miniApps = getMiniApps().filter((a) => a.id !== id);
  saveState();
  renderDashboard();
}

function miniAppRelativeTime(ts) {
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return 'právě teď';
  if (mins < 60) return `před ${mins} min`;
  const h = Math.round(mins / 60);
  if (h < 24) return `před ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'včera' : `před ${d} dny`;
}

// ---- Rendering ----

function renderMiniAppBlock(block, app) {
  const el = document.createElement('div');

  if (block.type === 'html') {
    return renderMiniAppHtmlBlock(block);
  }

  if (block.type === 'info') {
    el.className = 'ma-info';
    el.innerHTML = `${block.title ? `<div class="ma-block-title">${block.title}</div>` : ''}
      <div class="ma-info-text">${block.text}</div>`;
    return el;
  }

  if (block.type === 'stats') {
    el.className = 'ma-stats-wrap';
    el.innerHTML = `${block.title ? `<div class="ma-block-title">${block.title}</div>` : ''}
      <div class="ma-stats">${block.items.map((i) => `
        <div class="ma-stat">
          <span class="ma-stat-label">${i.label}</span>
          <span class="ma-stat-value">${i.value}</span>
          ${i.sub ? `<span class="ma-stat-sub">${i.sub}</span>` : ''}
        </div>`).join('')}</div>`;
    return el;
  }

  if (block.type === 'checklist') {
    el.className = 'ma-checklist-wrap';
    el.innerHTML = `${block.title ? `<div class="ma-block-title">${block.title}</div>` : ''}
      <div class="ma-checklist"></div>`;
    const list = el.querySelector('.ma-checklist');
    block.items.forEach((item) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ma-check-row' + (item.done ? ' done' : '');
      row.innerHTML = `<span class="ma-check-box">${item.done ? '✓' : ''}</span><span class="ma-check-label">${item.label}</span>`;
      row.addEventListener('click', () => {
        item.done = !item.done;
        saveState();
        row.classList.toggle('done', item.done);
        row.querySelector('.ma-check-box').textContent = item.done ? '✓' : '';
      });
      list.appendChild(row);
    });
    return el;
  }

  if (block.type === 'options') {
    el.className = 'ma-options-wrap';
    el.innerHTML = `${block.title ? `<div class="ma-block-title">${block.title}</div>` : ''}
      ${block.note ? `<div class="ma-block-note">${block.note}</div>` : ''}
      <div class="ma-options"></div>`;
    const list = el.querySelector('.ma-options');

    block.options.forEach((opt) => {
      const card = document.createElement('div');
      card.className = 'ma-option' + (opt.recommended ? ' recommended' : '');
      card.innerHTML = `
        <div class="ma-option-head">
          <div class="ma-option-titles">
            ${opt.tag ? `<span class="ma-option-tag">${opt.tag}</span>` : ''}
            <div class="ma-option-name">${opt.name}</div>
            ${opt.description ? `<div class="ma-option-desc">${opt.description}</div>` : ''}
          </div>
          ${opt.loggable ? `<div class="ma-option-kcal">${opt.calories}<span>kcal</span></div>` : ''}
        </div>
        ${opt.loggable ? `<div class="ma-option-macros">B ${opt.protein} g · S ${opt.carbs} g · T ${opt.fat} g${opt.amount ? ' · ' + opt.amount : ''}</div>` : ''}
        <div class="ma-option-btns">
          ${opt.loggable ? '<button class="ma-option-btn primary" data-act="log" type="button">Zapsat do deníku</button>' : ''}
          <button class="ma-option-btn" data-act="ask" type="button">Zeptat se kouče</button>
        </div>`;

      card.querySelectorAll('.ma-option-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.getAttribute('data-act') === 'log') logMiniAppOption(opt);
          else {
            closeMiniApp();
            askCoach(`k té appce „${app.title}" — co si myslíš o „${opt.name}"?`);
          }
        });
      });
      list.appendChild(card);
    });
    return el;
  }

  return el;
}

// One tap logs a picked option straight into today's diary.
function logMiniAppOption(opt) {
  const date = getTodayDateString();
  if (!appState.logs[date]) appState.logs[date] = [];
  const now = new Date();
  appState.logs[date].push({
    id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
    time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    name: opt.name,
    amount: opt.amount || '1 porce',
    calories: Math.round(Number(opt.calories) || 0),
    protein: Math.round((Number(opt.protein) || 0) * 10) / 10,
    carbs: Math.round((Number(opt.carbs) || 0) * 10) / 10,
    fat: Math.round((Number(opt.fat) || 0) * 10) / 10,
    category: guessMealCategoryByTime()
  });
  saveState();
  renderDashboard();
  showToast(`${opt.name} zapsáno ✓`);
}

function openMiniApp(id) {
  const app = findMiniApp(id);
  const modal = document.getElementById('miniapp-modal');
  const body = document.getElementById('miniapp-body');
  const head = document.getElementById('miniapp-head');
  if (!app || !modal || !body) return;

  if (head) {
    // Say plainly where the numbers came from. An app built without a web
    // lookup is the coach's guess, and the user deserves to know that before
    // trusting a menu's calories.
    const sources = Array.isArray(app.sources) ? app.sources : [];
    const badge = app.estimated === false
      ? `<span class="ma-badge verified">ověřeno na webu</span>`
      : `<span class="ma-badge estimate">hodnoty jsou odhad</span>`;
    head.innerHTML = `
      <div class="ma-hero">
        <div class="ma-hero-icon">${app.icon}</div>
        <div class="ma-hero-text">
          <div class="ma-hero-title">${app.title}</div>
          ${app.subtitle ? `<div class="ma-hero-sub">${app.subtitle}</div>` : ''}
          <div class="ma-hero-badges">${badge}</div>
        </div>
      </div>
      ${sources.length ? `<div class="ma-sources">
        <span class="ma-sources-label">Zdroje</span>
        ${sources.map((x) => `<a class="ma-source" href="${x.uri}" target="_blank" rel="noopener noreferrer">${x.title || 'odkaz'}</a>`).join('')}
      </div>` : ''}`;
  }

  detachMiniAppFrames();
  body.innerHTML = '';
  app.blocks.forEach((b) => body.appendChild(renderMiniAppBlock(b, app)));

  const footer = document.createElement('div');
  footer.className = 'ma-footer';
  footer.innerHTML = `
    <button class="mc-btn secondary" id="ma-change" type="button">Chci to jinak</button>
    <button class="ma-delete" id="ma-delete" type="button">Smazat appku</button>`;
  body.appendChild(footer);

  document.getElementById('ma-change').addEventListener('click', () => {
    closeMiniApp();
    askCoach(`uprav mi appku „${app.title}" (id: ${app.id})`);
  });
  document.getElementById('ma-delete').addEventListener('click', () => {
    if (!confirm(`Smazat appku „${app.title}"?`)) return;
    deleteMiniApp(app.id);
    closeMiniApp();
    showToast('Appka smazána');
  });

  modal.classList.add('active');
}

function closeMiniApp() {
  const modal = document.getElementById('miniapp-modal');
  if (modal) modal.classList.remove('active');
  detachMiniAppFrames();
}

// Each HTML block registers a window message listener; drop them when its
// markup goes away, otherwise reopening apps piles listeners up.
function detachMiniAppFrames() {
  const body = document.getElementById('miniapp-body');
  if (!body) return;
  body.querySelectorAll('.ma-html-wrap').forEach((w) => {
    if (typeof w._detach === 'function') w._detach();
  });
}

// Cards on the dashboard — these are situational and usually about today.
function renderMiniAppCards() {
  const wrap = document.getElementById('dash-miniapps');
  if (!wrap) return;
  const apps = getMiniApps();
  if (!apps.length) { wrap.innerHTML = ''; return; }

  wrap.innerHTML = `
    <div class="dash-section-label">Appky od kouče</div>
    <div class="ma-card-row">${apps.slice(0, 6).map((a) => `
      <button class="ma-card" type="button" data-id="${a.id}">
        <span class="ma-card-icon">${a.icon}</span>
        <span class="ma-card-title">${a.title}</span>
        <span class="ma-card-time">${miniAppRelativeTime(a.updatedAt)}</span>
      </button>`).join('')}</div>`;

  wrap.querySelectorAll('.ma-card').forEach((el) => {
    el.addEventListener('click', () => openMiniApp(el.getAttribute('data-id')));
  });
}

// A card in the coach chat right after one is built.
function renderMiniAppChatCard(id, container) {
  const app = findMiniApp(id);
  const box = container || document.getElementById('coach-messages');
  if (!app || !box) return;
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'ma-chat-card';
  card.innerHTML = `
    <span class="ma-chat-icon">${app.icon}</span>
    <span class="ma-chat-text">
      <span class="ma-chat-title">${app.title}</span>
      <span class="ma-chat-sub">${app.subtitle || 'appka je hotová'}</span>
    </span>
    <span class="ma-chat-open">Otevřít</span>`;
  card.addEventListener('click', () => openMiniApp(app.id));
  box.appendChild(card);
  box.scrollTop = box.scrollHeight;
}

function initMiniAppHandlers() {
  const modal = document.getElementById('miniapp-modal');
  const closeBtn = document.getElementById('miniapp-close');
  if (closeBtn) closeBtn.addEventListener('click', closeMiniApp);
  if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) closeMiniApp(); });
}

// ==========================================================================
// VLASTNÍ HTML BLOK V MINI APPCE
// ==========================================================================
// The coach sometimes needs a layout the four fixed block types can't express.
// It may then write plain HTML + CSS, which renders inside a sandboxed iframe.
//
// Why an iframe and not innerHTML: the sandbox has NO allow-same-origin, so the
// frame runs in an opaque origin and cannot reach the app's DOM, localStorage
// or session. On top of that the markup is stripped of <script> and on*
// handlers server-side, and a CSP inside the frame blocks every external load.
// The only script that runs in there is the bootstrap below, written by us.

// The app's look, handed to the frame so coach-authored markup matches the rest
// of the UI instead of inventing its own colours.
const MINIAPP_FRAME_CSS = `
:root{
  --bg-app:#000;--bg-card:#0E0E10;--bg-elevated:#131315;--bg-elevated-2:#1B1B1E;--bg-elevated-3:#26262A;
  --text-1:#fff;--text-2:rgba(255,255,255,.62);--text-3:rgba(255,255,255,.40);
  --sep:rgba(255,255,255,.09);--sep-strong:rgba(255,255,255,.17);--red:#FF453A;
  --r-lg:24px;--r-md:16px;--r-pill:100px;
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{
  margin:0;background:transparent;color:var(--text-1);
  font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Inter',system-ui,sans-serif;
  font-size:15px;line-height:1.45;
}
.card{background:var(--bg-card);border:.5px solid var(--sep);border-radius:var(--r-lg);padding:14px;margin-bottom:10px}
.card.hi{border-color:rgba(255,255,255,.45)}
.row{display:flex;align-items:center;gap:12px}
.row.between{justify-content:space-between}
.col{display:flex;flex-direction:column;gap:4px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:9px}
.grid.g3{grid-template-columns:1fr 1fr 1fr}
.title{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.7px;color:var(--text-3);margin-bottom:9px}
.name{font-size:15.5px;font-weight:700;letter-spacing:-.2px}
.muted{font-size:13px;color:var(--text-3);line-height:1.4}
.big{font-size:20px;font-weight:800;letter-spacing:-.5px;font-variant-numeric:tabular-nums}
.pill{display:inline-block;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.6px;
  padding:3px 9px;border-radius:var(--r-pill);background:linear-gradient(180deg,#fff,#D9D9D9);color:#000}
.pill.dim{background:rgba(255,255,255,.07);color:var(--text-2);border:.5px solid var(--sep-strong)}
.bar{height:5px;border-radius:3px;background:rgba(255,255,255,.08);overflow:hidden;margin-top:8px}
.bar>i{display:block;height:100%;border-radius:3px;background:linear-gradient(90deg,#fff,#C7C7C7)}
.btn{display:block;width:100%;margin-top:12px;padding:11px;border-radius:11px;border:.5px solid var(--sep-strong);
  background:transparent;color:var(--text-2);font:inherit;font-size:13.5px;font-weight:650;cursor:pointer}
.btn.primary{background:linear-gradient(180deg,#fff,#DCDCDC);border-color:transparent;color:#000;font-weight:700}
.btn:active{transform:scale(.98)}
hr{border:0;border-top:.5px solid var(--sep);margin:14px 0}
a{color:var(--text-1)}
`;

// Runs inside the frame. Reports height so the iframe can size itself, and
// forwards taps on [data-log-name] up to the app. Nothing else.
const MINIAPP_FRAME_JS = `
(function(){
  function post(m){ parent.postMessage(m,'*'); }
  function height(){ post({t:'h', h: Math.ceil(document.documentElement.scrollHeight)}); }
  new ResizeObserver(height).observe(document.documentElement);
  addEventListener('load', height); height();
  addEventListener('click', function(e){
    var el = e.target.closest('[data-log-name]');
    if(!el) return;
    post({ t:'log', food:{
      name: el.getAttribute('data-log-name'),
      amount: el.getAttribute('data-log-amount') || '',
      calories: el.getAttribute('data-log-calories'),
      protein: el.getAttribute('data-log-protein'),
      carbs: el.getAttribute('data-log-carbs'),
      fat: el.getAttribute('data-log-fat')
    }});
    el.textContent = 'zapsáno ✓';
    el.setAttribute('disabled','');
  });
})();
`;

function buildMiniAppFrameDoc(block) {
  // The CSP is what stops the frame reaching the network at all. Combined with
  // the missing allow-same-origin, there is nowhere for data to leak to.
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">
<style>${MINIAPP_FRAME_CSS}${block.css || ''}</style>
</head><body>${block.html}<script>${MINIAPP_FRAME_JS}<\/script></body></html>`;
}

function renderMiniAppHtmlBlock(block) {
  const wrap = document.createElement('div');
  wrap.className = 'ma-html-wrap';
  if (block.title) {
    const t = document.createElement('div');
    t.className = 'ma-block-title';
    t.textContent = block.title;
    wrap.appendChild(t);
  }

  const frame = document.createElement('iframe');
  frame.className = 'ma-html-frame';
  // No allow-same-origin: the frame gets an opaque origin and stays walled off.
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('loading', 'lazy');
  frame.srcdoc = buildMiniAppFrameDoc(block);
  wrap.appendChild(frame);

  const onMessage = (e) => {
    // Origin is "null" for a sandboxed frame, so identity comes from the source
    // window — that is the only thing that can't be spoofed by another frame.
    if (e.source !== frame.contentWindow) return;
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.t === 'h') {
      const h = Number(msg.h);
      if (Number.isFinite(h) && h > 0) frame.style.height = Math.min(h + 4, 2000) + 'px';
      return;
    }
    if (msg.t === 'log' && msg.food && msg.food.name) {
      const f = msg.food;
      logMiniAppOption({
        name: String(f.name).slice(0, 90),
        amount: String(f.amount || '1 porce').slice(0, 30),
        calories: Number(f.calories) || 0,
        protein: Number(f.protein) || 0,
        carbs: Number(f.carbs) || 0,
        fat: Number(f.fat) || 0
      });
    }
  };
  window.addEventListener('message', onMessage);
  // Dropped along with the modal contents; keep a handle so it can be removed.
  wrap._detach = () => window.removeEventListener('message', onMessage);

  return wrap;
}

// ==========================================================================
// ŽIVÝ TRÉNINK — session s časovačem, sériemi a koučem u toho
// ==========================================================================
// Everything time-related is stored as an absolute timestamp, never as a
// counted-down number. iOS suspends timers the moment the screen locks or the
// app goes to background, so a counter would silently drift; a timestamp is
// still correct whenever the user comes back.

let sessionTick = null;      // 1s render loop
let sessionCountdown = null; // 3-2-1 before the start
let coachPingTimer = null;
let sessionEditingSet = -1;  // index of the logged set currently being edited

// Gap between unprompted nudges. 100 s meant a nudge every couple of sets,
// which is exactly what makes a spotter unbearable. Most pings answer [nic]
// anyway, so a longer gap costs nothing and buys quiet.
const SESSION_COACH_MIN_GAP = 240000; // ≥4 min between proactive coach pings

// Exercise names and notes are free text the user types mid-workout, so they
// go through here before they ever reach innerHTML.
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// A session that survives from an older build, a half-written save, or partly
// corrupted storage used to crash the app on boot: resume → render → forEach on
// something that is not an array, and the user is stuck on a blank screen with
// no way out but clearing site data. An unusable session is dropped instead.
function sessionLooksUsable(s) {
  return !!(s && typeof s === 'object'
    && Array.isArray(s.exercises) && s.exercises.length
    && s.exercises.every((e) => e && typeof e === 'object' && Array.isArray(e.sets))
    && typeof s.startedAt === 'number');
}

function getSession_() {
  const s = appState.activeSession;
  if (!s) return null;
  if (!sessionLooksUsable(s)) {
    console.warn('Rozdělaný trénink byl poškozený, zahazuju ho');
    appState.activeSession = null;
    try { saveState(); } catch (e) { /* storage may be the thing that broke */ }
    return null;
  }
  // idx can drift out of range if exercises were removed elsewhere.
  if (!(s.idx >= 0) || s.idx >= s.exercises.length) s.idx = 0;
  return s;
}

function hasActiveSession() {
  const s = getSession_();
  return !!(s && !s.endedAt);
}

function newSessionFromDay(dayKey) {
  const w = getWorkoutForDay(dayKey);
  if (!w || w.rest || !w.exercises.length) return null;
  return {
    id: 'ses_' + Date.now().toString(36),
    date: getTodayDateString(),
    dayKey,
    title: w.title,
    startedAt: Date.now(),
    endedAt: null,
    pausedAt: null,
    pausedTotal: 0,
    idx: 0,
    restEndsAt: null,
    restTotal: 0,
    exercises: w.exercises.map((e) => ({
      id: e.id, name: e.name, targetSets: e.sets, targetReps: e.reps,
      restSec: e.restSec, note: e.note || '', sets: []
    })),
    messages: [],
    lastPing: 0,
    syncPlan: true // structural edits also land in the weekly plan
  };
}

function sessionElapsedMs() {
  const s = getSession_();
  if (!s) return 0;
  const end = s.endedAt || (s.pausedAt || Date.now());
  return Math.max(0, end - s.startedAt - (s.pausedTotal || 0));
}

// Haptics, but only when the browser will actually allow it. Chrome logs an
// intervention warning if vibrate() is called before the page has ever been
// tapped, and that log can't be caught — so check user activation first rather
// than spamming the console on desktop and in tests.
function buzz(pattern) {
  if (window.fitaiUiPrefs && window.fitaiUiPrefs.haptics === false) return;
  try {
    if (!navigator.vibrate) return;
    const ua = navigator.userActivation;
    if (ua && !ua.hasBeenActive) return;
    navigator.vibrate(pattern);
  } catch (e) { /* no haptics available */ }
}

function fmtClock(ms) {
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const sec = total % 60;
  const h = Math.floor(m / 60);
  return h > 0
    ? `${h}:${String(m % 60).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

function sessionCurrentExercise() {
  const s = getSession_();
  return s ? s.exercises[s.idx] || null : null;
}

function sessionTotals() {
  const s = getSession_();
  if (!s) return { sets: 0, volume: 0, done: 0 };
  let sets = 0, volume = 0, done = 0;
  s.exercises.forEach((e) => {
    sets += e.sets.length;
    e.sets.forEach((x) => { volume += (Number(x.w) || 0) * (Number(x.r) || 0); });
    if (e.sets.length >= e.targetSets) done++;
  });
  return { sets, volume: Math.round(volume), done };
}

// ---- Live Activity na zamykačce + zvukové odpočítávání pauzy (jen iOS) ----
//
// Live Activity je nativní widget mimo webview, takže o tréninku neví nic sama
// od sebe — každou změnu cviku, série nebo pauzy jí musíme poslat. Odpočet
// pauzy si ale odtiká sama z `restEndsAt`, proto se nemusí posílat každou
// sekundu, jen když se stav doopravdy změní.
//
// Na webu a v prohlížeči tyhle pluginy neexistují, proto se všechno tiše
// přeskočí místo házení chyb.

function nativePlugin(name) {
  if (!isNativeApp()) return null;
  return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins[name]) || null;
}

let liveActivityRunning = false;

function liveActivityPayload() {
  const s = getSession_();
  const ex = sessionCurrentExercise();
  if (!s || !ex) return null;
  const lastTop = sessionTopSet(getLastExerciseSession(ex.name, s.date));

  // Určíme, jakou váhu a opakování má uživatel zvednout v nadcházející sérii:
  let targetWeight = null;
  if (Array.isArray(ex.sets) && ex.sets.length > 0) {
    targetWeight = ex.sets[ex.sets.length - 1].w;
  } else if (lastTop && typeof lastTop.w === 'number') {
    targetWeight = lastTop.w;
  }

  const repsStr = ex.targetReps ? String(ex.targetReps).trim() : '';
  const repsSuffix = (repsStr && !repsStr.includes('-') && !repsStr.toLowerCase().includes('op')) ? ' op.' : '';

  let nextLiftStr = '';
  if (targetWeight !== null && targetWeight > 0) {
    nextLiftStr = `${String(targetWeight).replace('.', ',')} kg${repsStr ? ` × ${repsStr}${repsSuffix}` : ''}`;
  } else if (targetWeight === 0) {
    nextLiftStr = `Vlastní váha${repsStr ? ` × ${repsStr}${repsSuffix}` : ''}`;
  } else if (repsStr) {
    nextLiftStr = `${repsStr}${repsSuffix}`;
  } else {
    nextLiftStr = 'Další série';
  }

  return {
    sessionId: String(s.id),
    sessionTitle: s.title || 'Trénink',
    exerciseName: ex.name || '',
    previousLift: lastTop ? formatSet(lastTop) : null,
    nextLift: nextLiftStr.trim(),
    restEndsAt: s.restEndsAt || null,
    restTotalSec: ex.restSec || 90,
    setsDone: Array.isArray(ex.sets) ? ex.sets.length : 0,
    setsTarget: ex.targetSets || 0
  };
}

// Chybu ohlásíme jen jednou za trénink — hláška při každé sérii by během
// cvičení akorát otravovala, ale úplné mlčení nás už jednou stálo hodiny
// hádání (viz tlačítko na kontrolu aktualizací).
let liveActivityErrorShown = false;

function reportLiveActivityProblem(message) {
  if (liveActivityErrorShown) return;
  liveActivityErrorShown = true;
  showToast(message);
}

function syncWorkoutLiveActivity() {
  const plugin = nativePlugin('WorkoutLiveActivity');
  if (!plugin) {
    // Na nativní appce plugin chybět nemá. Nejčastější příčina: widget se při
    // sideloadu odstranil (Sideloadly "Remove app extensions").
    if (isNativeApp()) {
      reportLiveActivityProblem('Live Activity není k dispozici — widget se do appky nenainstaloval.');
    }
    return;
  }
  const payload = liveActivityPayload();
  if (!payload) { endWorkoutLiveActivity(); return; }
  const started = liveActivityRunning;
  liveActivityRunning = true;
  // Když start selže (uživatel má Live Activities vypnuté), příznak vrátíme
  // zpátky, jinak by se pak už jen "updatovalo" něco, co neběží.
  Promise.resolve(started ? plugin.update(payload) : plugin.start(payload))
    .catch((err) => {
      liveActivityRunning = false;
      reportLiveActivityProblem('Live Activity se nespustila: ' + liveActivityErrorText(err));
    });
}

/// Capacitor chybu zabaluje různě podle toho, kde vznikla — vytáhneme z ní
/// text, ať se uživateli neukáže jen "[object Object]".
function liveActivityErrorText(err) {
  if (!err) return 'neznámá chyba';
  return err.message || err.errorMessage || String(err);
}

function endWorkoutLiveActivity() {
  liveActivityRunning = false;
  // Další trénink má na ohlášení problému zase nárok.
  liveActivityErrorShown = false;
  const plugin = nativePlugin('WorkoutLiveActivity');
  if (plugin) Promise.resolve(plugin.end()).catch(() => {});
  armRestAudio(null);
}

function armRestAudio(restEndsAt) {
  const audio = nativePlugin('RestAudio');
  if (!audio) return;
  Promise.resolve(restEndsAt ? audio.arm({ restEndsAt }) : audio.cancel()).catch(() => {});
}

// Tlačítko "přeskočit pauzu" na zamykačce běží v App Intentu, který se do
// webview nedostane — nechá po sobě jen příznak. Vyzvedneme si ho, jakmile
// je appka zase vpředu.
function consumeLockScreenSkip() {
  const plugin = nativePlugin('WorkoutLiveActivity');
  if (!plugin || !plugin.consumeSkipRequest) return;
  Promise.resolve(plugin.consumeSkipRequest()).then((res) => {
    if (!res || !res.skipRequested) return;
    const s = getSession_();
    if (!s || !s.restEndsAt) return;
    s.restEndsAt = null;
    saveState();
    armRestAudio(null);
    syncWorkoutLiveActivity();
    renderSessionClock();
  }).catch(() => {});
}

// ---- Lifecycle ----

function startWorkoutSession(dayKey) {
  if (hasActiveSession() && !confirm('Máš rozdělaný trénink. Zahodit ho a začít nový?')) return;
  const s = newSessionFromDay(dayKey);
  if (!s) { showToast('Na tenhle den není trénink'); return; }

  appState.activeSession = s;
  sessionEditingSet = -1;
  saveState();
  requestWakeLock();

  const overlay = document.getElementById('session-overlay');
  if (overlay) overlay.classList.add('active');
  document.body.style.overflow = 'hidden';
  runSessionCountdown();
}

function runSessionCountdown() {
  const el = document.getElementById('session-countdown');
  const view = document.getElementById('session-view');
  if (!el || !view) return;
  view.style.display = 'none';
  el.style.display = 'flex';

  let n = 3;
  const paint = () => {
    el.innerHTML = `<div class="sc-num">${n > 0 ? n : 'JEDEM'}</div>`;
  };
  paint();
  clearInterval(sessionCountdown);
  sessionCountdown = setInterval(() => {
    n--;
    if (n < 0) {
      clearInterval(sessionCountdown);
      el.style.display = 'none';
      view.style.display = 'flex';
      // The clock only really starts once the countdown is done.
      const s = getSession_();
      if (s) { s.startedAt = Date.now(); saveState(); }
      startSessionTick();
      pingSessionCoach('start');
      return;
    }
    paint();
  }, 800);
}

function startSessionTick() {
  clearInterval(sessionTick);
  sessionTick = setInterval(renderSessionClock, 1000);
  syncWorkoutLiveActivity();
  renderSession();
}

function togglePauseSession() {
  const s = getSession_();
  if (!s) return;
  if (s.pausedAt) {
    s.pausedTotal = (s.pausedTotal || 0) + (Date.now() - s.pausedAt);
    s.pausedAt = null;
    if (s.restPausedMs != null) {
      if (s.restPausedMs > 0) {
        s.restEndsAt = Date.now() + s.restPausedMs;
        armRestAudio(s.restEndsAt);
      }
      s.restPausedMs = null;
    }
  } else {
    if (s.restEndsAt) {
      s.restPausedMs = Math.max(0, s.restEndsAt - Date.now());
      s.restEndsAt = null;
      armRestAudio(null);
    }
    s.pausedAt = Date.now();
  }
  saveState();
  syncWorkoutLiveActivity();
  renderSession();
}

function finishWorkoutSession() {
  const s = getSession_();
  if (!s) return;
  const t = sessionTotals();
  if (!t.sets && !confirm('Nezapsal jsi ani sérii. Fakt ukončit?')) return;

  s.endedAt = Date.now();
  const durationMs = sessionElapsedMs(); // capture before the session is cleared

  // Fold the session into the permanent per-exercise history and mark the
  // day's exercises done, so the plan screen and the coach both see it.
  const log = getWorkoutLog(s.date);
  s.exercises.forEach((e) => {
    if (!e.sets.length) return;
    logExerciseSession(e.name, s.date, e.sets.map((x) => ({ w: x.w, r: x.r })));
    if (!log.done.includes(e.id)) log.done.push(e.id);
  });

  if (!Array.isArray(appState.sessionHistory)) appState.sessionHistory = [];
  appState.sessionHistory.unshift({
    id: s.id, date: s.date, title: s.title,
    durationMs, sets: t.sets, volume: t.volume,
    exercises: s.exercises.filter((e) => e.sets.length).map((e) => ({ name: e.name, sets: e.sets }))
  });
  if (appState.sessionHistory.length > 60) appState.sessionHistory.length = 60;

  appState.activeSession = null;
  saveState();
  endWorkoutLiveActivity();
  closeSessionOverlay();
  renderPlanScreen();
  renderDashboard();
  showToast(`Trénink hotov · ${fmtClock(durationMs)} · ${t.sets} sérií`);
}

function closeSessionOverlay() {
  clearInterval(sessionTick);
  clearInterval(sessionCountdown);
  clearTimeout(coachPingTimer);
  sessionEditingSet = -1;
  closeSessionSheet();
  const overlay = document.getElementById('session-overlay');
  if (overlay) overlay.classList.remove('active');
  document.body.style.overflow = '';
}

function resumeSessionIfAny() {
  if (!hasActiveSession()) return;
  const overlay = document.getElementById('session-overlay');
  const cd = document.getElementById('session-countdown');
  const view = document.getElementById('session-view');
  if (!overlay) return;
  overlay.classList.add('active');
  document.body.style.overflow = 'hidden';
  if (cd) cd.style.display = 'none';
  if (view) view.style.display = 'flex';
  requestWakeLock();
  startSessionTick();
}

// ---- Rendering ----

// Cheap 1s update: only the numbers that actually move.
function renderSessionClock() {
  const s = getSession_();
  if (!s) return;
  const clock = document.getElementById('ses-clock');
  if (clock) clock.textContent = fmtClock(sessionElapsedMs()) + (s.pausedAt ? ' ❚❚' : '');

  const rest = document.getElementById('ses-rest');
  if (!rest) return;
  if (s.pausedAt && s.restPausedMs != null) {
    rest.style.display = s.restPausedMs > 0 ? 'flex' : 'none';
    const el = document.getElementById('ses-rest-num');
    if (el && s.restPausedMs > 0) el.textContent = Math.ceil(s.restPausedMs / 1000) + 's';
  } else if (s.restEndsAt) {
    const left = s.restEndsAt - Date.now();
    if (left <= 0) {
      s.restEndsAt = null;
      saveState();
      rest.style.display = 'none';
      buzz([120, 60, 120]);
      syncWorkoutLiveActivity();
      showToast('Pauza je pryč, jedem');
      pingSessionCoach('rest_over');
    } else {
      rest.style.display = 'flex';
      const el = document.getElementById('ses-rest-num');
      if (el) el.textContent = Math.ceil(left / 1000) + 's';
    }
  } else {
    rest.style.display = 'none';
  }
}

function getExerciseBestPR(name, beforeDate) {
  const limit = beforeDate || getTodayDateString();
  const hist = getExerciseHistory(name).filter((sess) => sess.date < limit);
  let best = null;
  hist.forEach((sess) => {
    const top = sessionTopSet(sess);
    if (!top) return;
    if (!best || (Number(top.w) || 0) > (Number(best.w) || 0) ||
        ((Number(top.w) || 0) === (Number(best.w) || 0) && (Number(top.r) || 0) > (Number(best.r) || 0))) {
      best = top;
    }
  });
  return best;
}

function moveSessionExerciseTo(fromIdx, toIdx) {
  const s = getSession_();
  if (!s) return;
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= s.exercises.length || toIdx >= s.exercises.length) return;
  const activeId = s.exercises[s.idx] ? s.exercises[s.idx].id : null;
  const [moved] = s.exercises.splice(fromIdx, 1);
  s.exercises.splice(toIdx, 0, moved);
  if (activeId) {
    const newActive = s.exercises.findIndex((e) => e.id === activeId);
    if (newActive >= 0) s.idx = newActive;
  }
  syncSessionToPlan();
  sessionEditingSet = -1;
  saveState();
  syncWorkoutLiveActivity();
  buzz(25);
  renderSession();
}

const CROWN_PR_SVG = '<svg class="wk-crown" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 18h18v2H3v-2zm0-2l2-9 5 4 2-6 2 6 5-4 2 9H3z"/></svg>';

function renderSession() {
  const s = getSession_();
  if (!s) return;
  const ex = sessionCurrentExercise();
  const t = sessionTotals();

  const head = document.getElementById('ses-head');
  if (head) {
    head.innerHTML = `
      <div class="ses-top wk-sketch-top">
        <button class="ses-icon-btn wk-top-plus" id="ses-top-add" type="button" aria-label="Přidat cvik">+</button>
        <div class="ses-clock-wrap" id="ses-pause" role="button" title="Klepni pro pauzu / pokračování">
          <div class="ses-clock" id="ses-clock">${fmtClock(sessionElapsedMs())}${s.pausedAt ? ' ❚❚' : ''}</div>
          <div class="ses-sub">${esc(s.title)} · ${t.done}/${s.exercises.length} cviků · ${t.sets} sérií</div>
        </div>
        <button class="ses-icon-btn wk-top-close" id="ses-close" type="button" aria-label="Zavřít">✕</button>
      </div>`;
    document.getElementById('ses-top-add').addEventListener('click', () => openExerciseEditor(-1));
    document.getElementById('ses-pause').addEventListener('click', togglePauseSession);
    document.getElementById('ses-close').addEventListener('click', () => {
      const sheet = document.getElementById('ses-sheet');
      if (!sheet) { closeSessionOverlay(); return; }
      sheet.innerHTML = `
        <div class="ses-sheet-back" data-close-sheet="1"></div>
        <div class="ses-sheet-card ses-close-card">
          <div class="ses-sheet-head"><span>Zavřít trénink?</span></div>
          <div class="ses-close-options">
            <button class="ses-action" id="ses-close-stay" type="button">Zůstat</button>
            <button class="ses-action" id="ses-close-bg" type="button">Nechat běžet na pozadí</button>
            <button class="ses-action primary danger" id="ses-close-finish" type="button">Ukončit trénink</button>
          </div>
        </div>`;
      sheet.style.display = 'block';
      sheet.querySelector('[data-close-sheet]').addEventListener('click', closeSessionSheet);
      document.getElementById('ses-close-stay').addEventListener('click', closeSessionSheet);
      document.getElementById('ses-close-bg').addEventListener('click', () => { closeSessionSheet(); closeSessionOverlay(); });
      document.getElementById('ses-close-finish').addEventListener('click', () => { closeSessionSheet(); finishWorkoutSession(); });
    });
  }

  const body = document.getElementById('ses-body');
  if (!body || !ex) return;

  const last = getLastExerciseSession(ex.name, s.date);
  const lastTop = sessionTopSet(last);
  const bestPR = getExerciseBestPR(ex.name, s.date);
  const prev = ex.sets.length ? ex.sets[ex.sets.length - 1] : (last && last.sets[ex.sets.length]) || lastTop;
  const exHistCount = getExerciseHistory(ex.name).length;
  const knownExercisesCount = getAllKnownExercises().length;
  const gifUrl = (window.FitAIExerciseMedia && typeof window.FitAIExerciseMedia.resolve === 'function')
    ? window.FitAIExerciseMedia.resolve(ex.name)
    : null;

  body.innerHTML = `
    <!-- W01 SPLIT HERO: [Glassy Transparent Figure] + [Name & Crown Best PR] -->
    <div class="wk-hero-split">
      <div class="wk-gif-glass" id="ses-gif-stage">
        <canvas class="wk-gif-canvas" id="ses-gif-canvas"></canvas>
      </div>
      <div class="wk-info-glass">
        <div>
          <div class="wk-hero-kicker">Aktivní cvik (${s.idx + 1}/${s.exercises.length})</div>
          <button class="wk-ex-title-btn" id="ses-exedit" type="button">
            <span>${esc(ex.name)}</span>
            <span class="ses-pencil">✎</span>
          </button>
          <div class="wk-ex-meta">${ex.targetSets} × ${esc(ex.targetReps)} · pauza ${ex.restSec || 90}s</div>
        </div>
        <div class="wk-pr-row-wrap">
          <div class="wk-pr-row">
            ${CROWN_PR_SVG}
            <span class="wk-pr-val">${bestPR ? esc(formatSet(bestPR)) : 'Zatím bez PR'}</span>
          </div>
          ${exHistCount > 0 ? `<button id="ses-exhist" class="wk-hist-pill" type="button">Historie (${exHistCount})</button>` : ''}
        </div>
      </div>
    </div>

    ${ex.note ? `<div class="ses-exnote">${esc(ex.note)}</div>` : ''}

    <!-- W01 DRAGGABLE ACCORDION LIST OF EXERCISES -->
    <div class="wk-list" id="wk-accordion-list">
      ${s.exercises.map((itemEx, idx) => {
        const isCurrent = idx === s.idx;
        const itemLast = getLastExerciseSession(itemEx.name, s.date);
        const itemPR = getExerciseBestPR(itemEx.name, s.date);
        const itemPrev = itemEx.sets.length
          ? itemEx.sets[itemEx.sets.length - 1]
          : (itemLast && itemLast.sets[itemEx.sets.length]) || sessionTopSet(itemLast);

        return `
        <div class="wk-ex-item ${isCurrent ? 'active' : ''}" data-ex-idx="${idx}">
          <div class="wk-ex-head" data-select-ex="${idx}">
            <div class="wk-ex-head-left">
              <div class="wk-ex-row-title">
                <span>${esc(itemEx.name)}</span>
                ${itemEx.sets.length >= itemEx.targetSets ? '<span class="wk-done-dot">✓</span>' : ''}
              </div>
              <div class="wk-ex-row-sub">
                ${itemEx.sets.length}/${itemEx.targetSets} sérií · ${esc(itemEx.targetReps)} op.${itemPR ? ' · PR ' + esc(formatSet(itemPR)) : ''}
              </div>
            </div>
            <div class="wk-handle" data-drag-handle="${idx}" title="Podrž a přesuň pořadí" aria-label="Přesunout cvik">
              <i></i><i></i><i></i>
            </div>
          </div>

          ${isCurrent ? `
          <div class="wk-sets-area">
            ${itemEx.sets.map((x, i) => i === sessionEditingSet ? `
              <div class="wk-set-line editing">
                <span class="wk-set-num">${i + 1}.</span>
                <input class="wk-pill-field ses-edit-w" type="number" inputmode="decimal" step="0.5" min="0" placeholder="kg" value="${x.w}">
                <input class="wk-pill-field ses-edit-r" type="number" inputmode="numeric" step="1" min="0" placeholder="op." value="${x.r}">
                <div class="wk-set-edit-actions">
                  <button class="wk-set-done active" data-save-set="${i}" type="button" aria-label="Uložit">✓</button>
                  <button class="wk-set-cancel" data-cancel-set="${i}" type="button" aria-label="Zrušit editaci">↩</button>
                  <button class="wk-set-del" data-del-set="${i}" type="button" aria-label="Smazat">✕</button>
                </div>
              </div>
            ` : `
              <div class="wk-set-line done" data-edit-set="${i}">
                <span class="wk-set-num">${i + 1}.</span>
                <div class="wk-pill-display"><b>${x.w}</b><span>kg</span></div>
                <div class="wk-pill-display"><b>${x.r}</b><span>×</span></div>
                <button class="wk-set-done active" type="button" aria-label="Upravit sérii">✓</button>
              </div>
            `).join('')}

            ${itemEx.sets.length < 20 && sessionEditingSet < 0 ? `
              <div class="wk-set-line input">
                <span class="wk-set-num">${itemEx.sets.length + 1}.</span>
                <input class="wk-pill-field" id="ses-w" type="number" inputmode="decimal" step="0.5" min="0" placeholder="kg" value="${itemPrev ? itemPrev.w : ''}">
                <input class="wk-pill-field" id="ses-r" type="number" inputmode="numeric" step="1" min="0" placeholder="op." value="${itemPrev ? itemPrev.r : ''}">
                <button class="wk-set-done" id="ses-add" type="button" aria-label="Zapsat sérii">✓</button>
              </div>
            ` : ''}
          </div>
          ` : ''}
        </div>`;
      }).join('')}
    </div>

    <div class="ses-actions wk-bottom-actions">
      <button class="ses-action" id="ses-workouts" type="button">Katalog cviků (${knownExercisesCount})</button>
      <button class="ses-action" id="ses-skiprest" type="button">Přeskočit pauzu</button>
      <button class="ses-action primary" id="ses-finish" type="button">Ukončit trénink</button>
    </div>`;

  // Render transparent keyed exercise figure onto the glassy canvas
  const canvas = document.getElementById('ses-gif-canvas');
  if (gifUrl && window.FitAIExerciseMedia && typeof window.FitAIExerciseMedia.renderKeyedCanvas === 'function') {
    window.FitAIExerciseMedia.renderKeyedCanvas(gifUrl, canvas);
  } else if (window.FitAIExerciseMedia && typeof window.FitAIExerciseMedia.resolveAsync === 'function') {
    const targetName = ex.name;
    window.FitAIExerciseMedia.resolveAsync(targetName).then((resolved) => {
      if (!resolved) return;
      const cur = sessionCurrentExercise();
      if (!cur || cur.name !== targetName) return;
      const c = document.getElementById('ses-gif-canvas');
      if (c && window.FitAIExerciseMedia.renderKeyedCanvas) {
        window.FitAIExerciseMedia.renderKeyedCanvas(resolved, c);
      }
    });
  }

  document.getElementById('ses-exedit').addEventListener('click', () => openExerciseEditor(s.idx));
  document.getElementById('ses-workouts').addEventListener('click', () => openWorkoutsModal({ mode: 'session' }));
  const exHistBtn = document.getElementById('ses-exhist');
  if (exHistBtn) exHistBtn.addEventListener('click', () => openExerciseDetail(ex.name));
  const add = document.getElementById('ses-add');
  if (add) add.addEventListener('click', logSessionSet);
  ['ses-w', 'ses-r'].forEach((id) => {
    const inp = document.getElementById(id);
    if (inp) inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); logSessionSet(); }
    });
  });

  // Accordion row selection
  body.querySelectorAll('[data-select-ex]').forEach((headEl) => {
    headEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-drag-handle]')) return;
      const idx = Number(headEl.getAttribute('data-select-ex'));
      const cur = getSession_();
      if (!cur || idx < 0 || idx >= cur.exercises.length) return;
      if (cur.idx === idx) {
        openExerciseEditor(idx);
        return;
      }
      cur.idx = idx;
      sessionEditingSet = -1;
      saveState();
      buzz(15);
      syncWorkoutLiveActivity();
      renderSession();
      const activeRow = document.querySelector('.wk-ex-item.active');
      if (activeRow) activeRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });

  // Touch & pointer drag-reorder on the 3-lines handle (≡)
  const listEl = document.getElementById('wk-accordion-list');
  body.querySelectorAll('[data-drag-handle]').forEach((handleEl) => {
    handleEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const fromIdx = Number(handleEl.getAttribute('data-drag-handle'));
      const rowEl = handleEl.closest('.wk-ex-item');
      if (!rowEl || !listEl) return;

      rowEl.classList.add('dragging');
      buzz(20);
      let targetIdx = fromIdx;

      function onMove(ev) {
        const y = ev.clientY;
        const rows = [...listEl.querySelectorAll('.wk-ex-item')];
        for (let i = 0; i < rows.length; i++) {
          const rect = rows[i].getBoundingClientRect();
          if (y >= rect.top && y <= rect.bottom) {
            targetIdx = i;
            if (rows[i] !== rowEl) {
              if (y < rect.top + rect.height / 2) {
                listEl.insertBefore(rowEl, rows[i]);
              } else {
                listEl.insertBefore(rowEl, rows[i].nextSibling);
              }
            }
            break;
          }
        }
      }

      function onUp() {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        rowEl.classList.remove('dragging');
        const finalRows = [...listEl.querySelectorAll('.wk-ex-item')];
        const newPos = finalRows.indexOf(rowEl);
        if (newPos >= 0 && newPos !== fromIdx) {
          moveSessionExerciseTo(fromIdx, newPos);
        } else if (targetIdx !== fromIdx) {
          moveSessionExerciseTo(fromIdx, targetIdx);
        }
      }

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  });

  body.querySelectorAll('[data-edit-set]').forEach((el) => {
    el.addEventListener('click', () => { sessionEditingSet = Number(el.dataset.editSet); renderSession(); });
  });
  body.querySelectorAll('[data-cancel-set]').forEach((el) => {
    el.addEventListener('click', () => { sessionEditingSet = -1; renderSession(); });
  });
  body.querySelectorAll('[data-save-set]').forEach((el) => {
    el.addEventListener('click', () => saveEditedSet(Number(el.dataset.saveSet)));
  });
  body.querySelectorAll('[data-del-set]').forEach((el) => {
    el.addEventListener('click', () => deleteSessionSet(Number(el.dataset.delSet)));
  });

  document.getElementById('ses-skiprest').addEventListener('click', () => {
    const cur = getSession_();
    if (cur) {
      cur.restEndsAt = null;
      cur.restPausedMs = null;
      saveState();
      armRestAudio(null);
      syncWorkoutLiveActivity();
      renderSessionClock();
    }
  });
  document.getElementById('ses-finish').addEventListener('click', finishWorkoutSession);

  renderSessionClock();
}

// ---- Úpravy zapsaných sérií ----

function saveEditedSet(i) {
  const s = getSession_();
  const ex = sessionCurrentExercise();
  if (!s || !ex || !ex.sets[i]) return;
  const body = document.getElementById('ses-body');
  const w = parseFloat(String(body.querySelector('.ses-edit-w').value).replace(',', '.'));
  const r = parseInt(body.querySelector('.ses-edit-r').value, 10);
  if (!(w > 0) || !(r > 0)) { showToast('Vyplň váhu i opakování'); return; }
  ex.sets[i].w = Math.round(w * 10) / 10;
  ex.sets[i].r = r;
  sessionEditingSet = -1;
  logExerciseSession(ex.name, s.date, ex.sets.map((x) => ({ w: x.w, r: x.r })));
  saveState();
  buzz(30);
  renderSession();
}

function deleteSessionSet(i) {
  const s = getSession_();
  const ex = sessionCurrentExercise();
  if (!s || !ex || !ex.sets[i]) return;
  if (!confirm('Smazat tuto sérii?')) return;
  ex.sets.splice(i, 1);
  sessionEditingSet = -1;
  logExerciseSession(ex.name, s.date, ex.sets.map((x) => ({ w: x.w, r: x.r })));
  saveState();
  buzz(30);
  renderSession();
  showToast('Série smazána');
}

// ---- Úpravy cviků za běhu ----
// Everything the plan knows about an exercise is editable mid-workout: name,
// targets, rest, note, order, and whether it's there at all. Structural edits
// can optionally be written back into the weekly plan, so a swap you make
// because the gym was busy is still there next week.

function closeSessionSheet() {
  const sheet = document.getElementById('ses-sheet');
  if (sheet) { sheet.style.display = 'none'; sheet.innerHTML = ''; }
}

function planSyncOn() {
  const s = getSession_();
  return !!(s && s.syncPlan !== false);
}

// Mirror the session's exercise list back into the weekly plan for this day.
function syncSessionToPlan() {
  const s = getSession_();
  if (!s || !planSyncOn()) return;
  const day = getWorkoutForDay(s.dayKey);
  if (!day) return;
  day.exercises = s.exercises.map((e) => ({
    id: e.id,
    name: e.name,
    sets: e.targetSets,
    reps: e.targetReps,
    restSec: e.restSec,
    note: e.note || ''
  }));
  day.rest = day.exercises.length === 0;
  if (day.rest) day.title = day.title || 'Volno';
}

function openExerciseEditor(i) {
  const s = getSession_();
  if (!s) return;
  const isNew = i < 0;
  const ex = isNew
    ? { name: '', targetSets: 3, targetReps: '8-12', restSec: 90, note: '' }
    : s.exercises[i];
  if (!ex) return;

  const sheet = document.getElementById('ses-sheet');
  if (!sheet) return;
  const dayCz = PLAN_DAY_CZ[s.dayKey] || 'tenhle den';
  const logged = !isNew && ex.sets && ex.sets.length;

  sheet.innerHTML = `
    <div class="ses-sheet-back" data-close="1"></div>
    <div class="ses-sheet-card">
      <div class="ses-sheet-head">
        <span>${isNew ? 'Nový cvik' : 'Upravit cvik'}</span>
        <button class="mc-close" data-close="1" type="button" aria-label="Zavřít">×</button>
      </div>
      ${isNew ? `<button class="wk-add-btn" id="sesf-pick-known" type="button" style="margin-top:0;margin-bottom:10px;">🏋️ Vybrat ze všech mých workoutů (${getAllKnownExercises().length})</button>` : ''}
      <label class="ses-f">
        <span>Název</span>
        <input id="sesf-name" type="text" maxlength="80" placeholder="např. Bench press" value="${esc(ex.name)}">
      </label>
      <div class="ses-f-row">
        <label class="ses-f">
          <span>Sérií</span>
          <input id="sesf-sets" type="number" inputmode="numeric" min="1" max="12" value="${ex.targetSets}">
        </label>
        <label class="ses-f">
          <span>Opakování</span>
          <input id="sesf-reps" type="text" maxlength="20" placeholder="8-12" value="${esc(ex.targetReps)}">
        </label>
        <label class="ses-f">
          <span>Pauza (s)</span>
          <input id="sesf-rest" type="number" inputmode="numeric" min="15" max="600" step="15" value="${ex.restSec || 90}">
        </label>
      </div>
      <label class="ses-f">
        <span>Poznámka</span>
        <input id="sesf-note" type="text" maxlength="140" placeholder="technika, tempo…" value="${esc(ex.note || '')}">
      </label>

      <label class="ses-sync">
        <input type="checkbox" id="sesf-sync" ${planSyncOn() ? 'checked' : ''}>
        <span>Uložit i do plánu (každé ${esc(dayCz.toLowerCase())})</span>
      </label>

      ${isNew ? '' : `
      <div class="ses-sheet-tools">
        <button class="ses-tool" data-move="-1" type="button" ${i === 0 ? 'disabled' : ''}>↑ Nahoru</button>
        <button class="ses-tool" data-move="1" type="button" ${i >= s.exercises.length - 1 ? 'disabled' : ''}>↓ Dolů</button>
        <button class="ses-tool danger" data-remove="${i}" type="button">Smazat cvik</button>
      </div>
      ${logged ? `<div class="ses-sheet-warn">Máš tu ${ex.sets.length} zapsaných sérií — smazáním cviku zmizí i ty.</div>` : ''}`}

      <button class="ses-action primary ses-sheet-save" id="sesf-save" type="button">${isNew ? 'Přidat cvik' : 'Uložit'}</button>
    </div>`;
  sheet.style.display = 'block';

  sheet.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeSessionSheet));
  const pickKnownBtn = sheet.querySelector('#sesf-pick-known');
  if (pickKnownBtn) {
    pickKnownBtn.addEventListener('click', () => {
      closeSessionSheet();
      openWorkoutsModal({ mode: 'session' });
    });
  }
  // Bind the toggle immediately — delete and reorder act straight away, so
  // they must see the checkbox as it stands, not as it was at the last save.
  sheet.querySelector('#sesf-sync').addEventListener('change', (e) => {
    const cur = getSession_();
    if (cur) { cur.syncPlan = !!e.target.checked; saveState(); }
  });
  const moveBtns = sheet.querySelectorAll('[data-move]');
  moveBtns.forEach((el) => el.addEventListener('click', () => {
    reorderSessionExercise(i, Number(el.dataset.move));
    closeSessionSheet();
  }));
  const rm = sheet.querySelector('[data-remove]');
  if (rm) rm.addEventListener('click', () => removeSessionExercise(i));
  sheet.querySelector('#sesf-save').addEventListener('click', () => saveExerciseEditor(i));
  setTimeout(() => { const n = document.getElementById('sesf-name'); if (n && isNew) n.focus(); }, 60);
}

function saveExerciseEditor(i) {
  const s = getSession_();
  if (!s) return;
  const name = String(document.getElementById('sesf-name').value || '').trim();
  if (!name) { showToast('Cvik potřebuje název'); return; }

  const sets = Math.min(12, Math.max(1, parseInt(document.getElementById('sesf-sets').value, 10) || 3));
  const reps = String(document.getElementById('sesf-reps').value || '8-12').trim().slice(0, 20);
  const rest = Math.min(600, Math.max(15, parseInt(document.getElementById('sesf-rest').value, 10) || 90));
  const note = String(document.getElementById('sesf-note').value || '').trim().slice(0, 140);
  const syncBox = document.getElementById('sesf-sync');
  if (syncBox) s.syncPlan = !!syncBox.checked;

  if (i < 0) {
    // New exercises land right after the one you're on, so you can slot in a
    // superset without scrolling to the end.
    s.exercises.splice(s.idx + 1, 0, {
      id: 'ex_' + Date.now().toString(36),
      name, targetSets: sets, targetReps: reps, restSec: rest, note, sets: []
    });
    s.idx = s.idx + 1;
  } else {
    const ex = s.exercises[i];
    if (!ex) return;
    const oldName = ex.name;
    const newName = name.slice(0, 80);
    if (oldName && newName !== oldName) {
      const oldToday = getSessionForDate(oldName, s.date);
      if (oldToday && Array.isArray(oldToday.sets) && oldToday.sets.length) {
        const newToday = getSessionForDate(newName, s.date);
        const moved = [...((newToday && newToday.sets) || []), ...oldToday.sets.map((x) => ({ w: x.w, r: x.r }))];
        logExerciseSession(newName, s.date, moved);
        logExerciseSession(oldName, s.date, []);
      }
    }
    ex.name = newName;
    ex.targetSets = sets;
    ex.targetReps = reps;
    ex.restSec = rest;
    ex.note = note;
  }

  syncSessionToPlan();
  sessionEditingSet = -1;
  saveState();
  syncWorkoutLiveActivity();
  buzz(30);
  closeSessionSheet();
  renderSession();
  if (i < 0) pingSessionCoach('exercise_change');
  showToast(i < 0 ? 'Cvik přidán' : 'Cvik upraven');
}

function reorderSessionExercise(i, delta) {
  const s = getSession_();
  if (!s) return;
  const j = i + delta;
  if (j < 0 || j >= s.exercises.length) return;
  const [moved] = s.exercises.splice(i, 1);
  s.exercises.splice(j, 0, moved);
  // Keep looking at whatever exercise you were on, wherever it ended up.
  if (s.idx === i) s.idx = j;
  else if (s.idx === j) s.idx = i;
  syncSessionToPlan();
  sessionEditingSet = -1;
  saveState();
  syncWorkoutLiveActivity();
  renderSession();
}

function removeSessionExercise(i) {
  const s = getSession_();
  if (!s || !s.exercises[i]) return;
  if (s.exercises.length <= 1) { showToast('Poslední cvik nejde smazat — ukonči trénink'); return; }
  const ex = s.exercises[i];
  const msg = ex.sets.length
    ? `Smazat "${ex.name}" i s ${ex.sets.length} zapsanými sériemi?`
    : `Smazat "${ex.name}"?`;
  if (!confirm(msg)) return;

  s.exercises.splice(i, 1);
  if (s.idx >= s.exercises.length) s.idx = s.exercises.length - 1;
  else if (s.idx > i) s.idx--;
  logExerciseSession(ex.name, s.date, []);
  syncSessionToPlan();
  sessionEditingSet = -1;
  saveState();
  syncWorkoutLiveActivity();
  closeSessionSheet();
  renderSession();
  showToast('Cvik smazán');
}

// Full list: jump anywhere, reorder, edit or drop any exercise — not just the
// one you happen to be standing on.
function openExercisePicker() {
  const s = getSession_();
  if (!s) return;
  const sheet = document.getElementById('ses-sheet');
  if (!sheet) return;

  sheet.innerHTML = `
    <div class="ses-sheet-back" data-close="1"></div>
    <div class="ses-sheet-card">
      <div class="ses-sheet-head">
        <span>Cviky &amp; pořadí</span>
        <button class="mc-close" data-close="1" type="button" aria-label="Zavřít">×</button>
      </div>
      <div class="ses-picker">
        ${s.exercises.map((e, i) => {
          const last = getLastExerciseSession(e.name, s.date);
          const top = sessionTopSet(last);
          return `
          <div class="ses-pick ${i === s.idx ? 'current' : ''}">
            <button class="ses-pick-main" data-jump="${i}" type="button">
              <div class="ses-pick-t">${esc(e.name)}</div>
              <div class="ses-pick-s">${e.sets.length}/${e.targetSets} sérií · ${esc(e.targetReps)} op.${top ? ` · minule ${formatSet(top)}` : ''}</div>
            </button>
            <div class="ses-pick-tools">
              <button class="ses-pick-btn" data-up="${i}" type="button" ${i === 0 ? 'disabled' : ''} aria-label="Nahoru">↑</button>
              <button class="ses-pick-btn" data-down="${i}" type="button" ${i >= s.exercises.length - 1 ? 'disabled' : ''} aria-label="Dolů">↓</button>
              <button class="ses-pick-btn" data-edit="${i}" type="button" aria-label="Upravit">✎</button>
            </div>
          </div>`;
        }).join('')}
      </div>
      <button class="wk-add-btn" id="sesp-workouts" type="button" style="margin-top:10px;">🏋️ Vybrat ze všech mých workoutů (${getAllKnownExercises().length})</button>
      <button class="ses-action ses-sheet-save" id="sesp-add" type="button">+ Vytvořit vlastní cvik</button>
    </div>`;
  sheet.style.display = 'block';

  sheet.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeSessionSheet));
  sheet.querySelectorAll('[data-jump]').forEach((el) => el.addEventListener('click', () => {
    const cur = getSession_();
    if (!cur) return;
    cur.idx = Number(el.dataset.jump);
    sessionEditingSet = -1;
    saveState();
    closeSessionSheet();
    renderSession();
    pingSessionCoach('exercise_change');
  }));
  sheet.querySelectorAll('[data-up]').forEach((el) => el.addEventListener('click', () => {
    reorderSessionExercise(Number(el.dataset.up), -1);
    openExercisePicker();
  }));
  sheet.querySelectorAll('[data-down]').forEach((el) => el.addEventListener('click', () => {
    reorderSessionExercise(Number(el.dataset.down), 1);
    openExercisePicker();
  }));
  sheet.querySelectorAll('[data-edit]').forEach((el) => el.addEventListener('click', () => {
    openExerciseEditor(Number(el.dataset.edit));
  }));
  const wkBtn = sheet.querySelector('#sesp-workouts');
  if (wkBtn) {
    wkBtn.addEventListener('click', () => {
      closeSessionSheet();
      openWorkoutsModal({ mode: 'session' });
    });
  }
  sheet.querySelector('#sesp-add').addEventListener('click', () => openExerciseEditor(-1));
}

function moveExercise(delta) {
  const s = getSession_();
  if (!s) return;
  const next = s.idx + delta;
  if (next < 0 || next >= s.exercises.length) return;
  s.idx = next;
  saveState();
  syncWorkoutLiveActivity();
  renderSession();
  const activeRow = document.querySelector('.wk-ex-item.active');
  if (activeRow) activeRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  pingSessionCoach('exercise_change');
}

function logSessionSet() {
  const s = getSession_();
  const ex = sessionCurrentExercise();
  if (!s || !ex) return;
  if (s.pausedAt) { showToast('Trénink je pozastavený — klepni na čas pro pokračování'); return; }
  const wasTyping = document.activeElement && (document.activeElement.id === 'ses-w' || document.activeElement.id === 'ses-r');
  const w = parseFloat(String(document.getElementById('ses-w').value).replace(',', '.'));
  const r = parseInt(document.getElementById('ses-r').value, 10);
  if (!(w > 0) || !(r > 0)) { showToast('Vyplň váhu i opakování'); return; }

  ex.sets.push({ w: Math.round(w * 10) / 10, r, at: Date.now() });
  s.restEndsAt = Date.now() + (ex.restSec || 90) * 1000;
  s.restTotal = (s.restTotal || 0) + (ex.restSec || 90);
  logExerciseSession(ex.name, s.date, ex.sets.map((x) => ({ w: x.w, r: x.r })));
  saveState();
  buzz(40);
  armRestAudio(s.restEndsAt);
  syncWorkoutLiveActivity();
  renderSession();
  if (wasTyping) {
    const nextW = document.getElementById('ses-w');
    if (nextW) nextW.focus({ preventScroll: true });
  }
  pingSessionCoach('set_logged');
}

// ---- Kouč u tréninku ----

// The structure the coach's tools address. Ids matter more than order here:
// the reply comes back as a list of actions keyed by exercise id, and by then
// the user may well have logged another set.
function sessionStateForCoach() {
  const s = getSession_();
  if (!s) return null;
  return {
    idx: s.idx,
    exercises: s.exercises.map((e) => ({
      id: e.id, name: e.name, targetSets: e.targetSets, targetReps: e.targetReps,
      restSec: e.restSec, note: e.note || '',
      sets: e.sets.map((x) => ({ w: x.w, r: x.r }))
    }))
  };
}

// Facts the coach decided to keep. They go into the same store the user fills
// by hand in settings, so they survive the workout and every one after it.
function applyNewMemories(facts) {
  if (!Array.isArray(facts) || !facts.length) return 0;
  const mem = getCoachMemories();
  let added = 0;
  facts.forEach((f) => {
    const text = String(f || '').trim().slice(0, 200);
    if (!text) return;
    if (mem.some((m) => String(m.text).toLowerCase() === text.toLowerCase())) return;
    mem.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), text });
    added++;
  });
  if (!added) return 0;
  if (mem.length > 60) appState.coachMemories = mem.slice(-60);
  saveState();
  return added;
}

// Replays what the coach did onto the CURRENT session — never a snapshot swap,
// so a set logged while the request was in flight survives.
function applySessionActions(actions) {
  const s = getSession_();
  if (!s || s.endedAt || !Array.isArray(actions) || !actions.length) return 0;
  const at = (id) => s.exercises.findIndex((e) => e.id === id);
  let applied = 0;

  actions.forEach((a) => {
    if (!a || !a.op) return;
    const i = a.id ? at(a.id) : -1;
    const ex = i >= 0 ? s.exercises[i] : null;

    switch (a.op) {
      case 'set_rest':
        s.restEndsAt = a.seconds > 0 ? Date.now() + a.seconds * 1000 : null;
        applied++;
        break;

      case 'add_exercise': {
        if (s.exercises.length >= 20 || at(a.id) !== -1) break;
        const pos = a.position === 'end' ? s.exercises.length : Math.min(s.idx + 1, s.exercises.length);
        s.exercises.splice(pos, 0, {
          id: a.id, name: a.name, targetSets: a.targetSets, targetReps: a.targetReps,
          restSec: a.restSec, note: a.note || '', sets: []
        });
        if (pos <= s.idx) s.idx++;
        applied++;
        break;
      }

      case 'edit_exercise':
        if (!ex) break;
        ex.name = a.name;
        ex.targetSets = a.targetSets;
        ex.targetReps = a.targetReps;
        ex.restSec = a.restSec;
        ex.note = a.note || '';
        applied++;
        break;

      case 'remove_exercise':
        if (!ex || s.exercises.length <= 1) break;
        s.exercises.splice(i, 1);
        if (s.idx >= s.exercises.length) s.idx = s.exercises.length - 1;
        else if (s.idx > i) s.idx--;
        applied++;
        break;

      case 'move_exercise': {
        if (!ex) break;
        const j = i + (a.delta < 0 ? -1 : 1);
        if (j < 0 || j >= s.exercises.length) break;
        const [moved] = s.exercises.splice(i, 1);
        s.exercises.splice(j, 0, moved);
        if (s.idx === i) s.idx = j;
        else if (s.idx === j) s.idx = i;
        applied++;
        break;
      }

      case 'goto_exercise':
        if (!ex) break;
        s.idx = i;
        applied++;
        break;

      case 'log_set':
        if (!ex || ex.sets.length >= 20) break;
        ex.sets.push({ w: a.w, r: a.r, at: Date.now() });
        logExerciseSession(ex.name, s.date, ex.sets.map((x) => ({ w: x.w, r: x.r })));
        applied++;
        break;

      case 'edit_set':
        if (!ex || !ex.sets[a.index]) break;
        ex.sets[a.index].w = a.w;
        ex.sets[a.index].r = a.r;
        logExerciseSession(ex.name, s.date, ex.sets.map((x) => ({ w: x.w, r: x.r })));
        applied++;
        break;

      case 'delete_set':
        if (!ex || !ex.sets[a.index]) break;
        ex.sets.splice(a.index, 1);
        logExerciseSession(ex.name, s.date, ex.sets.map((x) => ({ w: x.w, r: x.r })));
        applied++;
        break;

      default:
        break;
    }
  });

  if (!applied) return 0;
  syncSessionToPlan();
  sessionEditingSet = -1;
  saveState();
  buzz(30);
  renderSession();
  return applied;
}

function sessionContextForCoach() {
  const s = getSession_();
  if (!s) return null;
  const ex = sessionCurrentExercise();
  const t = sessionTotals();
  return {
    title: s.title,
    elapsed: fmtClock(sessionElapsedMs()),
    currentExercise: ex ? {
      name: ex.name, target: `${ex.targetSets} × ${ex.targetReps}`,
      setsDone: ex.sets.map((x) => `${x.w}kg×${x.r}`),
      restSec: ex.restSec,
      lastTime: (() => { const l = sessionTopSet(getLastExerciseSession(ex.name, s.date)); return l ? formatSet(l) : null; })()
    } : null,
    progress: `${t.done}/${s.exercises.length} cviků, ${t.sets} sérií, objem ${t.volume} kg`,
    remaining: s.exercises.slice(s.idx + 1).map((e) => e.name),
    resting: !!s.restEndsAt
  };
}

function appendSessionMessage(text, role, thumb) {
  const s = getSession_();
  if (!s) return;
  logCoachTurn('trénink', role, text);
  s.messages.push({ role, text, ts: Date.now(), thumb: thumb || undefined });
  if (s.messages.length > 60) s.messages = s.messages.slice(-60);
  saveState();
  renderSessionChat();
}

function renderSessionChat() {
  const s = getSession_();
  const box = document.getElementById('ses-chat-msgs');
  if (!s || !box) return;
  box.innerHTML = '';
  s.messages.slice(-20).forEach((m) => {
    if (m.thumb) {
      const wrap = document.createElement('div');
      wrap.className = `coach-bubble ${m.role} has-photo`;
      const img = document.createElement('img');
      img.className = 'ses-chat-photo';
      img.src = m.thumb;
      img.alt = 'fotka';
      wrap.appendChild(img);
      box.appendChild(wrap);
    }
    m.text.split(/\s*\|\|\|\s*/).filter(Boolean).forEach((part) => {
      const el = document.createElement('div');
      el.className = `coach-bubble ${m.role}`;
      el.innerHTML = formatCoachText(part.trim());
      box.appendChild(el);
    });
  });
  box.scrollTop = box.scrollHeight;

  const badge = document.getElementById('ses-chat-badge');
  if (badge) {
    const unread = s.messages.length && s.messages[s.messages.length - 1].role === 'assistant' && !isSessionChatOpen();
    badge.style.display = unread ? 'block' : 'none';
  }
}

function isSessionChatOpen() {
  const p = document.getElementById('ses-chat');
  return !!(p && p.classList.contains('open'));
}

function toggleSessionChat() {
  const p = document.getElementById('ses-chat');
  if (!p) return;
  p.classList.toggle('open');
  if (p.classList.contains('open')) {
    renderSessionChat();
    const i = document.getElementById('ses-chat-input');
    if (i) setTimeout(() => i.focus(), 200);
  }
}

// Proactive nudge. Rate-limited, and the coach may answer with the sentinel
// [nic] to stay quiet — a spotter who comments on every single set is noise.
async function pingSessionCoach(trigger) {
  const s = getSession_();
  if (!s || s.endedAt) return;
  if (trigger !== 'user' && Date.now() - (s.lastPing || 0) < SESSION_COACH_MIN_GAP) return;
  s.lastPing = Date.now();

  try {
    const payload = buildCoachPayload(`(trénink běží — událost: ${trigger})`, {
      mode: 'workout',
      history: s.messages.slice(-30)
    });
    payload.session = sessionContextForCoach();
    payload.sessionState = sessionStateForCoach();
    payload.proactive = true;
    const data = await callCoachAPI(payload);
    const cur = getSession_();
    if (!cur || cur.endedAt) return;
    if (data && data.success && data.reply) {
      const txt = String(data.reply).trim();
      if (/^\[?nic\]?$/i.test(txt)) return; // coach chose silence
      appendSessionMessage(txt, 'assistant');
      if (!isSessionChatOpen()) showToast('Kouč něco poslal');
    }
  } catch (e) { /* a missed nudge is not worth bothering the user about */ }
}

// ==========================================================================
// TÝDENNÍ SHRNUTÍ — paměť, která se zhušťuje místo aby se jen ořezávala
// ==========================================================================
// The chat log is a rolling window: once it fills, the oldest conversations
// fall off and are gone. That means the coach knows the last few weeks in
// detail and everything before that not at all. Once a week it writes a short
// summary of the period, which becomes durable memory — so what stays is the
// trajectory, not a thousand raw lines.
//
// Every number below is computed here. The model only writes the prose around
// them, so it can never invent a PR that did not happen.

const SUMMARY_EVERY_DAYS = 7;

function getCoachSummaries() {
  if (!Array.isArray(appState.coachSummaries)) appState.coachSummaries = [];
  const clean = appState.coachSummaries.filter((x) => x && x.text);
  if (clean.length !== appState.coachSummaries.length) appState.coachSummaries = clean;
  return appState.coachSummaries;
}

function datesBack(fromDate, n) {
  const out = [];
  const base = new Date(fromDate + 'T12:00:00Z');
  for (let i = 0; i < n; i++) {
    out.push(new Date(base.getTime() - i * 86400000).toISOString().slice(0, 10));
  }
  return out;
}

// Deterministic facts for the last `n` days. This is the part the model is
// forbidden from touching.
function buildPeriodStats(n) {
  const today = getTodayDateString();
  const dates = datesBack(today, n);
  const goals = appState.goals || {};

  let kcalSum = 0, protSum = 0, loggedDays = 0;
  dates.forEach((d) => {
    const items = appState.logs[d];
    if (!Array.isArray(items) || !items.length) return;
    loggedDays++;
    items.forEach((i) => {
      kcalSum += Number(i.calories) || 0;
      protSum += Number(i.protein) || 0;
    });
  });

  let planned = 0, done = 0;
  const plan = appState.workoutPlan;
  if (plan && plan.days) {
    dates.forEach((d) => {
      const key = PLAN_DAY_KEYS[(new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7];
      const day = plan.days[key];
      if (!day || day.rest || !day.exercises || !day.exercises.length) return;
      planned++;
      const log = appState.workoutLogs[d];
      const ids = (log && Array.isArray(log.done)) ? log.done : [];
      if (ids.length >= Math.ceil(day.exercises.length / 2)) done++;
    });
  }

  // Lifts that actually moved inside the window.
  const oldest = dates[dates.length - 1];
  const lifts = [];
  const logs = getExerciseLogs();
  Object.keys(logs).forEach((k) => {
    const ex = logs[k];
    const inRange = (ex.sessions || []).filter((x) => x.date >= oldest);
    if (inRange.length < 2) return;
    const first = sessionTopSet(inRange[0]);
    const last = sessionTopSet(inRange[inRange.length - 1]);
    if (!first || !last) return;
    const delta = Math.round((last.w - first.w) * 10) / 10;
    lifts.push({ name: ex.name || k, from: first.w, to: last.w, delta, sessions: inRange.length });
  });
  lifts.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  const wl = (appState.weightLogs || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const inRangeW = wl.filter((x) => x.date >= oldest);
  const weight = inRangeW.length >= 2
    ? { from: inRangeW[0].weight, to: inRangeW[inRangeW.length - 1].weight,
        delta: Math.round((inRangeW[inRangeW.length - 1].weight - inRangeW[0].weight) * 10) / 10 }
    : null;

  return {
    from: oldest, to: today, days: n,
    loggedDays,
    avgKcal: loggedDays ? Math.round(kcalSum / loggedDays) : null,
    avgProtein: loggedDays ? Math.round(protSum / loggedDays) : null,
    goalKcal: Number(goals.calories) || null,
    goalProtein: Number(goals.protein) || null,
    workouts: { planned, done },
    lifts: lifts.slice(0, 5),
    weight
  };
}

function lastSummaryAgeDays() {
  const list = getCoachSummaries();
  if (!list.length) return Infinity;
  const last = list[list.length - 1];
  const d = Math.round((Date.now() - (last.createdAt || 0)) / 86400000);
  return isNaN(d) ? Infinity : d;
}

// Enough has to have happened that a summary is worth the call.
function summaryWorthMaking(st) {
  return st.loggedDays >= 3 || st.workouts.done >= 2 || st.lifts.length >= 2;
}

async function maybeMakeWeeklySummary() {
  if (!coachMemoryOn()) return;
  if (navigator.onLine === false) return;
  if (lastSummaryAgeDays() < SUMMARY_EVERY_DAYS) return;

  const stats = buildPeriodStats(SUMMARY_EVERY_DAYS);
  if (!summaryWorthMaking(stats)) return;

  try {
    const payload = buildCoachPayload('(týdenní shrnutí)', { mode: 'summary', history: [] });
    payload.periodStats = stats;
    const data = await callCoachAPI(payload);
    const text = data && data.reply && String(data.reply).trim();
    if (!text || /^\[?nic\]?$/i.test(text)) return;

    getCoachSummaries().push({
      id: 'sum_' + Date.now().toString(36),
      from: stats.from, to: stats.to,
      text: text.slice(0, 600),
      stats,
      createdAt: Date.now()
    });
    // A season of summaries is plenty of long-term memory.
    if (appState.coachSummaries.length > 26) {
      appState.coachSummaries = appState.coachSummaries.slice(-26);
    }
    // Now that the period is condensed, the raw lines from before it can go.
    trimLogBeforeSummaries();
    saveState();
    console.log('Týdenní shrnutí uloženo:', text.slice(0, 80));
  } catch (e) {
    /* no summary this time; it will be retried tomorrow */
  }
}

// Raw turns older than the newest summary are redundant — the summary carries
// what mattered. Keep a tail so recent context still reads naturally.
function trimLogBeforeSummaries() {
  const list = getCoachSummaries();
  if (!list.length) return;
  const cutoff = list[list.length - 1].createdAt - 3 * 86400000;
  const log = getCoachLog();
  const kept = log.filter((m) => (m.ts || 0) >= cutoff);
  if (kept.length >= 40) appState.coachLog = kept;
}

// ==========================================================================
// BRÍFINK — co ti kouč řekne, než se zeptáš
// ==========================================================================
// Computed on the device, never over the network: it has to be on screen the
// instant the app opens, work with no signal, and cost nothing. It answers the
// question you were about to type — what's left today, and what to do next.

function briefTotals(date) {
  const raw = (appState.logs || {})[date];
  const items = Array.isArray(raw) ? raw.filter(Boolean) : [];
  return items.reduce((a, i) => ({
    kcal: a.kcal + (Number(i && i.calories) || 0),
    protein: a.protein + (Number(i && i.protein) || 0)
  }), { kcal: 0, protein: 0 });
}

// The planned meal that best fits what's left, so the answer is "eat this",
// not "you have 400 kcal left, figure it out".
function briefSuggestMeal(dayKey, kcalLeft) {
  const raw = getMealsForDay(dayKey);
  const meals = (Array.isArray(raw) ? raw : []).filter((m) => m && m.name);
  if (!meals.length) return null;
  const checks = getMealChecks(getTodayDateString());
  const eaten = Array.isArray(checks) ? checks : [];
  const open = meals.filter((m) => !eaten.includes(m.id));
  if (!open.length) return null;
  // Closest fit that doesn't blow the remainder by more than a quarter.
  const fits = open
    .map((m) => ({ m, diff: Math.abs((Number(m.calories) || 0) - kcalLeft) }))
    .filter((x) => (Number(x.m.calories) || 0) <= kcalLeft * 1.25)
    .sort((a, b) => a.diff - b.diff);
  return fits.length ? fits[0].m : null;
}

function buildDailyBrief() {
  const date = getTodayDateString();
  const dayKey = getTodayDayKey();
  const hour = new Date().getHours();
  const goals = appState.goals || {};
  const goalKcal = Number(goals.calories) || 0;
  const t = briefTotals(date);
  const kcal = Math.round(t.kcal);
  const left = goalKcal ? goalKcal - kcal : null;

  const w = getWorkoutForDay(dayKey);
  const exList = (w && Array.isArray(w.exercises) ? w.exercises : []).filter((e) => e && e.id);
  const isTrainingDay = !!(w && !w.rest && exList.length);
  const log = getWorkoutLog(date);
  const doneCount = isTrainingDay ? exList.filter((e) => log.done.includes(e.id)).length : 0;
  const workoutDone = isTrainingDay && doneCount >= exList.length;
  const sessionRunning = hasActiveSession();

  // Ordered by what actually matters at this moment, most urgent first.

  if (sessionRunning) {
    return { text: 'trénink běží', sub: 'ťukni a vrať se k němu', action: 'session' };
  }

  // While a temporary mode runs, "over the goal" is the wrong story to lead
  // with — the raised number IS the goal right now.
  const mode = appState.calorieMode;
  if (mode && mode.until && date <= mode.until) {
    const daysLeft = Math.max(0, Math.round(
      (new Date(mode.until + 'T12:00:00Z') - new Date(date + 'T12:00:00Z')) / 86400000));
    const tail = daysLeft === 0 ? 'dneska naposled' : `ještě ${daysLeft} ${daysLeft === 1 ? 'den' : daysLeft < 5 ? 'dny' : 'dní'}`;
    return {
      text: mode.label.toLowerCase(),
      sub: goalKcal ? `cíl ${goalKcal} kcal · ${tail}` : tail,
      action: null
    };
  }

  if (goalKcal && left != null && left < -100) {
    const over = Math.abs(left);
    const tail = workoutDone ? `trénink máš hotový, nic se neděje`
      : isTrainingDay ? `dneska ještě máš ${w.title || 'trénink'}` : 'zítra to vyrovnáš';
    return { text: `jsi ${over} kcal přes cíl`, sub: tail,
             action: isTrainingDay && !workoutDone ? 'workout' : null };
  }

  if (isTrainingDay && !workoutDone && hour >= 6) {
    const rest = exList.length - doneCount;
    return {
      text: doneCount ? `zbývá ${rest} z ${exList.length} cviků` : `dnes ${w.title || 'trénink'}`,
      sub: doneCount ? 'dokonči to' : `${exList.length} cviků · ťukni a jedem`,
      action: 'workout'
    };
  }

  // Checked before the "kcal left" branch: at 21:00 with nothing logged all day,
  // "you logged nothing" is the honest read — suggesting one dinner for a whole
  // untouched daily allowance is not.
  if (hour >= 20 && kcal === 0) {
    return { text: 'dneska nic zapsanýho', sub: 'ještě to jde dohnat', action: 'add' };
  }

  if (goalKcal && left != null && left > 150) {
    // Only suggest a meal once the day is actually underway. In the morning the
    // whole allowance is left and the closest "fit" would be dinner.
    const meal = left < goalKcal * 0.6 ? briefSuggestMeal(dayKey, left) : null;
    const proteinLeft = Math.max(0, Math.round((Number(goals.protein) || 0) - t.protein));
    if (meal) {
      return { text: `zbývá ${left} kcal`, sub: `sedí na to ${meal.name}`, action: 'meals' };
    }
    return {
      text: `zbývá ${left} kcal`,
      sub: proteinLeft ? `a ${proteinLeft} g bílkovin` : 'makra jinak sedí',
      action: 'add'
    };
  }

  if (goalKcal && left != null && Math.abs(left) <= 150) {
    const bits = [];
    if (workoutDone) bits.push('trénink hotový');
    else if (!isTrainingDay) bits.push('dnes volno');
    bits.push('kalorie sedí');
    return { text: 'dneska to sedí', sub: bits.join(' · '), action: null };
  }

  if (!isTrainingDay) {
    return { text: 'dnes volno', sub: goalKcal ? `cíl ${goalKcal} kcal` : 'odpočiň si', action: null };
  }
  return null;
}

// --- AI overview -----------------------------------------------------------
// The deterministic brief above is fast, offline and never wrong, but it can
// only ever say one of a handful of prewritten lines. This asks the coach for
// a read on the actual day. It is strictly an enhancement: the card renders
// without it, and any failure just leaves the local line in place.
//
// Cached per (day, state fingerprint) so it costs one call per meaningful
// change, not one per render — renderDashboard fires on every food entry.

const AI_OVERVIEW_TTL = 30 * 60 * 1000;

// What the overview is *about*. If none of this moved, a re-fetch would only
// reword the same facts, so the cached line stands.
function aiOverviewFingerprint() {
  const date = getTodayDateString();
  const t = briefTotals(date);
  const goals = appState.goals || {};
  const log = getWorkoutLog(date);
  const mode = appState.calorieMode;
  return [
    date,
    Math.round(t.kcal / 100),          // ~100 kcal granularity
    Math.round((t.protein || 0) / 10),
    Number(goals.calories) || 0,
    (log.done || []).length,
    hasActiveSession() ? 1 : 0,
    new Date().getHours() < 12 ? 'am' : new Date().getHours() < 18 ? 'pm' : 'eve',
    mode ? mode.label + '|' + mode.until : ''
  ].join('~');
}

function getFreshAiOverview() {
  const c = appState.aiOverview;
  if (!c || !c.text) return null;
  if (c.fingerprint !== aiOverviewFingerprint()) return null;
  if (Date.now() - (c.ts || 0) > AI_OVERVIEW_TTL) return null;
  return c;
}

let aiOverviewInFlight = false;

async function maybeFetchAiOverview() {
  if (aiOverviewInFlight) return;
  if (getFreshAiOverview()) return;
  const session = getSession();
  if (!session || !session.token) return;
  if (isLocalDev()) return;
  if (!navigator.onLine) return;

  const fingerprint = aiOverviewFingerprint();
  aiOverviewInFlight = true;
  try {
    const resp = await fetch(apiUrl('/api/overview'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.token}` },
      body: JSON.stringify({
        foodContext: buildFoodContext(),
        workoutStatus: buildWorkoutStatus(),
        targets: appState.goals || null,
        calorieMode: appState.calorieMode || null,
        memories: coachMemoryOn() ? getCoachMemories().map((m) => m.text) : [],
        today: getTodayDateString(),
        nowTime: (() => {
          const n = new Date();
          return `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`;
        })()
      })
    });
    if (!resp.ok) return;
    const data = await resp.json();
    if (!data || !data.success || !data.text) return;

    appState.aiOverview = {
      text: String(data.text).slice(0, 80),
      sub: String(data.sub || '').slice(0, 90),
      action: data.action || null,
      fingerprint,
      ts: Date.now()
    };
    saveState();
    renderDailyBrief();
  } catch (e) {
    /* the local brief is already on screen — a failed overview changes nothing */
  } finally {
    aiOverviewInFlight = false;
  }
}

function renderDailyBrief() {
  const el = document.getElementById('daily-brief');
  if (!el) return;
  // Only ever about today — on a past day the calendar is the story.
  if (getActiveDateString() !== getTodayDateString()) {
    el.style.display = 'none';
    return;
  }
  let b = null;
  try { b = buildDailyBrief(); } catch (e) { b = null; }

  // The AI overview replaces the deterministic line once it has been fetched,
  // but never blocks on it: the card paints instantly from local data, and the
  // model's take swaps in when (and only if) it arrives.
  const ai = getFreshAiOverview();
  if (ai) b = { text: ai.text, sub: ai.sub, action: ai.action || (b && b.action) || null };
  if (!b) { el.style.display = 'none'; return; }

  el.style.display = 'flex';
  el.className = 'daily-brief' + (b.action ? ' tappable' : '') + (ai ? ' db-ai' : '');
  el.innerHTML = `
    <div class="db-text">
      <div class="db-main">${esc(b.text)}</div>
      <div class="db-sub">${esc(b.sub)}</div>
    </div>
    ${b.action ? '<span class="db-go" aria-hidden="true">›</span>' : ''}`;

  maybeFetchAiOverview();

  // switchScreen lives inside another closure, so navigate the way a person
  // would: by pressing the same buttons.
  const goPlan = () => {
    const nav = document.querySelector('.nav-item[data-screen="plan"]');
    if (nav) nav.click();
  };

  el.onclick = b.action ? () => {
    if (b.action === 'session') { resumeSessionIfAny(); return; }
    if (b.action === 'workout') { goPlan(); return; }
    if (b.action === 'meals') {
      goPlan();
      const tab = document.getElementById('plan-tab-meals');
      if (tab) setTimeout(() => tab.click(), 80);
      return;
    }
    if (b.action === 'add') {
      const fab = document.querySelector('.nav-fab');
      if (fab) fab.click();
    }
  } : null;
}

// ==========================================================================
// OFFLINE KOUČ
// ==========================================================================
// Cell signal in a basement gym is a coin flip, and a language model that fits
// on a phone does not fit in an iOS PWA (see the note in the README of this
// feature: multi-gigabyte weights, WebKit memory ceilings). But most of what
// anyone actually asks between sets is answerable from data already on the
// device — deterministically, so it can never make something up. Whatever this
// cannot answer gets queued and sent the moment there is signal again.

const BAR_KG = 20;
const PLATES = [25, 20, 15, 10, 5, 2.5, 1.25];

function stripDia(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Which plates go on each side to reach a target weight.
function plateMath(target, bar) {
  const barKg = bar == null ? BAR_KG : bar;
  if (!(target > 0)) return null;
  if (target < barKg) return { impossible: true, bar: barKg };
  let perSide = (target - barKg) / 2;
  const used = [];
  PLATES.forEach((pl) => {
    while (perSide >= pl - 0.001) { used.push(pl); perSide -= pl; }
  });
  const rest = Math.round(perSide * 100) / 100;
  return { bar: barKg, perSide: used, leftover: rest, exact: rest < 0.01 };
}

function fmtPlates(target) {
  const r = plateMath(target);
  if (!r) return null;
  if (r.impossible) return `${target} kg je míň než prázdná osa (${r.bar} kg) — vem si jednoručky.`;
  if (!r.perSide.length) return `${target} kg je přesně prázdná osa, nic nenakládej.`;
  const counts = {};
  r.perSide.forEach((x) => { counts[x] = (counts[x] || 0) + 1; });
  const list = Object.keys(counts)
    .sort((a, b) => Number(b) - Number(a))
    .map((k) => `${counts[k]}× ${k}`)
    .join(' + ');
  const tail = r.exact ? '' : ` (přesně to nevyjde, chybí ${r.leftover} kg na stranu)`;
  return `${target} kg = osa ${r.bar} + na každou stranu ${list}${tail}`;
}

// Next-set suggestion straight from this device's own history.
function offlineProgressionHint(exName) {
  const hist = getExerciseHistory(exName) || [];
  if (!hist.length) return `Na ${exName} tu ještě nic zapsaného nemám — dej váhu, kterou uděláš na čistých 8 a od toho se odpíchni.`;
  const last = hist[0];
  const top = sessionTopSet(last);
  if (!top) return `Minule u ${exName} nemám zapsané série.`;
  const reps = last.sets.map((x) => x.r);
  const allHigh = reps.every((r) => r >= 12);
  const line = `Minule (${last.date}): ${last.sets.map((x) => `${x.w}×${x.r}`).join(', ')}.`;
  if (allHigh) return `${line} Všechno na 12+, přidej 2,5 kg → ${Math.round((top.w + 2.5) * 10) / 10} kg.`;
  return `${line} Zůstaň na ${top.w} kg a zkus přidat opakování.`;
}

// Returns an answer built purely from local data, or null when the question
// genuinely needs the model.
function offlineCoachAnswer(question) {
  const q = stripDia(question);
  const s = getSession_();
  const ex = s ? sessionCurrentExercise() : null;

  // "kolik kotoučů na 60", "jak naložit 80 kg"
  if (/(kotouc|naloz|nalozit|zavaz)/.test(q)) {
    const m = q.match(/(\d+[.,]?\d*)\s*(kg)?/);
    const target = m ? parseFloat(m[1].replace(',', '.')) : null;
    if (target) return fmtPlates(target);
    return 'Řekni mi váhu a spočítám ti kotouče — třeba „kolik kotoučů na 60".';
  }

  if (!s) return null; // the rest only makes sense inside a workout

  if (/(minule|posledn)/.test(q) && ex) {
    const last = getLastExerciseSession(ex.name, s.date);
    if (!last) return `Na ${ex.name} tu z dřívějška nic nemám, tohle je poprvé.`;
    return `${ex.name} minule (${last.date}): ${last.sets.map((x) => `${x.w} kg × ${x.r}`).join(', ')}.`;
  }

  // Checked before the "what weight" branch below — "kolik už mám objem" also
  // starts with "kolik" and would otherwise be answered as a weight question.
  if (/(objem|kolik jsem uz|kolik uz jsem|nadrel)/.test(q)) {
    const t = sessionTotals();
    return `Zatím ${t.sets} sérií, objem ${t.volume} kg, ${fmtClock(sessionElapsedMs())} v hale.`;
  }

  if (/(kolik.*(mam|bych|dat|davat)|jakou vahu|kolik ted|co ted dat)/.test(q) && ex) {
    return offlineProgressionHint(ex.name);
  }

  if (/(zbyva|zbyvaji|kolik jeste|co jeste|kolik mi zbyva)/.test(q)) {
    const t = sessionTotals();
    const rest = s.exercises.slice(s.idx + 1).map((e) => e.name);
    return `Máš ${t.done}/${s.exercises.length} cviků a ${t.sets} sérií. ${rest.length ? 'Zbývá: ' + rest.join(', ') + '.' : 'Tohle je poslední cvik.'}`;
  }

  if (/(pauz|odpocin|odpocinek)/.test(q) && ex) {
    const left = s.restEndsAt ? Math.max(0, Math.ceil((s.restEndsAt - Date.now()) / 1000)) : 0;
    return left
      ? `Zbývá ${left}s pauzy (u ${ex.name} je nastavená na ${ex.restSec}s).`
      : `U ${ex.name} máš pauzu ${ex.restSec}s. Teď žádná neběží.`;
  }

  return null;
}

// ---- Úložiště pro obrázky (IndexedDB) ----
// Base64 fotky v localStorage byly slepá ulička: 20 zpráv ve frontě po ~200 kB
// plus čekající fotky se snadno vešly do 5 MB stropu, a jakmile se strop dotkl,
// saveState() vyhodilo QuotaExceededError — takže appka přestala ukládat úplně
// všechno, i zapsané jídlo. IndexedDB má řádově vyšší kvótu a obrázky patří
// sem; v localStorage zůstávají jen metadata o pár desítkách bajtů.

const MEDIA_DB = 'fitai-media';
const MEDIA_STORE = 'blobs';
let mediaDbPromise = null;

function mediaDb() {
  if (mediaDbPromise) return mediaDbPromise;
  mediaDbPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB není k dispozici'));
    const req = indexedDB.open(MEDIA_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB se neotevřela'));
  }).catch((e) => { mediaDbPromise = null; throw e; });
  return mediaDbPromise;
}

function mediaOp(mode, fn) {
  return mediaDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, mode);
    const req = fn(tx.objectStore(MEDIA_STORE));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('transakce přerušena'));
    if (req) req.onsuccess = () => resolve(req.result);
    else tx.oncomplete = () => resolve();
  }));
}

function mediaPut(key, dataUrl) { return mediaOp('readwrite', (st) => st.put(dataUrl, key)); }
function mediaGet(key) { return mediaOp('readonly', (st) => st.get(key)); }
function mediaDel(key) { return mediaOp('readwrite', (st) => st.delete(key)); }
function mediaKeys() { return mediaOp('readonly', (st) => st.getAllKeys()); }

// Anything the app no longer references is dead weight.
async function mediaSweep() {
  try {
    const keys = await mediaKeys();
    const alive = new Set();
    getPendingPhotos().forEach((x) => x.blobKey && alive.add(x.blobKey));
    getCoachQueue().forEach((x) => x.blobKey && alive.add(x.blobKey));
    await Promise.all(keys.filter((k) => !alive.has(k)).map((k) => mediaDel(k)));
  } catch (e) { /* sweeping is opportunistic */ }
}

// ---- Fotky čekající na analýzu ----
// Reading a plate of food genuinely needs a vision model, and that will not run
// inside an iOS PWA. What it must never do is lose the photo: the meal is eaten
// and unrepeatable. So an offline shot is parked here, analysed automatically
// the moment there is signal, and then waits — with results ready — for one tap.

// With the image bytes in IndexedDB rather than localStorage, a bigger backlog
// is no longer a risk to the rest of the app's data.
const PENDING_PHOTO_CAP = 20;

function getPendingPhotos() {
  if (!Array.isArray(appState.pendingPhotos)) appState.pendingPhotos = [];
  // Drop entries that can never be rendered or analysed. One null in here used
  // to crash the whole dashboard banner on paint.
  const clean = appState.pendingPhotos.filter((x) => x && x.id && (x.dataUrl || x.blobKey));
  if (clean.length !== appState.pendingPhotos.length) appState.pendingPhotos = clean;
  return appState.pendingPhotos;
}

function addPendingPhoto(dataUrl, category) {
  if (!dataUrl) return 0;
  const list = getPendingPhotos();
  if (list.length >= PENDING_PHOTO_CAP) {
    const gone = list.shift();
    if (gone && gone.blobKey) mediaDel(gone.blobKey).catch(() => {});
    showToast(`Čeká už ${PENDING_PHOTO_CAP} fotek, nejstarší jsem zahodil`);
  }
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const blobKey = 'ph_' + id;
  const entry = { id, blobKey, category: category || null,
                  date: getActiveDateString(), ts: Date.now(), result: null };
  list.push(entry);
  saveState();

  // The bytes go to IndexedDB. If that fails the metadata would point at
  // nothing, so the entry is rolled back rather than left as a dead thumbnail.
  mediaPut(blobKey, dataUrl).then(() => renderPendingPhotoBanner()).catch((e) => {
    console.error('Fotku se nepodařilo uložit:', e);
    appState.pendingPhotos = getPendingPhotos().filter((x) => x.id !== id);
    saveState();
    renderPendingPhotoBanner();
    showToast('Fotku se nepodařilo uložit');
  });
  renderPendingPhotoBanner();
  return list.length;
}

// Reads the image back for one entry. Older entries still carry an inline
// dataUrl from before the move to IndexedDB, so both shapes are accepted.
async function pendingPhotoData(item) {
  if (!item) return null;
  if (item.dataUrl) return item.dataUrl;
  if (!item.blobKey) return null;
  try { return await mediaGet(item.blobKey); } catch (e) { return null; }
}

function removePendingPhoto(id) {
  const gone = getPendingPhotos().find((x) => x.id === id);
  if (gone && gone.blobKey) mediaDel(gone.blobKey).catch(() => {});
  appState.pendingPhotos = getPendingPhotos().filter((x) => x.id !== id);
  saveState();
  renderPendingPhotoBanner();
}

let analysingPending = false;

async function flushPendingPhotos() {
  if (analysingPending || navigator.onLine === false) return;
  const waiting = getPendingPhotos().filter((x) => !x.result);
  if (!waiting.length) return;

  analysingPending = true;
  let done = 0;
  try {
    for (const item of waiting) {
      const src = await pendingPhotoData(item);
      if (!src) { removePendingPhoto(item.id); continue; } // bytes are gone
      let data;
      try {
        data = await callGeminiAPI(null, src);
      } catch (e) {
        break; // still no usable connection — the rest keeps waiting
      }
      const cur = getPendingPhotos().find((x) => x.id === item.id);
      if (!cur) continue; // user dealt with it in the meantime
      cur.result = (data && data.type === 'image_choices')
        ? { type: 'image_choices', choices: data.choices || [] }
        : { items: (data && data.items) || [] };
      done++;
      saveState();
    }
  } finally {
    analysingPending = false;
  }

  if (done) {
    renderPendingPhotoBanner();
    showToast(done === 1
      ? 'Fotka je rozebraná, mrkni na ni'
      : done < 5 ? `${done} fotky jsou rozebrané` : `${done} fotek je rozebraných`);
  }
}

// A quiet banner on the dashboard — a parked photo the user cannot see is a
// photo they will never come back to.
function renderPendingPhotoBanner() {
  const el = document.getElementById('pending-photos');
  if (!el) return;
  const list = getPendingPhotos();
  if (!list.length) { el.style.display = 'none'; el.innerHTML = ''; return; }

  const ready = list.filter((x) => x.result).length;
  // 1 fotka / 2-4 fotky / 5+ fotek — a wrong plural reads like a bug.
  const readyLabel = ready === 1
    ? '1 rozebraná fotka čeká na zapsání'
    : ready < 5
    ? `${ready} rozebrané fotky čekají na zapsání`
    : `${ready} rozebraných fotek čeká na zapsání`;
  // Say plainly when it will happen. Analysis runs in the page, so it needs the
  // app open — promising background uploads would be a lie on iOS.
  const waitLabel = list.length === 1
    ? 'Fotka čeká — rozeberu ji, až tu budeš mít signál'
    : 'Fotky čekají — rozeberu je, až tu budeš mít signál';

  el.style.display = 'block';
  el.innerHTML = `
    <div class="pp-head">${ready ? readyLabel : waitLabel}</div>
    <div class="pp-list">
      ${list.map((x) => `
        <div class="pp-item ${x.result ? 'ready' : ''}" data-pp="${x.id}">
          <img alt="fotka jídla" data-pp-img="${x.id}"${x.dataUrl ? ` src="${x.dataUrl}"` : ''}>
          <span class="pp-badge">${x.result ? '✓' : '⏳'}</span>
          <button class="pp-x" data-pp-del="${x.id}" type="button" aria-label="Zahodit">×</button>
        </div>`).join('')}
    </div>`;

  // Thumbnails live in IndexedDB now, so they arrive a tick after the layout.
  list.forEach((x) => {
    if (x.dataUrl || !x.blobKey) return;
    const img = el.querySelector(`[data-pp-img="${x.id}"]`);
    if (!img) return;
    mediaGet(x.blobKey).then((d) => { if (d) img.src = d; }).catch(() => {});
  });

  el.querySelectorAll('[data-pp]').forEach((node) => {
    node.addEventListener('click', (e) => {
      if (e.target.closest('[data-pp-del]')) return;
      const item = getPendingPhotos().find((x) => x.id === node.dataset.pp);
      if (!item) return;
      if (!item.result && navigator.onLine === false) {
        showToast('Ještě nemám signál, jakmile ho chytnu, rozeberu ji');
        return;
      }
      pendingPhotoData(item).then((src) => {
        removePendingPhoto(item.id);
        if (typeof window.flsResumePending === 'function') {
          window.flsResumePending(Object.assign({}, item, { dataUrl: src }));
        }
      });
    });
  });
  el.querySelectorAll('[data-pp-del]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      removePendingPhoto(btn.dataset.ppDel);
    });
  });
}

// ---- Fronta na dobu bez signálu ----

function getCoachQueue() {
  if (!Array.isArray(appState.coachQueue)) appState.coachQueue = [];
  const clean = appState.coachQueue.filter((x) => x && (x.text || x.image || x.blobKey));
  if (clean.length !== appState.coachQueue.length) appState.coachQueue = clean;
  return appState.coachQueue;
}

function queueCoachMessage(where, text, image) {
  const q = getCoachQueue();
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const entry = { id, where, text: String(text || '').slice(0, 2000), ts: Date.now() };
  if (image) {
    entry.blobKey = 'q_' + id;
    mediaPut(entry.blobKey, image).catch((e) => console.error('Fotka do fronty selhala:', e));
  }
  q.push(entry);
  if (q.length > 20) {
    q.slice(0, q.length - 20).forEach((x) => { if (x.blobKey) mediaDel(x.blobKey).catch(() => {}); });
    appState.coachQueue = q.slice(-20);
  }
  saveState();
  return getCoachQueue().length;
}

let flushingQueue = false;

async function flushCoachQueue() {
  if (flushingQueue) return;
  const q = getCoachQueue();
  if (!q.length || navigator.onLine === false) return;
  flushingQueue = true;
  try {
    while (getCoachQueue().length) {
      const item = getCoachQueue()[0];
      const payload = buildCoachPayload(item.text, {
        mode: item.where === 'trénink' ? 'workout' : 'coach',
        history: []
      });
      let img = item.image || null;
      if (!img && item.blobKey) { try { img = await mediaGet(item.blobKey); } catch (e) { img = null; } }
      if (img) payload.image = img;
      const s = getSession_();
      if (item.where === 'trénink' && s) {
        payload.session = sessionContextForCoach();
        payload.sessionState = sessionStateForCoach();
      }
      let data;
      try {
        data = await callCoachAPI(payload);
      } catch (e) {
        break; // still no connection — leave the rest queued
      }
      if (item.blobKey) mediaDel(item.blobKey).catch(() => {});
      appState.coachQueue = getCoachQueue().slice(1);
      if (data && data.newMemories) applyNewMemories(data.newMemories);
      if (data && data.sessionActions) applySessionActions(data.sessionActions);
      const reply = (data && data.reply) || null;
      if (reply) {
        if (item.where === 'trénink' && getSession_()) {
          appendSessionMessage(reply, 'assistant');
        } else {
          logCoachTurn(item.where, 'assistant', reply);
          showToast('Kouč odpověděl na zprávu z offlinu');
        }
      }
      saveState();
    }
  } finally {
    flushingQueue = false;
  }
}

// ---- Fotka do chatu u tréninku ----
let sessionPendingImage = null;

async function handleSessionImageFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
    sessionPendingImage = await downscaleImage(dataUrl, 1024, 0.8);
    const preview = document.getElementById('ses-chat-preview');
    const thumb = document.getElementById('ses-chat-thumb');
    if (thumb) thumb.src = sessionPendingImage;
    if (preview) preview.style.display = 'flex';
  } catch (e) {
    showToast('Nepodařilo se načíst fotku');
  }
}

function clearSessionImage() {
  sessionPendingImage = null;
  const preview = document.getElementById('ses-chat-preview');
  const file = document.getElementById('ses-chat-file');
  if (preview) preview.style.display = 'none';
  if (file) file.value = '';
}

async function sendSessionChatMessage() {
  const input = document.getElementById('ses-chat-input');
  const s = getSession_();
  if (!input || !s) return;
  const text = input.value.trim();
  const image = sessionPendingImage;
  if (!text && !image) return;
  input.value = '';
  clearSessionImage();

  // Store a small thumbnail with the message so the bubble survives a reload,
  // but send the full-size one — the session lives in localStorage and a stack
  // of 1024px data URLs would blow the quota.
  const thumb = image ? await downscaleImage(image, 200, 0.6) : null;
  appendSessionMessage(text || '📷', 'user', thumb);

  const box = document.getElementById('ses-chat-msgs');
  const typing = document.createElement('div');
  typing.className = 'coach-bubble assistant typing';
  typing.textContent = 'Píše…';
  if (box) { box.appendChild(typing); box.scrollTop = box.scrollHeight; }

  try {
    const payload = buildCoachPayload(text || 'mrkni na tu fotku', {
      // The whole workout conversation, not a short tail: a constraint the user
      // stated twenty minutes ago still has to bind.
      mode: 'workout', history: s.messages.slice(0, -1).slice(-30)
    });
    payload.session = sessionContextForCoach();
    payload.sessionState = sessionStateForCoach();
    if (image) payload.image = image;
    const data = await callCoachAPI(payload);
    typing.remove();
    appendSessionMessage((data && data.reply) || 'sorry, zkus to ještě jednou', 'assistant');
    if (data && data.sessionActions) applySessionActions(data.sessionActions);
    if (data && data.newMemories) applyNewMemories(data.newMemories);
    if (data && data.planChanged) applyCoachPlanUpdate(data);
  } catch (e) {
    typing.remove();
    // No signal. A lot of what gets asked between sets — plate math, what you
    // lifted last time, what's left — is answerable from this phone alone, so
    // try that before giving up. Anything else waits in the queue.
    const local = offlineCoachAnswer(text);
    if (local) {
      appendSessionMessage(local + ' ||| (offline, tohle vím z tvých dat)', 'assistant');
      return;
    }
    const n = queueCoachMessage('trénink', text || 'mrkni na tu fotku', image);
    appendSessionMessage(
      `nemám signál, tak ti teď neporadím ||| uložil jsem si to (${n} ve frontě) a odpovím, jakmile chytnu síť — trénink zapisuj dál`,
      'assistant'
    );
  }
}

function initSessionHandlers() {
  const send = document.getElementById('ses-chat-send');
  const input = document.getElementById('ses-chat-input');
  const toggle = document.getElementById('ses-chat-toggle');
  const close = document.getElementById('ses-chat-close');
  if (send) send.addEventListener('click', sendSessionChatMessage);
  const attach = document.getElementById('ses-chat-attach');
  const fileInput = document.getElementById('ses-chat-file');
  const imgRemove = document.getElementById('ses-chat-imgremove');
  if (attach && fileInput) attach.addEventListener('click', () => fileInput.click());
  if (fileInput) fileInput.addEventListener('change', (e) => handleSessionImageFile(e.target.files[0]));
  if (imgRemove) imgRemove.addEventListener('click', clearSessionImage);
  if (input) input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sendSessionChatMessage(); }
  });
  if (toggle) toggle.addEventListener('click', toggleSessionChat);
  if (close) close.addEventListener('click', toggleSessionChat);

  // Coming back from a locked screen: repaint from timestamps immediately.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && hasActiveSession()) {
      renderSessionClock();
      requestWakeLock();
      consumeLockScreenSkip();
      // Po návratu z pozadí může být Live Activity pozadu (nebo ji systém
      // stihl zahodit) — stav radši dotlačíme znovu.
      syncWorkoutLiveActivity();
    }
  });
}
