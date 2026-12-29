import { captureNavigationState } from "./navigation-history.js";
import { state } from "./state.js";
import { enterSection, leaveSection } from "./section-loader.js";
import { scheduleOrdersStickyHeaderUpdate } from "./ordersTableStickyHeader.js";
import { formatAmount, formatOrderIdTypeChip } from "./format.js";
import { applyHourlyMotivationToElement, scheduleHourlyMotivationUpdates } from "./motivationQuotes.js";
import { canAccessSection, isAdmin, isSectionHiddenFromNav, isUserLite, isUserShop } from "./roles.js";
import { getRouteSectionFromUrl, syncBrowserUrlToSection } from "./app-routes.js";
import { navigateWithUserPlace, scheduleSaveUserPlace } from "./user-place.js";
import {
  consumeSectionSwitchMs,
  logSpaSectionAccess,
  markSectionSwitchStart,
  measureAfterPaint,
  measureNavigationResponseMs,
} from "./access-log.js";

/** Статусы: «Товар передан заказчику» или «Монтаж выполнен» */
const RICHER_STATUSES = new Set(["Товар передан заказчику", "Монтаж выполнен"]);

function parseLooseNumber(raw) {
  if (raw == null) return null;
  const s0 = String(raw).trim();
  if (!s0) return null;
  const s = s0.replace(/[\s\u00A0\u202F]/g, "").replace(",", ".");
  const n = Number(s);
  return Number.isNaN(n) ? null : n;
}

function orderIsPaid(order) {
  const remainingToRaw = (order.remaining_to || "").trim();
  const paidByRemainingTo = remainingToRaw !== "" && remainingToRaw !== "—";

  const remainingAmount = parseLooseNumber(order.remaining_amount);
  const paidByRemainingAmountZero = remainingAmount != null && Math.abs(remainingAmount) < 1e-9;

  return paidByRemainingTo || paidByRemainingAmountZero;
}

/**
 * Сумма остатков по заказам: Оплачено = нет и статус
 * «Товар передан заказчику» или «Монтаж выполнен».
 */
export function updateSectionNavRicherStat() {
  const wrap = document.getElementById("sectionNavRicherStat");
  const el = document.getElementById("sectionNavRicherSum");
  if (!wrap || !el) return;

  wrap.hidden = !isAdmin();
  if (!isAdmin()) return;

  if (!state.ordersFullyLoaded && !state.allOrders?.length) {
    el.textContent = "—";
    return;
  }

  let sum = 0;
  for (const order of state.allOrders || []) {
    if (orderIsPaid(order)) continue;
    const st = (order.payment_status || "").trim();
    if (!RICHER_STATUSES.has(st)) continue;
    const rem = order.remaining_amount;
    if (rem != null && rem !== "") {
      const n = Number(rem);
      if (Number.isFinite(n)) sum += n;
    }
  }

  el.textContent = `${formatAmount(sum)}\u00A0₽`;
}

const SECTION_LABELS = {
  all: "Заказы",
  calculations: "Расчеты",
  "all-salaries": "Зарплаты",
  excess: "Излишки",
  "tasks-all": "Мои задачи",
  "changes-all": "Все изменения",
  balance: "Баланс",
  "manager-salary": "Зарплата менеджера",
  "route-sheet": "Маршрутный лист",
  settings: "Настройки",
  "edit-photo": "Изменить фото",
  "speed-test": "Тест скорости",
  statistics: "Статистика входов",
  "statistics-balance": "Статистика баланса",
  "statistics-tasks": "Статистика задач",
  debts: "Долги",
  "contractor-checks": "Проверка контрагентов",
  "contract-analysis": "Анализ договоров",
  messages: "Чаты",
  voice: "Голосовое управление",
};

/** Совпадает с URL после boot-route.js (иначе шапка/лупа до main рассинхронизированы). */
let currentSectionId = getRouteSectionFromUrl();

/** Псевдо-раздел для отдельных страниц (history.html и т.д.): не совпадает с пунктами меню. */
export const STANDALONE_SECTION_NAV_ID = "__standalone__";

/** Разделы, где под шапкой в области страницы показывается «К заказам». */
const SECTIONS_WITH_BACK_TO_ORDERS = new Set([
  "calculations",
  "all-salaries",
  "excess",
  "tasks-all",
  "changes-all",
  "order-tasks",
  "messages",
  "voice",
  "balance",
  "manager-salary",
  "route-sheet",
  "settings",
  "edit-photo",
  "speed-test",
  "statistics",
  "statistics-balance",
  "statistics-tasks",
  "debts",
  "contractor-checks",
  "contract-analysis",
]);

function updateBackToOrdersBtnVisibility(sectionId) {
  const show =
    SECTIONS_WITH_BACK_TO_ORDERS.has(sectionId) || sectionId === STANDALONE_SECTION_NAV_ID;
  const bar = document.getElementById("backToOrdersBar");
  if (bar) {
    bar.hidden = !show;
    return;
  }
  const btn = document.getElementById("backToOrdersBtn");
  if (btn) btn.hidden = !show;
}

function labelForSection(sectionId) {
  if (sectionId === "new") {
    if (state.viewingOrderId != null) {
      const o = state.allOrders?.find((x) => Number(x.id) === Number(state.viewingOrderId));
      const orderType = o?.order_type ?? document.getElementById("order_type")?.value ?? "";
      const chip = formatOrderIdTypeChip(state.viewingOrderId, orderType);
      return `Просмотр ${chip}`;
    }
    if (!state.editingOrderId) return "Новый заказ";
    const orderType = document.getElementById("order_type")?.value ?? "";
    const chip = formatOrderIdTypeChip(state.editingOrderId, orderType);
    return `Редактирование ${chip}`;
  }
  if (sectionId === "order-tasks") return "Задачи";
  return SECTION_LABELS[sectionId] || sectionId;
}

function getContentSections() {
  return document.querySelectorAll(".content-section");
}

/** Помечает поля, которые мы временно отключили для iOS (не трогаем изначально disabled). */
const IOS_FORM_LOCK_ATTR = "data-ios-form-lock";

function lockFormControl(el) {
  if (!(el instanceof HTMLElement)) return;
  if (el.disabled || el.getAttribute(IOS_FORM_LOCK_ATTR) === "1") return;
  el.setAttribute(IOS_FORM_LOCK_ATTR, "1");
  el.disabled = true;
}

function unlockFormControl(el) {
  if (!(el instanceof HTMLElement)) return;
  if (el.getAttribute(IOS_FORM_LOCK_ATTR) !== "1") return;
  el.removeAttribute(IOS_FORM_LOCK_ATTR);
  el.disabled = false;
}

/**
 * iOS Safari/PWA показывает над клавиатурой панель ↑↓/✓ (form assistant), если на странице
 * несколько input/textarea/select — даже в секциях с display:none. Отключаем поля
 * неактивных разделов, чтобы на экране сообщений оставалось одно поле ввода.
 */
export function syncIosFormControlLocks(activeSectionId = currentSectionId) {
  const activeSection = document.getElementById(`section-${activeSectionId}`);
  getContentSections().forEach((section) => {
    const active = section === activeSection;
    section.toggleAttribute("inert", !active);
    section.querySelectorAll("input, textarea, select").forEach((el) => {
      if (active) unlockFormControl(el);
      else lockFormControl(el);
    });
  });

  const searchInput = document.getElementById("ordersSearchPopupInput");
  const searchPanel = document.getElementById("ordersSearchDropdownPanel");
  if (searchInput) {
    if (searchPanel && !searchPanel.hidden) unlockFormControl(searchInput);
    else lockFormControl(searchInput);
  }
}

function isTextInputFocused() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT";
}

/** Класс на <html>, когда открыта экранная клавиатура — ужимаем чат и убираем safe-area у композеров. */
export function initKeyboardOpenClass() {
  const root = document.documentElement;
  let focusOutTimer = 0;
  let stableViewportHeight = Math.max(
    window.innerHeight,
    window.visualViewport?.height || 0,
  );
  const sync = () => {
    const vv = window.visualViewport;
    if (!vv) {
      root.classList.remove("keyboard-open");
      root.style.removeProperty("--app-visible-height");
      return;
    }
    const textInputFocused = isTextInputFocused();
    if (!textInputFocused) {
      stableViewportHeight = Math.max(window.innerHeight, vv.height);
    }
    // `offsetTop` — это сдвиг visual viewport при автопрокрутке Safari к курсору,
    // а не часть высоты клавиатуры. На некоторых iPhone он почти равен потере
    // высоты; прежнее вычитание ошибочно снимало keyboard-open прямо при фокусе.
    // Сохранённая высота нужна для версий iOS, где вместе с visualViewport
    // уменьшается и window.innerHeight.
    const overlap = Math.max(
      0,
      stableViewportHeight - vv.height,
      window.innerHeight - vv.height,
    );
    // Нижняя панель Safari/Chrome тоже уменьшает visualViewport — это не клавиатура.
    const open = textInputFocused && overlap > 120;
    root.classList.toggle("keyboard-open", open);
    if (open) {
      root.style.setProperty("--app-visible-height", `${Math.round(vv.height)}px`);
    } else {
      root.style.removeProperty("--app-visible-height");
    }
  };
  sync();
  window.visualViewport?.addEventListener("resize", sync);
  window.visualViewport?.addEventListener("scroll", sync);
  window.addEventListener("focusin", () => {
    window.clearTimeout(focusOutTimer);
    sync();
  });
  window.addEventListener("focusout", () => {
    // iOS обновляет visualViewport после закрытия клавиатуры с задержкой.
    window.clearTimeout(focusOutTimer);
    focusOutTimer = window.setTimeout(sync, 280);
    queueMicrotask(sync);
  });
}

function syncSectionNavDropdownRoleClasses() {
  const panel = document.getElementById("sectionNavDropdownPanel");
  if (!panel) return;
  panel.classList.toggle("section-nav-dropdown-panel--user-lite", isUserLite());
  panel.classList.toggle("section-nav-dropdown-panel--user-shop", isUserShop());
}

function updateDropdownItemsVisibility(activeId) {
  syncSectionNavDropdownRoleClasses();
  const aiGroup = document.getElementById("aiServicesNavGroup");
  if (aiGroup) aiGroup.hidden = ["contractor-checks", "contract-analysis", "edit-photo"].every(isSectionHiddenFromNav);
  const statisticsGroup = document.getElementById("statisticsNavGroup");
  if (statisticsGroup) statisticsGroup.hidden = ["statistics", "statistics-balance", "statistics-tasks"].every(isSectionHiddenFromNav);
  document.querySelectorAll(".section-nav-dropdown-item").forEach((btn) => {
    const id = btn.dataset.section;
    if (!id) return;
    btn.hidden = (id === activeId && !btn.closest(".section-nav-group-items")) || isSectionHiddenFromNav(id);
  });
}

function updateCurrentLabel() {
  const labelEl = document.getElementById("sectionNavCurrentLabel");
  if (labelEl) labelEl.textContent = labelForSection(currentSectionId);
}

/** Синяя лупа в заголовке «Клиент», если в скрытом поле поиска есть текст. */
export function syncOrdersSearchIconAccent() {
  const btn = document.getElementById("ordersSearchOpenBtn");
  const input = document.getElementById("clientSearch");
  if (!btn || !input) return;
  const hasQuery = (input.value || "").trim().length > 0;
  btn.classList.toggle("orders-client-search-btn--active-query", hasQuery);
}

/** Закрыть выпадающее меню поиска (лупа). */
export function closeOrdersSearchPanel() {
  const panel = document.getElementById("ordersSearchDropdownPanel");
  const btn = document.getElementById("ordersSearchOpenBtn");
  if (panel) panel.hidden = true;
  if (btn) {
    btn.setAttribute("aria-expanded", "false");
    btn.classList.remove("orders-client-search-btn--open", "section-nav-search-btn--open");
  }
  syncIosFormControlLocks();
}

/** В основном приложении ярлык «Заказы» показывается только вне таблицы заказов. */
function updateOrdersSearchBtnVisibility(sectionId) {
  const searchBtn = document.getElementById("ordersSearchOpenBtn");
  if (sectionId !== "all") closeOrdersSearchPanel();
  if (sectionId === "all" && searchBtn) syncOrdersSearchIconAccent();
}

export function closeSectionNavDropdown() {
  const panel = document.getElementById("sectionNavDropdownPanel");
  const btn = document.getElementById("sectionNavCurrentBtn");
  for (const [itemsId, toggleId] of [["aiServicesNavItems", "aiServicesNavToggle"], ["statisticsNavItems", "statisticsNavToggle"]]) {
    const items = document.getElementById(itemsId);
    if (items) items.hidden = true;
    document.getElementById(toggleId)?.setAttribute("aria-expanded", "false");
  }
  if (panel) {
    panel.hidden = true;
  }
  if (btn) {
    btn.setAttribute("aria-expanded", "false");
    btn.classList.remove("section-nav-current--open");
  }
}

function openSectionNavDropdown() {
  closeOrdersSearchPanel();
  const panel = document.getElementById("sectionNavDropdownPanel");
  const btn = document.getElementById("sectionNavCurrentBtn");
  if (!panel || !btn) return;
  updateDropdownItemsVisibility(currentSectionId);
  panel.hidden = false;
  btn.setAttribute("aria-expanded", "true");
  btn.classList.add("section-nav-current--open");
}

function toggleSectionNavDropdown() {
  const panel = document.getElementById("sectionNavDropdownPanel");
  if (!panel) return;
  if (panel.hidden) {
    openSectionNavDropdown();
  } else {
    closeSectionNavDropdown();
  }
}

/**
 * Переключить раздел и обновить заголовок в шапке (без открытого дропдауна).
 * @param {string} sectionId
 * @param {{ skipUrlSync?: boolean, logInitialAccess?: boolean, skipAccessLog?: boolean, restoreMessagesChat?: boolean, navigationAnchor?: object }} [opts]
 */
export function switchSection(sectionId, opts = {}) {
  if (!sectionId) return;
  if (sectionId === "tasks-all") {
    state.tasksOrderId = null;
  }
  if (!canAccessSection(sectionId)) {
    sectionId = "all";
  }
  const contentSections = getContentSections();
  if (!contentSections.length) return;

  const prevSectionId = currentSectionId;
  if (prevSectionId !== sectionId && !opts.skipUrlSync) captureNavigationState(opts.navigationAnchor);
  const { skipUrlSync = false, skipAccessLog = false } = opts;

  if (prevSectionId !== sectionId) {
    markSectionSwitchStart();
  }

  currentSectionId = sectionId;
  window.__ordersPerf?.markSectionStart?.(sectionId);
  contentSections.forEach((section) => {
    section.classList.toggle("active", section.id === `section-${sectionId}`);
  });

  updateCurrentLabel();
  updateDropdownItemsVisibility(sectionId);
  closeSectionNavDropdown();
  closeOrdersSearchPanel();
  updateOrdersSearchBtnVisibility(sectionId);
  syncIosFormControlLocks(sectionId);

  if (prevSectionId !== sectionId) leaveSection(prevSectionId);
  if (sectionId === "order-tasks") opts = { ...opts, loadKey: state.tasksOrderId };
  if (sectionId === "messages") opts = { ...opts, loadKey: window.location.search };
  const ready = enterSection(sectionId, opts);
  void ready.catch((error) => console.error("Не удалось открыть раздел:", sectionId, error));
  if (sectionId === "all" && ["golubintsev26@gmail.com", "golubintsev@gmail.com", "lexa@mail.ru"]
    .includes(String(state.currentUser?.email || "").toLowerCase())) {
    void ready.then(() => import("./finance-director-jokes.js"))
      .then((m) => m.checkFinanceDirectorJoke())
      .catch((error) => console.warn("Не удалось проверить шутку финансового директора:", error));
  }

  updateBackToOrdersBtnVisibility(sectionId);
  if (sectionId === "all") {
    void import("./ordersTableMobileFit.js").then((m) => m.scheduleApplyOrdersTableMobileFit());
  } else {
    void import("./ordersTableMobileFit.js").then((m) => {
      m.clearOrdersTableMobileFit();
      scheduleOrdersStickyHeaderUpdate();
    });
  }

  if (!skipUrlSync && prevSectionId !== sectionId) {
    syncBrowserUrlToSection(sectionId);
  }

  if (!skipAccessLog) {
    if (prevSectionId !== sectionId) {
      measureAfterPaint(() => {
        logSpaSectionAccess(sectionId, consumeSectionSwitchMs());
      });
    } else if (opts.logInitialAccess) {
      measureAfterPaint(() => {
        logSpaSectionAccess(sectionId, measureNavigationResponseMs());
      });
    }
  }

  scheduleSaveUserPlace();
  return ready;
}

/** Обновить только текст текущего раздела (например «Новый» ↔ «Редактирование»). */
export function refreshSectionNavLabel() {
  updateCurrentLabel();
  updateDropdownItemsVisibility(currentSectionId);
}

export function getCurrentSectionId() {
  return currentSectionId;
}

/** Заголовок в шапке и псевдо-раздел для выпадающего меню (страницы вне index.html). */
export function setStandaloneSectionNavLabel(text) {
  const labelEl = document.getElementById("sectionNavCurrentLabel");
  if (labelEl) labelEl.textContent = text;
  currentSectionId = STANDALONE_SECTION_NAV_ID;
  updateDropdownItemsVisibility(currentSectionId);
  updateOrdersSearchBtnVisibility(currentSectionId);
  updateBackToOrdersBtnVisibility(currentSectionId);
  syncIosFormControlLocks(currentSectionId);
}

/** После loadProfile(): скрыть пункты меню по роли и выйти из запрещённого раздела. */
export function refreshSectionNavAfterProfile() {
  if (!canAccessSection(currentSectionId)) {
    switchSection("all");
  } else {
    updateDropdownItemsVisibility(currentSectionId);
  }
  updateSectionNavRicherStat();
}

let sectionNavDocClickBound = false;

/**
 * Кнопки шапки (Мои задачи / Чаты / …) должны работать сразу после bindUIEvents,
 * а не ждать отложенной вторичной инициализации (~600 КБ) — иначе на iPhone PWA
 * тап по видимой кнопке «ничего не открывает».
 * @param {string} elementId
 * @param {string} sectionId
 * @param {(id: string) => void} [onSectionItemSelect]
 */
function bindTopbarSectionNavButton(elementId, sectionId, onSectionItemSelect) {
  const btn = document.getElementById(elementId);
  if (!btn || btn.dataset.navBound === "1") return;
  btn.dataset.navBound = "1";
  let lastAt = 0;
  const open = (e) => {
    // На iPhone первый тап рядом с полями/после клавиатуры иногда не даёт click.
    if (e.type === "touchstart" || e.type === "pointerdown") {
      if (e.type === "pointerdown" && typeof e.button === "number" && e.button !== 0) return;
      if (e.cancelable) e.preventDefault();
    }
    const now = Date.now();
    if (now - lastAt < 350) return;
    lastAt = now;
    if (typeof onSectionItemSelect === "function") {
      onSectionItemSelect(sectionId);
    } else {
      switchSection(sectionId);
    }
  };
  btn.addEventListener("touchstart", open, { passive: false });
  btn.addEventListener("pointerdown", open);
  btn.addEventListener("click", open);
}

export function initSectionNavDropdown(options = {}) {
  const { onSectionItemSelect } = options;

  const currentBtn = document.getElementById("sectionNavCurrentBtn");
  const panel = document.getElementById("sectionNavDropdownPanel");

  // Ранняя привязка: не зависит от import("./tasks.js") / idle.
  bindTopbarSectionNavButton("myTasksNavBtn", "tasks-all", onSectionItemSelect);
  bindTopbarSectionNavButton("messagesNavBtn", "messages", onSectionItemSelect);

  if (currentBtn) {
    currentBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSectionNavDropdown();
    });
  }

  if (panel) {
    panel.addEventListener("click", (e) => e.stopPropagation());
    for (const [itemsId, toggleId] of [["aiServicesNavItems", "aiServicesNavToggle"], ["statisticsNavItems", "statisticsNavToggle"]]) {
      document.getElementById(toggleId)?.addEventListener("click", () => {
        const items = document.getElementById(itemsId);
        const toggle = document.getElementById(toggleId);
        if (!items || !toggle) return;
        items.hidden = !items.hidden;
        toggle.setAttribute("aria-expanded", String(!items.hidden));
      });
    }
    panel.querySelectorAll(".section-nav-dropdown-item").forEach((item) => {
      item.addEventListener("click", () => {
        const id = item.dataset.section;
        if (!id) return;
        if (typeof onSectionItemSelect === "function") {
          onSectionItemSelect(id);
          closeSectionNavDropdown();
        } else {
          switchSection(id);
        }
      });
    });
  }

  if (!sectionNavDocClickBound) {
    sectionNavDocClickBound = true;
    document.addEventListener("click", () => {
      const p = document.getElementById("sectionNavDropdownPanel");
      if (p && !p.hidden) closeSectionNavDropdown();
      closeOrdersSearchPanel();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      const searchPanel = document.getElementById("ordersSearchDropdownPanel");
      if (searchPanel && !searchPanel.hidden) {
        e.preventDefault();
        closeOrdersSearchPanel();
        return;
      }
      const p = document.getElementById("sectionNavDropdownPanel");
      if (p && !p.hidden) {
        e.preventDefault();
        closeSectionNavDropdown();
      }
    });
  }

  const ordersSearchPanel = document.getElementById("ordersSearchDropdownPanel");
  if (ordersSearchPanel) {
    ordersSearchPanel.addEventListener("click", (e) => e.stopPropagation());
  }

  updateCurrentLabel();
  updateDropdownItemsVisibility(currentSectionId);
  updateOrdersSearchBtnVisibility(currentSectionId);
  updateBackToOrdersBtnVisibility(currentSectionId);
  syncIosFormControlLocks(currentSectionId);
  initKeyboardOpenClass();

  const motivationEl = document.getElementById("sectionNavMotivationText");
  if (motivationEl) {
    scheduleHourlyMotivationUpdates(() => applyHourlyMotivationToElement(motivationEl));
  }
}
