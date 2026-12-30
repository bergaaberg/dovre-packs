/** Where an id in an answer leads (../follow.ts): by its name and what it's in, to the requests that take it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { HOSTILE as H } from "dovre/pack-testing.ts";
import { type Field, fieldsFrom, follow } from "../follow.ts";
import type { Api } from "../found.ts";

const api = (name: string, ...ops: string[]): Api => ({ name, repo: name, roots: {}, ops: ops.map((l) => { const [method, path] = l.split(" "); return { method, path, summary: "", tag: "" } as Api["ops"][number]; }) });
const APIS = [
  api("crm", "GET /customers/{id}", "GET /addresses/{id}", "GET /companies/{uuid}", "GET /orders/{orderId}"),
  api("orders", "GET /orders", "POST /orders/search", "GET /orders/{orderId}", "DELETE /orders/{orderId}", "GET /orders/{orderId}/lines/{lineId}", "GET /cars/{regNr}", "GET /{id}", "GET /status/{name}"),
];
const to = (from: string | undefined, ...field: string[]) => follow(APIS, from, [field as unknown as Field])[0]!.map((t) => `${t.method} ${t.path} ${t.api} ${t.gap}`);
const LIST = "GET /orders orders";

test("an id goes to what it's called after, in any API", () => {
  for (const field of [["customerId"], ["customer_id"], ["CustomerID"], ["customerUuid"], ["customerIds"], ["id", "customer"], ["id", "customers"]]) assert.deepEqual(to(LIST, ...field), ["GET /customers/{id} crm id"], field.join(" in "));
  assert.deepEqual(to(LIST, "id", "billingAddress"), ["GET /addresses/{id} crm id"], "one of several words");
  assert.deepEqual(to(LIST, "id", "companies"), ["GET /companies/{uuid} crm uuid"]);
  assert.deepEqual(to(LIST, "regnr"), ["GET /cars/{regNr} orders regNr"]);
});

test("a bare id is what the request was about: its own API first, then what only reads", () => {
  const orders = ["GET /orders/{orderId} orders orderId", "GET /orders/{orderId}/lines/{lineId} orders orderId", "DELETE /orders/{orderId} orders orderId", "GET /orders/{orderId} crm orderId"];
  assert.deepEqual(to(LIST, "id"), orders);
  assert.deepEqual(to(LIST, "id", "items"), orders, "a wrapper says nothing");
  assert.deepEqual(to("POST /orders/search orders", "id"), orders);
  assert.deepEqual(to("GET /orders/{orderId} orders", "id"), orders.slice(1), "not to itself");
  assert.deepEqual(to("GET /orders/{orderId} orders", "id", "lines"), ["GET /orders/{orderId}/lines/{lineId} orders lineId"]);
  assert.deepEqual(to(undefined, "id"), [], "a pasted address is about nothing known");
});

test("what isn't an id of anything here goes nowhere", () => {
  for (const field of [["status"], ["total"], ["name", "customer"], ["name"], ["id", "warehouse"], ["customer"], ["orderNumber"], [""], [H], ["id", H], ["__proto__"], ["constructor"], ["id", "constructor"]]) assert.deepEqual(to(LIST, ...field), [], field.join(" in "));
});

test("what a page asks with is checked", () => {
  for (const v of [undefined, null, "id", {}, 1]) assert.equal(fieldsFrom(v), undefined);
  assert.deepEqual(fieldsFrom([["id", "customer"], ["id"], "id", [1], ["x".repeat(101)], ["id", 5]]), [["id", "customer"], ["id"], [""], [""], [""], ["id"]]);
  assert.equal(fieldsFrom(Array.from({ length: 5000 }, () => ["id"]))!.length, 300);
});
