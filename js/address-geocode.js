import { supabaseClient } from "./config.js";
import { rememberAddressPoint } from "./order-address-map-data.js";

const pendingByInput = new WeakMap();
let legacySecretMissing = false;

export async function requestDadataCoordinates(payload) {
  if (payload.address && legacySecretMissing) return { coordinates: null, unavailable: true };
  const { data } = await supabaseClient.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) return { coordinates: null, unavailable: true };
  try {
    const response = await fetch("/api/address-suggest", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      if (payload.address && response.status === 503) {
        const failure = await response.json().catch(() => ({}));
        if (failure.code === "secret_not_configured") legacySecretMissing = true;
      }
      return { coordinates: null, unavailable: true };
    }
    return await response.json();
  } catch (error) {
    console.warn("DaData coordinates:", error);
    return { coordinates: null, unavailable: true };
  }
}

export function startSelectedAddressLookup(input, item) {
  if (item?.source !== "dadata" || !item.unrestrictedValue) {
    pendingByInput.delete(input);
    return;
  }
  // Keep the promise: the user may save before the second DaData request finishes.
  const promise = requestDadataCoordinates({ unrestrictedValue: item.unrestrictedValue });
  pendingByInput.set(input, { address: item.value, promise });
}

export async function selectedCoordinatesForInput(input, address) {
  const picked = input && pendingByInput.get(input);
  if (!picked || picked.address !== address || input.value.trim() !== address) return null;
  return (await picked.promise)?.coordinates || null;
}

export function addressGeoKey(address) {
  return String(address || "").split("//")[0].trim().toLowerCase() || null;
}

/** Never overwrite saved manual coordinates or a previously checked address. */
export async function saveNewAddressCoordinates(address, coords) {
  const addressKey = addressGeoKey(address);
  if (!addressKey || !coords || !Number.isFinite(coords.lat) || !Number.isFinite(coords.lon)) return false;
  try {
    const { data, error } = await supabaseClient.from("route_sheet_address_geo")
      .select("address_key, lat, lon").eq("address_key", addressKey).maybeSingle();
    if (error) return false;
    if (data) {
      rememberAddressPoint(addressKey, data);
      return true;
    }
    const { error: writeError } = await supabaseClient.from("route_sheet_address_geo")
      .insert({ address_key: addressKey, lat: coords.lat, lon: coords.lon, km_office: null });
    // A concurrent save of the same address is fine.
    if (!writeError) rememberAddressPoint(addressKey, coords);
    return !writeError || writeError.code === "23505";
  } catch (error) {
    console.warn("Address coordinates save:", error);
    return false;
  }
}
