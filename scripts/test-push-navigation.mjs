import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const listeners = new Map();
const opened = [];
let windows = [];
const self = {
  location: { origin: "https://example.test" },
  addEventListener(name, handler) { listeners.set(name, handler); },
  clients: {
    async matchAll() { return windows; },
    async openWindow(url) { opened.push(url); },
  },
};
vm.runInNewContext(readFileSync(new URL("../sw.js", import.meta.url), "utf8"), {
  self, URL, console,
});

async function click(data) {
  let task;
  listeners.get("notificationclick")({
    notification: { data, close() {} },
    waitUntil(promise) { task = promise; },
  });
  if (task) await task;
}

await click({ url: "/messages?chat=group%3A123", messageId: 47 });
assert.equal(opened.pop(), "https://example.test/messages?chat=group%3A123&message=47");

const navigated = [];
windows = [{
  url: "https://example.test/orders", focused: true,
  async navigate(url) { navigated.push(url); return { async focus() {} }; },
}];
await click({ url: "/messages?chat=abc", messageId: 19 });
assert.equal(navigated.pop(), "https://example.test/messages?chat=abc&message=19");

await click({ url: "/tasks-all" });
assert.equal(navigated.pop(), "https://example.test/tasks-all");

windows = [{ url: "https://example.test/orders", async navigate() { return null; } }];
await click({ url: "/messages?chat=abc", messageId: 20 });
assert.equal(opened.pop(), "https://example.test/messages?chat=abc&message=20");
console.log("Push navigation: OK");
