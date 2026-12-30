/** What's left out of a kept request, that a file reads back as it was written, and how much of today is remembered. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readBack, scrub, written } from "../kept.ts";
import { createSent } from "../sent.ts";

const r = (more: object = {}) => ({ name: "A", method: "POST", url: "http://localhost/x", headers: "", ...more });

test("names that sign in are left out, and their lookalikes stay", () => {
  const gone = ["Authorization", "Proxy-Authorization", "Cookie", "X-Api-Key", "Ocp-Apim-Subscription-Key", "x-functions-key", "X-Auth-Token", "X-Session-Id"];
  assert.deepEqual(scrub(r({ headers: gone.map((n) => `${n}: v`).join("\n") })), { request: r({ headers: gone.map((n) => `${n}:`).join("\n") }), left: gone });
  const stay = "Accept: a\nX-Author: b\nX-Passenger: c\nX-Correlation-Id: d\nX-Empty:";
  assert.deepEqual(scrub(r({ headers: stay })).left, []);
  assert.deepEqual(scrub(r({ headers: "X-Odd: Bearer abc" })).left, ["X-Odd"]);
});

test("a body loses its secrets and nothing else", () => {
  const body = '{ "clientSecret" : "s\\"x", "author": "me", "n": 1.50, "list": ["token", "a: b"], "accessToken": null, "deep": { "Password": "p" } }';
  assert.equal(scrub(r({ body })).request.body, '{ "clientSecret" : "", "author": "me", "n": 1.50, "list": ["token", "a: b"], "accessToken": null, "deep": { "Password": "" } }');
  const form = scrub(r({ headers: "Content-Type: application/x-www-form-urlencoded", body: "a=1&client%5Fsecret=x&b=2" }));
  assert.deepEqual([form.request.body, form.left], ["a=1\n&client%5Fsecret=\n&b=2", ["client_secret"]]);
  assert.equal(scrub(r({ url: "http://localhost/eyJhbGciOiJI.eyJz.x/a?q=1&sig=2" })).request.url, "http://localhost//a?q=1&sig=");
});

test("a file reads back as it was written", () => {
  for (const x of [r(), r({ headers: "A: 1\nB:", body: "one\n\n### two\n" }), r({ from: "GET /a b/{c d} my api", url: "http://localhost/a b/{c d}", body: "\n x" })]) assert.deepEqual(readBack(written(x)), x);
  for (const x of ["", "### only a name\n", "FETCH http://localhost/\n"]) assert.equal(readBack(x), undefined);
});

test("only the last ones are remembered, and only so much of them", () => {
  const s = createSent<string, string>({ items: 3, text: 40 });
  const add = (input: string) => s.add({ at: 1e12, method: "GET", url: "", line: input, api: "", where: "", input, outcome: "" });
  for (const x of ["a", "b", "c", "d"]) add(x);
  assert.deepEqual(s.list(1e12).map((x) => x.line), ["d", "c", "b"]);
  add("x".repeat(100));
  assert.equal(s.list(1e12).length, 1, "one that's too much by itself is still the last one");
});
