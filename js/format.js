import { displayNameByEmail, isKnownUserDisplayName } from "./user-names.js";

/** Сообщение при вводе дробной части или недопустимых символов в суммах (рубли). */
export const MSG_SUM_INTEGER_ONLY =
  "Сумма — только целые рубли, без копеек. Не используйте точку, запятую и другие символы.";

/**
 * Разбор суммы в рублях: только целые, без десятичной части.
 * Пробелы и неразрывные пробелы допускаются как разделители тысяч.
 * @returns {{ ok: true, value: number | null, invalidFormat: false } | { ok: false, value: null, invalidFormat: true }}
 */
export function tryParseRublesInteger(raw, { allowSign = false } = {}) {
  const s0 = String(raw ?? "").trim();
  if (!s0) return { ok: true, value: null, invalidFormat: false };
  const compact = s0.replace(/[\s\u00A0\u202F]/g, "");
  const re = allowSign ? /^[+-]?\d+$/ : /^\d+$/;
  if (!re.test(compact)) return { ok: false, value: null, invalidFormat: true };
  const n = parseInt(compact, 10);
  return { ok: true, value: Number.isFinite(n) ? n : null, invalidFormat: false };
}

/**
 * Подсветка поля суммы: неверный формат — класс и подсказка.
 */
export function refreshRublesIntegerInputState(el, raw, { allowSign = false } = {}) {
  if (!el) return;
  const s = String(raw ?? "").trim();
  if (!s) {
    el.classList.remove("sum-input-invalid");
    el.removeAttribute("title");
    el.removeAttribute("aria-invalid");
    return;
  }
  const r = tryParseRublesInteger(raw, { allowSign });
  if (r.invalidFormat) {
    el.classList.add("sum-input-invalid");
    el.title = MSG_SUM_INTEGER_ONLY;
    el.setAttribute("aria-invalid", "true");
  } else {
    el.classList.remove("sum-input-invalid");
    el.removeAttribute("title");
    el.removeAttribute("aria-invalid");
  }
}

/** Форматирует допустимую целую сумму пробелами по три цифры. */
export function formatRublesIntegerTypingValue(raw) {
  const source = String(raw ?? "");
  const compact = source.replace(/[\s\u00A0\u202F]/g, "");
  if (!/^\d*$/.test(compact)) return source;
  return compact.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** Живое форматирование суммы с сохранением позиции курсора. */
export function formatRublesIntegerInputWhileTyping(el) {
  if (!el) return;
  const source = String(el.value ?? "");
  const caret = el.selectionStart ?? source.length;
  const digitsBeforeCaret = (source.slice(0, caret).match(/\d/g) || []).length;
  const formatted = formatRublesIntegerTypingValue(source);
  if (formatted === source) return;

  el.value = formatted;
  if (typeof el.setSelectionRange !== "function") return;
  if (digitsBeforeCaret === 0) {
    el.setSelectionRange(0, 0);
    return;
  }
  let digitsSeen = 0;
  let nextCaret = formatted.length;
  for (let index = 0; index < formatted.length; index += 1) {
    if (/\d/.test(formatted[index])) digitsSeen += 1;
    if (digitsSeen === digitsBeforeCaret) {
      nextCaret = index + 1;
      break;
    }
  }
  el.setSelectionRange(nextCaret, nextCaret);
}

/**
 * Форматирует число с пробелами между тысячами и миллионами (1 234 567,89).
 * Для отображения сумм в таблицах и интерфейсе.
 */
export function formatAmount(val) {
  if (val == null || val === "") return "";
  const num = Number(val);
  if (Number.isNaN(num)) return String(val);
  const str = String(num);
  const [intPart, decPart] = str.split(".");
  const withSpaces = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return decPart !== undefined ? `${withSpaces},${decPart}` : withSpaces;
}

/** Целое число рублей (как на странице «Баланс»): округление, не отсечение. */
export function toWholeRublesNumber(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num);
}

/** Целые рубли без дробной части (страница «Баланс»). */
export function formatAmountWholeRubles(val) {
  if (val == null || val === "") return "";
  const num = Number(val);
  if (Number.isNaN(num)) return String(val);
  return formatAmount(toWholeRublesNumber(num));
}

/**
 * Номер как в таблице заказов: 4 цифры + «_» + первая буква типа (например 0112_О).
 * Для вставки в HTML оберните результат в escapeHtml.
 */
export function formatOrderIdTypeChip(orderId, orderType) {
  if (orderId == null || orderId === "") return "";
  const letter = (orderType || "").trim().charAt(0);
  if (typeof orderId === "number" && orderId < 0) {
    const tail = String(Math.abs(orderId) % 10000).padStart(4, "0");
    return letter ? `офл.${tail}_${letter}` : `офл.${tail}`;
  }
  const base = String(orderId).padStart(4, "0");
  return letter ? `${base}_${letter}` : base;
}

/** Короткая дата для таблиц: «13 апр» (как в списке заказов). */
export function formatDateShortRU(dateStr) {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return "";
    const months = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
    return `${d.getDate()} ${months[d.getMonth()]}`;
  } catch {
    return "";
  }
}

/** Дата и время: «13 апр 11:10», «4 мар 7:45» (локальное время). */
export function formatTaskDateRu(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const months = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const h = d.getHours();
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${d.getDate()} ${months[d.getMonth()]} ${h}:${min}`;
}

/** Автор в таблицах: известное имя целиком, неизвестный логин — не более 5 символов. */
export function formatTaskAuthorShort(raw) {
  if (raw == null || raw === "") return "—";
  const s = String(raw).trim();
  const displayName = displayNameByEmail(s);
  if (isKnownUserDisplayName(displayName)) return displayName;
  const value = displayName || s;
  if (value.length <= 5) return value;
  return `${value.slice(0, 5)}...`;
}

/** Список исполнителей для таблицы задач. */
export function formatTaskExecutors(emails, nameByEmail) {
  const list = Array.isArray(emails) ? emails : [];
  const names = list
    .map((e) => {
      const email = String(e || "").trim();
      if (!email) return "";
      return typeof nameByEmail === "function" ? nameByEmail(email) : email;
    })
    .filter(Boolean);
  if (!names.length) return "—";
  return names.join(", ");
}

/**
 * Цифры телефона с ведущей 7 → 8 (ввод «7…» и «+7…» дают одно и то же).
 * Обрезка до 11 цифр.
 */
export function normalizePhoneDigits(raw) {
  let digits = String(raw ?? "").replace(/\D/g, "").slice(0, 11);
  if (digits.length > 0 && digits[0] === "7") {
    digits = "8" + digits.slice(1);
  }
  return digits;
}

/**
 * Маска телефона: только префикс 8 (7 и +7 автоматически заменяются на 8).
 * Формат: 8-XXX-XXX-XX-XX
 */
export function formatPhoneValue(raw) {
  const digits = normalizePhoneDigits(raw);
  if (digits.length === 0) return "";
  if (digits[0] !== "8") return digits;
  const rest = digits.slice(1);
  if (rest.length === 0) return "8";
  let s = "8-" + rest.slice(0, 3);
  if (rest.length <= 3) return s;
  s += "-" + rest.slice(3, 6);
  if (rest.length <= 6) return s;
  s += "-" + rest.slice(6, 8);
  if (rest.length <= 8) return s;
  s += "-" + rest.slice(8, 10);
  return s;
}

/** Нормализованный телефон для сохранения или null, если пусто. */
export function normalizeOrderPhone(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const formatted = formatPhoneValue(s);
  return formatted || null;
}

/** Валидный российский номер: 11 цифр, начинается с 8 (после замены 7→8). */
export function isValidOrderPhone(raw) {
  const digits = normalizePhoneDigits(raw);
  return digits.length === 11 && digits[0] === "8";
}
