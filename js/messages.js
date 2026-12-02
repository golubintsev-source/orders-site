import { readChatSummary, paintMessagesNavBadge } from "./chat-summary.js";
import { supabaseClient } from "./config.js";
import { state } from "./state.js";
import { formatOrderIdTypeChip, formatTaskDateRu } from "./format.js";
import { avatarLogoUrl, displayNameByEmail } from "./user-names.js";
import { playFinanceChime } from "./finance-chime.js";
let orderPickerModule = null;
let orderPickerLoadPromise = null;
async function ensureChatOrders() {
  if (!orderPickerLoadPromise) {
    orderPickerLoadPromise = import("./orders-runtime.js").then(async (runtime) => {
      orderPickerModule = await runtime.ensureOrdersData({ current: isMessagesSectionActive });
    }).catch((error) => {
      orderPickerLoadPromise = null;
      const message = document.getElementById("messagesPageMessage");
      if (message) message.textContent = "Не удалось загрузить заказы. Попробуйте ещё раз.";
      throw error;
    }).finally(() => { orderPickerLoadPromise = null; });
  }
  return orderPickerLoadPromise;
}
function buildOrderPickerRowHtml(order) { return orderPickerModule.buildOrderPickerRowHtml(order); }
async function viewOrder(id) {
  const runtime = await import("./orders-runtime.js");
  const orders = await runtime.ensureOrdersUI();
  return orders.viewOrder(id);
}
import { isOrderHiddenForCurrentRole } from "./roles.js";
import { getSignedFileUrl, getSignedFileUrls, isCroppableImageFile } from "./storage-urls.js";
async function attachStorageFileToOrder(...args) {
  return (await import("./files.js")).attachStorageFileToOrder(...args);
}
async function cropImageAttachment(...args) {
  return (await import("./files.js")).cropImageAttachment(...args);
}
async function uploadChatPhoto(...args) {
  return (await import("./files.js")).uploadChatPhoto(...args);
}
import { fetchAllSupabaseRows } from "./supabase-fetch.js";
import { beginReadScope, cancelReadScope } from "./read-requests.js";
import { messageHasActiveTask } from "./message-task-links.js";
import { getChatPeerFromUrl, syncChatPeerInUrl } from "./app-routes.js";
import {
  conversationPeerFromPushData,
  isTimestampAfter,
  laterIsoTimestamp,
  timestampMs,
  shouldResetDialogFeed,
  planGroupDeliveryUpdates,
} from "./messages-sync-utils.js";
import {
  formatMessagePlainTextHtml,
  stripRecipientMentionFromBody,
} from "./messages-body.js";

const ORDER_TOKEN_RE = /\[\[order:(\d+)\]\]/g;
/** Максимальная высота поля ввода сообщения (как в CSS max-height). */
const COMPOSER_INPUT_MAX_HEIGHT_PX = 120;
const SUGGEST_DEBOUNCE_MS = 120;
const UNREAD_POLL_FALLBACK_MS = 180_000;
const UNREAD_POLL_REALTIME_MS = 10 * 60_000;
const UNREAD_POLL_BACKOFF_MAX_MS = 30 * 60_000;
const DELIVERY_ACK_MIN_INTERVAL_MS = 60_000;
const FEED_POLL_MS = 15_000;
const FEED_POLL_REALTIME_MS = 120_000;
const CHAT_LIST_POLL_MS = 30_000;
const FINANCE_DIRECTOR_ID = "f1a4c3d2-0b55-4fac-8d20-8c3be97e0f01";
const CHAT_LIST_POLL_REALTIME_MS = 180_000;
const POLL_BACKOFF_MAX_MS = 180_000;
const CHAT_VISIBILITY_HEARTBEAT_MS = 25_000;
/**
 * Safari/iOS может оставить fetch к Supabase незавершённым после заморозки PWA.
 * Без собственного таймаута такой запрос навсегда блокирует обновление диалога.
 */
const MESSAGE_REQUEST_TIMEOUT_MS = 12_000;
/** Последние DM для превью списка; более старая переписка загружается в диалоге постранично. */
const CHAT_LIST_DM_PREVIEW_LIMIT = 100;
/** Снимок отрисованного списка: js/chat-boot.js показывает его до загрузки модулей. */
const CHAT_LIST_SNAPSHOT_KEY = "orders_site_chat_list_snapshot_v1";
/** Больше одного экрана не нужно — не раздуваем localStorage. */
const CHAT_LIST_SNAPSHOT_MAX_ITEMS = 20;
/** Render a small first page; older history is fetched as the user scrolls up. */
const DIALOG_INITIAL_MESSAGE_LIMIT = 30;
const DIALOG_HISTORY_PAGE_SIZE = 50;
const DIALOG_PREFETCH_FRESH_MS = 5000;
/** Префикс peer id для группового чата. */
const GROUP_PEER_PREFIX = "group:";
const ATTACHMENT_SELECT_COLS =
  "attachment_storage_path, attachment_thumbnail_path, attachment_mime_type, attachment_file_name, attachment_file_size";
const ATTACHMENT_DIMENSION_COLS = "attachment_width, attachment_height";
/** Максимальный CSS-слот фото в пузыре (должен совпадать со style.css). */
const CHAT_PHOTO_MAX_W = 240;
const CHAT_PHOTO_MAX_H = 280;
/** Фиксированный слот без известных размеров — никогда не растёт после load. */
const CHAT_PHOTO_FALLBACK_RATIO = `${CHAT_PHOTO_MAX_W} / ${CHAT_PHOTO_MAX_H}`;
const CHAT_PHOTO_LOAD_CONCURRENCY = 4;
const CHAT_PHOTO_LAZY_ROOT_MARGIN = "900px 0px";

let usersCache = null;
let usersCachePromise = null;
let unreadPollTimer = null;
let feedPollTimer = null;
let chatListPollTimer = null;
let lastFeedMessageAt = null;
let messagesRealtimeChannel = null;
let messagesRealtimeUid = null;
let messagesRealtimeActive = false;
let messagesRealtimeConnecting = false;
let messagesLiveSyncInited = false;
let chatVisibilityHeartbeatTimer = null;
let messagesResumeTimer = null;
let chatListRefreshTimer = null;
let unreadBadgeTimer = null;
let pollNewMessagesInFlight = false;
let pollNewMessagesRunId = 0;
let dialogHistoryLoading = false;
let dialogHistoryExhausted = true;
let dialogHistoryOldestId = null;
let dialogHistoryPeerId = null;
let chatListLoadPromise = null;
let dialogPrefetch = null;
let dialogPrefetchStarted = false;
let unreadRefreshPromise = null;
let deliveryAckPromise = null;
let lastDeliveryAckAt = 0;
let chatListPollFailures = 0;
let unreadPollFailures = 0;
let markConversationReadInFlight = null;
/** @type {"list" | "dialog"} */
let messagesView = "list";
/** @type {string | null} null на списке; uuid пользователя или group:<uuid> в диалоге */
let activePeerId = null;

function withMessagesRequestTimeout(promise, ms = MESSAGE_REQUEST_TIMEOUT_MS, onTimeout = () => {}) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      onTimeout();
      reject(Object.assign(new Error("Превышено время ожидания загрузки сообщений."), { code: "TIMEOUT" }));
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function invalidateMessagesPoll() {
  cancelReadScope("message-poll");
  pollNewMessagesRunId += 1;
  pollNewMessagesInFlight = false;
}
/** @type {Map<string, { id: string, name: string, memberIds: string[], avatarStoragePath?: string|null, created_at?: string, created_by?: string }>} */
let groupChatsById = new Map();
/** @type {Map<string, { id: string, email: string }>} */
let composerRecipients = new Map();
let activePicker = null;
/** null = unknown, true/false after first probe */
let deliveredAtSupported = null;
/** null = unknown, true/false after first probe */
let groupChatsSupported = null;
/** null = unknown, true/false after first probe — avatar_storage_path on group_chats */
let groupAvatarSupported = null;
/** Кэш подписанных URL аватаров групп — один и тот же URL при перерисовке списка, без мигания буквы. */
/** @type {Map<string, { url: string, expiresAt: number }>} */
const groupAvatarUrlCache = new Map();
const GROUP_AVATAR_URL_CACHE_MS = 9 * 60 * 1000;
/** URL групповых аватаров, уже загруженных в память браузера. */
const groupAvatarImageReady = new Set();
const staticAvatarImageReady = new Set();
/** null = unknown, true/false after first probe — group_chat_reads table */
let groupChatReadsSupported = null;
/** null = unknown, true/false after first probe — last_delivered_at on group_chat_reads */
let groupDeliveredAtSupported = null;
/**
 * Статусы участников активного группового диалога.
 * @type {Map<string, { lastReadAt: string|null, lastDeliveredAt: string|null }>}
 */
let activeGroupReceiptsByUser = new Map();
/** null = unknown, true/false after first probe */
let attachmentColumnsSupported = null;
/** null = неизвестно, true/false = колонки attachment_width/height доступны. */
let attachmentDimensionColumnsSupported = null;
/** null = unknown, true/false after first probe — reply_to_id / edited_at / deleted_at */
let messageActionsSupported = null;
/** @type {"create" | "edit"} */
let groupFormMode = "create";
/** @type {string | null} */
let editingGroupId = null;
/** @type {File | null} */
let groupFormAvatarFile = null;
/** @type {string | null} object URL for local preview */
let groupFormAvatarObjectUrl = null;
/** Existing storage path when editing; null if none / cleared */
let groupFormAvatarExistingPath = null;
let groupFormAvatarRemoved = false;
/** @type {{ file: File, previewUrl: string } | null} */
let pendingChatPhoto = null;
let chatPhotoIntersectionObserver = null;
let chatPhotoObserverRoot = null;
let chatPhotoHydrationFlushScheduled = false;
const pendingChatPhotoHydration = new Set();
const chatPhotoLoadQueue = [];
let activeChatPhotoLoads = 0;
/** Фото из чата, которое пользователь хочет прикрепить к заказу через список заказов. */
/** @type {{ storagePath: string, thumbnailPath: string, fileName: string, mimeType: string, fileSize: number|null } | null} */
let pendingAttachPhotoToOrder = null;
/** @type {Map<string, object>} кэш сообщений текущего диалога (включая удалённые для цитат) */
let feedMessagesById = new Map();
/** @type {object | null} сообщение, на которое отвечаем */
let composerReplyTo = null;
/** @type {object | null} сообщение, которое редактируем */
let composerEditing = null;
/** @type {Promise<void> | null} одна активная отправка — защита от pointerdown + click */
let composerSendPromise = null;
/** timestamp отправки, запущенной касанием; следующий синтетический click iOS игнорируем */
let composerSendTouchHandledAt = 0;
/** @type {string | null} id сообщения под меню действий */
let actionMenuMessageId = null;
/** true, если меню открыли долгим нажатием / ПКМ по фото */
let actionMenuFromPhoto = false;
/** timestamp открытия меню — игнор ghost-click/scroll сразу после long-press (iOS) */
let actionMenuOpenedAt = 0;
/** пока палец на пункте меню — не закрывать меню из scroll/outside-click */
let actionMenuPointerDown = false;
/**
 * Запоминаем действие на pointerdown, выполняем на pointerup —
 * click на iOS после long-press иногда теряется или приходит уже после hide.
 * @type {{ action: string, messageId: string, pointerId: number } | null}
 */
let actionMenuArmed = null;
/** защита от двойного срабатывания pointerup + click */
let actionMenuHandledAt = 0;
let longPressTimer = null;
let longPressMessageEl = null;
let longPressStartX = 0;
let longPressStartY = 0;
let longPressTriggered = false;
let longPressFromPhoto = false;
const LONG_PRESS_MS = 480;
const LONG_PRESS_MOVE_PX = 12;
/** После показа меню игнорим outside-click/scroll (отпускание пальца / micro-scroll iOS). */
const ACTION_MENU_DISMISS_GRACE_MS = 450;
const ACTION_MENU_ACTION_DEDUP_MS = 500;
/** null = unknown, true/false after first probe — message_reactions table */
let messageReactionsSupported = null;
/** @type {Map<string, Array<{ user_id: string, emoji: string }>>} */
let feedReactionsByMessageKey = new Map();
/** @type {"user" | "group" | null} */
let actionMenuMessageKind = null;
/** @type {{ emoji: string, messageId: string, messageKind: string, pointerId: number } | null} */
let reactionPickerArmed = null;
/** защита от двойного срабатывания pointerup + click на реакциях */
let reactionPickerHandledAt = 0;

const MESSAGE_ACTION_COLS = "reply_to_id, edited_at, deleted_at";
const MESSAGE_SELECT_WITH_DELIVERED =
  "id, sender_id, recipient_id, sender_email, recipient_email, body, created_at, read_at, delivered_at";
const MESSAGE_SELECT_BASIC =
  "id, sender_id, recipient_id, sender_email, recipient_email, body, created_at, read_at";

function withAttachmentColumns(base) {
  if (attachmentColumnsSupported === false) return base;
  if (attachmentDimensionColumnsSupported === false) {
    return `${base}, ${ATTACHMENT_SELECT_COLS}`;
  }
  return `${base}, ${ATTACHMENT_SELECT_COLS}, ${ATTACHMENT_DIMENSION_COLS}`;
}

function withMessageActionColumns(base) {
  if (messageActionsSupported === false) return base;
  return `${base}, ${MESSAGE_ACTION_COLS}`;
}

function messageSelectColumns() {
  const base = deliveredAtSupported === false ? MESSAGE_SELECT_BASIC : MESSAGE_SELECT_WITH_DELIVERED;
  return withMessageActionColumns(withAttachmentColumns(base));
}

/** Лёгкий набор колонок для превью в списке чатов (без вложений и метаданных ответов). */
function chatListPreviewSelectColumns() {
  const base =
    deliveredAtSupported === false ? MESSAGE_SELECT_BASIC : MESSAGE_SELECT_WITH_DELIVERED;
  let cols = base;
  if (messageActionsSupported !== false) cols += ", deleted_at";
  if (attachmentColumnsSupported !== false) cols += ", attachment_storage_path";
  return cols;
}

function noteDeliveredAtSupport(error) {
  if (!error) {
    deliveredAtSupported = true;
    return false;
  }
  const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""}`.toLowerCase();
  if (msg.includes("delivered_at") || error.code === "PGRST204" || error.code === "42703") {
    deliveredAtSupported = false;
    return true;
  }
  return false;
}

function noteAttachmentDimensionSupport(error) {
  if (!error) {
    if (attachmentDimensionColumnsSupported !== false) attachmentDimensionColumnsSupported = true;
    return false;
  }
  const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""} ${error.code || ""}`.toLowerCase();
  if (msg.includes("attachment_width") || msg.includes("attachment_height")) {
    attachmentDimensionColumnsSupported = false;
    return true;
  }
  return false;
}

function noteAttachmentSupport(error) {
  if (!error) {
    attachmentColumnsSupported = true;
    return false;
  }
  const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""}`.toLowerCase();
  if (
    msg.includes("attachment_storage_path") ||
    msg.includes("attachment_thumbnail_path") ||
    msg.includes("attachment_mime_type") ||
    msg.includes("attachment_file_name") ||
    msg.includes("attachment_file_size")
  ) {
    attachmentColumnsSupported = false;
    return true;
  }
  return false;
}

function noteMessageActionsSupport(error) {
  if (!error) {
    messageActionsSupported = true;
    return false;
  }
  const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""} ${error.code || ""}`.toLowerCase();
  if (
    msg.includes("reply_to_id") ||
    msg.includes("edited_at") ||
    msg.includes("deleted_at") ||
    error.code === "PGRST204" ||
    error.code === "42703"
  ) {
    // PGRST204 / 42703 могут относиться и к другим колонкам — проверяем текст.
    if (
      msg.includes("reply_to_id") ||
      msg.includes("edited_at") ||
      msg.includes("deleted_at")
    ) {
      messageActionsSupported = false;
      return true;
    }
  }
  return false;
}

function noteMessageReactionsSupport(error) {
  if (!error) {
    messageReactionsSupported = true;
    return false;
  }
  const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""} ${error.code || ""}`.toLowerCase();
  if (
    msg.includes("message_reactions") ||
    error.code === "PGRST204" ||
    error.code === "42P01" ||
    error.code === "42703"
  ) {
    if (msg.includes("message_reactions") || error.code === "42P01") {
      messageReactionsSupported = false;
      return true;
    }
  }
  return false;
}

function messageReactionKey(messageKind, messageId) {
  return `${messageKind}:${messageId}`;
}

function getMessageReactionsSetupHint() {
  return "Реакции на сообщения не настроены. Выполните supabase_message_reactions.sql в Supabase.";
}


/** Минимальные данные сообщения для меню, если строки ещё нет в feedMessagesById (старые сообщения после prepend). */
function getMessageRowForMenu(messageEl, messageId) {
  const cached = feedMessagesById.get(String(messageId));
  if (cached && !isMessageDeleted(cached)) return cached;

  const attachmentEl = messageEl.querySelector(".message-item-attachment[data-storage-path]");
  return {
    id: Number(messageId) || messageId,
    sender_id: messageEl.getAttribute("data-own") === "1" ? getCurrentUserId() : null,
    body: messageEl.querySelector(".message-item-body-text")?.textContent?.trim() || "",
    attachment_storage_path: attachmentEl?.getAttribute("data-storage-path") || null,
    deleted_at: null,
  };
}

function clearFeedReactionsCache() {
  feedReactionsByMessageKey = new Map();
}

function groupReactionsForDisplay(reactions, currentUserId) {
  /** @type {Map<string, { emoji: string, count: number, mine: boolean }>} */
  const byEmoji = new Map();
  for (const row of reactions || []) {
    const emoji = String(row.emoji || "");
    if (!emoji) continue;
    const existing = byEmoji.get(emoji) || { emoji, count: 0, mine: false };
    existing.count += 1;
    if (currentUserId && String(row.user_id) === String(currentUserId)) {
      existing.mine = true;
    }
    byEmoji.set(emoji, existing);
  }
  return [...byEmoji.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.emoji.localeCompare(b.emoji);
  });
}

function renderMessageReactionsHtml(row, messageKind) {
  if (messageReactionsSupported === false || !row?.id) return "";
  const key = messageReactionKey(messageKind, row.id);
  const reactions = feedReactionsByMessageKey.get(key) || [];
  const grouped = groupReactionsForDisplay(reactions, getCurrentUserId());
  if (!grouped.length) return "";

  const chips = grouped
    .map(({ emoji, count, mine }) => {
      const mineClass = mine ? " message-item-reaction--mine" : "";
      const countHtml =
        count > 1 ? `<span class="message-item-reaction-count">${count}</span>` : "";
      return `<button type="button" class="message-item-reaction${mineClass}" data-emoji="${escapeHtml(emoji)}" aria-label="Реакция ${escapeHtml(emoji)}">
        <span class="message-item-reaction-emoji">${emoji}</span>${countHtml}
      </button>`;
    })
    .join("");

  return `<div class="message-item-reactions">${chips}</div>`;
}

function isMessageDeleted(row) {
  return Boolean(row?.deleted_at);
}

function rememberFeedMessages(rows) {
  for (const row of rows || []) {
    if (row?.id == null) continue;
    feedMessagesById.set(String(row.id), row);
  }
}

function clearFeedMessageCache() {
  feedMessagesById = new Map();
  activeGroupReceiptsByUser = new Map();
  clearFeedReactionsCache();
}

function getMessageActionsSetupHint() {
  return "Действия с сообщениями не настроены. Выполните supabase_message_actions.sql в Supabase.";
}

function messageHasAttachment(row) {
  return Boolean(row?.attachment_storage_path);
}

function attachmentFieldsFromUpload(uploaded) {
  if (!uploaded) return {};
  const fields = {
    attachment_storage_path: uploaded.storagePath,
    attachment_thumbnail_path: uploaded.thumbnailPath,
    attachment_mime_type: uploaded.mimeType,
    attachment_file_name: uploaded.fileName,
    attachment_file_size: uploaded.fileSize,
  };
  if (attachmentDimensionColumnsSupported === false) return fields;
  const width = Number(uploaded.width);
  const height = Number(uploaded.height);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    fields.attachment_width = Math.round(width);
    fields.attachment_height = Math.round(height);
  }
  return fields;
}

function stripAttachmentDimensionFields(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const next = { ...payload };
  delete next.attachment_width;
  delete next.attachment_height;
  return next;
}

/** CSS-слот фото в пузыре. Без известных размеров — сразу max 240×280 (без роста после load). */
function chatPhotoSlotSize(naturalW, naturalH) {
  const nw = Number(naturalW);
  const nh = Number(naturalH);
  if (!Number.isFinite(nw) || !Number.isFinite(nh) || nw <= 0 || nh <= 0) {
    return {
      width: CHAT_PHOTO_MAX_W,
      height: CHAT_PHOTO_MAX_H,
      ratio: CHAT_PHOTO_FALLBACK_RATIO,
    };
  }
  const scale = Math.min(CHAT_PHOTO_MAX_W / nw, CHAT_PHOTO_MAX_H / nh, 1);
  const width = Math.max(1, Math.round(nw * scale));
  const height = Math.max(1, Math.round(nh * scale));
  return { width, height, ratio: `${width} / ${height}` };
}

function chatPhotoSlotStyleAttr(naturalW, naturalH) {
  const slot = chatPhotoSlotSize(naturalW, naturalH);
  return `style="width:min(100%,${slot.width}px);aspect-ratio:${slot.ratio};height:auto"`;
}

/** Ширина фото при ограничении его высоты половиной экрана, в единицах svh. */
function chatPhotoHeightLimitedWidthSvh(naturalW, naturalH) {
  const slot = chatPhotoSlotSize(naturalW, naturalH);
  const ratio = slot.width / slot.height;
  return Math.max(0.01, ratio * 50).toFixed(4);
}

function escapeHtml(s) {
  if (s == null) return "";
  const div = document.createElement("div");
  div.textContent = String(s);
  return div.innerHTML;
}

function getCurrentUserId() {
  return state.currentUser?.id || null;
}

function getCurrentUserEmail() {
  const u = state.currentUser;
  if (!u) return "";
  return (u.email || "").trim();
}

function toGroupPeerId(groupId) {
  return `${GROUP_PEER_PREFIX}${groupId}`;
}

function isGroupChat(peerId = activePeerId) {
  return Boolean(peerId) && String(peerId).startsWith(GROUP_PEER_PREFIX);
}

function parseGroupId(peerId = activePeerId) {
  if (!isGroupChat(peerId)) return null;
  return String(peerId).slice(GROUP_PEER_PREFIX.length);
}

function isPeerChat(peerId = activePeerId) {
  return Boolean(peerId) && !isGroupChat(peerId);
}

function messageBelongsToPeer(row, peerId, uid) {
  if (!peerId || isGroupChat(peerId)) return false;
  const me = String(uid);
  const peer = String(peerId);
  const sid = String(row.sender_id);
  const rid = String(row.recipient_id);
  return (sid === me && rid === peer) || (sid === peer && rid === me);
}

function peerIdFromMessage(row, uid) {
  return String(row.sender_id) === String(uid) ? String(row.recipient_id) : String(row.sender_id);
}

function noteGroupChatsSupport(error) {
  if (!error) {
    groupChatsSupported = true;
    return false;
  }
  const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""} ${error.code || ""}`.toLowerCase();
  // Не путать отсутствие group_chat_reads с отсутствием самих групповых чатов.
  if (msg.includes("group_chat_reads")) return false;
  if (
    msg.includes("group_chats") ||
    msg.includes("group_messages") ||
    error.code === "42P01" ||
    error.code === "PGRST205"
  ) {
    groupChatsSupported = false;
    return true;
  }
  return false;
}

function noteGroupAvatarSupport(error) {
  if (!error) {
    groupAvatarSupported = true;
    return false;
  }
  const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""} ${error.code || ""}`.toLowerCase();
  if (
    msg.includes("avatar_storage_path") ||
    (error.code === "PGRST204" && msg.includes("avatar"))
  ) {
    groupAvatarSupported = false;
    return true;
  }
  return false;
}

function noteGroupChatReadsSupport(error) {
  if (!error) {
    groupChatReadsSupported = true;
    return false;
  }
  const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""} ${error.code || ""}`.toLowerCase();
  if (
    msg.includes("group_chat_reads") ||
    error.code === "42P01" ||
    error.code === "PGRST205"
  ) {
    groupChatReadsSupported = false;
    return true;
  }
  return false;
}

function noteGroupDeliveredAtSupport(error) {
  if (!error) {
    groupDeliveredAtSupported = true;
    return false;
  }
  const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""} ${error.code || ""}`.toLowerCase();
  if (
    msg.includes("last_delivered_at") ||
    error.code === "PGRST204" ||
    error.code === "42703"
  ) {
    groupDeliveredAtSupported = false;
    return true;
  }
  return false;
}

function groupReceiptSelectColumns() {
  if (groupDeliveredAtSupported === false) return "chat_id, user_id, last_read_at";
  return "chat_id, user_id, last_read_at, last_delivered_at";
}

function mapGroupReceiptRow(row) {
  return {
    lastReadAt: row?.last_read_at ? String(row.last_read_at) : null,
    lastDeliveredAt: row?.last_delivered_at ? String(row.last_delivered_at) : null,
  };
}

/** Доставлено/прочитано участником относительно created_at сообщения. */
function memberReceiptState(messageCreatedAt, receipt) {
  const created = String(messageCreatedAt || "");
  if (!created) {
    return { read: false, delivered: false, status: "sent" };
  }
  const readAt = receipt?.lastReadAt || null;
  const deliveredAt = receipt?.lastDeliveredAt || null;
  const createdMs = timestampMs(created);
  const read = Boolean(readAt && timestampMs(readAt) >= createdMs);
  const delivered = read || Boolean(deliveredAt && timestampMs(deliveredAt) >= createdMs);
  if (read) return { read: true, delivered: true, status: "read" };
  if (delivered) return { read: false, delivered: true, status: "delivered" };
  return { read: false, delivered: false, status: "sent" };
}

function groupOtherMemberIds(memberIds, senderId, uid = getCurrentUserId()) {
  const me = String(uid || "");
  const sender = String(senderId || me);
  return (memberIds || [])
    .map(String)
    .filter((id) => id && id !== me && id !== sender);
}

/**
 * Агрегат для списка чатов: две галочки — все прочитали; одна — все получили;
 * иначе пусто (пока не все получили).
 */
function aggregateGroupOutgoingListStatus(messageCreatedAt, memberIds, receiptsByUser, senderId) {
  const others = groupOtherMemberIds(memberIds, senderId);
  if (!others.length) return null;
  let allDelivered = true;
  let allRead = true;
  for (const memberId of others) {
    const state = memberReceiptState(messageCreatedAt, receiptsByUser?.get(String(memberId)));
    if (!state.delivered) allDelivered = false;
    if (!state.read) allRead = false;
  }
  if (allRead) return "read";
  if (allDelivered) return "delivered";
  return null;
}

function resolveMemberLabel(memberId) {
  const user = (usersCache || []).find((u) => String(u.id) === String(memberId));
  const email = user?.email || "";
  const name = displayNameByEmail(email) || "Участник";
  return { name, email: "", letter: avatarInitial(name) };
}

function groupParticipantReceiptLabel(name, state) {
  if (state.read) return `${name}: прочитано`;
  if (state.delivered) return `${name}: доставлено`;
  return `${name}: не получено`;
}

/** Буква имени + 0/1/2 галочки для каждого участника (кроме отправителя). */
function renderGroupParticipantReceiptsHtml(messageCreatedAt, memberIds, receiptsByUser, senderId) {
  const others = groupOtherMemberIds(memberIds, senderId);
  if (!others.length) return "";

  const sorted = others
    .map((memberId) => {
      const { name, letter } = resolveMemberLabel(memberId);
      const state = memberReceiptState(messageCreatedAt, receiptsByUser?.get(String(memberId)));
      return { name, letter, state };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));

  const html = sorted
    .map(({ name, letter, state }) => {
      const label = groupParticipantReceiptLabel(name, state);
      let ticksHtml = "";
      if (state.read) {
        ticksHtml = `<span class="message-item-ticks message-item-ticks--read" aria-hidden="true">${TICK_SVG_DOUBLE}</span>`;
      } else if (state.delivered) {
        ticksHtml = `<span class="message-item-ticks message-item-ticks--delivered" aria-hidden="true">${TICK_SVG_SINGLE}</span>`;
      }
      const noneClass = state.delivered || state.read ? "" : " message-item-group-receipt--pending";
      return `<span class="message-item-group-receipt${noneClass}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"><span class="message-item-group-receipt-letter">${escapeHtml(letter)}</span>${ticksHtml}</span>`;
    })
    .join("");

  return `<span class="message-item-group-receipts">${html}</span>`;
}

function mergeLaterReadAt(a, b) {
  return laterIsoTimestamp(a, b);
}

function isDocumentVisible() {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function isMessagesSectionActive() {
  return Boolean(document.getElementById("section-messages")?.classList.contains("active"));
}

/** Прочтение — только когда диалог реально на экране (не в фоне PWA). */
function canMarkMessagesRead() {
  return (
    isDocumentVisible() &&
    isMessagesSectionActive() &&
    messagesView === "dialog" &&
    Boolean(activePeerId)
  );
}

/** last_read_at по chat_id: только сервер (Supabase). */
async function fetchGroupChatReads(chatIds) {
  const uid = getCurrentUserId();
  const result = new Map();
  if (!uid || !chatIds?.length) return result;

  if (groupChatReadsSupported === false) return result;

  const { data, error } = await supabaseClient
    .from("group_chat_reads")
    .select("chat_id, last_read_at")
    .eq("user_id", uid)
    .in("chat_id", chatIds);

  if (error) {
    if (noteGroupChatReadsSupport(error)) return result;
    console.warn("Не удалось загрузить прочитанность групповых чатов:", error);
    return result;
  }

  groupChatReadsSupported = true;
  for (const row of data || []) {
    const chatId = String(row.chat_id);
    const at = row.last_read_at ? String(row.last_read_at) : null;
    if (!chatId || !at) continue;
    result.set(chatId, at);
  }
  return result;
}

/** Своя прочитанность из уже загруженных статусов участников — без отдельного запроса. */
function ownReadsFromGroupReceipts(receiptsByChat, uid) {
  const result = new Map();
  if (!uid) return result;
  for (const [chatId, byUser] of receiptsByChat || []) {
    const at = byUser?.get(String(uid))?.lastReadAt;
    if (at) result.set(String(chatId), String(at));
  }
  return result;
}

async function markGroupChatRead(chatId, at = new Date().toISOString()) {
  const uid = getCurrentUserId();
  if (!uid || !chatId || !at) return;
  if (groupChatReadsSupported === false) return;

  const selectCols = groupReceiptSelectColumns();
  let existing = null;
  let selectError = null;
  ({ data: existing, error: selectError } = await supabaseClient
    .from("group_chat_reads")
    .select(selectCols)
    .eq("chat_id", chatId)
    .eq("user_id", uid)
    .maybeSingle());

  if (selectError) {
    if (noteGroupChatReadsSupport(selectError)) return;
    if (noteGroupDeliveredAtSupport(selectError) && groupDeliveredAtSupported === false) {
      ({ data: existing, error: selectError } = await supabaseClient
        .from("group_chat_reads")
        .select(groupReceiptSelectColumns())
        .eq("chat_id", chatId)
        .eq("user_id", uid)
        .maybeSingle());
    }
    if (selectError) {
      if (!noteGroupChatReadsSupport(selectError)) {
        console.warn("Не удалось проверить прочитанность группового чата:", selectError);
      }
      existing = null;
    }
  }

  const prevRead = existing?.last_read_at ? String(existing.last_read_at) : null;
  const nextRead = laterIsoTimestamp(prevRead, at) || at;
  const prevDelivered = existing?.last_delivered_at ? String(existing.last_delivered_at) : null;
  const nextDelivered = laterIsoTimestamp(prevDelivered, nextRead) || nextRead;
  const readUnchanged = Boolean(prevRead && timestampMs(prevRead) >= timestampMs(nextRead));
  const deliveredUnchanged =
    groupDeliveredAtSupported === false ||
    Boolean(prevDelivered && timestampMs(prevDelivered) >= timestampMs(nextDelivered));
  if (existing && readUnchanged && deliveredUnchanged) return;

  const payload = {
    chat_id: chatId,
    user_id: uid,
    last_read_at: nextRead,
  };
  if (groupDeliveredAtSupported !== false) {
    payload.last_delivered_at = nextDelivered;
  }

  const { error } = await supabaseClient.from("group_chat_reads").upsert(payload, {
    onConflict: "chat_id,user_id",
  });

  if (error) {
    if (noteGroupChatReadsSupport(error)) return;
    if (noteGroupDeliveredAtSupport(error) && groupDeliveredAtSupported === false) {
      const retry = await supabaseClient.from("group_chat_reads").upsert(
        {
          chat_id: chatId,
          user_id: uid,
          last_read_at: nextRead,
        },
        { onConflict: "chat_id,user_id" },
      );
      if (retry.error) {
        if (!noteGroupChatReadsSupport(retry.error)) {
          console.warn("Не удалось отметить групповой чат прочитанным:", retry.error);
        }
        return;
      }
      groupChatReadsSupported = true;
      return;
    }
    console.warn("Не удалось отметить групповой чат прочитанным:", error);
  } else {
    groupChatReadsSupported = true;
    if (groupDeliveredAtSupported !== false) groupDeliveredAtSupported = true;
  }
}

/**
 * Отметить доставку групповых сообщений без прочтения.
 * Не затирает last_read_at: сначала UPDATE, при отсутствии строки — INSERT с epoch.
 */
async function markGroupChatDelivered(chatId, at = new Date().toISOString()) {
  const uid = getCurrentUserId();
  if (!uid || !chatId || groupChatReadsSupported === false || groupDeliveredAtSupported === false) {
    return;
  }

  const selectCols = groupReceiptSelectColumns();
  let { data: existing, error: selectError } = await supabaseClient
    .from("group_chat_reads")
    .select(selectCols)
    .eq("chat_id", chatId)
    .eq("user_id", uid)
    .maybeSingle();

  if (selectError) {
    if (noteGroupChatReadsSupport(selectError)) return;
    if (noteGroupDeliveredAtSupport(selectError) && groupDeliveredAtSupported === false) return;
    console.warn("Не удалось проверить доставку группового чата:", selectError);
    return;
  }

  groupChatReadsSupported = true;
  if (groupDeliveredAtSupported !== false) groupDeliveredAtSupported = true;

  const prevDelivered = existing?.last_delivered_at ? String(existing.last_delivered_at) : null;
  const nextDelivered = mergeLaterReadAt(prevDelivered, at) || at;
  if (prevDelivered && timestampMs(prevDelivered) >= timestampMs(nextDelivered)) return;

  if (existing) {
    // Two Realtime events may read the same old receipt concurrently. Only the
    // first one may advance it; the other request must not write another row
    // version or replace a newer delivery timestamp.
    let update = supabaseClient
      .from("group_chat_reads")
      .update({ last_delivered_at: nextDelivered })
      .eq("chat_id", chatId)
      .eq("user_id", uid);
    update = prevDelivered
      ? update.eq("last_delivered_at", prevDelivered)
      : update.is("last_delivered_at", null);
    const { error } = await update;
    if (error) {
      if (noteGroupDeliveredAtSupport(error)) return;
      if (!noteGroupChatReadsSupport(error)) {
        console.warn("Не удалось отметить доставку группового чата:", error);
      }
    }
    return;
  }

  // Новая строка: last_read_at = epoch, чтобы не считать чат прочитанным.
  const { error: insertError } = await supabaseClient.from("group_chat_reads").upsert({
    chat_id: chatId,
    user_id: uid,
    last_read_at: "1970-01-01T00:00:00.000Z",
    last_delivered_at: nextDelivered,
  }, { onConflict: "chat_id,user_id", ignoreDuplicates: true });

  if (insertError) {
    if (noteGroupDeliveredAtSupport(insertError)) return;
    if (!noteGroupChatReadsSupport(insertError)) {
      console.warn("Не удалось создать статус доставки группового чата:", insertError);
    }
  }
}

/** Статусы всех участников по списку чатов: Map<chatId, Map<userId, receipt>> */
async function fetchGroupMemberReceiptsByChat(chatIds) {
  const byChat = new Map();
  if (!chatIds?.length || groupChatReadsSupported === false) return byChat;

  let select = groupReceiptSelectColumns();
  let { data, error } = await supabaseClient
    .from("group_chat_reads")
    .select(select)
    .in("chat_id", chatIds);

  if (error && noteGroupDeliveredAtSupport(error) && groupDeliveredAtSupported === false) {
    select = groupReceiptSelectColumns();
    ({ data, error } = await supabaseClient.from("group_chat_reads").select(select).in("chat_id", chatIds));
  }

  if (error) {
    if (noteGroupChatReadsSupport(error)) return byChat;
    console.warn("Не удалось загрузить статусы участников групп:", error);
    return byChat;
  }

  groupChatReadsSupported = true;
  if (groupDeliveredAtSupported !== false && select.includes("last_delivered_at")) {
    groupDeliveredAtSupported = true;
  }

  for (const row of data || []) {
    const chatId = String(row.chat_id || "");
    const userId = String(row.user_id || "");
    if (!chatId || !userId) continue;
    let map = byChat.get(chatId);
    if (!map) {
      map = new Map();
      byChat.set(chatId, map);
    }
    map.set(userId, mapGroupReceiptRow(row));
  }
  return byChat;
}

async function loadActiveGroupReceipts(chatId) {
  activeGroupReceiptsByUser = new Map();
  if (!chatId || groupChatReadsSupported === false) return activeGroupReceiptsByUser;
  const byChat = await fetchGroupMemberReceiptsByChat([chatId]);
  activeGroupReceiptsByUser = byChat.get(String(chatId)) || new Map();
  return activeGroupReceiptsByUser;
}

function applyGroupOutgoingReceiptsToFeed() {
  const feed = document.getElementById("messagesFeed");
  const groupId = parseGroupId();
  if (!feed || !groupId || !isGroupChat()) return;
  const chat = groupChatsById.get(groupId);
  const memberIds = chat?.memberIds || [];
  const uid = getCurrentUserId();

  for (const el of feed.querySelectorAll('.message-item--out[data-message-id]')) {
    const id = el.getAttribute("data-message-id");
    const row = id ? feedMessagesById.get(String(id)) : null;
    if (!row) continue;
    const html = renderGroupParticipantReceiptsHtml(
      row.created_at,
      memberIds,
      activeGroupReceiptsByUser,
      row.sender_id || uid,
    );
    let slot = el.querySelector(".message-item-group-receipts");
    if (!html) {
      if (slot) slot.remove();
      continue;
    }
    if (slot) {
      slot.outerHTML = html;
    } else {
      const meta = el.querySelector(".message-item-meta");
      if (meta) {
        const edited = meta.querySelector(".message-item-edited");
        const time = meta.querySelector(".message-item-time");
        const tmp = document.createElement("div");
        tmp.innerHTML = html;
        const node = tmp.firstChild;
        if (node) {
          if (time) meta.insertBefore(node, time);
          else if (edited) meta.insertBefore(node, edited.nextSibling);
          else meta.appendChild(node);
        }
      }
    }
  }
}

async function syncGroupOutgoingReceipts() {
  if (!isGroupChat() || groupChatReadsSupported === false) return;
  const groupId = parseGroupId();
  if (!groupId) return;
  await loadActiveGroupReceipts(groupId);
  applyGroupOutgoingReceiptsToFeed();
}

async function acknowledgeGroupMessagesDelivered() {
  if (groupChatsSupported === false || groupChatReadsSupported === false) return;
  if (groupDeliveredAtSupported === false) return;

  const uid = getCurrentUserId();
  if (!uid) return;

  let chats = [...groupChatsById.values()];
  if (!chats.length) {
    const { chats: fetched, error } = await fetchMyGroupChats();
    if (error || !fetched?.length) return;
    chats = fetched;
  }
  if (!chats.length) return;

  const activeGroupId = isGroupChat() && messagesView === "dialog" ? parseGroupId() : null;
  const chatIds = chats
    .map((chat) => String(chat.id))
    .filter((chatId) => chatId && chatId !== String(activeGroupId || ""));
  if (!chatIds.length) return;

  // Раньше на каждую группу выполнялись отдельные SELECT + UPDATE параллельно.
  // На аккаунте с N группами это создавало 2N запросов при каждом resume/poll.
  // Несколько пакетных операций сохраняют ту же семантику без fan-out.
  const select = groupReceiptSelectColumns();
  const { data, error } = await supabaseClient
    .from("group_chat_reads")
    .select(select)
    .eq("user_id", uid)
    .in("chat_id", chatIds);

  if (error) {
    if (noteGroupChatReadsSupport(error)) return;
    if (noteGroupDeliveredAtSupport(error) && groupDeliveredAtSupported === false) return;
    console.warn("Не удалось загрузить статусы доставки групп:", error);
    return;
  }

  groupChatReadsSupported = true;
  groupDeliveredAtSupported = true;
  const receipts = data || [];
  const existingIds = receipts.map((row) => String(row.chat_id)).filter(Boolean);
  const existingSet = new Set(existingIds);
  const missingIds = chatIds.filter((chatId) => !existingSet.has(chatId));
  const incoming = [];

  // Для существующих курсоров читаем только сообщения новее самого раннего
  // last_delivered_at. Для новых групп один раз загружаем их входящие сообщения,
  // чтобы установить курсор на реальное created_at, а не на время resume PWA.
  if (existingIds.length) {
    const cursorMs = receipts.reduce((min, row) => {
      const value = timestampMs(row?.last_delivered_at);
      return value > 0 ? Math.min(min, value) : 0;
    }, Number.POSITIVE_INFINITY);
    let query = supabaseClient
      .from("group_messages")
      .select("chat_id, sender_id, created_at")
      .in("chat_id", existingIds)
      .neq("sender_id", uid)
      .is("deleted_at", null)
      .order("created_at", { ascending: true });
    if (Number.isFinite(cursorMs) && cursorMs > 0) {
      query = query.gt("created_at", new Date(cursorMs).toISOString());
    }
    const result = await query;
    if (result.error) {
      console.warn("Не удалось проверить новые групповые сообщения:", result.error);
      return;
    }
    incoming.push(...(result.data || []));
  }

  if (missingIds.length) {
    const result = await supabaseClient
      .from("group_messages")
      .select("chat_id, sender_id, created_at")
      .in("chat_id", missingIds)
      .neq("sender_id", uid)
      .is("deleted_at", null)
      .order("created_at", { ascending: true });
    if (result.error) {
      console.warn("Не удалось проверить сообщения новых групп:", result.error);
      return;
    }
    incoming.push(...(result.data || []));
  }

  const updates = planGroupDeliveryUpdates({ chatIds, receipts, messages: incoming, userId: uid });
  if (!updates.length) return;

  const existingUpdates = updates.filter((item) => item.exists);
  for (const item of existingUpdates) {
    let update = supabaseClient
      .from("group_chat_reads")
      .update({ last_delivered_at: item.lastDeliveredAt })
      .eq("user_id", uid)
      .eq("chat_id", item.chatId);
    // Оптимистическая проверка не позволяет более позднему Realtime-событию
    // быть перезаписанным результатом начатого ранее resume-запроса.
    update = item.previousDeliveredAt
      ? update.eq("last_delivered_at", item.previousDeliveredAt)
      : update.is("last_delivered_at", null);
    const { error: updateError } = await update;
    if (updateError) {
      if (noteGroupDeliveredAtSupport(updateError)) return;
      if (!noteGroupChatReadsSupport(updateError)) {
        console.warn("Не удалось обновить доставку группового чата:", updateError);
      }
    }
  }

  const newRows = updates.filter((item) => !item.exists).map((item) => ({
    chat_id: item.chatId,
    user_id: uid,
    last_read_at: "1970-01-01T00:00:00.000Z",
    last_delivered_at: item.lastDeliveredAt,
  }));
  if (!newRows.length) return;
  const { error: insertError } = await supabaseClient.from("group_chat_reads").upsert(newRows, {
    onConflict: "chat_id,user_id",
    ignoreDuplicates: true,
  });
  if (insertError) {
    if (noteGroupDeliveredAtSupport(insertError)) return;
    if (!noteGroupChatReadsSupport(insertError)) {
      console.warn("Не удалось создать статусы доставки групп:", insertError);
    }
  }
}

function countUnreadGroupMessagesForChat(messages, uid, lastReadAt) {
  const me = String(uid);
  return (messages || []).filter((row) => {
    if (isMessageDeleted(row)) return false;
    if (String(row.sender_id) === me) return false;
    if (!lastReadAt) return true;
    return isTimestampAfter(row.created_at, lastReadAt);
  }).length;
}

function groupChatSelectColumns() {
  const base = "id, name, created_by, member_ids, created_at";
  if (groupAvatarSupported === false) return base;
  return `${base}, avatar_storage_path`;
}

function mapGroupChatRow(row) {
  return {
    id: String(row.id),
    name: String(row.name || "").trim() || "Групповой чат",
    created_by: row.created_by,
    memberIds: (row.member_ids || []).map(String),
    avatarStoragePath:
      groupAvatarSupported === false
        ? null
        : row.avatar_storage_path
          ? String(row.avatar_storage_path)
          : null,
    created_at: row.created_at,
  };
}

/** Родительный падеж месяца для даты в списке чатов («25 июля»). */
const CHAT_LIST_MONTHS_GENITIVE = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];

/** Время в списке чатов: HH:MM сегодня, иначе «25 июля». */
function formatChatListTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (d >= startOfToday) {
    const h = d.getHours();
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${h}:${min}`;
  }
  return `${d.getDate()} ${CHAT_LIST_MONTHS_GENITIVE[d.getMonth()]}`;
}

function previewMessageBody(body, recipientEmail, row = null) {
  if (isMessageDeleted(row)) return "Сообщение удалено";
  if (messageHasAttachment(row) && !String(body || "").trim()) {
    return "Фото";
  }
  const stripped = stripRecipientMentionFromBody(body, recipientEmail);
  const text = String(stripped || "")
    .replace(/\[\[order:(\d+)\]\]/g, (_, id) => `#${id}`)
    .replace(/\s+/g, " ")
    .trim();
  if (messageHasAttachment(row) && text) return `Фото · ${text}`;
  if (messageHasAttachment(row)) return "Фото";
  return text;
}

function avatarInitial(name) {
  const s = String(name || "").trim();
  return s ? s.charAt(0).toUpperCase() : "?";
}

function avatarHue(seed) {
  const str = String(seed || "");
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
}

async function loadUsersDirectory() {
  if (usersCache) return usersCache;
  if (usersCachePromise) return usersCachePromise;

  usersCachePromise = (async () => {
    const { data, error } = await supabaseClient
      .from("profiles")
      .select("id, email, role")
      .not("email", "is", null)
      .order("email");

    if (error) {
      console.error("Ошибка загрузки списка пользователей:", error);
      usersCache = [];
      return usersCache;
    }

    usersCache = (data || [])
      .map((row) => ({
        id: row.id,
        email: (row.email || "").trim(),
        role: row.role || "",
      }))
      .filter((u) => u.id && u.email);
    return usersCache;
  })();

  return usersCachePromise;
}

/** Текст сообщения для копирования в буфер обмена. */
function getMessageCopyText(row) {
  const stripped = stripRecipientMentionFromBody(row?.body, row?.recipient_email);
  return String(stripped || "")
    .replace(/\[\[order:(\d+)\]\]/g, (_, id) => `#${id}`)
    .trim();
}

async function copyTextToClipboard(text) {
  const value = String(text ?? "");
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function copyMessageText(row) {
  const text = getMessageCopyText(row);
  if (!text) return false;
  const ok = await copyTextToClipboard(text);
  if (!ok) {
    const msg = document.getElementById("messagesPageMessage");
    if (msg) msg.textContent = "Не удалось скопировать текст";
  }
  return ok;
}

function renderMessageBodyHtml(body) {
  const raw = String(body || "");
  const parts = [];
  let lastIndex = 0;
  const re = /\[\[order:(\d+)\]\]/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > lastIndex) {
      parts.push({ type: "text", value: raw.slice(lastIndex, m.index) });
    }
    parts.push({ type: "order", orderId: m[1] });
    lastIndex = re.lastIndex;
  }
  if (lastIndex < raw.length) {
    parts.push({ type: "text", value: raw.slice(lastIndex) });
  }

  return parts
    .map((part) => {
      if (part.type === "order") {
        const order = state.allOrders?.find((o) => Number(o.id) === Number(part.orderId));
        const chip = formatOrderIdTypeChip(part.orderId, order?.order_type);
        return `<a href="#" class="message-order-link" data-order-id="${escapeHtml(part.orderId)}">${escapeHtml(chip)}</a>`;
      }
      return formatMessagePlainTextHtml(part.value);
    })
    .join("");
}

function messageItemClass(row) {
  const uid = getCurrentUserId();
  if (String(row.sender_id) === String(uid)) return "message-item message-item--out";
  return "message-item message-item--in";
}

function messageDeliveryState(row, isOut) {
  const read = Boolean(row.read_at);
  const delivered = Boolean(row.delivered_at) || read;
  if (!isOut) {
    return { read, delivered, unread: !read };
  }
  if (read) return { read: true, delivered: true, unread: false, status: "read" };
  if (delivered) return { read: false, delivered: true, unread: true, status: "delivered" };
  return { read: false, delivered: false, unread: true, status: "sent" };
}

const TICK_SVG_SINGLE = `<svg class="message-ticks-icon" viewBox="0 0 12 11" aria-hidden="true" focusable="false"><path d="M1.2 5.8 4.4 9.1 10.8 1.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const TICK_SVG_DOUBLE = `<svg class="message-ticks-icon message-ticks-icon--double" viewBox="0 0 18 11" aria-hidden="true" focusable="false"><path d="M1.2 5.8 4.4 9.1 10.8 1.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M6.6 5.8 9.8 9.1 16.2 1.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function ticksLabel(state) {
  if (state.read) return "Прочитано";
  if (state.delivered) return "Доставлено";
  return "Отправлено";
}

function renderOutgoingTicksHtml(state) {
  const status = state.status || (state.read ? "read" : state.delivered ? "delivered" : "sent");
  const icon = status === "sent" ? TICK_SVG_SINGLE : TICK_SVG_DOUBLE;
  return `<span class="message-item-ticks message-item-ticks--${status}" title="${escapeHtml(ticksLabel(state))}" aria-label="${escapeHtml(ticksLabel(state))}">${icon}</span>`;
}

function applyOutgoingStatusToElement(el, { delivered, read }) {
  if (!el) return;
  const status = read ? "read" : delivered ? "delivered" : "sent";
  el.dataset.deliveryStatus = status;
  const ticks = el.querySelector(".message-item-ticks");
  if (!ticks) return;
  ticks.classList.remove("message-item-ticks--sent", "message-item-ticks--delivered", "message-item-ticks--read");
  ticks.classList.add(`message-item-ticks--${status}`);
  const label = ticksLabel({ read, delivered });
  ticks.setAttribute("title", label);
  ticks.setAttribute("aria-label", label);
  ticks.innerHTML = status === "sent" ? TICK_SVG_SINGLE : TICK_SVG_DOUBLE;
}

function renderMessageAttachmentHtml(row) {
  if (!messageHasAttachment(row)) return "";
  const fileName = row.attachment_file_name || "Фото";
  const alt = escapeHtml(fileName);
  const mime = escapeHtml(row.attachment_mime_type || "");
  const size =
    row.attachment_file_size != null && Number.isFinite(Number(row.attachment_file_size))
      ? String(row.attachment_file_size)
      : "";
  const knownW = Number(row.attachment_width);
  const knownH = Number(row.attachment_height);
  const hasKnownSize =
    Number.isFinite(knownW) && knownW > 0 && Number.isFinite(knownH) && knownH > 0;
  // Без размеров из БД сразу берём max-слот — после load размер НЕ меняем (иначе прыжки).
  const slot = chatPhotoSlotSize(hasKnownSize ? knownW : null, hasKnownSize ? knownH : null);
  const sizeStyle = chatPhotoSlotStyleAttr(hasKnownSize ? knownW : null, hasKnownSize ? knownH : null);
  const dimAttrs = hasKnownSize
    ? ` data-width="${Math.round(knownW)}" data-height="${Math.round(knownH)}"`
    : "";
  return `<div class="message-item-attachment" ${sizeStyle} data-storage-path="${escapeHtml(row.attachment_storage_path || "")}" data-thumb-path="${escapeHtml(row.attachment_thumbnail_path || "")}" data-mime-type="${mime}" data-file-name="${escapeHtml(fileName)}" data-file-size="${escapeHtml(size)}"${dimAttrs}>
      <div class="message-item-photo-loading" aria-hidden="true">Загрузка…</div>
      <a class="message-item-photo-link" href="#" target="_blank" rel="noopener noreferrer" title="Открыть полное изображение" hidden>
        <img class="message-item-photo" alt="${alt}" width="${slot.width}" height="${slot.height}" loading="lazy" decoding="async" />
      </a>
    </div>`;
}

function renderReplyQuoteHtml(row) {
  if (!row?.reply_to_id || messageActionsSupported === false) return "";
  const replyId = String(row.reply_to_id);
  const target = feedMessagesById.get(replyId);
  const uid = getCurrentUserId();
  let authorLabel = "Сообщение";
  let preview = "Сообщение удалено";
  if (target && !isMessageDeleted(target)) {
    const isOwn = String(target.sender_id) === String(uid);
    const name = displayNameByEmail(target.sender_email) || "Участник";
    authorLabel = isOwn ? "Вы" : name;
    preview =
      previewMessageBody(target.body, target.recipient_email, target) || "Сообщение";
  } else if (!target) {
    preview = "Сообщение недоступно";
  }
  return `<button type="button" class="message-item-reply" data-reply-to-id="${escapeHtml(replyId)}" aria-label="Перейти к сообщению">
      <span class="message-item-reply-author">${escapeHtml(authorLabel)}</span>
      <span class="message-item-reply-text">${escapeHtml(preview)}</span>
    </button>`;
}

function renderMessageItem(row) {
  if (isMessageDeleted(row)) return "";
  const uid = getCurrentUserId();
  const isOut = String(row.sender_id) === String(uid);
  const peerEmail = isOut ? row.recipient_email : row.sender_email;
  const peerName = displayNameByEmail(peerEmail || row.sender_email) || "—";
  const showPeer = isGroupChat();
  const peerLabel = isOut ? "Вы" : peerName;
  const state = messageDeliveryState(row, isOut);
  const bodyForDisplay = stripRecipientMentionFromBody(row.body, row.recipient_email);
  const bodyHtml = renderMessageBodyHtml(bodyForDisplay);
  const attachmentHtml = renderMessageAttachmentHtml(row);
  const attachmentClass = attachmentHtml ? " message-item--with-attachment" : "";
  const attachmentSizeStyle = attachmentHtml
    ? ` style="--chat-photo-max-width-by-height:${chatPhotoHeightLimitedWidthSvh(row.attachment_width, row.attachment_height)}svh"`
    : "";
  const replyHtml = renderReplyQuoteHtml(row);
  const groupId = showPeer ? parseGroupId() : null;
  const groupChat = groupId ? groupChatsById.get(groupId) : null;
  const groupReceiptsHtml =
    isOut && showPeer && groupChat
      ? renderGroupParticipantReceiptsHtml(
          row.created_at,
          groupChat.memberIds,
          activeGroupReceiptsByUser,
          row.sender_id,
        )
      : "";
  const showDmTicks = isOut && !isGroupChat();
  const statusAttr = showDmTicks ? ` data-delivery-status="${state.status}"` : "";
  const editedLabel = row.edited_at ? `<span class="message-item-edited" title="Изменено">изм.</span>` : "";
  const timeHtml = `<time class="message-item-time">${escapeHtml(formatTaskDateRu(row.created_at))}</time>`;
  const metaTrailing = showDmTicks
    ? `${editedLabel}${renderOutgoingTicksHtml(state)}${timeHtml}`
    : showPeer && isOut
      ? `${editedLabel}${groupReceiptsHtml}${timeHtml}`
      : `${editedLabel}${timeHtml}`;
  const headerHtml = showPeer
    ? `<header class="message-item-header">
        <span class="message-item-peer">${escapeHtml(peerLabel)}</span>
        <span class="message-item-meta">${metaTrailing}</span>
      </header>`
    : `<header class="message-item-header message-item-header--compact">
        <span class="message-item-meta">${metaTrailing}</span>
      </header>`;
  const textBlock = bodyHtml
    ? `<div class="message-item-body message-item-body-text">${bodyHtml}</div>`
    : "";
  const ownAttr = isOut ? ' data-own="1"' : ' data-own="0"';
  const messageKind = isGroupChat() ? "group" : "user";
  const reactionsHtml = renderMessageReactionsHtml(row, messageKind);
  const taskClass = messageHasActiveTask(messageKind, row.id) ? " message-item--has-active-task" : "";
  return `
    <article class="${messageItemClass(row)}${attachmentClass}${taskClass}" data-message-id="${row.id}" data-message-kind="${messageKind}"${statusAttr}${ownAttr}${attachmentSizeStyle}>
      ${headerHtml}
      ${replyHtml}
      ${attachmentHtml}
      ${textBlock}
      ${reactionsHtml}
    </article>
  `;
}

function waitForImageSettle(img, timeoutMs = 4000) {
  if (!img) return Promise.resolve(false);
  if (img.complete) return Promise.resolve(img.naturalWidth > 0);
  return new Promise((resolve) => {
    const cleanup = () => {
      clearTimeout(timer);
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
    };
    const finish = (loaded) => {
      cleanup();
      resolve(loaded);
    };
    const onLoad = () => finish(true);
    const onError = () => finish(false);
    const timer = setTimeout(() => finish(img.naturalWidth > 0), timeoutMs);
    img.addEventListener("load", onLoad, { once: true });
    img.addEventListener("error", onError, { once: true });
  });
}

async function loadChatPhotoPreview(img, previewUrl, fullUrl) {
  img.src = previewUrl;
  let loaded = await waitForImageSettle(img);
  if (!loaded && fullUrl && fullUrl !== previewUrl) {
    img.src = fullUrl;
    loaded = await waitForImageSettle(img);
  }
  return loaded;
}

async function hydrateMessageAttachmentElement(el, signedUrls) {
  if (!el?.isConnected || el.dataset.hydrated === "1") return;
  const storagePath = el.getAttribute("data-storage-path") || "";
  const thumbPath = el.getAttribute("data-thumb-path") || "";
  const fullUrl = signedUrls.get(storagePath) || null;
  const previewUrl = (thumbPath && signedUrls.get(thumbPath)) || fullUrl;
  const loading = el.querySelector(".message-item-photo-loading");
  const link = el.querySelector(".message-item-photo-link");
  const img = el.querySelector(".message-item-photo");
  if (!previewUrl || !link || !img) {
    if (loading) loading.textContent = "Фото недоступно";
    delete el.dataset.hydrationQueued;
    return;
  }

  link.href = fullUrl || previewUrl;
  link.hidden = false;
  const loaded = await loadChatPhotoPreview(img, previewUrl, fullUrl);
  if (!loaded) {
    if (loading) loading.textContent = "Фото недоступно";
    delete el.dataset.hydrationQueued;
    return;
  }

  // У старых сообщений размеры могли не сохраниться в БД. После загрузки
  // уточняем пропорции, чтобы вертикальное фото тоже стало не выше 1/2 экрана.
  if (!el.hasAttribute("data-width") && img.naturalWidth > 0 && img.naturalHeight > 0) {
    el.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
    el.closest(".message-item--with-attachment")?.style.setProperty(
      "--chat-photo-max-width-by-height",
      `${chatPhotoHeightLimitedWidthSvh(img.naturalWidth, img.naturalHeight)}svh`,
    );
  }
  if (loading) loading.remove();
  el.dataset.hydrated = "1";
}

function drainChatPhotoLoadQueue() {
  while (activeChatPhotoLoads < CHAT_PHOTO_LOAD_CONCURRENCY && chatPhotoLoadQueue.length) {
    const task = chatPhotoLoadQueue.shift();
    activeChatPhotoLoads += 1;
    Promise.resolve()
      .then(task)
      .catch((error) => console.warn("Ошибка загрузки миниатюры сообщения:", error))
      .finally(() => {
        activeChatPhotoLoads -= 1;
        drainChatPhotoLoadQueue();
      });
  }
}

function enqueueChatPhotoLoad(task) {
  chatPhotoLoadQueue.push(task);
  drainChatPhotoLoadQueue();
}

async function flushPendingChatPhotoHydration() {
  chatPhotoHydrationFlushScheduled = false;
  const nodes = [...pendingChatPhotoHydration].filter(
    (el) => el?.isConnected && el.dataset.hydrated !== "1",
  );
  pendingChatPhotoHydration.clear();
  if (!nodes.length) return;

  const paths = [];
  for (const el of nodes) {
    const storagePath = el.getAttribute("data-storage-path") || "";
    const thumbPath = el.getAttribute("data-thumb-path") || "";
    if (storagePath) paths.push(storagePath);
    if (thumbPath) paths.push(thumbPath);
  }

  let signedUrls;
  try {
    signedUrls = await getSignedFileUrls(paths);
  } catch (error) {
    console.warn("Ошибка пакетной подготовки фотографий чата:", error);
    for (const el of nodes) delete el.dataset.hydrationQueued;
    return;
  }
  for (const el of nodes) {
    enqueueChatPhotoLoad(() => hydrateMessageAttachmentElement(el, signedUrls));
  }
}

function queueMessageAttachmentsForHydration(nodes) {
  for (const el of nodes || []) {
    if (!el?.isConnected || el.dataset.hydrated === "1" || el.dataset.hydrationQueued === "1") continue;
    el.dataset.hydrationQueued = "1";
    pendingChatPhotoHydration.add(el);
  }
  if (!pendingChatPhotoHydration.size || chatPhotoHydrationFlushScheduled) return;
  chatPhotoHydrationFlushScheduled = true;
  queueMicrotask(() => void flushPendingChatPhotoHydration());
}

function getChatPhotoIntersectionObserver(feed) {
  if (chatPhotoIntersectionObserver && chatPhotoObserverRoot === feed) {
    return chatPhotoIntersectionObserver;
  }
  chatPhotoIntersectionObserver?.disconnect();
  chatPhotoObserverRoot = feed;
  chatPhotoIntersectionObserver = new IntersectionObserver(
    (entries, observer) => {
      const visible = [];
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        visible.push(entry.target);
      }
      queueMessageAttachmentsForHydration(visible);
    },
    { root: feed, rootMargin: CHAT_PHOTO_LAZY_ROOT_MARGIN },
  );
  return chatPhotoIntersectionObserver;
}

function hydrateMessageAttachments(root = document.getElementById("messagesFeed")) {
  if (!root) return;
  const selector = ".message-item-attachment[data-storage-path]";
  const nodes = [];
  if (root.matches?.(selector)) nodes.push(root);
  nodes.push(...root.querySelectorAll(selector));
  const pending = nodes.filter(
    (el) => el.dataset.hydrated !== "1" && el.dataset.hydrationQueued !== "1",
  );
  if (!pending.length) return;

  const feed = document.getElementById("messagesFeed");
  if (feed && typeof IntersectionObserver === "function") {
    const observer = getChatPhotoIntersectionObserver(feed);
    for (const el of pending) observer.observe(el);
    return;
  }
  queueMessageAttachmentsForHydration(pending);
}

async function fetchUserMessagesQuery(buildQuery) {
  let query = buildQuery(messageSelectColumns());
  let { data, error } = await query;

  if (error && noteMessageActionsSupport(error)) {
    query = buildQuery(messageSelectColumns());
    ({ data, error } = await query);
  }

  if (error && noteAttachmentDimensionSupport(error)) {
    query = buildQuery(messageSelectColumns());
    ({ data, error } = await query);
  }

  if (error && noteAttachmentSupport(error)) {
    query = buildQuery(messageSelectColumns());
    ({ data, error } = await query);
  }

  if (error && noteDeliveredAtSupport(error) && deliveredAtSupported === false) {
    query = buildQuery(messageSelectColumns());
    ({ data, error } = await query);
  } else if (!error) {
    deliveredAtSupported = deliveredAtSupported !== false;
    if (attachmentColumnsSupported !== false) attachmentColumnsSupported = true;
    if (attachmentDimensionColumnsSupported !== false && messageSelectColumns().includes("attachment_width")) {
      attachmentDimensionColumnsSupported = true;
    }
    if (messageActionsSupported !== false) messageActionsSupported = true;
  }

  return { rows: data || [], error };
}

/** Вся история DM пользователя — только для редких случаев; предпочтительнее scoped-запросы. */
async function fetchAllUserMessages() {
  const uid = getCurrentUserId();
  if (!uid) return { rows: [], error: null };

  const { data, error } = await fetchAllSupabaseRows(() =>
    supabaseClient
      .from("user_messages")
      .select(messageSelectColumns())
      .or(`sender_id.eq.${uid},recipient_id.eq.${uid}`)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }),
  );
  return { rows: data || [], error };
}

/** Недавние DM для списка чатов (превью последнего сообщения). */
async function fetchRecentUserMessagesForChatList() {
  const uid = getCurrentUserId();
  if (!uid) return { rows: [], error: null };

  const runQuery = (cols) => supabaseClient
    .from("user_messages")
    .select(cols)
    .or(`sender_id.eq.${uid},recipient_id.eq.${uid}`)
    .order("created_at", { ascending: false })
    .limit(CHAT_LIST_DM_PREVIEW_LIMIT);

  let cols = chatListPreviewSelectColumns();
  let { data, error } = await runQuery(cols);

  if (error && noteMessageActionsSupport(error)) {
    cols = chatListPreviewSelectColumns();
    ({ data, error } = await runQuery(cols));
  }

  if (error && noteAttachmentSupport(error)) {
    cols = chatListPreviewSelectColumns();
    ({ data, error } = await runQuery(cols));
  }

  if (error && noteDeliveredAtSupport(error) && deliveredAtSupported === false) {
    cols = chatListPreviewSelectColumns();
    ({ data, error } = await runQuery(cols));
  } else if (!error) {
    deliveredAtSupported = deliveredAtSupported !== false;
    if (attachmentColumnsSupported !== false) attachmentColumnsSupported = true;
    if (messageActionsSupported !== false) messageActionsSupported = true;
  }

  if (error) return { rows: [], error };
  // buildChatListEntries ожидает хронологию; reverse дешёвый на ≤100 строк.
  return { rows: (data || []).slice().reverse(), error: null };
}

/** Только непрочитанные входящие — точный unread без полной истории. */
async function fetchUnreadIncomingDmMeta() {
  const uid = getCurrentUserId();
  if (!uid) return { rows: [], error: null };

  let select = "sender_id, sender_email";
  if (messageActionsSupported !== false) select += ", deleted_at";

  const buildQuery = () => {
    let query = supabaseClient
      .from("user_messages")
      .select(select)
      .eq("recipient_id", uid)
      .is("read_at", null)
      .order("id", { ascending: true });
    if (messageActionsSupported !== false) {
      query = query.is("deleted_at", null);
    }
    return query;
  };

  let { data, error } = await fetchAllSupabaseRows(buildQuery);
  if (error && noteMessageActionsSupport(error)) {
    select = "sender_id, sender_email";
    ({ data, error } = await fetchAllSupabaseRows(() =>
      supabaseClient
        .from("user_messages")
        .select(select)
        .eq("recipient_id", uid)
        .is("read_at", null)
        .order("id", { ascending: true }),
    ));
  }
  if (error) return { rows: [], error };
  return { rows: data || [], error: null };
}

/** Сообщения одного peer (1:1), без выгрузки всей переписки пользователя. */
async function fetchPeerMessages(peerId, { sinceIso = null, beforeId = null, limit = DIALOG_INITIAL_MESSAGE_LIMIT, signal } = {}) {
  const uid = getCurrentUserId();
  if (!uid || !peerId) return { rows: [], error: null };

  const filter = `and(sender_id.eq.${uid},recipient_id.eq.${peerId}),and(sender_id.eq.${peerId},recipient_id.eq.${uid})`;
  const { rows, error } = await fetchUserMessagesQuery((cols) => {
    let q = supabaseClient
      .from("user_messages")
      .select(cols)
      .or(filter)
      .order("id", { ascending: false })
      .limit(limit);
    if (cols.includes("deleted_at")) q = q.is("deleted_at", null);
    if (sinceIso) q = q.gte("created_at", sinceIso);
    if (beforeId != null) q = q.lt("id", beforeId);
    return signal ? q.abortSignal(signal) : q;
  });
  if (error) return { rows, error };
  return { rows: rows.slice().reverse(), error: null };
}

async function fetchMyGroupChats() {
  if (groupChatsSupported === false) return { chats: [], error: null };

  const uid = getCurrentUserId();
  if (!uid) return { chats: [], error: null };

  let select = groupChatSelectColumns();
  let { data, error } = await supabaseClient
    .from("group_chats")
    .select(select)
    .contains("member_ids", [uid])
    .order("created_at", { ascending: false });

  if (error && noteGroupAvatarSupport(error)) {
    select = groupChatSelectColumns();
    ({ data, error } = await supabaseClient
      .from("group_chats")
      .select(select)
      .contains("member_ids", [uid])
      .order("created_at", { ascending: false }));
  }

  if (error) {
    if (noteGroupChatsSupport(error)) return { chats: [], error: null };
    return { chats: [], error };
  }

  groupChatsSupported = true;
  if (groupAvatarSupported !== false && select.includes("avatar_storage_path")) {
    groupAvatarSupported = true;
  }
  const chats = (data || []).map(mapGroupChatRow);

  groupChatsById = new Map(chats.map((chat) => [chat.id, chat]));
  return { chats, error: null };
}

async function fetchGroupMessages(chatId, { sinceIso = null, beforeId = null, limit = DIALOG_INITIAL_MESSAGE_LIMIT, signal } = {}) {
  if (!chatId || groupChatsSupported === false) return { rows: [], error: null };

  const selectBase = "id, chat_id, sender_id, sender_email, body, created_at";
  let select = withMessageActionColumns(withAttachmentColumns(selectBase));

  async function run(sel) {
    let q = supabaseClient
      .from("group_messages")
      .select(sel)
      .eq("chat_id", chatId)
      .order("id", { ascending: false })
      .limit(limit);
    if (sel.includes("deleted_at")) q = q.is("deleted_at", null);
    if (sinceIso) q = q.gte("created_at", sinceIso);
    if (beforeId != null) q = q.lt("id", beforeId);
    return signal ? q.abortSignal(signal) : q;
  }

  let { data, error } = await run(select);

  if (error && noteMessageActionsSupport(error)) {
    select = withMessageActionColumns(withAttachmentColumns(selectBase));
    ({ data, error } = await run(select));
  }

  if (error && noteAttachmentDimensionSupport(error)) {
    select = withMessageActionColumns(withAttachmentColumns(selectBase));
    ({ data, error } = await run(select));
  }

  if (error && noteAttachmentSupport(error)) {
    select = withMessageActionColumns(withAttachmentColumns(selectBase));
    ({ data, error } = await run(select));
  }

  if (error) {
    if (noteGroupChatsSupport(error)) return { rows: [], error: null };
    return { rows: [], error };
  }

  groupChatsSupported = true;
  if (attachmentColumnsSupported !== false) attachmentColumnsSupported = true;
  if (messageActionsSupported !== false) messageActionsSupported = true;
  return { rows: (data || []).slice().reverse(), error: null };
}

/** Последнее видимое сообщение каждой группы.
 * Общий LIMIT по всем группам некорректен: активная группа может вытеснить
 * из выборки все сообщения менее активной группы.
 */
async function fetchLastGroupMessagesByChat(chatIds) {
  const lastByChat = new Map();
  if (!chatIds?.length || groupChatsSupported === false) return { lastByChat };

  const selectBase = "id, chat_id, sender_id, sender_email, body, created_at";
  const selectVariants = [
    `${selectBase}, deleted_at, attachment_storage_path`,
    `${selectBase}, attachment_storage_path`,
    selectBase,
  ];
  // Ограничиваем параллелизм, чтобы не перегружать мобильное соединение.
  const concurrency = Math.min(4, chatIds.length);
  let cursor = 0;
  async function worker() {
    while (cursor < chatIds.length) {
      const chatId = chatIds[cursor++];
      let loaded = false;
      for (const select of selectVariants) {
        let query = supabaseClient
          .from("group_messages")
          .select(select)
          .eq("chat_id", chatId)
          .order("created_at", { ascending: false })
          .limit(1);
        if (select.includes("deleted_at")) query = query.is("deleted_at", null);
        const { data, error } = await query;
        if (error) {
          if (noteGroupChatsSupport(error)) return;
          if (noteMessageActionsSupport(error) || noteAttachmentSupport(error)) continue;
          console.warn("Ошибка загрузки последнего сообщения группы:", chatId, error);
          break;
        }
        loaded = true;
        lastByChat.set(String(chatId), data?.[0] ?? null);
        break;
      }
      if (!loaded && groupChatsSupported === false) return;
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { lastByChat };
}

/** Последнее исходящее сообщение пользователя в каждой группе для галочек списка. */
async function fetchLastOutgoingGroupMessagesByChat(chatIds, uid) {
  const lastByChat = new Map();
  if (!chatIds?.length || !uid || groupChatsSupported === false) return lastByChat;
  let cursor = 0;
  async function worker() {
    while (cursor < chatIds.length) {
      const chatId = chatIds[cursor++];
      for (const select of [
        "id, chat_id, sender_id, created_at, deleted_at",
        "id, chat_id, sender_id, created_at",
      ]) {
        let query = supabaseClient.from("group_messages")
          .select(select)
          .eq("chat_id", chatId)
          .eq("sender_id", uid)
          .order("created_at", { ascending: false })
          .limit(1);
        if (select.includes("deleted_at")) query = query.is("deleted_at", null);
        const { data, error } = await query;
        if (error) {
          if (noteMessageActionsSupport(error)) continue;
          console.warn("Ошибка загрузки исходящего сообщения группы:", chatId, error);
          break;
        }
        if (data?.[0]) lastByChat.set(String(chatId), data[0]);
        break;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, chatIds.length) }, () => worker()));
  return lastByChat;
}

/** Точный unread групп — один batch-запрос вместо N count-запросов. */
async function fetchGroupUnreadCounts(chatIds, uid, lastReadByChat) {
  const unreadByChat = new Map();
  if (!chatIds?.length || groupChatsSupported === false || !uid) return unreadByChat;

  for (const chatId of chatIds) {
    unreadByChat.set(String(chatId), 0);
  }

  let select = "id, chat_id, created_at, sender_id";
  if (messageActionsSupported !== false) select += ", deleted_at";

  let minLastRead = null;
  for (const chatId of chatIds) {
    const lastRead = lastReadByChat?.get(String(chatId)) || lastReadByChat?.get(chatId);
    if (!lastRead) continue;
    if (!minLastRead || timestampMs(lastRead) < timestampMs(minLastRead)) {
      minLastRead = lastRead;
    }
  }

  const buildQuery = (cols) => {
    let query = supabaseClient
      .from("group_messages")
      .select(cols)
      .in("chat_id", chatIds)
      .neq("sender_id", uid)
      .order("id", { ascending: true });
    if (minLastRead) query = query.gt("created_at", minLastRead);
    return query;
  };

  let { data, error } = await fetchAllSupabaseRows(() => buildQuery(select));

  if (error && noteMessageActionsSupport(error)) {
    select = "id, chat_id, created_at, sender_id";
    ({ data, error } = await fetchAllSupabaseRows(() => buildQuery(select)));
  }

  if (error) {
    if (!noteGroupChatsSupport(error)) {
      console.warn("Ошибка подсчёта непрочитанных группы:", error);
    }
    return unreadByChat;
  }

  for (const row of data || []) {
    if (isMessageDeleted(row)) continue;
    const chatId = String(row.chat_id);
    const lastRead = lastReadByChat?.get(chatId) || lastReadByChat?.get(row.chat_id);
    if (lastRead && !isTimestampAfter(row.created_at, lastRead)) continue;
    unreadByChat.set(chatId, (unreadByChat.get(chatId) || 0) + 1);
  }

  return unreadByChat;
}

function buildPeerInfoMap(rows, unreadRows, uid) {
  const map = new Map();
  for (const row of rows || []) {
    const peerId = peerIdFromMessage(row, uid);
    if (!peerId || map.has(peerId)) continue;
    const isOut = String(row.sender_id) === String(uid);
    const email = (isOut ? row.recipient_email : row.sender_email) || "";
    map.set(peerId, { id: peerId, email });
  }
  for (const row of unreadRows || []) {
    const peerId = String(row.sender_id || "");
    if (!peerId || map.has(peerId)) continue;
    map.set(peerId, { id: peerId, email: row.sender_email || "" });
  }
  return map;
}

function buildChatListEntries(
  peerInfo,
  rows,
  groupChats,
  lastGroupMessages,
  groupUnreadByChat,
  dmUnreadByPeer,
  { groupMessagesPending = false, lastGroupOutgoingMessages = null } = {},
) {
  const uid = getCurrentUserId();
  const byPeer = new Map();

  for (const row of rows) {
    if (isMessageDeleted(row)) continue;
    const peerId = peerIdFromMessage(row, uid);
    if (!peerId) continue;
    let bucket = byPeer.get(peerId);
    if (!bucket) {
      bucket = { messages: [], last: null, lastOutgoing: null };
      byPeer.set(peerId, bucket);
    }
    bucket.messages.push(row);
    if (String(row.sender_id) === String(uid) && (!bucket.lastOutgoing || row.created_at >= bucket.lastOutgoing.created_at)) bucket.lastOutgoing = row;
    if (!bucket.last || row.created_at >= bucket.last.created_at) {
      bucket.last = row;
    }
  }

  const activePeerIds = new Set([...byPeer.keys(), ...(dmUnreadByPeer ? dmUnreadByPeer.keys() : [])]);
  const userEntries = [];
  for (const peerKey of activePeerIds) {
    const info = peerInfo.get(peerKey);
    const bucket = byPeer.get(peerKey);
    const last = bucket?.last || null;
    const unreadCount = dmUnreadByPeer
      ? dmUnreadByPeer.get(peerKey) || 0
      : (bucket?.messages || []).filter((m) => String(m.recipient_id) === String(uid) && !m.read_at)
          .length;
    let email = info?.email || "";
    if (!email && last) {
      const isOut = String(last.sender_id) === String(uid);
      email = (isOut ? last.recipient_email : last.sender_email) || "";
    }
    const name = displayNameByEmail(email) || "—";
    userEntries.push({
      peerId: peerKey,
      kind: "user",
      name,
      email,
      unreadCount,
      last,
      lastOutgoing: bucket?.lastOutgoing || null,
      sortAt: last?.created_at || "",
    });
  }

  const groupEntries = (groupChats || []).map((chat) => {
    const unreadCount = groupUnreadByChat?.get(chat.id) || 0;
    const last = lastGroupMessages?.get(chat.id) || null;
    return {
      peerId: toGroupPeerId(chat.id),
      kind: "group",
      name: chat.name,
      email: "",
      avatarStoragePath: chat.avatarStoragePath || null,
      memberIds: chat.memberIds || [],
      unreadCount,
      lastPending: groupMessagesPending && !lastGroupMessages?.has(chat.id),
      lastOutgoing: lastGroupOutgoingMessages?.get(String(chat.id)) || null,
      last: last
        ? {
            ...last,
            recipient_id: null,
            recipient_email: "",
          }
        : null,
      sortAt: last?.created_at || chat.created_at || "",
    };
  });

  const entries = [...groupEntries, ...userEntries];
  entries.sort((a, b) => {
    if (a.sortAt && b.sortAt) return a.sortAt < b.sortAt ? 1 : a.sortAt > b.sortAt ? -1 : 0;
    if (a.sortAt) return -1;
    if (b.sortAt) return 1;
    if (a.kind !== b.kind) return a.kind === "group" ? -1 : 1;
    return a.name.localeCompare(b.name, "ru");
  });

  return entries;
}

function renderChatListTicks(last, uid, entry = null, receiptsByUser = null) {
  const outgoing = entry?.lastOutgoing || (String(last?.sender_id) === String(uid) ? last : null);
  if (!outgoing) return "";
  last = outgoing;

  if (entry?.kind === "group" || (last.recipient_id == null && last.chat_id)) {
    const memberIds = entry?.memberIds || groupChatsById.get(String(last.chat_id))?.memberIds || [];
    const status = aggregateGroupOutgoingListStatus(
      last.created_at,
      memberIds,
      receiptsByUser,
      last.sender_id,
    );
    if (status === "read") {
      return renderOutgoingTicksHtml({ read: true, delivered: true, status: "read" });
    }
    if (status === "delivered") {
      // В списке: доставлено всем — одна галочка (как «sent» у DM).
      return renderOutgoingTicksHtml({ read: false, delivered: true, status: "sent" });
    }
    return "";
  }

  const state = messageDeliveryState(last, true);
  // В списке чатов: прочитано — две синие, доставлено/отправлено — одна.
  if (state.read) {
    return renderOutgoingTicksHtml({ ...state, status: "read" });
  }
  return renderOutgoingTicksHtml({ ...state, status: "sent" });
}

function getChatAvatarKey(entry) {
  if (entry.kind !== "group") {
    const logoUrl = avatarLogoUrl({ email: entry.email, name: entry.name });
    if (logoUrl) return `logo:${logoUrl}`;
  }
  if (entry.kind === "group" && entry.avatarStoragePath) {
    return `group:${entry.avatarStoragePath}`;
  }
  return `initial:${entry.peerId}`;
}

function preloadImageUrl(url, readySet = staticAvatarImageReady) {
  if (!url || readySet.has(url)) return Promise.resolve();
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = img.onerror = () => {
      readySet.add(url);
      resolve();
    };
    img.src = url;
  });
}

function getCachedGroupAvatarUrl(storagePath) {
  const key = String(storagePath || "");
  if (!key) return null;
  const entry = groupAvatarUrlCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    groupAvatarUrlCache.delete(key);
    return null;
  }
  return entry.url;
}

function setCachedGroupAvatarUrl(storagePath, url) {
  const key = String(storagePath || "");
  if (!key || !url) return;
  groupAvatarUrlCache.set(key, { url, expiresAt: Date.now() + GROUP_AVATAR_URL_CACHE_MS });
}

function invalidateGroupAvatarUrlCache(storagePath) {
  const key = String(storagePath || "");
  if (!key) return;
  const cachedUrl = getCachedGroupAvatarUrl(key);
  if (cachedUrl) groupAvatarImageReady.delete(cachedUrl);
  groupAvatarUrlCache.delete(key);
}

async function resolveGroupAvatarUrl(storagePath) {
  const cached = getCachedGroupAvatarUrl(storagePath);
  if (cached) return cached;
  const url = await getSignedFileUrl(storagePath);
  if (url) setCachedGroupAvatarUrl(storagePath, url);
  return url;
}

async function preloadGroupAvatarUrls(groupChats) {
  const paths = [
    ...new Set(
      (groupChats || [])
        .map((chat) => chat.avatarStoragePath)
        .filter(Boolean)
        .map(String),
    ),
  ];
  const missing = paths.filter((path) => !getCachedGroupAvatarUrl(path));
  if (missing.length) {
    await Promise.all(missing.map((path) => resolveGroupAvatarUrl(path)));
  }
  const urls = paths.map((path) => getCachedGroupAvatarUrl(path)).filter(Boolean);
  await Promise.all(urls.map((url) => preloadImageUrl(url, groupAvatarImageReady)));
}

async function preloadChatListAvatarsForEntries(entries) {
  const groupChats = (entries || [])
    .filter((entry) => entry.kind === "group" && entry.avatarStoragePath)
    .map((entry) => ({ avatarStoragePath: entry.avatarStoragePath }));
  const staticUrls = new Set();
  for (const entry of entries || []) {
    if (entry.kind !== "user") continue;
    const logoUrl = avatarLogoUrl({ email: entry.email, name: entry.name });
    if (logoUrl) staticUrls.add(logoUrl);
  }
  await Promise.all([
    preloadGroupAvatarUrls(groupChats),
    ...[...staticUrls].map((url) => preloadImageUrl(url, staticAvatarImageReady)),
  ]);
}

function renderGroupAvatarHtml(groupAvatarPath, avatarKey) {
  const cachedUrl = getCachedGroupAvatarUrl(groupAvatarPath);
  if (cachedUrl) {
    return `<span class="messages-chat-avatar messages-chat-avatar--logo" data-avatar-path="${escapeHtml(groupAvatarPath)}" data-avatar-hydrated="1" data-avatar-key="${escapeHtml(avatarKey)}" aria-hidden="true"><img src="${escapeHtml(cachedUrl)}" alt="" width="48" height="48" decoding="sync"></span>`;
  }
  return `<span class="messages-chat-avatar messages-chat-avatar--loading" data-avatar-path="${escapeHtml(groupAvatarPath)}" data-avatar-key="${escapeHtml(avatarKey)}" aria-hidden="true"></span>`;
}

function chatListPreviewText(entry) {
  const last = entry?.last;
  if (last) return previewMessageBody(last.body, last.recipient_email, last);
  return entry?.lastPending ? "Загрузка…" : "Нет сообщений";
}

function renderChatListItem(entry, groupReceiptsByChat = null) {
  const uid = getCurrentUserId();
  const last = entry.last;
  const preview = chatListPreviewText(entry);
  const time = last ? formatChatListTime(last.created_at) : "";
  const chatId = entry.kind === "group" ? parseGroupId(entry.peerId) : null;
  const receiptsByUser =
    entry.kind === "group" && chatId && groupReceiptsByChat
      ? groupReceiptsByChat.get(String(chatId)) || new Map()
      : null;
  const ticks = renderChatListTicks(last, uid, entry, receiptsByUser);
  const unreadCount = entry.unreadCount || 0;
  const countLabel = unreadCount > 0 ? (unreadCount > 99 ? "99+" : String(unreadCount)) : "";
  const hue = avatarHue(entry.kind === "group" ? entry.peerId : entry.email || entry.peerId);
  const initial = avatarInitial(entry.name);
  const logoUrl =
    entry.kind === "group" ? null : avatarLogoUrl({ email: entry.email, name: entry.name });
  const groupAvatarPath =
    entry.kind === "group" && entry.avatarStoragePath ? String(entry.avatarStoragePath) : "";
  const avatarKey = getChatAvatarKey(entry);
  const unread = unreadCount > 0;
  let avatarHtml;
  if (logoUrl) {
    avatarHtml = `<span class="messages-chat-avatar messages-chat-avatar--logo" data-avatar-key="${escapeHtml(avatarKey)}" aria-hidden="true"><img src="${escapeHtml(logoUrl)}" alt="" width="48" height="48" decoding="sync"></span>`;
  } else if (groupAvatarPath) {
    avatarHtml = renderGroupAvatarHtml(groupAvatarPath, avatarKey);
  } else {
    avatarHtml = `<span class="messages-chat-avatar" style="--messages-avatar-hue: ${hue}" data-avatar-key="${escapeHtml(avatarKey)}" aria-hidden="true">${escapeHtml(initial)}</span>`;
  }

  return `
    <button
      type="button"
      class="messages-chat-item${unread ? " messages-chat-item--unread" : ""}${entry.kind === "group" ? " messages-chat-item--group" : ""}"
      role="listitem"
      data-peer-id="${escapeHtml(entry.peerId)}"
    >
      ${avatarHtml}
      <span class="messages-chat-item-main">
        <span class="messages-chat-item-top">
          <span class="messages-chat-item-name">${escapeHtml(entry.name)}</span>
          <span class="messages-chat-item-time-wrap">
            ${ticks}
            <time class="messages-chat-item-time">${escapeHtml(time)}</time>
          </span>
        </span>
        <span class="messages-chat-item-bottom">
          <span class="messages-chat-item-preview">${escapeHtml(preview || " ")}</span>
          ${countLabel ? `<span class="messages-chat-item-count" title="Непрочитанных сообщений">${escapeHtml(countLabel)}</span>` : ""}
        </span>
      </span>
    </button>
  `;
}

function buildChatListSignature(entries) {
  return entries
    .map((entry) => {
      const preview = chatListPreviewText(entry);
      return `${entry.peerId}|${entry.sortAt}|${entry.unreadCount}|${entry.name}|${preview}|${entry.lastOutgoing?.id || ""}|${entry.lastOutgoing?.read_at || ""}|${entry.lastOutgoing?.delivered_at || ""}`;
    })
    .join("\n");
}

function createChatListItemElement(entry, groupReceiptsByChat) {
  const tpl = document.createElement("template");
  tpl.innerHTML = renderChatListItem(entry, groupReceiptsByChat).trim();
  return tpl.content.firstElementChild;
}

function updateChatListItemTicks(timeWrap, ticksHtml) {
  if (!timeWrap) return;
  const timeEl = timeWrap.querySelector(".messages-chat-item-time");
  if (!timeEl) return;
  for (const child of [...timeWrap.children]) {
    if (child !== timeEl) child.remove();
  }
  if (ticksHtml) {
    timeEl.insertAdjacentHTML("beforebegin", ticksHtml);
  }
}

function updateChatListItemUnreadBadge(bottomEl, countLabel) {
  if (!bottomEl) return;
  let countEl = bottomEl.querySelector(".messages-chat-item-count");
  if (countLabel) {
    if (!countEl) {
      countEl = document.createElement("span");
      countEl.className = "messages-chat-item-count";
      countEl.title = "Непрочитанных сообщений";
      bottomEl.appendChild(countEl);
    }
    countEl.textContent = countLabel;
  } else if (countEl) {
    countEl.remove();
  }
}

function replaceChatListItemAvatar(button, entry) {
  const avatarKey = getChatAvatarKey(entry);
  const avatarEl = button.querySelector(".messages-chat-avatar");
  if (avatarEl && avatarEl.getAttribute("data-avatar-key") === avatarKey) return;

  const hue = avatarHue(entry.kind === "group" ? entry.peerId : entry.email || entry.peerId);
  const initial = avatarInitial(entry.name);
  const logoUrl =
    entry.kind === "group" ? null : avatarLogoUrl({ email: entry.email, name: entry.name });
  const groupAvatarPath =
    entry.kind === "group" && entry.avatarStoragePath ? String(entry.avatarStoragePath) : "";

  let avatarHtml;
  if (logoUrl) {
    avatarHtml = `<span class="messages-chat-avatar messages-chat-avatar--logo" data-avatar-key="${escapeHtml(avatarKey)}" aria-hidden="true"><img src="${escapeHtml(logoUrl)}" alt="" width="48" height="48" decoding="sync"></span>`;
  } else if (groupAvatarPath) {
    avatarHtml = renderGroupAvatarHtml(groupAvatarPath, avatarKey);
  } else {
    avatarHtml = `<span class="messages-chat-avatar" style="--messages-avatar-hue: ${hue}" data-avatar-key="${escapeHtml(avatarKey)}" aria-hidden="true">${escapeHtml(initial)}</span>`;
  }

  if (avatarEl) {
    avatarEl.outerHTML = avatarHtml;
  } else {
    button.insertAdjacentHTML("afterbegin", avatarHtml);
  }
}

function updateChatListItemEl(button, entry, groupReceiptsByChat) {
  const uid = getCurrentUserId();
  const last = entry.last;
  const preview = chatListPreviewText(entry);
  const time = last ? formatChatListTime(last.created_at) : "";
  const chatId = entry.kind === "group" ? parseGroupId(entry.peerId) : null;
  const receiptsByUser =
    entry.kind === "group" && chatId && groupReceiptsByChat
      ? groupReceiptsByChat.get(String(chatId)) || new Map()
      : null;
  const ticks = renderChatListTicks(last, uid, entry, receiptsByUser);
  const unreadCount = entry.unreadCount || 0;
  const countLabel = unreadCount > 0 ? (unreadCount > 99 ? "99+" : String(unreadCount)) : "";

  button.classList.toggle("messages-chat-item--unread", unreadCount > 0);
  button.classList.toggle("messages-chat-item--group", entry.kind === "group");

  const nameEl = button.querySelector(".messages-chat-item-name");
  if (nameEl) nameEl.textContent = entry.name;

  // Пока последнее сообщение группы ещё загружается, не затираем корректные
  // текст и дату, восстановленные из снимка предыдущего открытия приложения.
  // Старое ошибочное «Нет сообщений» из снимка предыдущей версии заменяем
  // честным промежуточным состоянием.
  if (entry.lastPending) {
    const previewEl = button.querySelector(".messages-chat-item-preview");
    if (previewEl?.textContent.trim() === "Нет сообщений") {
      previewEl.textContent = "Загрузка…";
    }
  } else {
    const timeEl = button.querySelector(".messages-chat-item-time");
    if (timeEl) timeEl.textContent = time;

    if (entry.kind !== "group" || groupReceiptsByChat != null) {
      updateChatListItemTicks(button.querySelector(".messages-chat-item-time-wrap"), ticks);
    }

    const previewEl = button.querySelector(".messages-chat-item-preview");
    if (previewEl) previewEl.textContent = preview || " ";
  }

  updateChatListItemUnreadBadge(button.querySelector(".messages-chat-item-bottom"), countLabel);

  replaceChatListItemAvatar(button, entry);
}

function syncChatListDom(list, entries, groupReceiptsByChat) {
  const existingByPeer = new Map();
  for (const el of list.querySelectorAll(".messages-chat-item[data-peer-id]")) {
    existingByPeer.set(el.getAttribute("data-peer-id") || "", el);
  }

  const entryByPeer = new Map(entries.map((entry) => [entry.peerId, entry]));
  const nextPeerIds = entries.map((entry) => entry.peerId);
  const seen = new Set();
  for (const peerId of nextPeerIds) {
    if (!peerId || seen.has(peerId)) continue;
    seen.add(peerId);
    const entry = entryByPeer.get(peerId);
    let el = existingByPeer.get(peerId);
    if (entry) {
      if (el) {
        updateChatListItemEl(el, entry, groupReceiptsByChat);
      } else {
        el = createChatListItemElement(entry, groupReceiptsByChat);
      }
      list.appendChild(el);
    }
  }

  for (const [peerId, el] of existingByPeer) {
    if (!seen.has(peerId)) el.remove();
  }
}

async function hydrateGroupAvatars(root = document) {
  const nodes = [
    ...root.querySelectorAll(".messages-chat-avatar[data-avatar-path]:not([data-avatar-hydrated])"),
  ];
  if (!nodes.length) return;
  await Promise.all(
    nodes.map(async (el) => {
      const storagePath = el.getAttribute("data-avatar-path") || "";
      if (!storagePath) return;
      try {
        const url = await resolveGroupAvatarUrl(storagePath);
        if (!url || !el.isConnected) return;
        await preloadImageUrl(url, groupAvatarImageReady);
        if (!el.isConnected) return;
        el.classList.remove("messages-chat-avatar--loading");
        el.classList.add("messages-chat-avatar--logo");
        el.removeAttribute("style");
        el.textContent = "";
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        img.width = 48;
        img.height = 48;
        img.decoding = "sync";
        el.appendChild(img);
        // data-avatar-path оставляем: по нему снимок списка чатов сбрасывает
        // просроченный подписанный URL обратно в заглушку.
        el.dataset.avatarHydrated = "1";
      } catch (err) {
        console.warn("Не удалось загрузить аватар группы:", err);
      }
    }),
  );
}

let loadChatListGeneration = 0;
let loadMessagesGeneration = 0;
/** Временная фиксация ленты внизу во время первоначальной раскладки открытого чата. */
let messagesFeedBottomPin = null;

function takeChatSummaryBoot(uid) {
  const boot = window.__chatSummaryBoot;
  delete window.__chatSummaryBoot;
  return String(boot?.uid) === String(uid) ? boot.summary : null;
}

/**
 * Снимок для мгновенной отрисовки на следующем холодном старте (см. js/chat-boot.js).
 * Подписанные URL аватаров групп живут минуты, поэтому сохраняем их заглушкой —
 * hydrateGroupAvatars подставит свежие.
 */
function saveChatListSnapshot(list) {
  const uid = getCurrentUserId();
  if (!uid) return;

  const items = [...list.querySelectorAll(".messages-chat-item[data-peer-id]")].slice(
    0,
    CHAT_LIST_SNAPSHOT_MAX_ITEMS,
  );
  if (!items.length) return;

  const html = items
    .map((item) => {
      const clone = item.cloneNode(true);
      for (const avatar of clone.querySelectorAll(".messages-chat-avatar[data-avatar-path]")) {
        avatar.textContent = "";
        avatar.removeAttribute("data-avatar-hydrated");
        avatar.classList.remove("messages-chat-avatar--logo");
        avatar.classList.add("messages-chat-avatar--loading");
      }
      return clone.outerHTML;
    })
    .join("");

  try {
    localStorage.setItem(CHAT_LIST_SNAPSHOT_KEY, JSON.stringify({ uid, html }));
  } catch {
    /* переполнение квоты — снимок не обязателен */
  }
}

function buildDmUnreadByPeer(unreadRows) {
  const dmUnreadByPeer = new Map();
  for (const row of unreadRows || []) {
    if (isMessageDeleted(row)) continue;
    const peerId = String(row.sender_id || "");
    if (!peerId) continue;
    dmUnreadByPeer.set(peerId, (dmUnreadByPeer.get(peerId) || 0) + 1);
  }
  return dmUnreadByPeer;
}

function paintChatListEntries(
  list,
  rows,
  unreadRows,
  groupChats,
  lastGroupMessages,
  groupUnreadByChat,
  groupReceiptsByChat,
  { announce = false, groupMessagesPending = false, lastGroupOutgoingMessages = null, enrich = true } = {},
) {
  const uid = getCurrentUserId();
  const dmUnreadByPeer = buildDmUnreadByPeer(unreadRows);
  const peerInfo = buildPeerInfoMap(rows, unreadRows, uid);
  const entries = buildChatListEntries(
    peerInfo,
    rows,
    groupChats,
    lastGroupMessages,
    groupUnreadByChat,
    dmUnreadByPeer,
    { groupMessagesPending, lastGroupOutgoingMessages },
  );
  renderChatListEntries(list, entries, groupReceiptsByChat, { announce, enrich });
}

function renderChatListEntries(list, entries, groupReceiptsByChat, { announce = false, enrich = true } = {}) {
  const receiptSignature = groupReceiptsByChat
    ? [...groupReceiptsByChat].map(([chatId, receipts]) => `${chatId}:${JSON.stringify([...receipts])}`).join(";")
    : "pending";
  const signature = `${buildChatListSignature(entries)}|${receiptSignature}`;
  list.dataset.chatListFull = "1";
  delete list.dataset.chatListFromSnapshot;
  const changed = list.dataset.chatListSig !== signature;
  list.dataset.chatListSig = signature;
  if (changed) syncChatListDom(list, entries, groupReceiptsByChat);
  if (enrich) {
    void hydrateGroupAvatars(list);
    void preloadChatListAvatarsForEntries(entries);
  }
  if (announce) document.dispatchEvent(new CustomEvent("chat-list-painted"));
  // Не сохраняем промежуточное «Загрузка…» вместо настоящего превью.
  if (enrich && !entries.some((entry) => entry.lastPending)) saveChatListSnapshot(list);
}

async function enrichChatList(list, rows, unreadRows, groupChats, isCurrent, firstPaint) {
  const chatIds = groupChats.map((chat) => chat.id);
  const { lastByChat } = await fetchLastGroupMessagesByChat(chatIds);
  if (!isCurrent()) return;

  // Update previews even if receipt or unread requests are still pending.
  if (firstPaint) {
    paintChatListEntries(list, rows, unreadRows, groupChats, lastByChat, new Map(), new Map(), {
      groupMessagesPending: true,
    });
  }

  const uid = getCurrentUserId();
  const [receipts, outgoing] = await Promise.all([
    fetchGroupMemberReceiptsByChat(chatIds),
    fetchLastOutgoingGroupMessagesByChat(chatIds, uid),
  ]);
  if (!isCurrent()) return;
  const lastReadByChat = ownReadsFromGroupReceipts(receipts, uid);
  const unread = await fetchGroupUnreadCounts(chatIds, uid, lastReadByChat);
  if (!isCurrent()) return;
  paintChatListEntries(list, rows, unreadRows, groupChats, lastByChat, unread, receipts, {
    groupMessagesPending: true,
    lastGroupOutgoingMessages: outgoing,
    announce: !firstPaint,
  });
  void refreshMessagesUnreadBadge();
}

function showChatListLoadError(list, msg, error) {
  console.error("Ошибка загрузки сообщений:", error);
  if (msg) {
    msg.textContent = "Не удалось загрузить список чатов. Попробуйте ещё раз.";
    msg.classList.add("messages-page-message--error");
  }
  list.innerHTML = "";
  list.removeAttribute("data-chat-list-sig");
  delete list.dataset.chatListFull;
}

function cancelDialogPrefetch() {
  dialogPrefetch?.controller.abort();
  dialogPrefetch = null;
}

function trackDialogHistory(source, read) {
  const timing = { source, requestedAt: performance.now(), receivedAt: null };
  const rows = read().finally(() => { timing.receivedAt = performance.now(); });
  return { timing, rows };
}

function scheduleDialogPrefetch(peerId, isCurrent) {
  if (!peerId || dialogPrefetchStarted) return;
  void Promise.resolve(window.__appStartup?.ready).then(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (dialogPrefetchStarted || !isCurrent() || !isMessagesSectionActive() ||
          !isDocumentVisible() || navigator.connection?.saveData) return;
      dialogPrefetchStarted = true;
      const controller = new AbortController();
      const uid = getCurrentUserId();
      const pack = trackDialogHistory("prefetch", () => {
        const options = { signal: controller.signal };
        return isGroupChat(peerId)
          ? fetchGroupMessages(parseGroupId(peerId), options)
          : fetchPeerMessages(peerId, options);
      });
      const entry = { ...pack, uid, peerId, controller };
      entry.rows = pack.rows.catch((error) => ({ rows: [], error }));
      dialogPrefetch = entry;
      void entry.rows.then(({ error }) => {
        if (dialogPrefetch !== entry) return;
        if (error) cancelDialogPrefetch();
        else window.setTimeout(() => {
          if (dialogPrefetch === entry) cancelDialogPrefetch();
        }, DIALOG_PREFETCH_FRESH_MS);
      });
    }));
  });
}

function takeDialogPrefetch(peerId) {
  const entry = dialogPrefetch;
  if (!entry) return null;
  if (entry.uid !== getCurrentUserId() || entry.peerId !== peerId ||
      (entry.timing.receivedAt != null && performance.now() - entry.timing.receivedAt >= DIALOG_PREFETCH_FRESH_MS)) {
    cancelDialogPrefetch();
    return null;
  }
  dialogPrefetch = null;
  return entry;
}

function renderChatSummary(list, summary, isCurrent) {
  const groups = summary.dialogs.filter((row) => row.kind === "group").map((row) => mapGroupChatRow(row.group_chat));
  groupChatsById = new Map(groups.map((chat) => [chat.id, chat]));
  const entries = summary.dialogs.map((row) => {
    const last = row.last_message;
    const group = row.group_chat ? groupChatsById.get(String(row.group_chat.id)) : null;
    const email = group ? "" : (last?.sender_id === getCurrentUserId() ? last?.recipient_email : last?.sender_email) || "";
    return {
      peerId: row.peer_id,
      kind: row.kind,
      name: group?.name || displayNameByEmail(email) || "—",
      email,
      avatarStoragePath: group?.avatarStoragePath,
      memberIds: group?.memberIds,
      unreadCount: row.unread_count,
      last,
      lastOutgoing: row.last_outgoing,
      sortAt: last?.created_at || group?.created_at || "",
    };
  });
  renderChatListEntries(list, entries, null, { announce: true, enrich: false });
  scheduleDialogPrefetch(entries.find((entry) => entry.last)?.peerId, isCurrent);
  paintMessagesNavBadge(summary.unread_count);
  void setAppUnreadBadgeCount(summary.unread_count);

  void Promise.resolve(window.__appStartup?.ready).then(async () => {
    if (!isCurrent()) return;
    const ids = groups.map((group) => group.id);
    const [receipts, outgoing] = await Promise.all([
      fetchGroupMemberReceiptsByChat(ids),
      fetchLastOutgoingGroupMessagesByChat(ids, getCurrentUserId()),
    ]);
    if (!isCurrent()) return;
    for (const entry of entries) {
      if (entry.kind === "group") entry.lastOutgoing = outgoing.get(parseGroupId(entry.peerId));
    }
    renderChatListEntries(list, entries, receipts);
  }).catch((error) => console.warn("Фоновое обновление чатов:", error));
}

async function loadChatListOnce() {
  const list = document.getElementById("messagesChatList");
  const msg = document.getElementById("messagesChatListMessage");
  if (!list) return true;
  const uid = getCurrentUserId();
  if (!uid) return true;
  const gen = ++loadChatListGeneration;
  const isCurrent = () => gen === loadChatListGeneration && messagesView === "list" && getCurrentUserId() === uid;

  if (msg) {
    msg.textContent = list.querySelector(".messages-chat-item") ? "" : "Загрузка чатов…";
    msg.classList.remove("messages-page-message--error");
  }

  let summary;
  try {
    summary = await readChatSummary({ boot: takeChatSummaryBoot(uid) });
  } catch (error) {
    if (isCurrent() && !list.querySelector(".messages-chat-item")) showChatListLoadError(list, msg, error);
    else console.warn("Не удалось обновить список чатов:", error);
    return false;
  }
  if (!isCurrent()) return true;
  if (summary) {
    renderChatSummary(list, summary, isCurrent);
    if (msg) msg.textContent = summary.dialogs.length ? "" : "Нет чатов";
    return true;
  }

  const [dmPack, unreadPack, groupPack] = await Promise.all([
    fetchRecentUserMessagesForChatList(),
    fetchUnreadIncomingDmMeta(),
    fetchMyGroupChats(),
  ]);
  if (!isCurrent()) return true;

  const error = dmPack.error || unreadPack.error || groupPack.error;
  if (error) {
    if (!list.querySelector(".messages-chat-item")) showChatListLoadError(list, msg, error);
    else console.warn("Не удалось обновить список чатов:", error);
    return false;
  }

  const firstPaint = !list.dataset.chatListFull;
  if (firstPaint) {
    paintChatListEntries(list, dmPack.rows, unreadPack.rows, groupPack.chats, new Map(), new Map(), new Map(), {
      announce: true,
      groupMessagesPending: true,
      enrich: false,
    });
  }
  const enrich = async () => {
    if (!isCurrent()) return;
    await enrichChatList(list, dmPack.rows, unreadPack.rows, groupPack.chats, isCurrent, firstPaint);
    if (isCurrent() && msg) msg.textContent = list.querySelector(".messages-chat-item") ? "" : "Нет чатов";
  };
  if (firstPaint) {
    if (msg) msg.textContent = list.querySelector(".messages-chat-item") ? "" : "Нет чатов";
    void Promise.resolve(window.__appStartup?.ready).then(enrich)
      .catch((error) => console.warn("Фоновое обновление чатов:", error));
  } else {
    await enrich();
  }
  return true;
}

/** Один сетевой проход списка за раз: при медленной БД polling не создаёт лавину запросов. */
export function loadChatList() {
  if (chatListLoadPromise) return chatListLoadPromise;
  const current = loadChatListOnce().catch((error) => {
    console.warn("Ошибка обновления списка чатов:", error);
    return false;
  });
  chatListLoadPromise = current;
  return current.finally(() => {
    if (chatListLoadPromise === current) chatListLoadPromise = null;
  });
}

function setMessagesView(view) {
  messagesView = view;
  const listView = document.getElementById("messagesChatListView");
  const dialogView = document.getElementById("messagesDialogView");
  if (listView) listView.hidden = view !== "list";
  if (dialogView) dialogView.hidden = view !== "dialog";
  document.getElementById("section-messages")?.classList.toggle("messages-section--dialog", view === "dialog");
}

function syncComposerForActivePeer() {
  const input = document.getElementById("messagesComposerInput");
  const bot = String(activePeerId) === FINANCE_DIRECTOR_ID;
  document.getElementById("messagesDialogView")?.classList.toggle("messages-dialog-view--system", bot);
  composerRecipients.clear();
  clearPendingChatPhoto();
  closeAttachPhotoMenu();

  if (isPeerChat()) {
    const users = usersCache || [];
    const peer = users.find((u) => String(u.id) === String(activePeerId));
    if (peer) {
      composerRecipients.set(peer.id, { id: peer.id, email: peer.email });
    }
    if (input) input.placeholder = "Сообщение…";
  } else if (isGroupChat()) {
    if (input) input.placeholder = "Сообщение в группу…";
  } else if (input) {
    input.placeholder = "Новое сообщение…";
  }
  hideSuggestions();
}

function groupMemberHeaderNames(memberIds) {
  const uid = getCurrentUserId();
  const users = usersCache || [];
  return (memberIds || [])
    .map(String)
    .filter((id) => id && id !== String(uid))
    .map((id) => {
      const user = users.find((u) => String(u.id) === id);
      return displayNameByEmail(user?.email) || "";
    })
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, "ru"));
}

function updateDialogHeader() {
  const title = document.getElementById("messagesDialogTitle");
  const subtitle = document.getElementById("messagesDialogSubtitle");
  const editBtn = document.getElementById("messagesEditGroupBtn");
  if (!title) return;

  if (subtitle) {
    subtitle.textContent = "";
    subtitle.hidden = true;
  }

  if (isGroupChat()) {
    const groupId = parseGroupId();
    const chat = groupId ? groupChatsById.get(groupId) : null;
    const names = groupMemberHeaderNames(chat?.memberIds);
    title.textContent = names.length ? names.join(", ") : "Чат";
    if (editBtn) editBtn.hidden = false;
    return;
  }

  if (editBtn) editBtn.hidden = true;

  if (String(activePeerId) === FINANCE_DIRECTOR_ID) {
    title.textContent = "Финансовый директор";
    if (subtitle) {
      subtitle.textContent = "Автоматические сообщения по расчётам";
      subtitle.hidden = false;
    }
    return;
  }

  const users = usersCache || [];
  const peer = users.find((u) => String(u.id) === String(activePeerId));
  title.textContent = peer ? displayNameByEmail(peer.email) || "Чат" : "Чат";
}

function chatListItemName(peerId) {
  const list = document.getElementById("messagesChatList");
  if (!list || !peerId) return "";
  const safe = String(peerId).replace(/"/g, "");
  const nameEl = list.querySelector(
    `.messages-chat-item[data-peer-id="${safe}"] .messages-chat-item-name`,
  );
  return (nameEl?.textContent || "").trim();
}

function isMessagesFeedForPeer(peerId = activePeerId) {
  const feed = document.getElementById("messagesFeed");
  if (!feed || !peerId) return false;
  return !shouldResetDialogFeed(feed.dataset.peerId, peerId);
}

function isCurrentDialogLoad(gen, peerAtStart) {
  return (
    gen === loadMessagesGeneration &&
    messagesView === "dialog" &&
    String(activePeerId || "") === String(peerAtStart || "") &&
    isMessagesFeedForPeer(peerAtStart)
  );
}

function resetComposerDraft() {
  const input = document.getElementById("messagesComposerInput");
  if (!input) return;
  input.value = "";
  resizeMessagesComposerInput(input);
}

function resetMessagesFeedDom(peerId = null) {
  const feed = document.getElementById("messagesFeed");
  if (feed) {
    feed.innerHTML = peerId ? `<p class="messages-empty">Загрузка…</p>` : "";
    if (peerId) feed.dataset.peerId = String(peerId);
    else delete feed.dataset.peerId;
    feed.scrollTop = 0;
  }
  const msg = document.getElementById("messagesPageMessage");
  if (msg) {
    msg.textContent = "";
    msg.classList.remove("messages-page-message--error");
  }
}

function applyDialogHeaderPlaceholder(peerId) {
  const title = document.getElementById("messagesDialogTitle");
  const subtitle = document.getElementById("messagesDialogSubtitle");
  const editBtn = document.getElementById("messagesEditGroupBtn");
  if (title) title.textContent = chatListItemName(peerId) || "Чат";
  if (subtitle) {
    subtitle.textContent = "";
    subtitle.hidden = true;
  }
  if (editBtn) editBtn.hidden = !isGroupChat(peerId);
}

/**
 * Если в ленте ещё чужой диалог — сразу очищаем DOM, не дожидаясь fetch.
 * Иначе при входе в другой чат 1–2 секунды видна предыдущая переписка.
 */
function prepareMessagesDialogForPeer(peerId, { forceReset = false } = {}) {
  const feed = document.getElementById("messagesFeed");
  const switchingChat = forceReset || shouldResetDialogFeed(feed?.dataset.peerId, peerId);
  if (!switchingChat) {
    if (feed) feed.dataset.peerId = String(peerId);
    return false;
  }
  loadMessagesGeneration += 1;
  cancelReadScope("dialog");
  stopMessagesFeedBottomPin();
  lastFeedMessageAt = null;
  clearComposerContext();
  hideMessageActionMenu();
  clearFeedMessageCache();
  resetComposerDraft();
  resetMessagesFeedDom(peerId);
  applyDialogHeaderPlaceholder(peerId);
  return true;
}

export function showMessagesChatList() {
  cancelReadScope("dialog");
  invalidateMessagesPoll();
  activePeerId = null;
  lastFeedMessageAt = null;
  loadMessagesGeneration += 1;
  stopMessagesFeedBottomPin();
  clearComposerContext();
  hideMessageActionMenu();
  clearFeedMessageCache();
  setMessagesView("list");
  syncChatPeerInUrl(null);
  stopMessagesFeedPolling();
  startChatListPolling();
  reportChatVisibilityToSw();
  return loadChatList();
}

export async function openMessagesDialog(peerId, { restored = false, messageId = null } = {}) {
  if (!peerId) return;
  if (!restored && String(peerId) === FINANCE_DIRECTOR_ID && String(activePeerId) !== FINANCE_DIRECTOR_ID) {
    playFinanceChime();
  }
  const routeStart = restored && window.__appStartup?.pending
    ? performance.getEntriesByType("navigation")[0]?.startTime
    : null;
  const openedAt = routeStart ?? performance.now();
  const targetMessageId = Number(messageId || (restored ? new URLSearchParams(window.location.search).get("message") : null));
  const targeted = Number.isSafeInteger(targetMessageId) && targetMessageId > 0;
  const prefetched = targeted ? null : takeDialogPrefetch(peerId);
  loadChatListGeneration += 1;
  chatListLoadPromise = null;
  invalidateMessagesPoll();
  cancelReadScope("dialog-history");
  dialogHistoryLoading = false;
  dialogHistoryExhausted = false;
  dialogHistoryOldestId = null;
  dialogHistoryPeerId = String(peerId);
  // Повторное открытие того же peer тоже начинает с чистой ленты: сохранённый
  // iOS DOM не должен оставаться на экране, если новый запрос завис или упал.
  prepareMessagesDialogForPeer(peerId, { forceReset: true });
  activePeerId = peerId;
  lastFeedMessageAt = null;
  clearComposerContext();
  hideMessageActionMenu();
  clearFeedMessageCache();
  setMessagesView("dialog");
  syncChatPeerInUrl(peerId);
  stopChatListPolling();
  stopMessagesFeedPolling();
  clearChatListUnreadForPeer(peerId);
  void closeNotificationsForConversation(peerId);
  reportChatVisibilityToSw();
  const peerAtStart = peerId;
  const boot = window.__chatDialogPreviewBoot;
  delete window.__chatDialogPreviewBoot;
  const early = boot?.peerId === peerId && String(boot.uid) === String(getCurrentUserId()) ? boot : null;
  const initialHistory = !targeted && early ? { rows: early.dialog, timing: early.timing } : prefetched;
  syncComposerForActivePeer();

  const firstPage = loadMessages({ forceBottom: !targeted, initialHistory, openedAt,
    targetMessageId: targeted ? targetMessageId : null });
  const directoryPromise = loadUsersDirectory();
  const groupMetaPromise =
    isGroupChat() && groupChatsById.size === 0 ? fetchMyGroupChats() : Promise.resolve(null);
  void Promise.all([directoryPromise, groupMetaPromise]).then(() => {
    if (activePeerId !== peerAtStart || messagesView !== "dialog") return;
    updateDialogHeader();
    syncComposerForActivePeer();
    if (isGroupChat()) applyGroupOutgoingReceiptsToFeed();
  }).catch((error) => console.warn("Фоновая загрузка данных диалога:", error));
  const initialLoadOk = await firstPage;
  if (activePeerId !== peerAtStart || messagesView !== "dialog") return;
  startMessagesFeedPolling();
  reportChatVisibilityToSw();
  return initialLoadOk;
}

export async function loadMessages({ forceBottom = false, initialHistory = null, openedAt = null, afterSend = false, retry = true, targetMessageId = null } = {}) {
  const feed = document.getElementById("messagesFeed");
  const msg = document.getElementById("messagesPageMessage");
  if (!feed) return;

  const uid = getCurrentUserId();
  if (!uid) return;

  if (messagesView !== "dialog" || !activePeerId) return;

  const gen = ++loadMessagesGeneration;
  const scope = beginReadScope("dialog");
  const peerAtStart = activePeerId;
  if (!feed.dataset.peerId) feed.dataset.peerId = String(peerAtStart);

  if (msg) {
    msg.textContent = "";
    msg.classList.remove("messages-page-message--error");
  }

  async function fetchDialogRows({ since = null, beforeId = null, limit = DIALOG_INITIAL_MESSAGE_LIMIT } = {}) {
    if (isGroupChat(peerAtStart)) {
      return fetchGroupMessages(parseGroupId(peerAtStart), { sinceIso: since, beforeId, limit, signal: scope.signal });
    }
    return fetchPeerMessages(peerAtStart, { sinceIso: since, beforeId, limit, signal: scope.signal });
  }

  async function renderDialogRows(rows, { markRead = true } = {}) {
    if (!isCurrentDialogLoad(gen, peerAtStart)) return;

    lastFeedMessageAt = rows.length ? rows[rows.length - 1].created_at : null;

    clearFeedMessageCache();
    rememberFeedMessages(rows);

    const visibleRows = rows.filter((row) => !isMessageDeleted(row));
    const emptyText = isGroupChat()
      ? "Пока нет сообщений в этом групповом чате. Напишите первое."
      : "Пока нет сообщений в этой переписке. Напишите первое.";

    const stickBottom =
      forceBottom || isFeedAtBottom(feed, 80) || !feed.querySelector("[data-message-id]");
    feed.dataset.peerId = String(peerAtStart);
    feed.innerHTML = visibleRows.length
      ? visibleRows.map(renderMessageItem).join("")
      : `<p class="messages-empty">${emptyText}</p>`;

    if (targetMessageId && feed.querySelector(`[data-message-id="${targetMessageId}"]`)) {
      const focusTarget = () => {
        if (!isCurrentDialogLoad(gen, peerAtStart)) return;
        feed.querySelector(`[data-message-id="${targetMessageId}"]`)?.scrollIntoView({ block: "center" });
      };
      requestAnimationFrame(() => requestAnimationFrame(focusTarget));
    } else if (forceBottom) startMessagesFeedBottomPin(feed, peerAtStart);
    else if (stickBottom) scrollMessagesFeedToBottom(feed);
    // Фото, задачи, реакции и групповые квитанции обогащают уже видимую ленту.
    // Ни один из этих запросов не участвует в time-to-first-message.
    void hydrateMessageAttachments(feed);
    void import("./message-task-links.js")
      .then((m) => m.refreshActiveTaskMessageRefs())
      .catch((error) => console.warn("Фоновая загрузка связей задач:", error));

    if (isGroupChat()) {
      const groupId = parseGroupId();
      if (groupId) {
        void loadActiveGroupReceipts(groupId)
          .then(() => {
            if (isCurrentDialogLoad(gen, peerAtStart)) applyGroupOutgoingReceiptsToFeed();
          })
          .catch((error) => console.warn("Фоновая загрузка статусов группы:", error));
      }
    }

    const messageKind = isGroupChat() ? "group" : "user";
    const ids = visibleRows.map((row) => row.id).filter((id) => id != null);
    if (ids.length) void loadAndApplyReactions(messageKind, ids);

    if (markRead) {
      void markActiveConversationRead()
        .then(() => refreshMessagesUnreadBadge())
        .catch((error) => console.warn("Фоновая отметка прочитанности:", error));
    }
  }

  // Фаза 1: последние сообщения независимо от даты. Так старый диалог не показывает
  // ложное «нет сообщений» до фоновой догрузки, а LIMIT сохраняет быстрый ответ.
  let timing = initialHistory?.timing;
  let fast;
  const cancelPrefetch = () => initialHistory?.controller?.abort();
  scope.signal.addEventListener("abort", cancelPrefetch, { once: true });
  try {
    if (initialHistory) fast = await initialHistory.rows;
    if (!scope.current() || !isCurrentDialogLoad(gen, peerAtStart)) return;
    if (!fast || fast.error) {
      const request = trackDialogHistory("open", () => fetchDialogRows({
        limit: DIALOG_INITIAL_MESSAGE_LIMIT,
        beforeId: targetMessageId ? targetMessageId + 1 : null,
      }));
      timing = request.timing;
      fast = await request.rows;
    }
  } catch (error) {
    fast = { rows: [], error };
  } finally {
    scope.signal.removeEventListener("abort", cancelPrefetch);
  }
  if (!scope.current() || !isCurrentDialogLoad(gen, peerAtStart)) return;

  if (fast.error) {
    console.error("Ошибка загрузки сообщений:", fast.error);
    if (msg) {
      msg.textContent = afterSend
        ? "Сообщение отправлено. Не удалось обновить переписку."
        : "Не удалось загрузить переписку.";
      msg.classList.add("messages-page-message--error");
    }
    if (retry) {
      window.setTimeout(() => {
        if (scope.current() && isCurrentDialogLoad(gen, peerAtStart)) {
          void loadMessages({ forceBottom, openedAt, afterSend, retry: false, targetMessageId });
        }
      }, 1000);
    }
    return false;
  }

  await renderDialogRows(fast.rows, { markRead: true });
  if (openedAt != null && timing && window.__ordersPerf?.recordChatOpen) {
    void Promise.resolve(window.__appStartup?.ready).then(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!scope.current() || !isCurrentDialogLoad(gen, peerAtStart) || !isDocumentVisible()) return;
        window.__ordersPerf.recordChatOpen({
          kind: isGroupChat(peerAtStart) ? "group" : "personal",
          openedAt, ...timing, paintedAt: performance.now(), empty: fast.rows.length === 0,
        });
      }));
    });
  }
  dialogHistoryPeerId = String(peerAtStart);
  dialogHistoryOldestId = fast.rows[0]?.id ?? null;
  dialogHistoryExhausted = fast.rows.length < DIALOG_INITIAL_MESSAGE_LIMIT;
  loadHistoryIfFeedFits(feed, peerAtStart);
  return true;
}

function loadHistoryIfFeedFits(feed, peerId) {
  if (dialogHistoryExhausted) return;
  requestAnimationFrame(() => {
    if (activePeerId === peerId && isMessagesSectionActive() &&
        feed.clientHeight > 0 && feed.scrollHeight <= feed.clientHeight) {
      void loadOlderMessagesPage();
    }
  });
}

async function loadOlderMessagesPage() {
  if (
    dialogHistoryLoading ||
    dialogHistoryExhausted ||
    dialogHistoryOldestId == null ||
    messagesView !== "dialog" ||
    !activePeerId ||
    String(dialogHistoryPeerId || "") !== String(activePeerId)
  ) return;

  dialogHistoryLoading = true;
  const peerAtStart = activePeerId;
  const beforeId = dialogHistoryOldestId;
  const scope = beginReadScope("dialog-history");
  try {
    const page = isGroupChat(peerAtStart)
      ? await fetchGroupMessages(parseGroupId(peerAtStart), {
        beforeId,
        limit: DIALOG_HISTORY_PAGE_SIZE,
        signal: scope.signal,
      })
      : await fetchPeerMessages(peerAtStart, {
        beforeId,
        limit: DIALOG_HISTORY_PAGE_SIZE,
        signal: scope.signal,
      });
    if (
      !scope.current() ||
      page.error ||
      messagesView !== "dialog" ||
      String(activePeerId || "") !== String(peerAtStart)
    ) return;

    if (!page.rows.length) {
      dialogHistoryExhausted = true;
      return;
    }
    prependOlderMessagesToFeed(page.rows);
    dialogHistoryOldestId = page.rows[0]?.id ?? dialogHistoryOldestId;
    dialogHistoryExhausted = page.rows.length < DIALOG_HISTORY_PAGE_SIZE;
    const feed = document.getElementById("messagesFeed");
    if (feed) loadHistoryIfFeedFits(feed, peerAtStart);
  } catch (error) {
    if (error?.name !== "AbortError") console.warn("Не удалось догрузить историю сообщений:", error);
  } finally {
    dialogHistoryLoading = false;
  }
}

export function onMessagesSectionEnter(opts = {}) {
  initMessagesSection();
  const peerFromUrl = opts.restoreFromUrl ? getChatPeerFromUrl() : null;
  const ready = peerFromUrl ? openMessagesDialog(peerFromUrl, { restored: true }) : showMessagesChatList();
  void ready.then(async () => {
    await window.__appStartup?.ready;
    startUnreadPolling({ refreshNow: false });
    initMessagesLiveSync();
    if (isMessagesSectionActive()) void acknowledgeIncomingDelivered();
  }).catch(console.warn);
  return ready;
}

function getFeedMessageIds() {
  const feed = document.getElementById("messagesFeed");
  if (!feed) return new Set();
  return new Set(
    [...feed.querySelectorAll("[data-message-id]")]
      .map((el) => el.getAttribute("data-message-id"))
      .filter(Boolean),
  );
}

function isFeedAtBottom(feed, threshold = 48) {
  return feed.scrollHeight - feed.scrollTop - feed.clientHeight <= threshold;
}

function stopMessagesFeedBottomPin() {
  const pin = messagesFeedBottomPin;
  if (!pin) return;
  messagesFeedBottomPin = null;
  clearTimeout(pin.timeoutId);
  pin.mutationObserver?.disconnect();
  pin.resizeObserver?.disconnect();
  for (const [target, type, listener, options] of pin.listeners) {
    target.removeEventListener(type, listener, options);
  }
}

/**
 * При открытии диалога его высота меняется ещё несколько раз: приходят реакции,
 * статусы группы, подсветка задач, заканчивается раскладка шрифтов и фото.
 * До первого действия пользователя удерживаем последнее сообщение в поле зрения.
 */
function startMessagesFeedBottomPin(feed, peerId) {
  stopMessagesFeedBottomPin();
  if (!feed) return;

  const pin = {
    feed,
    peerId: String(peerId || ""),
    frameId: 0,
    timeoutId: 0,
    listeners: [],
    mutationObserver: null,
    resizeObserver: null,
  };
  messagesFeedBottomPin = pin;

  const isCurrent = () =>
    messagesFeedBottomPin === pin &&
    messagesView === "dialog" &&
    String(activePeerId || "") === pin.peerId &&
    isMessagesFeedForPeer(pin.peerId);
  const pinNow = () => {
    if (!isCurrent()) return;
    feed.scrollTop = feed.scrollHeight;
  };
  const schedulePin = () => {
    if (!isCurrent() || pin.frameId) return;
    pin.frameId = requestAnimationFrame(() => {
      pin.frameId = 0;
      pinNow();
    });
  };
  const cancelOnUserAction = () => stopMessagesFeedBottomPin();
  const addCancelListener = (target, type, options = false) => {
    target.addEventListener(type, cancelOnUserAction, options);
    pin.listeners.push([target, type, cancelOnUserAction, options]);
  };

  addCancelListener(feed, "wheel", { passive: true });
  addCancelListener(feed, "touchstart", { passive: true });
  addCancelListener(feed, "pointerdown", { passive: true });
  const cancelOnScrollKey = (event) => {
    if (["ArrowUp", "PageUp", "Home"].includes(event.key)) cancelOnUserAction();
  };
  window.addEventListener("keydown", cancelOnScrollKey);
  pin.listeners.push([window, "keydown", cancelOnScrollKey, false]);

  pin.mutationObserver = new MutationObserver(schedulePin);
  pin.mutationObserver.observe(feed, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "hidden", "style"],
  });

  if (typeof ResizeObserver === "function") {
    pin.resizeObserver = new ResizeObserver(schedulePin);
    pin.resizeObserver.observe(feed);
    for (const item of feed.querySelectorAll(".message-item")) {
      pin.resizeObserver.observe(item);
    }
  }

  document.fonts?.ready?.then(schedulePin).catch(() => {});
  pin.timeoutId = setTimeout(() => {
    if (isCurrent()) pinNow();
    stopMessagesFeedBottomPin();
  }, 8000);
  pinNow();
  requestAnimationFrame(() => {
    pinNow();
    requestAnimationFrame(pinNow);
  });
}

/** Прокрутка к последнему сообщению с учётом отложенной раскладки flex/картинок. */
function scrollMessagesFeedToBottom(feed) {
  if (!feed) return;
  const pin = () => {
    feed.scrollTop = feed.scrollHeight;
  };
  pin();
  requestAnimationFrame(() => {
    pin();
    requestAnimationFrame(pin);
  });
}

/**
 * Вставляет более старые сообщения сверху, сохраняя визуальную позицию ленты.
 * Нельзя заново делать innerHTML всего диалога — иначе фото перезагружаются и лента мигает.
 */
function prependOlderMessagesToFeed(rows) {
  const feed = document.getElementById("messagesFeed");
  if (!feed || !rows?.length) return;
  if (!isMessagesFeedForPeer()) return;

  const existingIds = getFeedMessageIds();
  const olderRows = rows.filter(
    (row) => !isMessageDeleted(row) && !existingIds.has(String(row.id)),
  );
  if (!olderRows.length) return;

  // rows приходят ascending (старые → новые); для prepend нужен тот же порядок.
  const html = olderRows.map(renderMessageItem).join("");
  if (!html) return;

  rememberFeedMessages(olderRows);

  const prevHeight = feed.scrollHeight;
  const prevTop = feed.scrollTop;
  feed.insertAdjacentHTML("afterbegin", html);
  feed.scrollTop = prevTop + (feed.scrollHeight - prevHeight);

  void hydrateMessageAttachments(feed);
  const messageKind = isGroupChat() ? "group" : "user";
  void loadAndApplyReactions(
    messageKind,
    olderRows.map((row) => row.id).filter((id) => id != null),
  );
}

function appendMessagesToFeed(rows) {
  const feed = document.getElementById("messagesFeed");
  if (!feed || !rows.length) return;
  if (!isMessagesFeedForPeer()) return;

  const uid = getCurrentUserId();
  const groupId = isGroupChat() ? parseGroupId() : null;
  const scoped = groupId
    ? rows.filter((row) => row.chat_id == null || String(row.chat_id) === String(groupId))
    : rows.filter((row) => messageBelongsToPeer(row, activePeerId, uid));
  if (!scoped.length) return;

  rememberFeedMessages(scoped);

  const existingIds = getFeedMessageIds();
  const newRows = scoped.filter(
    (row) => !isMessageDeleted(row) && !existingIds.has(String(row.id)),
  );
  if (!newRows.length) return;

  const atBottom = isFeedAtBottom(feed);
  feed.querySelector(".messages-empty")?.remove();

  const wrapper = document.createElement("div");
  wrapper.innerHTML = newRows.map(renderMessageItem).join("");
  while (wrapper.firstChild) {
    feed.appendChild(wrapper.firstChild);
  }

  for (const row of newRows) {
    if (!lastFeedMessageAt || row.created_at > lastFeedMessageAt) {
      lastFeedMessageAt = row.created_at;
    }
  }
  if (atBottom) {
    scrollMessagesFeedToBottom(feed);
  }
  void hydrateMessageAttachments(feed);
  const messageKind = isGroupChat() ? "group" : "user";
  void loadAndApplyReactions(
    messageKind,
    newRows.map((row) => row.id).filter((id) => id != null),
  );
}

async function syncOutgoingReadStatus() {
  const feed = document.getElementById("messagesFeed");
  const uid = getCurrentUserId();
  if (!feed || !uid) return;

  const pendingOutEls = [
    ...feed.querySelectorAll('.message-item--out[data-message-id]:not([data-delivery-status="read"])'),
  ];
  if (!pendingOutEls.length) return;

  const ids = [...new Set(pendingOutEls.map((el) => el.getAttribute("data-message-id")).filter(Boolean))];
  if (!ids.length) return;

  const { data, error } = await supabaseClient
    .from("user_messages")
    .select(deliveredAtSupported === false ? "id, read_at" : "id, read_at, delivered_at")
    .eq("sender_id", uid)
    .in("id", ids);

  if (error) {
    if (noteDeliveredAtSupport(error) && deliveredAtSupported === false) {
      const retry = await supabaseClient
        .from("user_messages")
        .select("id, read_at")
        .eq("sender_id", uid)
        .in("id", ids);
      if (retry.error) {
        console.warn("Ошибка синхронизации статуса исходящих:", retry.error);
        return;
      }
      const byId = new Map((retry.data || []).map((row) => [String(row.id), row]));
      for (const el of pendingOutEls) {
        const id = el.getAttribute("data-message-id");
        const row = id ? byId.get(String(id)) : null;
        if (!row) continue;
        const read = Boolean(row.read_at);
        applyOutgoingStatusToElement(el, { delivered: read, read });
      }
      return;
    }
    console.warn("Ошибка синхронизации статуса исходящих:", error);
    return;
  }

  if (!error) deliveredAtSupported = deliveredAtSupported !== false;

  const byId = new Map((data || []).map((row) => [String(row.id), row]));
  for (const el of pendingOutEls) {
    const id = el.getAttribute("data-message-id");
    const row = id ? byId.get(String(id)) : null;
    if (!row) continue;
    const read = Boolean(row.read_at);
    const delivered = Boolean(row.delivered_at) || read;
    applyOutgoingStatusToElement(el, { delivered, read });
  }
}

async function pollNewMessages() {
  if (pollNewMessagesInFlight) return;
  const feed = document.getElementById("messagesFeed");
  const uid = getCurrentUserId();
  if (!feed || !uid || messagesView !== "dialog" || !activePeerId) return;
  const runId = ++pollNewMessagesRunId;
  const scope = beginReadScope("message-poll");
  pollNewMessagesInFlight = true;
  try {
    await withMessagesRequestTimeout(pollNewMessagesUnlocked(runId, scope), MESSAGE_REQUEST_TIMEOUT_MS, scope.cancel);
  } catch (error) {
    if (error?.code === "TIMEOUT") {
      console.warn("Таймаут проверки новых сообщений.");
    } else {
      console.warn("Ошибка проверки новых сообщений:", error);
    }
  } finally {
    if (runId === pollNewMessagesRunId) pollNewMessagesInFlight = false;
  }
}

async function pollNewMessagesUnlocked(runId, scope) {
  const uid = getCurrentUserId();
  if (!uid || messagesView !== "dialog" || !activePeerId) return;
  const peerAtStart = activePeerId;
  const isCurrentPoll = () =>
    scope.current() && runId === pollNewMessagesRunId &&
    activePeerId === peerAtStart &&
    messagesView === "dialog" &&
    isMessagesFeedForPeer(peerAtStart);

  // После восстановления вкладки состояние времени последнего сообщения могло
  // быть потеряно. В этом случае берём ограниченный набор последних сообщений,
  // а не всю историю по возрастанию.
  if (!lastFeedMessageAt) {
    await loadMessages({ forceBottom: true });
    return;
  }

  if (isGroupChat()) {
    const groupId = parseGroupId();
    const selectBase = "id, chat_id, sender_id, sender_email, body, created_at";
    const selectCols = withMessageActionColumns(withAttachmentColumns(selectBase));
    let query = supabaseClient
      .from("group_messages")
      .select(selectCols)
      .eq("chat_id", groupId)
      .order("created_at", { ascending: true });
    if (lastFeedMessageAt) {
      query = query.gte("created_at", lastFeedMessageAt);
    }
    let { data, error } = await query.abortSignal(scope.signal);
    if (error && noteMessageActionsSupport(error)) {
      query = supabaseClient
        .from("group_messages")
        .select(withMessageActionColumns(withAttachmentColumns(selectBase)))
        .eq("chat_id", groupId)
        .order("created_at", { ascending: true });
      if (lastFeedMessageAt) query = query.gte("created_at", lastFeedMessageAt);
      ({ data, error } = await query.abortSignal(scope.signal));
    }
    if (error && noteAttachmentDimensionSupport(error)) {
      query = supabaseClient
        .from("group_messages")
        .select(withMessageActionColumns(withAttachmentColumns(selectBase)))
        .eq("chat_id", groupId)
        .order("created_at", { ascending: true });
      if (lastFeedMessageAt) query = query.gte("created_at", lastFeedMessageAt);
      ({ data, error } = await query.abortSignal(scope.signal));
    }
    if (error && noteAttachmentSupport(error)) {
      query = supabaseClient
        .from("group_messages")
        .select(withMessageActionColumns(withAttachmentColumns(selectBase)))
        .eq("chat_id", groupId)
        .order("created_at", { ascending: true });
      if (lastFeedMessageAt) query = query.gte("created_at", lastFeedMessageAt);
      ({ data, error } = await query.abortSignal(scope.signal));
    }
    if (!isCurrentPoll()) return;
    if (error) {
      if (!noteGroupChatsSupport(error)) {
        console.warn("Ошибка проверки новых сообщений группы:", error);
      }
      await syncGroupOutgoingReceipts();
      return;
    }
    const rows = data || [];
    if (!isCurrentPoll()) {
      return;
    }
    if (rows.length) {
      appendMessagesToFeed(rows);
      if (canMarkMessagesRead()) await markActiveConversationRead();
      void refreshMessagesUnreadBadge();
    }
    await syncGroupOutgoingReceipts();
    await pollMessageReactions();
    return;
  }

  const peerFilter = `and(sender_id.eq.${uid},recipient_id.eq.${activePeerId}),and(sender_id.eq.${activePeerId},recipient_id.eq.${uid})`;
  let query = supabaseClient
    .from("user_messages")
    .select(messageSelectColumns())
    .or(peerFilter)
    .order("created_at", { ascending: true });

  if (lastFeedMessageAt) {
    query = query.gte("created_at", lastFeedMessageAt);
  }

  let { data, error } = await query.abortSignal(scope.signal);
  if (error && noteAttachmentDimensionSupport(error)) {
    let retry = supabaseClient
      .from("user_messages")
      .select(messageSelectColumns())
      .or(peerFilter)
      .order("created_at", { ascending: true });
    if (lastFeedMessageAt) retry = retry.gte("created_at", lastFeedMessageAt);
    ({ data, error } = await retry.abortSignal(scope.signal));
  }
  if (error && noteAttachmentSupport(error)) {
    let retry = supabaseClient
      .from("user_messages")
      .select(messageSelectColumns())
      .or(peerFilter)
      .order("created_at", { ascending: true });
    if (lastFeedMessageAt) retry = retry.gte("created_at", lastFeedMessageAt);
    ({ data, error } = await retry.abortSignal(scope.signal));
  }
  if (error && noteDeliveredAtSupport(error) && deliveredAtSupported === false) {
    let retry = supabaseClient
      .from("user_messages")
      .select(messageSelectColumns())
      .or(peerFilter)
      .order("created_at", { ascending: true });
    if (lastFeedMessageAt) retry = retry.gte("created_at", lastFeedMessageAt);
    ({ data, error } = await retry.abortSignal(scope.signal));
  } else if (!error) {
    deliveredAtSupported = deliveredAtSupported !== false;
  }

  if (!isCurrentPoll()) return;
  if (error) {
    console.warn("Ошибка проверки новых сообщений:", error);
    await syncOutgoingReadStatus();
    return;
  }

  const rows = data || [];
  if (!isCurrentPoll()) {
    return;
  }
  if (rows.length) {
    appendMessagesToFeed(rows);
    if (canMarkMessagesRead()) await markActiveConversationRead();
    void refreshMessagesUnreadBadge();
  }

  await syncOutgoingReadStatus();
  await pollMessageReactions();
}

export function startMessagesFeedPolling() {
  stopMessagesFeedPolling();
  if (messagesView !== "dialog") return;
  if (!isDocumentVisible()) return;
  const ms = messagesRealtimeActive ? FEED_POLL_REALTIME_MS : FEED_POLL_MS;
  feedPollTimer = window.setInterval(() => {
    void pollNewMessages();
  }, ms);
}

export function stopMessagesFeedPolling() {
  if (feedPollTimer) {
    window.clearInterval(feedPollTimer);
    feedPollTimer = null;
  }
}

function startChatListPolling() {
  stopChatListPolling();
  if (messagesView !== "list") return;
  if (!isDocumentVisible()) return;
  chatListPollFailures = 0;
  scheduleNextChatListPoll();
}

function scheduleNextChatListPoll() {
  if (chatListPollTimer || messagesView !== "list" || !isDocumentVisible()) return;
  const baseMs = messagesRealtimeActive ? CHAT_LIST_POLL_REALTIME_MS : CHAT_LIST_POLL_MS;
  const delayMs = Math.min(baseMs * 2 ** chatListPollFailures, POLL_BACKOFF_MAX_MS);
  chatListPollTimer = window.setTimeout(async () => {
    chatListPollTimer = null;
    if (messagesView !== "list" || !isDocumentVisible()) return;
    const ok = await loadChatList();
    chatListPollFailures = ok === false ? Math.min(chatListPollFailures + 1, 4) : 0;
    scheduleNextChatListPoll();
  }, delayMs);
}

function stopChatListPolling() {
  if (chatListPollTimer) {
    window.clearTimeout(chatListPollTimer);
    chatListPollTimer = null;
  }
}

export function stopMessagesPolling() {
  cancelDialogPrefetch();
  loadChatListGeneration += 1;
  chatListLoadPromise = null;
  invalidateMessagesPoll();
  cancelReadScope("dialog");
  stopMessagesFeedPolling();
  stopChatListPolling();
}

function restartVisiblePolling() {
  if (!isMessagesSectionActive() || !isDocumentVisible()) {
    stopMessagesFeedPolling();
    stopChatListPolling();
    return;
  }
  if (messagesView === "dialog") startMessagesFeedPolling();
  else if (messagesView === "list") startChatListPolling();
}

function clearChatListUnreadForPeer(peerId) {
  const list = document.getElementById("messagesChatList");
  if (!list || !peerId) return;
  const item = list.querySelector(`.messages-chat-item[data-peer-id="${String(peerId).replace(/"/g, "")}"]`);
  if (!item) return;
  item.classList.remove("messages-chat-item--unread");
  item.querySelector(".messages-chat-item-count")?.remove();
  if (list.dataset.chatListSig) {
    list.dataset.chatListSig = `${list.dataset.chatListSig}|read:${peerId}`;
  }
}

function scheduleUnreadBadgeRefresh() {
  if (!isDocumentVisible()) return;
  if (unreadBadgeTimer) return;
  unreadBadgeTimer = window.setTimeout(() => {
    unreadBadgeTimer = null;
    void refreshMessagesUnreadBadge();
  }, 300);
}

function scheduleChatListRefresh() {
  if (chatListRefreshTimer) window.clearTimeout(chatListRefreshTimer);
  chatListRefreshTimer = window.setTimeout(() => {
    chatListRefreshTimer = null;
    if (messagesView === "list" && isMessagesSectionActive()) void loadChatList();
  }, 250);
}

function reportChatVisibilityToSw() {
  if (!("serviceWorker" in navigator)) return;
  const payload = {
    type: "chat-visibility",
    visible: isDocumentVisible(),
    focused: typeof document.hasFocus === "function" ? document.hasFocus() : isDocumentVisible(),
    peerId: messagesView === "dialog" ? activePeerId : null,
    section: isMessagesSectionActive() ? "messages" : "other",
  };
  const post = (worker) => {
    try {
      worker?.postMessage(payload);
    } catch {
      /* ignore */
    }
  };
  post(navigator.serviceWorker.controller);
  void navigator.serviceWorker.ready.then((reg) => post(reg.active)).catch(() => {});
}

async function closeNotificationsForConversation(peerId) {
  if (!peerId || !("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    if (typeof reg.getNotifications !== "function") return;
    const notes = await reg.getNotifications();
    const incoming = String(peerId);
    const groupId = incoming.startsWith(GROUP_PEER_PREFIX) ? incoming.slice(GROUP_PEER_PREFIX.length) : "";
    for (const note of notes) {
      const tag = String(note.tag || "");
      const url = String(note.data?.url || "");
      const notePeer = conversationPeerFromPushData(note.data || { url, tag });
      if (
        notePeer === incoming ||
        tag === `dm-${incoming}` ||
        (groupId && (tag === `group-${groupId}` || tag === `group-message-${groupId}`)) ||
        url.includes(encodeURIComponent(incoming)) ||
        url.includes(incoming)
      ) {
        note.close();
      }
    }
  } catch (e) {
    console.warn("[messages] close notifications:", e);
  }
}

async function fetchLatestGroupMessageCreatedAt(chatId) {
  if (!chatId) return null;
  const { data, error } = await supabaseClient
    .from("group_messages")
    .select("created_at")
    .eq("chat_id", chatId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data?.created_at) return null;
  return String(data.created_at);
}

async function markPeerConversationRead(peerId) {
  const uid = getCurrentUserId();
  if (!uid || !peerId) return;

  const now = new Date().toISOString();
  const payload =
    deliveredAtSupported === false ? { read_at: now } : { read_at: now, delivered_at: now };

  const applyUpdate = (body) => {
    let query = supabaseClient
      .from("user_messages")
      .update(body)
      .eq("recipient_id", uid)
      .eq("sender_id", peerId)
      .is("read_at", null);
    if (messageActionsSupported !== false) {
      query = query.is("deleted_at", null);
    }
    return query;
  };

  const { error } = await applyUpdate(payload);
  if (error) {
    if (noteDeliveredAtSupport(error) && deliveredAtSupported === false) {
      const retry = await applyUpdate({ read_at: now });
      if (retry.error) {
        if (!noteMessageActionsSupport(retry.error)) {
          console.error("Ошибка отметки прочитанных:", retry.error);
        }
      }
      return;
    }
    if (noteMessageActionsSupport(error)) {
      const retry = await supabaseClient
        .from("user_messages")
        .update(payload)
        .eq("recipient_id", uid)
        .eq("sender_id", peerId)
        .is("read_at", null);
      if (retry.error) console.error("Ошибка отметки прочитанных:", retry.error);
      return;
    }
    console.error("Ошибка отметки прочитанных:", error);
  }
}

async function markActiveConversationRead() {
  if (!canMarkMessagesRead()) return;
  const peerId = activePeerId;
  if (!peerId) return;
  const key = String(peerId);
  if (markConversationReadInFlight === key) return;
  markConversationReadInFlight = key;
  try {
    if (isGroupChat(peerId)) {
      const groupId = parseGroupId(peerId);
      if (!groupId) return;
      const latestAt = await fetchLatestGroupMessageCreatedAt(groupId);
      if (latestAt) await markGroupChatRead(groupId, latestAt);
      return;
    }
    await markPeerConversationRead(peerId);
  } finally {
    if (markConversationReadInFlight === key) markConversationReadInFlight = null;
  }
}

function realtimeEventType(payload) {
  return String(payload?.eventType || payload?.event || "").toUpperCase();
}

function handleRealtimeUserMessage(payload) {
  const row = payload?.new;
  if (!row) return;
  const uid = getCurrentUserId();
  if (!uid) return;
  const involvesMe =
    String(row.sender_id) === String(uid) || String(row.recipient_id) === String(uid);
  if (!involvesMe) return;
  if (dialogPrefetch && messageBelongsToPeer(row, dialogPrefetch.peerId, uid)) cancelDialogPrefetch();

  const eventType = realtimeEventType(payload);
  if (eventType === "UPDATE") {
    if (messagesView === "dialog" && isPeerChat() && messageBelongsToPeer(row, activePeerId, uid)) {
      const el = document.querySelector(`#messagesFeed [data-message-id="${row.id}"]`);
      if (row.deleted_at) {
        el?.remove();
        return;
      }
      if (el && String(row.sender_id) === String(uid)) {
        applyOutgoingStatusToElement(el, {
          delivered: Boolean(row.delivered_at) || Boolean(row.read_at),
          read: Boolean(row.read_at),
        });
      }
    }
    if (messagesView === "list" && isMessagesSectionActive()) scheduleChatListRefresh();
    scheduleUnreadBadgeRefresh();
    return;
  }

  if (eventType && eventType !== "INSERT") return;

  if (String(row.recipient_id) === String(uid) && row.id != null) {
    void markIncomingMessagesDelivered([row.id]);
  }

  if (messagesView === "dialog" && isPeerChat() && messageBelongsToPeer(row, activePeerId, uid)) {
    appendMessagesToFeed([row]);
    if (canMarkMessagesRead()) void markActiveConversationRead();
    if (canMarkMessagesRead()) void closeNotificationsForConversation(activePeerId);
    scheduleUnreadBadgeRefresh();
    return;
  }

  if (messagesView === "list" && isMessagesSectionActive()) scheduleChatListRefresh();
  scheduleUnreadBadgeRefresh();
}

function handleRealtimeGroupMessage(payload) {
  const row = payload?.new;
  if (!row?.chat_id) return;
  const chatId = String(row.chat_id);
  const peerId = toGroupPeerId(chatId);
  if (dialogPrefetch?.peerId === peerId) cancelDialogPrefetch();
  const eventType = realtimeEventType(payload);

  if (eventType === "UPDATE") {
    if (messagesView === "dialog" && isGroupChat() && parseGroupId() === chatId) {
      const el = document.querySelector(`#messagesFeed [data-message-id="${row.id}"]`);
      if (row.deleted_at) el?.remove();
    }
    if (messagesView === "list" && isMessagesSectionActive()) scheduleChatListRefresh();
    scheduleUnreadBadgeRefresh();
    return;
  }

  if (eventType && eventType !== "INSERT") return;

  const uid = getCurrentUserId();
  if (uid && String(row.sender_id) !== String(uid)) {
    void markGroupChatDelivered(chatId, row.created_at || new Date().toISOString());
  }

  if (messagesView === "dialog" && isGroupChat() && parseGroupId() === chatId) {
    appendMessagesToFeed([row]);
    if (canMarkMessagesRead()) void markActiveConversationRead();
    if (canMarkMessagesRead()) void closeNotificationsForConversation(peerId);
    scheduleUnreadBadgeRefresh();
    return;
  }

  if (messagesView === "list" && isMessagesSectionActive()) scheduleChatListRefresh();
  scheduleUnreadBadgeRefresh();
}

function handleRealtimeGroupReceipt(payload) {
  const row = payload?.new;
  if (!row?.chat_id) return;
  if (messagesView === "dialog" && isGroupChat() && parseGroupId() === String(row.chat_id)) {
    void syncGroupOutgoingReceipts();
  }
  if (messagesView === "list" && isMessagesSectionActive()) scheduleChatListRefresh();
}

function stopMessagesRealtime() {
  if (!messagesRealtimeChannel) {
    messagesRealtimeUid = null;
    messagesRealtimeActive = false;
    messagesRealtimeConnecting = false;
    return;
  }
  const channel = messagesRealtimeChannel;
  messagesRealtimeChannel = null;
  messagesRealtimeUid = null;
  messagesRealtimeActive = false;
  messagesRealtimeConnecting = false;
  void supabaseClient.removeChannel(channel);
}

function startMessagesRealtime() {
  const uid = getCurrentUserId();
  if (!uid) return;
  if (
    messagesRealtimeChannel &&
    messagesRealtimeUid === String(uid) &&
    (messagesRealtimeActive || messagesRealtimeConnecting)
  ) {
    return;
  }
  if (messagesRealtimeChannel) stopMessagesRealtime();
  messagesRealtimeUid = String(uid);
  messagesRealtimeConnecting = true;

  const channel = supabaseClient
    .channel(`messages-sync:${uid}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "user_messages", filter: `recipient_id=eq.${uid}` },
      (payload) => handleRealtimeUserMessage(payload),
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "user_messages", filter: `sender_id=eq.${uid}` },
      (payload) => handleRealtimeUserMessage(payload),
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "group_messages" },
      (payload) => handleRealtimeGroupMessage(payload),
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "group_chat_reads" },
      (payload) => handleRealtimeGroupReceipt(payload),
    );

  // Устанавливаем текущий канал ДО subscribe: callback может сработать сразу.
  // Во время переподключения сохраняем один канал и не создаём повторные
  // подписки на те же postgres_changes при каждом возврате в PWA.
  messagesRealtimeChannel = channel;
  channel.subscribe((status) => {
    if (messagesRealtimeChannel !== channel) return;
    messagesRealtimeActive = status === "SUBSCRIBED";
    if (status === "SUBSCRIBED") {
      messagesRealtimeConnecting = false;
      restartVisiblePolling();
      restartUnreadPollingSchedule();
    }
    if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
      messagesRealtimeActive = false;
      messagesRealtimeConnecting = false;
      restartUnreadPollingSchedule();
    }
  });
}

async function syncMessagesAfterResume() {
  reportChatVisibilityToSw();
  startMessagesRealtime();
  if (!getCurrentUserId()) return;
  startUnreadPolling({ refreshNow: false });
  void acknowledgeIncomingDelivered();
  void refreshMessagesUnreadBadge();
  if (!isMessagesSectionActive()) {
    stopMessagesFeedPolling();
    stopChatListPolling();
    return;
  }
  restartVisiblePolling();
  if (messagesView === "dialog") {
    // Запрос, начатый до заморозки iOS/PWA, больше не имеет права блокировать
    // или обновлять активную ленту после возврата приложения.
    invalidateMessagesPoll();
    await pollNewMessages();
    if (canMarkMessagesRead()) void markActiveConversationRead();
  } else if (messagesView === "list") {
    void loadChatList();
  }
}

function scheduleMessagesResume() {
  if (messagesResumeTimer) window.clearTimeout(messagesResumeTimer);
  messagesResumeTimer = window.setTimeout(() => {
    messagesResumeTimer = null;
    void syncMessagesAfterResume();
  }, 200);
}

async function handleServiceWorkerChatEvent(data) {
  if (!data || typeof data !== "object") return;
  if (data.type === "open-chat") {
    const peerId = conversationPeerFromPushData(data) || data.peerId || null;
    await openChatFromNotification(peerId, data.messageId);
    return;
  }
  if (data.type !== "push-received") return;
  const payload = data.payload && typeof data.payload === "object" ? data.payload : data;
  const peerId = conversationPeerFromPushData(payload);
  reportChatVisibilityToSw();
  if (
    peerId &&
    messagesView === "dialog" &&
    String(activePeerId) === String(peerId) &&
    isDocumentVisible()
  ) {
    void closeNotificationsForConversation(peerId);
    await pollNewMessages();
    if (canMarkMessagesRead()) await markActiveConversationRead();
    void refreshMessagesUnreadBadge();
    return;
  }
  void refreshMessagesUnreadBadge();
  if (!isMessagesSectionActive()) return;
  if (messagesView === "list") scheduleChatListRefresh();
  else if (messagesView === "dialog") void pollNewMessages();
}

export async function openChatFromNotification(peerId, messageId = null) {
  if (peerId) syncChatPeerInUrl(peerId);
  if (peerId && messageId && /^\d+$/.test(String(messageId))) {
    const url = new URL(window.location.href);
    url.searchParams.set("message", String(messageId));
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  }
  const active = isMessagesSectionActive();
  if (!active) {
    const { switchSection } = await import("./section-nav.js");
    switchSection("messages", { restoreMessagesChat: Boolean(peerId) });
    return;
  }
  if (peerId) await openMessagesDialog(peerId, { messageId });
  else showMessagesChatList();
}

function drainPendingServiceWorkerChatEvents() {
  const pending = window.__pendingSwMessages;
  window.__swMessageHandlerReady = true;
  if (!Array.isArray(pending) || !pending.length) return;
  window.__pendingSwMessages = [];
  for (const data of pending) {
    void handleServiceWorkerChatEvent(data);
  }
}

function initMessagesLiveSync() {
  if (messagesLiveSyncInited) return;
  messagesLiveSyncInited = true;

  document.addEventListener("visibilitychange", () => {
    reportChatVisibilityToSw();
    if (document.visibilityState === "visible") scheduleMessagesResume();
    else {
      stopMessagesFeedPolling();
      stopChatListPolling();
      stopUnreadPolling();
    }
  });
  window.addEventListener("focus", () => {
    reportChatVisibilityToSw();
    scheduleMessagesResume();
  });
  window.addEventListener("pageshow", () => scheduleMessagesResume());
  window.addEventListener("online", () => scheduleMessagesResume());
  document.addEventListener("orders-app-resume", () => scheduleMessagesResume());
  window.addEventListener("orders-sw-message", (event) => {
    void handleServiceWorkerChatEvent(event.detail);
  });

  drainPendingServiceWorkerChatEvents();
  startMessagesRealtime();
  reportChatVisibilityToSw();
  if (chatVisibilityHeartbeatTimer) window.clearInterval(chatVisibilityHeartbeatTimer);
  chatVisibilityHeartbeatTimer = window.setInterval(() => {
    if (isDocumentVisible()) reportChatVisibilityToSw();
  }, CHAT_VISIBILITY_HEARTBEAT_MS);
}

async function setAppUnreadBadgeCount(count) {
  try {
    const { setPushBadgeCount } = await import("./push-notifications.js");
    await setPushBadgeCount(count);
  } catch (e) {
    console.warn("[messages] set badge:", e);
  }
}

async function markIncomingMessagesDelivered(ids) {
  const uid = getCurrentUserId();
  if (!uid || !ids?.length || deliveredAtSupported === false) return;

  const now = new Date().toISOString();
  const chunkSize = 200;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const { error } = await supabaseClient
      .from("user_messages")
      .update({ delivered_at: now })
      .in("id", chunk)
      .eq("recipient_id", uid)
      .is("delivered_at", null);

    if (error) {
      if (noteDeliveredAtSupport(error)) return;
      console.warn("Ошибка отметки доставленных:", error);
      return;
    }
    deliveredAtSupported = true;
  }
}

/** Mark undelivered incoming as delivered without reading. */
async function acknowledgeIncomingDeliveredOnce() {
  const uid = getCurrentUserId();
  if (!uid) return;

  if (deliveredAtSupported !== false) {
    // Один UPDATE вместо SELECT всех id + серии UPDATE по 200 строк.
    const { error } = await supabaseClient
      .from("user_messages")
      .update({ delivered_at: new Date().toISOString() })
      .eq("recipient_id", uid)
      .is("delivered_at", null)
      .is("read_at", null);

    if (error) {
      if (!noteDeliveredAtSupport(error)) {
        console.warn("Не удалось отметить доставленные входящие:", error);
      }
    } else {
      deliveredAtSupported = true;
    }
  }

  await acknowledgeGroupMessagesDelivered();
}

/** Resume/focus могут приходить серией; выполняем один пакет доставки не чаще раза в минуту. */
function acknowledgeIncomingDelivered({ force = false } = {}) {
  if (deliveryAckPromise) return deliveryAckPromise;
  if (!force && Date.now() - lastDeliveryAckAt < DELIVERY_ACK_MIN_INTERVAL_MS) {
    return Promise.resolve();
  }
  lastDeliveryAckAt = Date.now();
  const current = acknowledgeIncomingDeliveredOnce().catch((error) => {
    console.warn("Не удалось обновить доставку сообщений:", error);
  });
  deliveryAckPromise = current;
  return current.finally(() => {
    if (deliveryAckPromise === current) deliveryAckPromise = null;
  });
}

/** Число непрочитанных входящих в групповых чатах текущего пользователя. */
async function countUnreadGroupMessagesTotal() {
  if (groupChatsSupported === false) return 0;

  const uid = getCurrentUserId();
  if (!uid) return 0;

  let chats = [...groupChatsById.values()];
  if (!chats.length) {
    const { chats: fetched, error } = await fetchMyGroupChats();
    if (error || !fetched?.length) return 0;
    chats = fetched;
  }

  const chatIds = chats.map((chat) => chat.id);
  if (!chatIds.length) return 0;

  const lastReadByChat = await fetchGroupChatReads(chatIds);
  const unreadByChat = await fetchGroupUnreadCounts(chatIds, uid, lastReadByChat);

  let total = 0;
  const activeGroupId = canMarkMessagesRead() && isGroupChat() ? parseGroupId() : null;
  for (const chat of chats) {
    // Открытый на экране групповой чат считаем прочитанным.
    if (activeGroupId && chat.id === activeGroupId) continue;
    total += unreadByChat.get(String(chat.id)) || unreadByChat.get(chat.id) || 0;
  }
  return total;
}

async function refreshMessagesUnreadBadgeOnce() {
  const uid = getCurrentUserId();
  if (!uid) {
    paintMessagesNavBadge(0);
    void setAppUnreadBadgeCount(0);
    return true;
  }

  startMessagesRealtime();

  const openGroupId = canMarkMessagesRead() && isGroupChat() ? parseGroupId() : null;
  const summary = await readChatSummary({ badgeOnly: true, openGroupId });
  if (getCurrentUserId() !== uid) return true;
  if (summary) {
    paintMessagesNavBadge(summary.unread_count);
    void setAppUnreadBadgeCount(summary.unread_count);
    return true;
  }

  let query = supabaseClient
    .from("user_messages")
    .select("id", { count: "exact", head: true })
    .eq("recipient_id", uid)
    .is("read_at", null);
  if (messageActionsSupported !== false) {
    query = query.is("deleted_at", null);
  }

  let { count, error } = await query;

  if (error && noteMessageActionsSupport(error)) {
    ({ count, error } = await supabaseClient
      .from("user_messages")
      .select("id", { count: "exact", head: true })
      .eq("recipient_id", uid)
      .is("read_at", null));
  }

  if (error) {
    console.warn("Не удалось получить число непрочитанных:", error);
    paintMessagesNavBadge(0);
    return false;
  }

  const dmUnread = count || 0;
  let groupUnread = 0;
  try {
    groupUnread = await countUnreadGroupMessagesTotal();
  } catch (err) {
    console.warn("Не удалось получить число непрочитанных групповых:", err);
  }

  const n = dmUnread + groupUnread;
  if (getCurrentUserId() !== uid) return true;
  paintMessagesNavBadge(n);
  void setAppUnreadBadgeCount(n);
  return true;
}

/** Не запускаем новый тяжёлый unread-проход, пока предыдущий ещё использует PostgREST. */
export function refreshMessagesUnreadBadge() {
  if (unreadRefreshPromise) return unreadRefreshPromise;
  const current = refreshMessagesUnreadBadgeOnce().catch((error) => {
    console.warn("Не удалось обновить непрочитанные сообщения:", error);
    return false;
  });
  unreadRefreshPromise = current;
  return current.finally(() => {
    if (unreadRefreshPromise === current) unreadRefreshPromise = null;
  });
}

function startUnreadPolling({ refreshNow = true } = {}) {
  if (unreadPollTimer) return;
  if (!isDocumentVisible()) return;
  if (refreshNow) {
    void acknowledgeIncomingDelivered();
    void refreshMessagesUnreadBadge();
  }
  scheduleNextUnreadPoll();
}

function scheduleNextUnreadPoll() {
  if (unreadPollTimer || !isDocumentVisible()) return;
  const baseMs = messagesRealtimeActive ? UNREAD_POLL_REALTIME_MS : UNREAD_POLL_FALLBACK_MS;
  const delayMs = Math.min(baseMs * 2 ** unreadPollFailures, UNREAD_POLL_BACKOFF_MAX_MS);
  unreadPollTimer = window.setTimeout(async () => {
    unreadPollTimer = null;
    if (!isDocumentVisible()) return;
    const ok = await refreshMessagesUnreadBadge();
    unreadPollFailures = ok === false ? Math.min(unreadPollFailures + 1, 3) : 0;
    scheduleNextUnreadPoll();
  }, delayMs);
}

function stopUnreadPolling() {
  if (!unreadPollTimer) return;
  window.clearTimeout(unreadPollTimer);
  unreadPollTimer = null;
}

function restartUnreadPollingSchedule() {
  stopUnreadPolling();
  if (isDocumentVisible()) scheduleNextUnreadPoll();
}

function getTextareaCaret(el) {
  return { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 };
}

function setTextareaCaret(el, pos) {
  el.focus();
  el.setSelectionRange(pos, pos);
}

/** Однострочное поле по умолчанию; растёт по содержимому до max-height. */
function resizeMessagesComposerInput(input = document.getElementById("messagesComposerInput")) {
  if (!input) return;
  input.style.height = "auto";
  const next = Math.min(Math.max(input.scrollHeight, 0), COMPOSER_INPUT_MAX_HEIGHT_PX);
  input.style.height = `${next}px`;
}

function getTriggerContext(text, caretPos) {
  const before = text.slice(0, caretPos);
  const ampMatch = before.match(/&(\d*)$/);
  if (ampMatch) {
    return { type: "order", query: ampMatch[1], start: caretPos - ampMatch[0].length };
  }
  return null;
}

function normalizeOrderStatus(val) {
  if (val === "нет" || val === "оплачен" || val == null || val === "") return "Контакт с клиентом";
  return val;
}

function isOpenOrder(order) {
  return normalizeOrderStatus(order.payment_status) !== "Заказ закрыт";
}

function filterOrders(query, { onlyOpen = false, limit = 15 } = {}) {
  const q = (query || "").trim().toLowerCase();
  let orders = state.allOrders || [];
  if (onlyOpen) {
    orders = orders.filter((order) => isOpenOrder(order) && !isOrderHiddenForCurrentRole(order));
  }
  const out = [];
  for (const o of orders) {
    if (!q) {
      out.push(o);
    } else {
      const idStr = String(o.id ?? "");
      const chip = formatOrderIdTypeChip(o.id, o.order_type).toLowerCase();
      const client = (o.client || "").trim().toLowerCase();
      const address = (o.address || "").trim().toLowerCase();
      const description = (o.description || "").trim().toLowerCase();
      if (
        idStr.includes(q) ||
        chip.includes(q) ||
        client.includes(q) ||
        address.includes(q) ||
        description.includes(q)
      ) {
        out.push(o);
      }
    }
    if (limit > 0 && out.length >= limit) break;
  }
  return out;
}

function mapOrderPickerItems(orders) {
  return orders.map((order) => ({
    order,
    orderRowHtml: buildOrderPickerRowHtml(order),
  }));
}

function hideSuggestions() {
  const list = document.getElementById("messagesComposerSuggestions");
  if (list) {
    list.hidden = true;
    list.innerHTML = "";
    list.classList.remove("messages-suggestions--orders");
  }
  activePicker = null;
  pendingAttachPhotoToOrder = null;
  syncPickerButtonStates();
}

function syncPickerButtonStates() {
  const orderBtn = document.getElementById("messagesPickOrderBtn");
  if (orderBtn) {
    const on = activePicker === "order";
    orderBtn.classList.toggle("messages-composer-tool-btn--active", on);
    orderBtn.setAttribute("aria-expanded", on ? "true" : "false");
  }
}

function showOrderSuggestions(items, onPick) {
  const list = document.getElementById("messagesComposerSuggestions");
  if (!list) return;
  if (!items.length) {
    hideSuggestions();
    return;
  }

  list.classList.add("messages-suggestions--orders");
  list.innerHTML = items
    .map(
      (item, idx) => `
    <li role="option" data-index="${idx}" aria-selected="${idx === 0 ? "true" : "false"}">
      ${item.orderRowHtml}
    </li>
  `,
    )
    .join("");
  list.hidden = false;

  list.querySelectorAll(".td-order-client, .td-order-address, .td-order-description").forEach((cell) => {
    const full = cell.getAttribute("data-fulltext");
    if (full) cell.setAttribute("title", full);
    else cell.removeAttribute("title");
  });

  list.querySelectorAll("li").forEach((li) => {
    li.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const idx = Number(li.dataset.index);
      const picked = items[idx];
      if (picked) onPick(picked);
    });
  });
}

function applyOrderPick(input, order, ctx = null) {
  const caret = getTextareaCaret(input);
  const start = ctx ? ctx.start : caret.start;
  const end = ctx ? caret.end : caret.end;
  const text = input.value;
  const before = text.slice(0, start);
  const after = text.slice(end);
  const token = `[[order:${order.id}]]`;
  const insert = `${token} `;
  input.value = before + insert + after;
  const pos = before.length + insert.length;
  setTextareaCaret(input, pos);
  hideSuggestions();
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function updateComposerSuggestions(input) {
  const caret = getTextareaCaret(input);
  const ctx = getTriggerContext(input.value, caret.start);
  if (!ctx) {
    hideSuggestions();
    return;
  }

  activePicker = ctx.type;
  syncPickerButtonStates();

  if (ctx.type === "order") {
    const textBeforeLoad = input.value;
    await ensureChatOrders();
    if (!isMessagesSectionActive() || input.value !== textBeforeLoad || activePicker !== "order") return;
    const orders = filterOrders(ctx.query);
    showOrderSuggestions(mapOrderPickerItems(orders), (item) => applyOrderPick(input, item.order, ctx));
  }
}

async function openOrderPicker(input) {
  if (activePicker === "order") {
    hideSuggestions();
    return;
  }
  pendingAttachPhotoToOrder = null;
  activePicker = "order";
  syncPickerButtonStates();
  await ensureChatOrders();
  if (!isMessagesSectionActive() || activePicker !== "order") return;
  const orders = filterOrders("", { onlyOpen: true, limit: 0 });
  showOrderSuggestions(mapOrderPickerItems(orders), (item) => applyOrderPick(input, item.order));
  input.focus();
}

function readAttachPhotoMetaFromRow(row) {
  if (!messageHasAttachment(row)) return null;
  const sizeRaw = row.attachment_file_size;
  const fileSize =
    sizeRaw != null && sizeRaw !== "" && Number.isFinite(Number(sizeRaw)) ? Number(sizeRaw) : null;
  return {
    storagePath: String(row.attachment_storage_path || "").trim(),
    thumbnailPath: String(row.attachment_thumbnail_path || "").trim(),
    fileName: String(row.attachment_file_name || "").trim() || "photo.jpg",
    mimeType: String(row.attachment_mime_type || "").trim() || "image/jpeg",
    fileSize,
  };
}

async function openAttachPhotoToOrderPicker(meta) {
  if (
    activePicker === "attach-to-order" &&
    pendingAttachPhotoToOrder?.storagePath === meta?.storagePath
  ) {
    hideSuggestions();
    return;
  }
  if (!meta?.storagePath) return;

  await ensureChatOrders();
  if (!isMessagesSectionActive()) return;
  const orders = filterOrders("", { onlyOpen: true, limit: 0 });
  if (!orders.length) {
    hideSuggestions();
    const msg = document.getElementById("messagesPageMessage");
    if (msg) {
      msg.textContent = "Нет открытых заказов для прикрепления";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  pendingAttachPhotoToOrder = meta;
  activePicker = "attach-to-order";
  syncPickerButtonStates();
  showOrderSuggestions(mapOrderPickerItems(orders), (item) => {
    void attachChatPhotoToSelectedOrder(item.order, meta);
  });
}

async function attachChatPhotoToSelectedOrder(order, meta) {
  const msg = document.getElementById("messagesPageMessage");
  const orderId = order?.id;
  if (!orderId || !meta?.storagePath) return;

  hideSuggestions();
  if (msg) {
    msg.textContent = "Прикрепление фото к заказу…";
    msg.classList.remove("messages-page-message--error");
  }

  try {
    await attachStorageFileToOrder(orderId, meta);
    const chip = formatOrderIdTypeChip(order.id, order.order_type);
    if (msg) {
      msg.textContent = `Фото прикреплено к заказу ${chip}`;
      msg.classList.remove("messages-page-message--error");
    }
  } catch (err) {
    console.error("Ошибка прикрепления фото к заказу:", err);
    if (msg) {
      msg.textContent = err?.message || "Не удалось прикрепить фото к заказу";
      msg.classList.add("messages-page-message--error");
    }
  }
}

function clearPendingChatPhoto() {
  if (pendingChatPhoto?.previewUrl) {
    try {
      URL.revokeObjectURL(pendingChatPhoto.previewUrl);
    } catch {
      /* ignore */
    }
  }
  pendingChatPhoto = null;
  const wrap = document.getElementById("messagesPendingAttachment");
  const thumb = document.getElementById("messagesPendingAttachmentThumb");
  const cropBtn = document.getElementById("messagesPendingAttachmentCrop");
  if (thumb) {
    thumb.removeAttribute("src");
    thumb.alt = "";
  }
  if (cropBtn) cropBtn.hidden = true;
  if (wrap) wrap.hidden = true;
}

function setPendingChatPhoto(file) {
  clearPendingChatPhoto();
  if (!file) return;
  const previewUrl = URL.createObjectURL(file);
  pendingChatPhoto = { file, previewUrl };
  const wrap = document.getElementById("messagesPendingAttachment");
  const thumb = document.getElementById("messagesPendingAttachmentThumb");
  const cropBtn = document.getElementById("messagesPendingAttachmentCrop");
  if (thumb) {
    thumb.src = previewUrl;
    thumb.alt = file.name || "Фото";
  }
  if (cropBtn) cropBtn.hidden = !isCroppableImageFile(file);
  if (wrap) wrap.hidden = false;
}

function setAttachPhotoMenuOpen(open) {
  const menu = document.getElementById("messagesAttachPhotoMenu");
  const btn = document.getElementById("messagesAttachPhotoBtn");
  if (menu) menu.hidden = !open;
  if (btn) {
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.classList.toggle("messages-composer-tool-btn--active", open);
    btn.title = open ? "Закрыть вложения" : "Вложение";
    btn.setAttribute("aria-label", open ? "Закрыть вложения" : "Вложение");
  }
}

function closeAttachPhotoMenu() {
  setAttachPhotoMenuOpen(false);
}

async function handleChatPhotoPicked(fileList) {
  const file = fileList?.[0];
  closeAttachPhotoMenu();
  if (!file) return;

  const msg = document.getElementById("messagesPageMessage");
  if (!file.type?.startsWith("image/")) {
    if (msg) {
      msg.textContent = "Можно прикрепить только изображение.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  /* Сразу в превью — обрезка опциональна через кнопку у вложения. */
  setPendingChatPhoto(file);
  if (msg) {
    msg.textContent = "";
    msg.classList.remove("messages-page-message--error");
  }
}

async function handlePendingChatPhotoCrop() {
  const file = pendingChatPhoto?.file;
  if (!file || !isCroppableImageFile(file)) return;

  const cropped = await cropImageAttachment(file);
  if (cropped === null) return;
  setPendingChatPhoto(cropped);
}

async function fetchReactionsForMessageIds(messageKind, ids) {
  if (!ids?.length || messageReactionsSupported === false) return [];
  const uniqueIds = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isFinite(id)))];
  if (!uniqueIds.length) return [];

  const chunkSize = 80;
  /** @type {Array<{ message_id: number, user_id: string, emoji: string }>} */
  const allRows = [];

  for (let offset = 0; offset < uniqueIds.length; offset += chunkSize) {
    const chunk = uniqueIds.slice(offset, offset + chunkSize);
    const { data, error } = await supabaseClient
      .from("message_reactions")
      .select("message_id, user_id, emoji")
      .eq("message_kind", messageKind)
      .in("message_id", chunk);

    if (error) {
      noteMessageReactionsSupport(error);
      return allRows;
    }
    if (data?.length) allRows.push(...data);
  }

  messageReactionsSupported = messageReactionsSupported !== false;
  return allRows;
}

function applyReactionsToCache(messageKind, ids, reactionRows) {
  for (const id of ids) {
    feedReactionsByMessageKey.set(messageReactionKey(messageKind, id), []);
  }
  for (const row of reactionRows || []) {
    const key = messageReactionKey(messageKind, row.message_id);
    const list = feedReactionsByMessageKey.get(key) || [];
    list.push({ user_id: row.user_id, emoji: row.emoji });
    feedReactionsByMessageKey.set(key, list);
  }
}

function updateMessageReactionsDom(messageKind, messageId) {
  const feed = document.getElementById("messagesFeed");
  if (!feed) return;
  const el = feed.querySelector(
    `[data-message-id="${messageId}"][data-message-kind="${messageKind}"]`,
  );
  if (!el) return;
  const row = getMessageRowForMenu(el, messageId);
  if (!row || isMessageDeleted(row)) return;
  const html = renderMessageReactionsHtml(row, messageKind);
  const existing = el.querySelector(".message-item-reactions");
  if (html) {
    if (existing) {
      existing.outerHTML = html;
    } else {
      el.insertAdjacentHTML("beforeend", html);
    }
  } else if (existing) {
    existing.remove();
  }
}

function refreshReactionsOnFeed(messageKind, ids) {
  for (const id of ids || []) {
    updateMessageReactionsDom(messageKind, id);
  }
}

async function loadAndApplyReactions(messageKind, ids) {
  if (!ids?.length || messageReactionsSupported === false) return;
  const rows = await fetchReactionsForMessageIds(messageKind, ids);
  if (messageReactionsSupported === false) return;
  applyReactionsToCache(messageKind, ids, rows);
  refreshReactionsOnFeed(messageKind, ids);
}

function getVisibleFeedMessageIds() {
  const feed = document.getElementById("messagesFeed");
  if (!feed) return [];
  return [...feed.querySelectorAll("[data-message-id]")]
    .map((el) => el.getAttribute("data-message-id"))
    .filter(Boolean);
}

async function pollMessageReactions() {
  if (messageReactionsSupported === false || messagesView !== "dialog") return;
  const ids = getVisibleFeedMessageIds();
  if (!ids.length) return;
  const messageKind = isGroupChat() ? "group" : "user";
  await loadAndApplyReactions(messageKind, ids);
}

function setReactionCacheForToggle(messageKind, messageId, emoji, uid, remove = false) {
  const key = messageReactionKey(messageKind, messageId);
  const reactions = feedReactionsByMessageKey.get(key) || [];
  const next = reactions.filter((row) => String(row.user_id) !== String(uid));
  if (!remove) next.push({ user_id: uid, emoji });
  feedReactionsByMessageKey.set(key, next);
}

async function toggleMessageReaction(messageKind, messageId, emoji) {
  const uid = getCurrentUserId();
  if (!uid || !emoji || messageId == null || messageReactionsSupported === false) return false;

  const msg = document.getElementById("messagesPageMessage");
  const key = messageReactionKey(messageKind, messageId);
  const reactions = feedReactionsByMessageKey.get(key) || [];
  const mine = reactions.find((row) => String(row.user_id) === String(uid));
  const removing = mine?.emoji === emoji;

  setReactionCacheForToggle(messageKind, messageId, emoji, uid, removing);
  updateMessageReactionsDom(messageKind, messageId);

  if (removing) {
    const { error } = await supabaseClient
      .from("message_reactions")
      .delete()
      .eq("message_kind", messageKind)
      .eq("message_id", Number(messageId))
      .eq("user_id", uid);
    if (error) {
      noteMessageReactionsSupport(error);
      if (messageReactionsSupported === false && msg) {
        msg.textContent = getMessageReactionsSetupHint();
        msg.classList.add("messages-page-message--error");
      }
      void loadAndApplyReactions(messageKind, [String(messageId)]);
      return false;
    }
    return true;
  }

  const { error } = await supabaseClient.from("message_reactions").upsert(
    {
      message_kind: messageKind,
      message_id: Number(messageId),
      user_id: uid,
      emoji,
    },
    { onConflict: "message_kind,message_id,user_id" },
  );
  if (error) {
    noteMessageReactionsSupport(error);
    if (messageReactionsSupported === false && msg) {
      msg.textContent = getMessageReactionsSetupHint();
      msg.classList.add("messages-page-message--error");
    }
    void loadAndApplyReactions(messageKind, [String(messageId)]);
    return false;
  }
  messageReactionsSupported = true;
  return true;
}

function hideMessageActionMenu() {
  const picker = document.getElementById("messagesReactionPicker");
  if (picker) {
    picker.hidden = true;
    picker.style.top = "";
    picker.style.left = "";
  }
  const menu = document.getElementById("messagesActionMenu");
  if (menu) {
    menu.hidden = true;
    menu.style.top = "";
    menu.style.left = "";
  }
  actionMenuMessageId = null;
  actionMenuMessageKind = null;
  actionMenuFromPhoto = false;
  actionMenuPointerDown = false;
  actionMenuArmed = null;
  reactionPickerArmed = null;
  document.querySelector(".message-item--menu-open")?.classList.remove("message-item--menu-open");
}

function isActionMenuDismissGraceActive() {
  return Date.now() - actionMenuOpenedAt < ACTION_MENU_DISMISS_GRACE_MS;
}

function clearMessageTextSelection() {
  const selection = window.getSelection?.();
  if (selection && selection.rangeCount > 0) {
    selection.removeAllRanges();
  }
}

function showMessageActionMenu(messageEl, clientX, clientY, { fromPhoto = false } = {}) {
  const menu = document.getElementById("messagesActionMenu");
  const picker = document.getElementById("messagesReactionPicker");
  if (!menu || !messageEl) return;

  const messageId = messageEl.getAttribute("data-message-id");
  if (!messageId) return;

  const row = getMessageRowForMenu(messageEl, messageId);
  if (!row || isMessageDeleted(row)) return;

  const isOwn = messageEl.getAttribute("data-own") === "1";
  const messageKind = messageEl.getAttribute("data-message-kind") || (isGroupChat() ? "group" : "user");
  actionMenuMessageId = String(messageId);
  actionMenuMessageKind = messageKind;
  actionMenuFromPhoto = Boolean(fromPhoto);
  actionMenuOpenedAt = Date.now();
  actionMenuPointerDown = false;
  actionMenuArmed = null;
  reactionPickerArmed = null;

  clearMessageTextSelection();
  requestAnimationFrame(() => {
    clearMessageTextSelection();
    setTimeout(clearMessageTextSelection, 50);
  });

  document.querySelector(".message-item--menu-open")?.classList.remove("message-item--menu-open");
  messageEl.classList.add("message-item--menu-open");

  const replyBtn = menu.querySelector('[data-action="reply"]');
  const copyBtn = menu.querySelector('[data-action="copy"]');
  const createTaskBtn = menu.querySelector('[data-action="create-task"]');
  const editBtn = menu.querySelector('[data-action="edit"]');
  const attachBtn = menu.querySelector('[data-action="attach-to-order"]');
  const deleteBtn = menu.querySelector('[data-action="delete"]');
  if (replyBtn) replyBtn.hidden = false;
  if (copyBtn) copyBtn.hidden = !getMessageCopyText(row);
  if (createTaskBtn) createTaskBtn.hidden = !getMessageCopyText(row);
  if (editBtn) editBtn.hidden = !isOwn;
  if (attachBtn) attachBtn.hidden = !(actionMenuFromPhoto && messageHasAttachment(row));
  if (deleteBtn) deleteBtn.hidden = !isOwn;

  if (picker) {
    picker.hidden = false;
    for (const btn of picker.querySelectorAll("[data-emoji]")) {
      const emoji = btn.getAttribute("data-emoji");
      const mine = (feedReactionsByMessageKey.get(messageReactionKey(messageKind, messageId)) || []).some(
        (item) => String(item.user_id) === String(getCurrentUserId()) && item.emoji === emoji,
      );
      btn.classList.toggle("messages-reaction-picker-btn--active", mine);
    }
  }

  menu.hidden = false;
  if (picker) void picker.offsetHeight;

  const pad = 8;
  const gap = 8;
  const msgRect = messageEl.getBoundingClientRect();
  const anchorX = Math.max(msgRect.left + 16, Math.min(clientX, msgRect.right - 16));
  const anchorY = Math.max(msgRect.top + 12, Math.min(clientY, msgRect.bottom - 12));
  const menuRect = menu.getBoundingClientRect();
  const pickerRect = picker ? picker.getBoundingClientRect() : { width: 0, height: 0 };
  const stackHeight = menuRect.height + (pickerRect.height ? pickerRect.height + gap : 0);
  let left = anchorX - Math.max(menuRect.width, pickerRect.width || menuRect.width) / 2;
  let top = anchorY - stackHeight - 12;
  const stackWidth = Math.max(menuRect.width, pickerRect.width || 0);
  left = Math.max(pad, Math.min(left, window.innerWidth - stackWidth - pad));
  if (top < pad) top = anchorY + 12;
  top = Math.max(pad, Math.min(top, window.innerHeight - stackHeight - pad));

  if (picker) {
    const pickerLeft = anchorX - pickerRect.width / 2;
    picker.style.left = `${Math.max(pad, Math.min(pickerLeft, window.innerWidth - pickerRect.width - pad))}px`;
    picker.style.top = `${top}px`;
    top += pickerRect.height + gap;
  }

  menu.style.left = `${Math.max(pad, Math.min(left, window.innerWidth - menuRect.width - pad))}px`;
  menu.style.top = `${top}px`;
}

function syncComposerContextBar() {
  const bar = document.getElementById("messagesComposerContext");
  const titleEl = document.getElementById("messagesComposerContextTitle");
  const previewEl = document.getElementById("messagesComposerContextPreview");
  const input = document.getElementById("messagesComposerInput");
  if (!bar || !titleEl || !previewEl) return;

  if (composerEditing) {
    bar.hidden = false;
    bar.dataset.mode = "edit";
    titleEl.textContent = "Изменение";
    const preview =
      previewMessageBody(composerEditing.body, composerEditing.recipient_email, composerEditing) ||
      "Сообщение";
    previewEl.textContent = preview;
    if (input) input.placeholder = "Изменить сообщение…";
    return;
  }

  if (composerReplyTo) {
    bar.hidden = false;
    bar.dataset.mode = "reply";
    const uid = getCurrentUserId();
    const isOwn = String(composerReplyTo.sender_id) === String(uid);
    const name = displayNameByEmail(composerReplyTo.sender_email) || "Участник";
    titleEl.textContent = isOwn ? "Ответ себе" : `Ответ: ${name}`;
    const preview =
      previewMessageBody(composerReplyTo.body, composerReplyTo.recipient_email, composerReplyTo) ||
      "Сообщение";
    previewEl.textContent = preview;
    if (input) input.placeholder = "Написать ответ…";
    return;
  }

  bar.hidden = true;
  delete bar.dataset.mode;
  if (input) input.placeholder = "Новое сообщение…";
}

function clearComposerContext() {
  composerReplyTo = null;
  composerEditing = null;
  syncComposerContextBar();
}

function startReplyToMessage(row) {
  if (!row || isMessageDeleted(row)) return;
  if (messageActionsSupported === false) {
    const msg = document.getElementById("messagesPageMessage");
    if (msg) {
      msg.textContent = getMessageActionsSetupHint();
      msg.classList.add("messages-page-message--error");
    }
    return;
  }
  composerEditing = null;
  composerReplyTo = row;
  syncComposerContextBar();
  hideMessageActionMenu();
  // focus после закрытия меню — иначе на iOS первый жест иногда «съедается»
  // системным UI/scroll и клавиатура не открывается.
  queueMicrotask(() => {
    const input = document.getElementById("messagesComposerInput");
    input?.focus();
  });
}

function startEditMessage(row) {
  if (!row || isMessageDeleted(row)) return;
  const uid = getCurrentUserId();
  if (String(row.sender_id) !== String(uid)) return;
  if (messageActionsSupported === false) {
    const msg = document.getElementById("messagesPageMessage");
    if (msg) {
      msg.textContent = getMessageActionsSetupHint();
      msg.classList.add("messages-page-message--error");
    }
    return;
  }
  composerReplyTo = null;
  composerEditing = row;
  clearPendingChatPhoto();
  const input = document.getElementById("messagesComposerInput");
  if (input) {
    input.value = String(row.body || "");
    resizeMessagesComposerInput(input);
  }
  syncComposerContextBar();
  hideMessageActionMenu();
  queueMicrotask(() => {
    const inputEl = document.getElementById("messagesComposerInput");
    if (!inputEl) return;
    inputEl.focus();
    const len = inputEl.value.length;
    inputEl.setSelectionRange(len, len);
  });
}

function replaceMessageElement(row) {
  const feed = document.getElementById("messagesFeed");
  if (!feed || !row?.id) return;
  if (!isMessagesFeedForPeer()) return;
  rememberFeedMessages([row]);
  const existing = feed.querySelector(`[data-message-id="${row.id}"]`);
  const html = renderMessageItem(row);
  if (!html) {
    existing?.remove();
    if (!feed.querySelector(".message-item")) {
      const emptyText = isGroupChat()
        ? "Пока нет сообщений в этом групповом чате. Напишите первое."
        : "Пока нет сообщений в этой переписке. Напишите первое.";
      feed.innerHTML = `<p class="messages-empty">${emptyText}</p>`;
    }
    return;
  }
  const wrapper = document.createElement("div");
  wrapper.innerHTML = html.trim();
  const next = wrapper.firstElementChild;
  if (!next) return;
  if (existing) {
    existing.replaceWith(next);
  } else {
    feed.querySelector(".messages-empty")?.remove();
    feed.appendChild(next);
  }
  void hydrateMessageAttachments(next);
}

async function deleteOwnMessage(row) {
  if (!row?.id) return;
  const uid = getCurrentUserId();
  if (String(row.sender_id) !== String(uid)) return;

  if (messageActionsSupported === false) {
    const msg = document.getElementById("messagesPageMessage");
    if (msg) {
      msg.textContent = getMessageActionsSetupHint();
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  const table = isGroupChat() ? "group_messages" : "user_messages";
  const deletedAt = new Date().toISOString();
  const { error } = await supabaseClient
    .from(table)
    .update({ deleted_at: deletedAt })
    .eq("id", row.id)
    .eq("sender_id", uid);

  const msg = document.getElementById("messagesPageMessage");
  if (error) {
    console.error("Ошибка удаления сообщения:", error);
    if (noteMessageActionsSupport(error)) {
      if (msg) {
        msg.textContent = getMessageActionsSetupHint();
        msg.classList.add("messages-page-message--error");
      }
      return;
    }
    if (msg) {
      msg.textContent = "Не удалось удалить сообщение.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  messageActionsSupported = true;
  const updated = { ...row, deleted_at: deletedAt };
  rememberFeedMessages([updated]);
  replaceMessageElement(updated);

  if (composerEditing && String(composerEditing.id) === String(row.id)) {
    composerEditing = null;
    const input = document.getElementById("messagesComposerInput");
    if (input) {
      input.value = "";
      resizeMessagesComposerInput(input);
    }
    syncComposerContextBar();
  }
  if (composerReplyTo && String(composerReplyTo.id) === String(row.id)) {
    composerReplyTo = null;
    syncComposerContextBar();
  }
  hideMessageActionMenu();
}

async function saveEditedMessage() {
  const input = document.getElementById("messagesComposerInput");
  const msg = document.getElementById("messagesPageMessage");
  const sendBtn = document.getElementById("messagesSendBtn");
  if (!input || !composerEditing) return;

  const body = input.value.trim();
  if (!body && !messageHasAttachment(composerEditing)) {
    if (msg) {
      msg.textContent = "Введите текст сообщения.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  const uid = getCurrentUserId();
  if (!uid) return;

  if (messageActionsSupported === false) {
    if (msg) {
      msg.textContent = getMessageActionsSetupHint();
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  if (sendBtn) sendBtn.disabled = true;
  if (msg) {
    msg.textContent = "";
    msg.classList.remove("messages-page-message--error");
  }

  const editedAt = new Date().toISOString();
  const table = isGroupChat() ? "group_messages" : "user_messages";
  const { data, error } = await supabaseClient
    .from(table)
    .update({ body, edited_at: editedAt })
    .eq("id", composerEditing.id)
    .eq("sender_id", uid)
    .select(isGroupChat()
      ? withMessageActionColumns(withAttachmentColumns("id, chat_id, sender_id, sender_email, body, created_at"))
      : messageSelectColumns())
    .maybeSingle();

  if (sendBtn) sendBtn.disabled = false;

  if (error) {
    console.error("Ошибка изменения сообщения:", error);
    if (noteMessageActionsSupport(error)) {
      if (msg) {
        msg.textContent = getMessageActionsSetupHint();
        msg.classList.add("messages-page-message--error");
      }
      return;
    }
    if (msg) {
      msg.textContent = "Не удалось изменить сообщение.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  messageActionsSupported = true;
  const updated = data || { ...composerEditing, body, edited_at: editedAt };
  replaceMessageElement(updated);
  composerEditing = null;
  input.value = "";
  resizeMessagesComposerInput(input);
  syncComposerContextBar();
}

function cancelLongPress() {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
  longPressMessageEl = null;
  longPressFromPhoto = false;
}

function onFeedPointerDown(e) {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  if (e.target.closest("button, input, textarea")) return;
  if (e.target.closest("a") && !e.target.closest(".message-item-photo-link, .message-item-attachment")) {
    return;
  }
  const item = e.target.closest(".message-item[data-message-id]");
  if (!item) return;

  cancelLongPress();
  longPressTriggered = false;
  longPressMessageEl = item;
  longPressFromPhoto = Boolean(e.target.closest(".message-item-attachment"));
  longPressStartX = e.clientX;
  longPressStartY = e.clientY;

  longPressTimer = setTimeout(() => {
    longPressTimer = null;
    if (!longPressMessageEl) return;
    longPressTriggered = true;
    try {
      longPressMessageEl.releasePointerCapture?.(e.pointerId);
    } catch {
      /* ignore */
    }
    showMessageActionMenu(longPressMessageEl, longPressStartX, longPressStartY, {
      fromPhoto: longPressFromPhoto,
    });
    longPressMessageEl = null;
  }, LONG_PRESS_MS);
}

function onFeedPointerMove(e) {
  if (!longPressTimer || !longPressMessageEl) return;
  const dx = e.clientX - longPressStartX;
  const dy = e.clientY - longPressStartY;
  if (dx * dx + dy * dy > LONG_PRESS_MOVE_PX * LONG_PRESS_MOVE_PX) {
    cancelLongPress();
  }
}

function onFeedPointerUp() {
  cancelLongPress();
}

function onFeedContextMenu(e) {
  const item = e.target.closest(".message-item[data-message-id]");
  if (!item) return;
  if (e.target.closest("button, input, textarea")) return;
  if (e.target.closest("a") && !e.target.closest(".message-item-photo-link, .message-item-attachment")) {
    return;
  }
  e.preventDefault();
  clearMessageTextSelection();
  showMessageActionMenu(item, e.clientX, e.clientY, {
    fromPhoto: Boolean(e.target.closest(".message-item-attachment")),
  });
}

function onFeedSelectStart(e) {
  if (e.target.closest(".message-item[data-message-id]")) {
    e.preventDefault();
  }
}

function highlightMessageInFeed(messageId) {
  const feed = document.getElementById("messagesFeed");
  const el = feed?.querySelector(`[data-message-id="${messageId}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.add("message-item--flash");
  setTimeout(() => el.classList.remove("message-item--flash"), 1200);
}

function runReactionPick(emoji, messageId, messageKind) {
  if (!emoji || messageId == null || messageId === "" || !messageKind) return false;
  const now = Date.now();
  if (now - reactionPickerHandledAt < ACTION_MENU_ACTION_DEDUP_MS) return false;
  reactionPickerHandledAt = now;

  hideMessageActionMenu();
  longPressTriggered = false;
  void toggleMessageReaction(messageKind, messageId, emoji);
  return true;
}

function onReactionPickerPointerDown(e) {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const btn = e.target.closest("[data-emoji]");
  if (!btn || btn.hidden) {
    reactionPickerArmed = null;
    return;
  }
  const emoji = btn.getAttribute("data-emoji");
  if (!emoji || actionMenuMessageId == null || !actionMenuMessageKind) {
    reactionPickerArmed = null;
    return;
  }
  actionMenuPointerDown = true;
  reactionPickerArmed = {
    emoji,
    messageId: String(actionMenuMessageId),
    messageKind: actionMenuMessageKind,
    pointerId: e.pointerId,
  };
}

function onReactionPickerPointerUp(e) {
  const armed = reactionPickerArmed;
  actionMenuPointerDown = false;
  if (!armed || armed.pointerId !== e.pointerId) {
    reactionPickerArmed = null;
    return;
  }
  const btn = e.target.closest("[data-emoji]");
  reactionPickerArmed = null;
  if (!btn || btn.getAttribute("data-emoji") !== armed.emoji) return;
  e.preventDefault();
  e.stopPropagation();
  runReactionPick(armed.emoji, armed.messageId, armed.messageKind);
}

function onReactionPickerPointerCancel() {
  actionMenuPointerDown = false;
  reactionPickerArmed = null;
}

function onReactionPickerClick(e) {
  const btn = e.target.closest("[data-emoji]");
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  const emoji = btn.getAttribute("data-emoji");
  const messageId =
    reactionPickerArmed?.emoji === emoji
      ? reactionPickerArmed.messageId
      : actionMenuMessageId;
  const messageKind =
    reactionPickerArmed?.emoji === emoji
      ? reactionPickerArmed.messageKind
      : actionMenuMessageKind;
  reactionPickerArmed = null;
  actionMenuPointerDown = false;
  if (!emoji || messageId == null || !messageKind) return;
  runReactionPick(emoji, messageId, messageKind);
}

function runMessageAction(action, messageId) {
  if (!action || messageId == null || messageId === "") return false;
  const now = Date.now();
  if (now - actionMenuHandledAt < ACTION_MENU_ACTION_DEDUP_MS) return false;
  actionMenuHandledAt = now;

  const row = feedMessagesById.get(String(messageId));
  hideMessageActionMenu();
  longPressTriggered = false;
  if (!row) return false;

  if (action === "reply") {
    startReplyToMessage(row);
    return true;
  }
  if (action === "copy") {
    void copyMessageText(row);
    return true;
  }
  if (action === "create-task") {
    const text = getMessageCopyText(row);
    if (!text) return false;
    const messageKind = isGroupChat() ? "group" : "user";
    queueMicrotask(() => {
      void import("./task-create-dialog.js").then(async (m) => {
        const { parseFirstOrderIdFromMessageBody } = await import("./task-form-shared.js");
        m.openTaskCreateDialog({
          body: text,
          sourceMessageId: row.id,
          sourceMessageKind: messageKind,
          sourceOrderId: parseFirstOrderIdFromMessageBody(row.body),
        });
      });
    });
    return true;
  }
  if (action === "edit") {
    startEditMessage(row);
    return true;
  }
  if (action === "attach-to-order") {
    const meta = readAttachPhotoMetaFromRow(row);
    if (!meta) return false;
    // Открываем после текущего pointer/click, иначе document-слушатель сразу закроет список заказов.
    queueMicrotask(() => { void openAttachPhotoToOrderPicker(meta).catch(console.error); });
    return true;
  }
  if (action === "delete") {
    void deleteOwnMessage(row);
    return true;
  }
  return false;
}

function onMessageActionMenuPointerDown(e) {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const btn = e.target.closest("[data-action]");
  if (!btn || btn.hidden) {
    actionMenuArmed = null;
    return;
  }
  const action = btn.getAttribute("data-action");
  if (!action || actionMenuMessageId == null) {
    actionMenuArmed = null;
    return;
  }
  actionMenuPointerDown = true;
  // Снимок id на pointerdown: к моменту pointerup/click меню могли закрыть scroll/ghost-click.
  actionMenuArmed = {
    action,
    messageId: String(actionMenuMessageId),
    pointerId: e.pointerId,
  };
}

function onMessageActionMenuPointerUp(e) {
  const armed = actionMenuArmed;
  actionMenuPointerDown = false;
  if (!armed || armed.pointerId !== e.pointerId) {
    actionMenuArmed = null;
    return;
  }
  const btn = e.target.closest("[data-action]");
  actionMenuArmed = null;
  if (!btn || btn.getAttribute("data-action") !== armed.action) return;
  e.preventDefault();
  e.stopPropagation();
  runMessageAction(armed.action, armed.messageId);
}

function onMessageActionMenuPointerCancel() {
  actionMenuPointerDown = false;
  actionMenuArmed = null;
}

function onMessageActionMenuClick(e) {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  const action = btn.getAttribute("data-action");
  // messageId мог уже сброситься hideMessageActionMenu — берём из armed, если ещё есть.
  const messageId =
    actionMenuArmed?.action === action
      ? actionMenuArmed.messageId
      : actionMenuMessageId;
  actionMenuArmed = null;
  actionMenuPointerDown = false;
  if (!action || messageId == null) return;
  runMessageAction(action, messageId);
}

async function sendMessage() {
  if (composerEditing) {
    await saveEditedMessage();
    return;
  }

  const input = document.getElementById("messagesComposerInput");
  const msg = document.getElementById("messagesPageMessage");
  const sendBtn = document.getElementById("messagesSendBtn");
  const attachBtn = document.getElementById("messagesAttachPhotoBtn");
  if (!input) return;

  const body = input.value.trim();
  const photoFile = pendingChatPhoto?.file || null;
  if (!body && !photoFile) return;

  const uid = getCurrentUserId();
  if (!uid) return;

  if (photoFile && attachmentColumnsSupported === false) {
    if (msg) {
      msg.textContent =
        "Фото в чате не настроены. Выполните supabase_message_attachments.sql в Supabase.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  if (sendBtn) sendBtn.disabled = true;
  if (attachBtn) attachBtn.disabled = true;
  if (msg) {
    msg.textContent = "";
    msg.classList.remove("messages-page-message--error");
  }

  let uploaded = null;
  try {
    if (photoFile) {
      uploaded = await uploadChatPhoto(photoFile);
      attachmentColumnsSupported = true;
    }
  } catch (e) {
    console.error("Ошибка загрузки фото сообщения:", e);
    if (sendBtn) sendBtn.disabled = false;
    if (attachBtn) attachBtn.disabled = false;
    if (msg) {
      msg.textContent = e?.message || "Не удалось загрузить фото.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  const attachmentPayload = attachmentFieldsFromUpload(uploaded);

  const cleanupUploadedPhoto = async () => {
    if (!uploaded?.storagePath) return;
    const paths = [uploaded.storagePath];
    if (uploaded.thumbnailPath) paths.push(uploaded.thumbnailPath);
    await supabaseClient.storage.from("order-files").remove(paths).catch(() => {});
  };

  const replyPayload =
    composerReplyTo?.id != null && messageActionsSupported !== false
      ? { reply_to_id: composerReplyTo.id }
      : {};

  if (composerReplyTo && messageActionsSupported === false) {
    await cleanupUploadedPhoto();
    if (sendBtn) sendBtn.disabled = false;
    if (attachBtn) attachBtn.disabled = false;
    if (msg) {
      msg.textContent = getMessageActionsSetupHint();
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  if (isGroupChat()) {
    const groupId = parseGroupId();
    if (!groupId) {
      await cleanupUploadedPhoto();
      if (sendBtn) sendBtn.disabled = false;
      if (attachBtn) attachBtn.disabled = false;
      if (msg) {
        msg.textContent = "Не удалось определить групповой чат.";
        msg.classList.add("messages-page-message--error");
      }
      return;
    }

    const groupMessage = {
      chat_id: groupId,
      sender_id: uid,
      sender_email: getCurrentUserEmail(),
      body,
      ...attachmentPayload,
      ...replyPayload,
    };
    let { data: sentRows, error } = await supabaseClient.from("group_messages")
      .insert(groupMessage).select("id,created_at");

    if (error && noteAttachmentDimensionSupport(error) && attachmentPayload.attachment_width != null) {
      ({ data: sentRows, error } = await supabaseClient.from("group_messages")
        .insert({ ...groupMessage, ...stripAttachmentDimensionFields(attachmentPayload), attachment_width: undefined, attachment_height: undefined })
        .select("id,created_at"));
    }

    if (sendBtn) sendBtn.disabled = false;
    if (attachBtn) attachBtn.disabled = false;

    if (error) {
      console.error("Ошибка отправки сообщения в группу:", error);
      await cleanupUploadedPhoto();
      if (noteMessageActionsSupport(error) && replyPayload.reply_to_id != null) {
        if (msg) {
          msg.textContent = getMessageActionsSetupHint();
          msg.classList.add("messages-page-message--error");
        }
        return;
      }
      if (noteAttachmentSupport(error)) {
        if (msg) {
          msg.textContent =
            "Фото в чате не настроены. Выполните supabase_message_attachments.sql в Supabase.";
          msg.classList.add("messages-page-message--error");
        }
        return;
      }
      if (msg) {
        msg.textContent = noteGroupChatsSupport(error)
          ? "Групповые чаты не настроены. Выполните supabase_group_chats.sql в Supabase."
          : "Не удалось отправить сообщение.";
        msg.classList.add("messages-page-message--error");
      }
      return;
    }

    input.value = "";
    resizeMessagesComposerInput(input);
    clearPendingChatPhoto();
    composerReplyTo = null;
    syncComposerContextBar();
    hideSuggestions();
    if (sentRows?.[0]) appendMessagesToFeed([{ ...groupMessage, ...sentRows[0] }]);
    else void pollNewMessages();
    return;
  }

  if (!isPeerChat()) {
    await cleanupUploadedPhoto();
    if (sendBtn) sendBtn.disabled = false;
    if (attachBtn) attachBtn.disabled = false;
    if (msg) {
      msg.textContent = "Не удалось определить получателя.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  const users = await loadUsersDirectory();
  const peer = users.find((u) => String(u.id) === String(activePeerId));
  if (!peer) {
    await cleanupUploadedPhoto();
    if (sendBtn) sendBtn.disabled = false;
    if (attachBtn) attachBtn.disabled = false;
    if (msg) {
      msg.textContent = "Не удалось определить получателя.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }
  composerRecipients.clear();
  composerRecipients.set(peer.id, { id: peer.id, email: peer.email });

  const recipientList = [...composerRecipients.values()].filter((recipient) => recipient.id !== uid);
  if (!recipientList.length) {
    await cleanupUploadedPhoto();
    if (sendBtn) sendBtn.disabled = false;
    if (attachBtn) attachBtn.disabled = false;
    if (msg) {
      msg.textContent = "Не удалось определить получателя.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  const senderEmail = getCurrentUserEmail();
  const inserts = recipientList.map((recipient) => ({
    sender_id: uid,
    recipient_id: recipient.id,
    sender_email: senderEmail,
    recipient_email: recipient.email,
    body,
    ...attachmentPayload,
    ...replyPayload,
  }));

  let { data: sentRows, error } = await supabaseClient.from("user_messages")
    .insert(inserts).select("id,created_at,recipient_id");

  if (error && noteAttachmentDimensionSupport(error) && attachmentPayload.attachment_width != null) {
    const insertsWithoutDims = inserts.map(stripAttachmentDimensionFields);
    ({ data: sentRows, error } = await supabaseClient.from("user_messages")
      .insert(insertsWithoutDims).select("id,created_at,recipient_id"));
  }

  if (sendBtn) sendBtn.disabled = false;
  if (attachBtn) attachBtn.disabled = false;

  if (error) {
    console.error("Ошибка отправки сообщения:", error);
    await cleanupUploadedPhoto();
    if (noteMessageActionsSupport(error) && replyPayload.reply_to_id != null) {
      if (msg) {
        msg.textContent = getMessageActionsSetupHint();
        msg.classList.add("messages-page-message--error");
      }
      return;
    }
    if (noteAttachmentSupport(error)) {
      if (msg) {
        msg.textContent =
          "Фото в чате не настроены. Выполните supabase_message_attachments.sql в Supabase.";
        msg.classList.add("messages-page-message--error");
      }
      return;
    }
    if (msg) {
      msg.textContent = "Не удалось отправить сообщение.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  input.value = "";
  resizeMessagesComposerInput(input);
  clearPendingChatPhoto();
  composerReplyTo = null;
  syncComposerContextBar();
  hideSuggestions();
  if (sentRows?.length) {
    for (const row of sentRows) {
      const sent = inserts.find((item) => String(item.recipient_id) === String(row.recipient_id));
      if (sent) appendMessagesToFeed([{ ...sent, ...row }]);
    }
  } else void pollNewMessages();
}

function requestSendMessage() {
  if (composerSendPromise) return composerSendPromise;
  composerSendPromise = Promise.resolve()
    .then(() => sendMessage())
    .finally(() => {
      composerSendPromise = null;
    });
  return composerSendPromise;
}

function onFeedClick(e) {
  if (longPressTriggered) {
    longPressTriggered = false;
    e.preventDefault();
    e.stopPropagation();
    return;
  }

  const reactionBtn = e.target.closest(".message-item-reaction[data-emoji]");
  if (reactionBtn) {
    e.preventDefault();
    e.stopPropagation();
    const item = reactionBtn.closest("[data-message-id][data-message-kind]");
    const emoji = reactionBtn.getAttribute("data-emoji");
    const messageId = item?.getAttribute("data-message-id");
    const messageKind = item?.getAttribute("data-message-kind");
    if (emoji && messageId && messageKind) {
      void toggleMessageReaction(messageKind, messageId, emoji);
    }
    return;
  }

  const replyQuote = e.target.closest(".message-item-reply[data-reply-to-id]");
  if (replyQuote) {
    e.preventDefault();
    const replyId = replyQuote.getAttribute("data-reply-to-id");
    if (replyId) highlightMessageInFeed(replyId);
    return;
  }

  const link = e.target.closest(".message-order-link");
  if (!link) return;
  e.preventDefault();
  const raw = link.getAttribute("data-order-id");
  const orderId = raw != null ? Number(raw) : NaN;
  if (!Number.isFinite(orderId)) return;
  void viewOrder(orderId);
}

function onChatListClick(e) {
  const item = e.target.closest(".messages-chat-item[data-peer-id]");
  if (!item) return;
  const peerId = item.getAttribute("data-peer-id");
  if (!peerId) return;
  void openMessagesDialog(peerId);
}

function setCreateGroupError(text) {
  const el = document.getElementById("messagesCreateGroupError");
  if (!el) return;
  if (text) {
    el.textContent = text;
    el.hidden = false;
  } else {
    el.textContent = "";
    el.hidden = true;
  }
}

function clearGroupFormAvatarPreview() {
  if (groupFormAvatarObjectUrl) {
    URL.revokeObjectURL(groupFormAvatarObjectUrl);
    groupFormAvatarObjectUrl = null;
  }
  groupFormAvatarFile = null;
}

function resetGroupFormAvatarState() {
  clearGroupFormAvatarPreview();
  groupFormAvatarExistingPath = null;
  groupFormAvatarRemoved = false;
  const input = document.getElementById("messagesCreateGroupAvatarInput");
  if (input) input.value = "";
  updateGroupFormAvatarPreview();
}

function updateGroupFormAvatarPreview() {
  const preview = document.getElementById("messagesCreateGroupAvatarPreview");
  const initialEl = document.getElementById("messagesCreateGroupAvatarInitial");
  const imgEl = document.getElementById("messagesCreateGroupAvatarImg");
  const clearBtn = document.getElementById("messagesCreateGroupAvatarClearBtn");
  const nameInput = document.getElementById("messagesCreateGroupName");
  if (!preview || !initialEl || !imgEl) return;

  const name = nameInput?.value?.trim() || "";
  initialEl.textContent = avatarInitial(name || "?");
  const hue = avatarHue(editingGroupId ? toGroupPeerId(editingGroupId) : name || "group");
  preview.style.background = `hsl(${hue} 55% 88%)`;
  preview.style.color = `hsl(${hue} 45% 32%)`;

  const hasExisting = Boolean(groupFormAvatarExistingPath && !groupFormAvatarRemoved);
  const showClear = Boolean(groupFormAvatarFile || hasExisting);
  if (clearBtn) clearBtn.hidden = !showClear;

  if (groupFormAvatarObjectUrl) {
    imgEl.src = groupFormAvatarObjectUrl;
    imgEl.hidden = false;
    initialEl.hidden = true;
    return;
  }

  if (hasExisting && imgEl.getAttribute("src")) {
    imgEl.hidden = false;
    initialEl.hidden = true;
    return;
  }

  imgEl.removeAttribute("src");
  imgEl.hidden = true;
  initialEl.hidden = false;
}

async function loadExistingGroupAvatarPreview(storagePath) {
  const imgEl = document.getElementById("messagesCreateGroupAvatarImg");
  const initialEl = document.getElementById("messagesCreateGroupAvatarInitial");
  const clearBtn = document.getElementById("messagesCreateGroupAvatarClearBtn");
  if (!storagePath || !imgEl || !initialEl) return;
  try {
    const url = await resolveGroupAvatarUrl(storagePath);
    if (!url) return;
    if (groupFormAvatarFile || groupFormAvatarRemoved || groupFormAvatarExistingPath !== storagePath) {
      return;
    }
    imgEl.src = url;
    imgEl.hidden = false;
    initialEl.hidden = true;
    if (clearBtn) clearBtn.hidden = false;
  } catch (err) {
    console.warn("Не удалось загрузить текущий аватар группы:", err);
  }
}

function setGroupFormAvatarFile(file) {
  clearGroupFormAvatarPreview();
  if (!file) {
    updateGroupFormAvatarPreview();
    return;
  }
  groupFormAvatarFile = file;
  groupFormAvatarRemoved = false;
  groupFormAvatarObjectUrl = URL.createObjectURL(file);
  updateGroupFormAvatarPreview();
}

function clearGroupFormAvatarSelection() {
  clearGroupFormAvatarPreview();
  groupFormAvatarRemoved = true;
  const input = document.getElementById("messagesCreateGroupAvatarInput");
  if (input) input.value = "";
  updateGroupFormAvatarPreview();
}

function closeCreateGroupDialog() {
  const dialog = document.getElementById("messagesCreateGroupDialog");
  if (dialog?.open) dialog.close();
  setCreateGroupError("");
  groupFormMode = "create";
  editingGroupId = null;
  resetGroupFormAvatarState();
}

function renderGroupFormUsers(usersEl, selectedIds) {
  const uid = getCurrentUserId();
  const selected = new Set((selectedIds || []).map(String));
  const users = usersCache || [];
  const others = users.filter((u) => String(u.id) !== String(uid));

  usersEl.innerHTML = others.length
    ? others
        .map((user) => {
          const name = displayNameByEmail(user.email) || "—";
          const checked = selected.has(String(user.id)) ? " checked" : "";
          return `
            <label class="messages-create-group-user">
              <input type="checkbox" value="${escapeHtml(user.id)}" data-email="${escapeHtml(user.email)}"${checked} />
              <span class="messages-create-group-user-name">${escapeHtml(name)}</span>
            </label>
          `;
        })
        .join("")
    : `<p class="messages-page-message">Нет доступных пользователей.</p>`;
}

async function openGroupFormDialog({ mode, chat = null } = {}) {
  const dialog = document.getElementById("messagesCreateGroupDialog");
  const nameInput = document.getElementById("messagesCreateGroupName");
  const usersEl = document.getElementById("messagesCreateGroupUsers");
  const titleEl = document.getElementById("messagesCreateGroupDialogTitle");
  if (!dialog || !usersEl) return;

  groupFormMode = mode === "edit" ? "edit" : "create";
  editingGroupId = groupFormMode === "edit" && chat?.id ? String(chat.id) : null;
  setCreateGroupError("");
  resetGroupFormAvatarState();

  if (titleEl) {
    titleEl.textContent = groupFormMode === "edit" ? "Изменить групповой чат" : "Новый групповой чат";
  }

  await loadUsersDirectory();

  if (groupFormMode === "edit" && chat) {
    if (nameInput) nameInput.value = chat.name || "";
    renderGroupFormUsers(usersEl, chat.memberIds || []);
    groupFormAvatarExistingPath = chat.avatarStoragePath || null;
    groupFormAvatarRemoved = false;
    updateGroupFormAvatarPreview();
    if (groupFormAvatarExistingPath) {
      void loadExistingGroupAvatarPreview(groupFormAvatarExistingPath);
    }
  } else {
    if (nameInput) nameInput.value = "";
    renderGroupFormUsers(usersEl, []);
    updateGroupFormAvatarPreview();
  }

  if (typeof dialog.showModal === "function") {
    dialog.showModal();
  } else {
    dialog.setAttribute("open", "");
  }
  nameInput?.focus();
}

async function openCreateGroupDialog() {
  await openGroupFormDialog({ mode: "create" });
}

async function openEditGroupDialog() {
  if (!isGroupChat()) return;
  const groupId = parseGroupId();
  if (!groupId) return;

  if (!groupChatsById.has(groupId)) {
    await fetchMyGroupChats();
  }
  const chat = groupChatsById.get(groupId);
  if (!chat) {
    setCreateGroupError("");
    const msg = document.getElementById("messagesPageMessage");
    if (msg) {
      msg.textContent = "Групповой чат не найден.";
      msg.classList.add("messages-page-message--error");
    }
    return;
  }

  await openGroupFormDialog({ mode: "edit", chat });
}

async function resolveGroupFormAvatarPath() {
  if (groupFormAvatarFile) {
    const uploaded = await uploadChatPhoto(groupFormAvatarFile);
    return uploaded.storagePath;
  }
  if (groupFormMode === "edit") {
    if (groupFormAvatarRemoved) return null;
    return groupFormAvatarExistingPath || null;
  }
  return null;
}

async function saveCreateGroupChat() {
  const nameInput = document.getElementById("messagesCreateGroupName");
  const usersEl = document.getElementById("messagesCreateGroupUsers");
  const saveBtn = document.getElementById("messagesCreateGroupSaveBtn");
  const uid = getCurrentUserId();
  if (!uid || !nameInput || !usersEl) return;

  const name = nameInput.value.trim();
  if (!name) {
    setCreateGroupError("Укажите название группового чата.");
    nameInput.focus();
    return;
  }

  const selectedIds = [...usersEl.querySelectorAll('input[type="checkbox"]:checked')].map((input) =>
    String(input.value),
  );
  if (!selectedIds.length) {
    setCreateGroupError("Выберите хотя бы одного участника.");
    return;
  }

  const memberIds = [...new Set([uid, ...selectedIds])];

  if (saveBtn) saveBtn.disabled = true;
  setCreateGroupError("");

  let avatarStoragePath = null;
  try {
    if (groupFormAvatarFile || (groupFormMode === "edit" && (groupFormAvatarRemoved || groupFormAvatarExistingPath))) {
      avatarStoragePath = await resolveGroupFormAvatarPath();
    }
  } catch (err) {
    console.error("Ошибка загрузки картинки группы:", err);
    if (saveBtn) saveBtn.disabled = false;
    setCreateGroupError(err?.message || "Не удалось загрузить картинку чата.");
    return;
  }

  if (groupFormMode === "edit") {
    const groupId = editingGroupId;
    if (!groupId) {
      if (saveBtn) saveBtn.disabled = false;
      setCreateGroupError("Не удалось определить групповой чат.");
      return;
    }

    const payload = {
      name,
      member_ids: memberIds,
    };
    if (groupAvatarSupported !== false) {
      payload.avatar_storage_path = avatarStoragePath;
    }

    let { data, error } = await supabaseClient
      .from("group_chats")
      .update(payload)
      .eq("id", groupId)
      .select(groupChatSelectColumns())
      .single();

    if (error && noteGroupAvatarSupport(error) && "avatar_storage_path" in payload) {
      delete payload.avatar_storage_path;
      ({ data, error } = await supabaseClient
        .from("group_chats")
        .update(payload)
        .eq("id", groupId)
        .select(groupChatSelectColumns())
        .single());
    }

    if (saveBtn) saveBtn.disabled = false;

    if (error) {
      console.error("Ошибка обновления группового чата:", error);
      const msg = `${error.message || ""} ${error.details || ""} ${error.hint || ""}`.toLowerCase();
      setCreateGroupError(
        noteGroupChatsSupport(error)
          ? "Таблицы групповых чатов не созданы. Выполните supabase_group_chats.sql в Supabase."
          : msg.includes("permission") || msg.includes("policy") || error.code === "42501"
            ? "Нет прав на изменение группы. Выполните supabase_group_chats_edit.sql в Supabase."
            : "Не удалось сохранить изменения группового чата.",
      );
      return;
    }

    const previousAvatarPath = groupChatsById.get(groupId)?.avatarStoragePath || null;
    const chat = mapGroupChatRow(data || { id: groupId, name, created_by: uid, member_ids: memberIds, avatar_storage_path: avatarStoragePath });
    groupChatsById.set(chat.id, chat);
    groupChatsSupported = true;
    if (groupAvatarSupported !== false && Object.prototype.hasOwnProperty.call(payload, "avatar_storage_path")) {
      groupAvatarSupported = true;
    }
    if (previousAvatarPath && previousAvatarPath !== chat.avatarStoragePath) {
      invalidateGroupAvatarUrlCache(previousAvatarPath);
    }
    if (chat.avatarStoragePath && chat.avatarStoragePath !== previousAvatarPath) {
      invalidateGroupAvatarUrlCache(chat.avatarStoragePath);
    }

    closeCreateGroupDialog();
    updateDialogHeader();
    if (messagesView === "list") {
      void loadChatList();
    }
    return;
  }

  const insertPayload = {
    name,
    created_by: uid,
    member_ids: memberIds,
  };
  if (groupAvatarSupported !== false && avatarStoragePath) {
    insertPayload.avatar_storage_path = avatarStoragePath;
  }

  let { data, error } = await supabaseClient
    .from("group_chats")
    .insert(insertPayload)
    .select(groupChatSelectColumns())
    .single();

  if (error && noteGroupAvatarSupport(error) && "avatar_storage_path" in insertPayload) {
    delete insertPayload.avatar_storage_path;
    ({ data, error } = await supabaseClient
      .from("group_chats")
      .insert(insertPayload)
      .select(groupChatSelectColumns())
      .single());
  }

  if (saveBtn) saveBtn.disabled = false;

  if (error) {
    console.error("Ошибка создания группового чата:", error);
    setCreateGroupError(
      noteGroupChatsSupport(error)
        ? "Таблицы групповых чатов не созданы. Выполните supabase_group_chats.sql в Supabase."
        : "Не удалось создать групповой чат.",
    );
    return;
  }

  const chat = mapGroupChatRow(data);
  groupChatsById.set(chat.id, chat);
  groupChatsSupported = true;
  if (groupAvatarSupported !== false && insertPayload.avatar_storage_path) {
    groupAvatarSupported = true;
  }

  closeCreateGroupDialog();
  await openMessagesDialog(toGroupPeerId(chat.id));
}

let messagesSectionInited = false;

export function initMessagesSection() {
  if (messagesSectionInited) return;
  messagesSectionInited = true;
  window.__messagesStatusReady = true;
  const navBtn = document.getElementById("messagesNavBtn");
  const sendBtn = document.getElementById("messagesSendBtn");
  const input = document.getElementById("messagesComposerInput");
  const feed = document.getElementById("messagesFeed");
  const chatList = document.getElementById("messagesChatList");
  const backBtn = document.getElementById("messagesBackBtn");
  const createGroupBtn = document.getElementById("messagesCreateGroupBtn");
  const createGroupDialog = document.getElementById("messagesCreateGroupDialog");
  const createGroupSaveBtn = document.getElementById("messagesCreateGroupSaveBtn");
  const createGroupCancelBtn = document.getElementById("messagesCreateGroupCancelBtn");
  const createGroupCloseBtn = document.getElementById("messagesCreateGroupCloseBtn");
  const editGroupBtn = document.getElementById("messagesEditGroupBtn");
  const groupAvatarPickBtn = document.getElementById("messagesCreateGroupAvatarPickBtn");
  const groupAvatarClearBtn = document.getElementById("messagesCreateGroupAvatarClearBtn");
  const groupAvatarInput = document.getElementById("messagesCreateGroupAvatarInput");
  const createGroupNameInput = document.getElementById("messagesCreateGroupName");

  if (backBtn) {
    backBtn.addEventListener("click", () => {
      showMessagesChatList();
    });
  }

  if (chatList) {
    chatList.addEventListener("click", onChatListClick);
  }

  if (createGroupBtn) {
    createGroupBtn.addEventListener("click", () => {
      void openCreateGroupDialog();
    });
  }

  if (editGroupBtn) {
    editGroupBtn.addEventListener("click", () => {
      void openEditGroupDialog();
    });
  }

  if (groupAvatarPickBtn && groupAvatarInput) {
    groupAvatarPickBtn.addEventListener("click", () => {
      groupAvatarInput.click();
    });
  }

  if (groupAvatarClearBtn) {
    groupAvatarClearBtn.addEventListener("click", () => {
      clearGroupFormAvatarSelection();
    });
  }

  if (groupAvatarInput) {
    groupAvatarInput.addEventListener("change", () => {
      const file = groupAvatarInput.files?.[0] || null;
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        setCreateGroupError("Выберите файл изображения.");
        groupAvatarInput.value = "";
        return;
      }
      setCreateGroupError("");
      setGroupFormAvatarFile(file);
    });
  }

  if (createGroupNameInput) {
    createGroupNameInput.addEventListener("input", () => {
      updateGroupFormAvatarPreview();
    });
  }

  if (createGroupSaveBtn) {
    createGroupSaveBtn.addEventListener("click", () => {
      void saveCreateGroupChat();
    });
  }

  if (createGroupCancelBtn) {
    createGroupCancelBtn.addEventListener("click", () => {
      closeCreateGroupDialog();
    });
  }

  if (createGroupCloseBtn) {
    createGroupCloseBtn.addEventListener("click", () => {
      closeCreateGroupDialog();
    });
  }

  if (createGroupDialog) {
    createGroupDialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      closeCreateGroupDialog();
    });
  }

  if (sendBtn) {
    // На iPhone при открытой клавиатуре кнопка меняет положение между началом
    // касания и click. Safari считает, что палец отпущен уже не над кнопкой,
    // закрывает клавиатуру и теряет первую отправку. Для touch/pen отправляем
    // на pointerdown и не даём кнопке забрать фокус у textarea.
    sendBtn.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch" && e.pointerType !== "pen") return;
      if (sendBtn.disabled) return;
      e.preventDefault();
      composerSendTouchHandledAt = Date.now();
      void requestSendMessage();
    });
    sendBtn.addEventListener("click", (e) => {
      if (Date.now() - composerSendTouchHandledAt < 800) {
        e.preventDefault();
        return;
      }
      void requestSendMessage();
    });
  }

  const msgEl = document.getElementById("messagesPageMessage");
  if (feed) {
    feed.addEventListener("click", onFeedClick);
    feed.addEventListener("pointerdown", onFeedPointerDown);
    feed.addEventListener("pointermove", onFeedPointerMove);
    feed.addEventListener("pointerup", onFeedPointerUp);
    feed.addEventListener("pointercancel", onFeedPointerUp);
    feed.addEventListener("contextmenu", onFeedContextMenu);
    feed.addEventListener("selectstart", onFeedSelectStart);
    feed.addEventListener("scroll", () => {
      if (feed.scrollTop <= 160) void loadOlderMessagesPage();
    }, { passive: true });
  }

  const actionMenu = document.getElementById("messagesActionMenu");
  if (actionMenu) {
    actionMenu.addEventListener("pointerdown", onMessageActionMenuPointerDown);
    actionMenu.addEventListener("pointerup", onMessageActionMenuPointerUp);
    actionMenu.addEventListener("pointercancel", onMessageActionMenuPointerCancel);
    actionMenu.addEventListener("click", onMessageActionMenuClick);
  }

  const reactionPicker = document.getElementById("messagesReactionPicker");
  if (reactionPicker) {
    reactionPicker.addEventListener("pointerdown", onReactionPickerPointerDown);
    reactionPicker.addEventListener("pointerup", onReactionPickerPointerUp);
    reactionPicker.addEventListener("pointercancel", onReactionPickerPointerCancel);
    reactionPicker.addEventListener("click", onReactionPickerClick);
  }

  const contextCloseBtn = document.getElementById("messagesComposerContextClose");
  if (contextCloseBtn) {
    contextCloseBtn.addEventListener("click", () => {
      if (composerEditing) {
        const inputEl = document.getElementById("messagesComposerInput");
        if (inputEl) {
          inputEl.value = "";
          resizeMessagesComposerInput(inputEl);
        }
      }
      composerReplyTo = null;
      composerEditing = null;
      syncComposerContextBar();
    });
  }

  const orderPickBtn = document.getElementById("messagesPickOrderBtn");
  const attachPhotoBtn = document.getElementById("messagesAttachPhotoBtn");
  const attachPhotoMenu = document.getElementById("messagesAttachPhotoMenu");
  const attachGalleryBtn = document.getElementById("messagesAttachPhotoGalleryBtn");
  const attachCameraBtn = document.getElementById("messagesAttachPhotoCameraBtn");
  const galleryInput = document.getElementById("messagesPhotoGalleryInput");
  const cameraInput = document.getElementById("messagesPhotoCameraInput");
  const pendingRemoveBtn = document.getElementById("messagesPendingAttachmentRemove");
  const pendingCropBtn = document.getElementById("messagesPendingAttachmentCrop");

  if (orderPickBtn && input) {
    orderPickBtn.addEventListener("mousedown", (e) => e.preventDefault());
    orderPickBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeAttachPhotoMenu();
      void openOrderPicker(input).catch(console.error);
    });
  }

  if (attachPhotoBtn) {
    attachPhotoBtn.addEventListener("mousedown", (e) => e.preventDefault());
    attachPhotoBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (composerEditing) return;
      const menu = document.getElementById("messagesAttachPhotoMenu");
      const open = Boolean(menu && menu.hidden);
      setAttachPhotoMenuOpen(open);
      if (open) hideSuggestions();
    });
  }

  if (attachGalleryBtn && galleryInput) {
    attachGalleryBtn.addEventListener("click", () => {
      closeAttachPhotoMenu();
      galleryInput.value = "";
      galleryInput.click();
    });
  }

  if (attachCameraBtn && cameraInput) {
    attachCameraBtn.addEventListener("click", () => {
      closeAttachPhotoMenu();
      cameraInput.value = "";
      cameraInput.click();
    });
  }

  if (galleryInput) {
    galleryInput.addEventListener("change", () => {
      void handleChatPhotoPicked(galleryInput.files);
      galleryInput.value = "";
    });
  }

  if (cameraInput) {
    cameraInput.addEventListener("change", () => {
      void handleChatPhotoPicked(cameraInput.files);
      cameraInput.value = "";
    });
  }

  if (pendingCropBtn) {
    pendingCropBtn.addEventListener("click", () => {
      void handlePendingChatPhotoCrop();
    });
  }

  if (pendingRemoveBtn) {
    pendingRemoveBtn.addEventListener("click", () => {
      clearPendingChatPhoto();
    });
  }

  document.addEventListener("click", (e) => {
    const menu = document.getElementById("messagesActionMenu");
    const picker = document.getElementById("messagesReactionPicker");
    const menuOpen = menu && !menu.hidden;
    const pickerOpen = picker && !picker.hidden;
    if (
      (menuOpen || pickerOpen) &&
      !(menu && menu.contains(e.target)) &&
      !(picker && picker.contains(e.target)) &&
      !e.target.closest(".message-item--menu-open") &&
      !actionMenuPointerDown &&
      !isActionMenuDismissGraceActive()
    ) {
      hideMessageActionMenu();
    }

    const wrap = document.querySelector(".messages-attach-photo-wrap");
    if (!wrap || wrap.contains(e.target)) {
      /* keep menu if click is inside wrap; still may close order attach picker below */
    } else if (attachPhotoMenu && !attachPhotoMenu.hidden) {
      closeAttachPhotoMenu();
    }

    if (activePicker === "attach-to-order") {
      const suggestions = document.getElementById("messagesComposerSuggestions");
      const onSuggestions = suggestions && !suggestions.hidden && suggestions.contains(e.target);
      const onActionMenu = Boolean(e.target.closest("#messagesActionMenu"));
      if (!onSuggestions && !onActionMenu) {
        hideSuggestions();
      }
    }
  });

  document.addEventListener(
    "scroll",
    () => {
      const menu = document.getElementById("messagesActionMenu");
      const picker = document.getElementById("messagesReactionPicker");
      const menuOpen = menu && !menu.hidden;
      const pickerOpen = picker && !picker.hidden;
      if (!menuOpen && !pickerOpen) return;
      // Micro-scroll / rubber-band / scrollIntoView на iOS во время tap по «Ответить»
      // раньше закрывали меню до click и сбрасывали actionMenuMessageId.
      if (actionMenuPointerDown || isActionMenuDismissGraceActive()) return;
      hideMessageActionMenu();
    },
    true,
  );

  if (input) {
    let debounceTimer = null;
    let composerViewportFrame = 0;
    let composerViewportTimer = 0;
    const resetChatDocumentScroll = () => {
      const messagesSection = document.getElementById("section-messages");
      if (!messagesSection?.classList.contains("active")) return;
      const scrollingElement = document.scrollingElement;
      if (scrollingElement && scrollingElement.scrollTop !== 0) {
        scrollingElement.scrollTop = 0;
      }
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
    };
    const keepActiveComposerAtBottom = () => {
      if (
        document.activeElement !== input ||
        messagesView !== "dialog" ||
        !activePeerId
      ) {
        return;
      }
      const activeFeed = document.getElementById("messagesFeed");
      if (!activeFeed || !isMessagesFeedForPeer()) return;
      if (composerViewportFrame) cancelAnimationFrame(composerViewportFrame);
      composerViewportFrame = requestAnimationFrame(() => {
        composerViewportFrame = 0;
        // iOS Safari сам прокручивает весь layout viewport к textarea. Из-за
        // этого композер оказывается сверху, хотя высота чата уже уменьшена под
        // visualViewport. Возвращаем документ к началу; лента имеет свой scroll.
        resetChatDocumentScroll();
        scrollMessagesFeedToBottom(activeFeed);
      });
    };
    const settleActiveComposerViewport = () => {
      keepActiveComposerAtBottom();
      window.clearTimeout(composerViewportTimer);
      composerViewportTimer = window.setTimeout(keepActiveComposerAtBottom, 320);
    };
    resizeMessagesComposerInput(input);
    input.addEventListener("focus", () => {
      stopMessagesFeedBottomPin();
      settleActiveComposerViewport();
    });
    input.addEventListener("input", () => {
      resizeMessagesComposerInput(input);
      settleActiveComposerViewport();
      if (msgEl) msgEl.classList.remove("messages-page-message--error");
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void updateComposerSuggestions(input).catch(console.error);
      }, SUGGEST_DEBOUNCE_MS);
    });

    input.addEventListener("keydown", (e) => {
      const list = document.getElementById("messagesComposerSuggestions");
      // Enter вставляет новую строку (как в мессенджерах); отправка — кнопкой.
      if (!list || list.hidden) return;

      const items = [...list.querySelectorAll("li")];
      let idx = items.findIndex((li) => li.getAttribute("aria-selected") === "true");
      if (e.key === "ArrowDown") {
        e.preventDefault();
        idx = Math.min(idx + 1, items.length - 1);
        items.forEach((li, i) => li.setAttribute("aria-selected", i === idx ? "true" : "false"));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        idx = Math.max(idx - 1, 0);
        items.forEach((li, i) => li.setAttribute("aria-selected", i === idx ? "true" : "false"));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const selected = items[idx];
        if (selected) selected.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      } else if (e.key === "Escape") {
        hideSuggestions();
      }
    });

    input.addEventListener("blur", () => {
      window.clearTimeout(composerViewportTimer);
      if (composerViewportFrame) cancelAnimationFrame(composerViewportFrame);
      composerViewportFrame = 0;
      setTimeout(hideSuggestions, 150);
    });
    window.visualViewport?.addEventListener("resize", keepActiveComposerAtBottom);
    window.visualViewport?.addEventListener("scroll", keepActiveComposerAtBottom);
  }

  window.dispatchEvent(new CustomEvent("messages-status-ready"));
}

export { ORDER_TOKEN_RE, GROUP_PEER_PREFIX };


