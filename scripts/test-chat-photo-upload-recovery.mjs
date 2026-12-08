import assert from "node:assert/strict";
import {
  isRetryableStorageNetworkError,
  uploadStorageObjectWithRecovery,
} from "../js/storage-upload.js";

assert.equal(isRetryableStorageNetworkError({ message: "Load failed" }), true);
assert.equal(isRetryableStorageNetworkError({ message: "new row violates row-level security policy", statusCode: 403 }), false);

let attempts = 0;
const recoveredExisting = await uploadStorageObjectWithRecovery(
  async () => {
    attempts += 1;
    if (attempts === 1) return { data: null, error: { message: "Load failed" } };
    return { data: null, error: { message: "The resource already exists", statusCode: 409 } };
  },
  { retryDelayMs: 0 }
);
assert.equal(attempts, 2);
assert.equal(recoveredExisting.error, null);
assert.equal(recoveredExisting.recovered, true);
assert.equal(recoveredExisting.alreadyExisted, true);

attempts = 0;
const recoveredRetry = await uploadStorageObjectWithRecovery(
  async () => {
    attempts += 1;
    if (attempts === 1) return { data: null, error: new TypeError("Failed to fetch") };
    return { data: { path: "messages/photo.jpg" }, error: null };
  },
  { retryDelayMs: 0 }
);
assert.equal(attempts, 2);
assert.equal(recoveredRetry.error, null);
assert.equal(recoveredRetry.data.path, "messages/photo.jpg");

attempts = 0;
const permissionDenied = await uploadStorageObjectWithRecovery(
  async () => {
    attempts += 1;
    return { data: null, error: { message: "Forbidden", statusCode: 403 } };
  },
  { retryDelayMs: 0 }
);
assert.equal(attempts, 1);
assert.equal(permissionDenied.error.statusCode, 403);

console.log("chat photo upload recovery tests: ok");
