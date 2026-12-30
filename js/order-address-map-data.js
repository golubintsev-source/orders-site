/** Coordinates stored on orders use latitude, longitude, in that order. */
export function parseOrderCoordinates(raw) {
  const match = String(raw ?? "").trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  return validMapPoint({ lat, lon });
}

export function validMapPoint(point) {
  if (point?.lat == null || point?.lon == null || point.lat === "" || point.lon === "") return null;
  const lat = Number(point?.lat);
  const lon = Number(point?.lon);
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180
    ? { lat, lon }
    : null;
}

const savedAddressPoints = new Map();

export function addressPointKey(address) {
  return String(address ?? "").split("//")[0].trim().toLowerCase();
}

export function getCachedAddressPoint(address) {
  return savedAddressPoints.get(addressPointKey(address)) || null;
}

export function hasCachedAddressPoint(address) {
  return savedAddressPoints.has(addressPointKey(address));
}

export function rememberAddressPoint(key, point) {
  savedAddressPoints.set(key, validMapPoint(point));
}

export function orderAddressMapButtonHtml(point) {
  const coordinates = validMapPoint(point);
  if (!coordinates) return "";
  return `<button type="button" class="orders-address-map-btn" data-lat="${coordinates.lat}" data-lon="${coordinates.lon}" title="Показать адрес на Яндекс Картах" aria-label="Показать адрес на Яндекс Картах"><svg viewBox="0 0 24 32" width="16" height="20" aria-hidden="true"><path d="M12 1C5.9 1 1 5.9 1 12c0 8 11 19 11 19s11-11 11-19C23 5.9 18.1 1 12 1Z" fill="#f44336"/><circle cx="12" cy="12" r="4" fill="white"/></svg></button>`;
}

export function yandexMapWidgetUrl(point) {
  const coordinates = validMapPoint(point);
  if (!coordinates) return null;
  const url = new URL("https://yandex.ru/map-widget/v1/");
  url.searchParams.set("ll", `${coordinates.lon},${coordinates.lat}`);
  url.searchParams.set("z", "16");
  url.searchParams.set("pt", `${coordinates.lon},${coordinates.lat},pm2rdm`);
  return url.toString();
}

export function yandexMapPageUrl(point) {
  const widget = yandexMapWidgetUrl(point);
  if (!widget) return null;
  return widget.replace("/map-widget/v1/", "/maps/");
}
