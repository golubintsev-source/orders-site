import { supabaseClient } from "./config.js";
import {
  addressPointKey, getCachedAddressPoint, hasCachedAddressPoint,
  orderAddressMapButtonHtml, parseOrderCoordinates, rememberAddressPoint,
  validMapPoint, yandexMapPageUrl, yandexMapWidgetUrl,
} from "./order-address-map-data.js";

const pendingKeys = new Set();
const GEO_CHUNK_SIZE = 100;
let dialog = null;
let returnFocus = null;

function updateVisibleAddressIcons() {
  const table = document.getElementById("ordersTable");
  for (const cell of table?.querySelectorAll("tbody td.td-order-address[data-fulltext]") || []) {
    if (cell.querySelector(".orders-address-map-btn")) continue;
    const point = getCachedAddressPoint(cell.dataset.fulltext);
    if (!point) continue;
    cell.querySelector(".status-value")?.insertAdjacentHTML("beforebegin", orderAddressMapButtonHtml(point));
  }
}

/** Read only already saved coordinates, after the first table paint. No geocoding or map request. */
export async function hydrateVisibleOrderAddressMaps(orders) {
  const keys = [...new Set((orders || [])
    .filter((order) => order?.address && !parseOrderCoordinates(order.coordinates))
    .map((order) => addressPointKey(order.address))
    .filter((key) => key && !hasCachedAddressPoint(key) && !pendingKeys.has(key)))];
  if (!keys.length) return;
  keys.forEach((key) => pendingKeys.add(key));
  for (let i = 0; i < keys.length; i += GEO_CHUNK_SIZE) {
    const chunk = keys.slice(i, i + GEO_CHUNK_SIZE);
    try {
      const { data, error } = await supabaseClient.from("route_sheet_address_geo")
        .select("address_key, lat, lon")
        .in("address_key", chunk);
      if (error) throw error;
      chunk.forEach((key) => rememberAddressPoint(key, null));
      for (const row of data || []) {
        const point = validMapPoint(row);
        if (point && chunk.includes(row.address_key)) rememberAddressPoint(row.address_key, point);
      }
      updateVisibleAddressIcons();
    } catch (error) {
      console.warn("Не удалось прочитать сохранённые координаты адресов:", error);
    } finally {
      chunk.forEach((key) => pendingKeys.delete(key));
    }
  }
}

function ensureMapDialog() {
  if (dialog) return dialog;
  dialog = document.createElement("dialog");
  dialog.className = "orders-address-map-dialog";
  dialog.setAttribute("aria-labelledby", "ordersAddressMapTitle");
  dialog.innerHTML = `<div class="orders-address-map-panel">
    <header class="orders-address-map-header"><div><h2 id="ordersAddressMapTitle">Адрес на карте</h2><p class="orders-address-map-address"></p></div><button type="button" class="orders-address-map-close" aria-label="Закрыть карту">×</button></header>
    <div class="orders-address-map-frame"></div>
    <a class="orders-address-map-external" target="_blank" rel="noopener noreferrer">Открыть в Яндекс Картах</a>
  </div>`;
  dialog.querySelector(".orders-address-map-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => {
    dialog.querySelector(".orders-address-map-frame").replaceChildren();
    returnFocus?.focus();
    returnFocus = null;
  });
  document.body.append(dialog);
  return dialog;
}

export function openOrderAddressMap(button) {
  const point = validMapPoint({ lat: button?.dataset.lat, lon: button?.dataset.lon });
  if (!point) return;
  const mapDialog = ensureMapDialog();
  const address = button.closest("td.td-order-address")?.dataset.fulltext || "";
  mapDialog.querySelector(".orders-address-map-address").textContent = address;
  const frame = document.createElement("iframe");
  frame.title = `Яндекс Карты: ${address}`;
  frame.src = yandexMapWidgetUrl(point);
  frame.loading = "lazy";
  frame.referrerPolicy = "no-referrer";
  mapDialog.querySelector(".orders-address-map-frame").replaceChildren(frame);
  mapDialog.querySelector(".orders-address-map-external").href = yandexMapPageUrl(point);
  returnFocus = button;
  if (!mapDialog.open) mapDialog.showModal();
}
