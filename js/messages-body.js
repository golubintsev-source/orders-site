/**
 * Текст пузыря чата: упоминания получателя, e-mail и @mentions.
 * Без DOM — покрывается scripts/test-messages-body.mjs.
 */

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Убирает только авто-упоминание собеседника вида @email.
 * Адреса в самом тексте сообщения не трогаем — иначе пузырь с e-mail становится пустым.
 */
export function stripRecipientMentionFromBody(body, recipientEmail) {
  const text = String(body || "");
  const email = String(recipientEmail || "").trim();
  if (!text || !email) return text.trim();
  const escaped = email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`@${escaped}\\s*`, "gi"), "").trim();
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const WEB_URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

/** Не включаем в ссылку знаки препинания, которыми URL заканчивает предложение. */
function splitUrlAndTrailingPunctuation(value) {
  let url = String(value || "");
  let trailing = "";

  while (/[.,!?;:»]$/.test(url)) {
    trailing = url.slice(-1) + trailing;
    url = url.slice(0, -1);
  }

  const pairs = [["(", ")"], ["[", "]"], ["{", "}"]];
  for (const [open, close] of pairs) {
    const count = (text, token) => [...text].filter((char) => char === token).length;
    while (url.endsWith(close) && count(url, close) > count(url, open)) {
      trailing = close + trailing;
      url = url.slice(0, -1);
    }
  }

  return { url, trailing };
}

/** Подсветка @mentions, кликабельные e-mail и безопасные http(s)-ссылки. */
export function formatMessagePlainTextHtml(raw) {
  const text = String(raw ?? "");
  if (!text) return "";

  const urls = [];
  const withoutUrls = text.replace(WEB_URL_RE, (matched) => {
    const { url, trailing } = splitUrlAndTrailingPunctuation(matched);
    if (!url) return matched;
    const idx = urls.length;
    urls.push(url);
    return `\u0000U${idx}\u0000${trailing}`;
  });

  const emails = [];
  const withPlaceholders = withoutUrls.replace(EMAIL_RE, (email) => {
    const idx = emails.length;
    emails.push(email);
    return `\u0000E${idx}\u0000`;
  });

  const escaped = escapeHtml(withPlaceholders);
  if (!escaped) return "";

  const withMentions = escaped.replace(
    /(^|[^\w.+-])@([\w.+-]+)/g,
    (_, prefix, name) => `${prefix}<span class="message-mention">@${name}</span>`,
  );

  return withMentions
    .replace(/\u0000E(\d+)\u0000/g, (_, idx) => {
      const email = escapeHtml(emails[Number(idx)]);
      return `<a href="mailto:${email}" class="message-email-link">${email}</a>`;
    })
    .replace(/\u0000U(\d+)\u0000/g, (_, idx) => {
      const url = urls[Number(idx)];
      const href = /^www\./i.test(url) ? `https://${url}` : url;
      return `<a href="${escapeHtml(href)}" class="message-web-link" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
    });
}
