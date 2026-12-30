import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  parseOrderCoordinates, addressPointKey, orderAddressMapButtonHtml,
  yandexMapWidgetUrl, rememberAddressPoint, getCachedAddressPoint,
} from "../js/order-address-map-data.js";

test("saved coordinates and address directory points produce a lazy map button", () => {
  assert.deepEqual(parseOrderCoordinates("48.753016, 44.495766"), { lat: 48.753016, lon: 44.495766 });
  assert.equal(parseOrderCoordinates("48.75, 190"), null);
  assert.equal(parseOrderCoordinates("not geocoded"), null);
  assert.equal(orderAddressMapButtonHtml(parseOrderCoordinates("")), "");
  assert.match(orderAddressMapButtonHtml(parseOrderCoordinates("48.753016, 44.495766")), /orders-address-map-btn/);
  assert.match(orderAddressMapButtonHtml({ lat: 48, lon: 44 }), /<svg[^>]+aria-hidden="true"/);
  assert.doesNotMatch(orderAddressMapButtonHtml({ lat: 48, lon: 44 }), /<img|yandex-maps-pin\.png/);
  assert.doesNotMatch(orderAddressMapButtonHtml({ lat: 48, lon: 44 }), /iframe|map-widget/);
  const key = addressPointKey(" Волгоград, Ленина 1 // подъезд 2 ");
  rememberAddressPoint(key, { lat: 48.753016, lon: 44.495766 });
  assert.deepEqual(getCachedAddressPoint("волгоград, ленина 1 // подъезд 3"), { lat: 48.753016, lon: 44.495766 });
});

test("widget uses longitude before latitude and marks the saved point", () => {
  const url = new URL(yandexMapWidgetUrl({ lat: 48.753016, lon: 44.495766 }));
  assert.equal(url.origin, "https://yandex.ru");
  assert.equal(url.searchParams.get("ll"), "44.495766,48.753016");
  assert.equal(url.searchParams.get("pt"), "44.495766,48.753016,pm2rdm");
});

test("orders list reads stored coordinates; map iframe is created on click", async () => {
  const [orders, map] = await Promise.all([
    readFile(new URL("../js/orders.js", import.meta.url), "utf8"),
    readFile(new URL("../js/order-address-map.js", import.meta.url), "utf8"),
  ]);
  assert.match(orders, /orderAddressMapButtonHtml\(parseOrderCoordinates\(order\.coordinates\) \|\| getCachedAddressPoint\(address\)\)/);
  assert.match(map, /export function openOrderAddressMap\(button\)[\s\S]*?document\.createElement\("iframe"\)/);
  assert.match(map, /\.from\("route_sheet_address_geo"\)[\s\S]*?\.in\("address_key", chunk\)/);
  assert.doesNotMatch(orders, /map-widget\/v1|createElement\("iframe"\)/);
});
