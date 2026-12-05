/** Отображаемые имена пользователей по email (регистр в адресе не важен). */
const EMAIL_DISPLAY_NAMES = {
  "alenushka191179@gmail.com": "Лена",
  "aver1978aver@gmail.com": "Вова",
  "fabrikaokon2019@mail.ru": "Андрей",
  "lary_7812@mail.ru": "Кристина",
  "golubintsev@gmail.com": "Алексей",
  "golubintsev26@gmail.com": "Дима",
  "telegin78@yandex.ru": "Анатолий",
  "finance-director@system.local": "Финансовый директор",
  "lexa@mail.ru": "Алексей",
  "animashka89": "Маша",
  "animashka89@gmail.com": "Маша",
  "animashka89@mail.ru": "Маша",
};

/** Логотипы по ролям: бухгалтер, производство, продажи, разработчик, менеджер, металл. */
const EMAIL_AVATAR_LOGOS = {
  "alenushka191179@gmail.com": "img/avatars/avatar-lena.png",
  "aver1978aver@gmail.com": "img/avatars/avatar-vova.png",
  "fabrikaokon2019@mail.ru": "img/avatars/avatar-andrey.png",
  "lary_7812@mail.ru": "img/avatars/avatar-kristina.png",
  "golubintsev@gmail.com": "img/avatars/avatar-alexey.png",
  "golubintsev26@gmail.com": "img/avatars/avatar-dima.png",
  "finance-director@system.local": "img/avatars/avatar-finance-director.png?v=2",
};

const NAME_AVATAR_LOGOS = {
  Лена: "img/avatars/avatar-lena.png",
  Вова: "img/avatars/avatar-vova.png",
  Андрей: "img/avatars/avatar-andrey.png",
  Кристина: "img/avatars/avatar-kristina.png",
  Алексей: "img/avatars/avatar-alexey.png",
  Дима: "img/avatars/avatar-dima.png",
};

const DISPLAY_NAMES_GENITIVE = {
  Лена: "Лены",
  Вова: "Вовы",
  Андрей: "Андрея",
  Кристина: "Кристины",
  Алексей: "Алексея",
  Дима: "Димы",
  Анатолий: "Анатолия",
  Маша: "Маши",
};

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function localPart(emailKey) {
  const local = String(emailKey || "").split("@")[0] || "";
  return local.includes("@") ? "" : local;
}

/** Имя для интерфейса; для неизвестного email — часть до @. Никогда не возвращает адрес целиком. */
export function displayNameByEmail(email) {
  const key = normalizeEmail(email);
  if (!key) return "";
  if (EMAIL_DISPLAY_NAMES[key]) return EMAIL_DISPLAY_NAMES[key];
  const local = localPart(key);
  if (local && EMAIL_DISPLAY_NAMES[local]) return EMAIL_DISPLAY_NAMES[local];
  return local;
}

/** Имя исполнителя после предлога «от»: Дима → Димы, Андрей → Андрея. */
export function displayNameGenitiveByEmail(email) {
  const name = displayNameByEmail(email);
  return DISPLAY_NAMES_GENITIVE[name] || name;
}

/** URL логотипа участника по email или отображаемому имени; иначе null. */
export function avatarLogoUrl({ email, name } = {}) {
  const byEmail = EMAIL_AVATAR_LOGOS[normalizeEmail(email)];
  if (byEmail) return byEmail;
  const byName = NAME_AVATAR_LOGOS[String(name || "").trim()];
  return byName || null;
}

const KNOWN_DISPLAY_NAMES = new Set(Object.values(EMAIL_DISPLAY_NAMES));

/** Известное отображаемое имя пользователя (Вова, Дима, …). */
export function isKnownUserDisplayName(name) {
  return KNOWN_DISPLAY_NAMES.has(String(name || "").trim());
}

/** Короткая подпись автора в комментариях и расчётах. */
export function shortLoginByEmail(email) {
  const name = displayNameByEmail(email);
  return name || "неизв..";
}

/** Имя вошедшего пользователя в начале страницы «Настройки». */
export function updateSettingsCurrentUserName(email) {
  const el = document.getElementById("settingsCurrentUserName");
  if (!el) return;
  const name = displayNameByEmail(email);
  el.textContent = name;
  el.title = name ? `Вошли как ${name}` : "";
}
