/** Dovre's own sign-in to Atlassian (client.ts), against a made-up one: who may finish it, when it ends, and what may be called. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CREATE, CREATE_KIND, SEARCH, TYPES } from "../mcp.ts";
import { BACK, fakeAtlassian } from "./fake.ts";

const HOUR = 3600_000;
const read = { tool: SEARCH, input: { jql: "x" } };
const create = { tool: CREATE, input: { summary: "s" } };

test("it signs in with PKCE, keeps the sign-in over a restart, and forgets it when told", async () => {
  const at = fakeAtlassian(() => ({ ok: 1 }));
  assert.equal(at.client.state(), "connect");
  const { url, ok } = await at.connect();
  assert.equal(ok, true);
  assert.deepEqual(["response_type", "client_id", "redirect_uri", "code_challenge_method"].map((k) => url.searchParams.get(k)), ["code", "client-1", BACK, "S256"]);
  const registered = JSON.parse(at.requests.find((r) => r.url.endsWith("/register"))!.body);
  assert.deepEqual([registered.redirect_uris, registered.token_endpoint_auth_method], [[BACK], "none"]);
  assert.ok(at.requests.every((r) => r.redirect === "error"), "a redirect can't carry a token away");
  assert.deepEqual((await at.open().mcp.call([read])).results, [{ ok: true, text: '{"ok":1}' }]);
  at.client.disconnect();
  assert.doesNotMatch(readFileSync(at.file, "utf8"), /tok-|ref-/);
  assert.equal(at.open().state(), "connect");
  await assert.rejects(at.client.mcp.call([read]), /isn't connected/);
});

test("a state that's foreign, used, late or from before a disconnect finishes nothing", async () => {
  let now = 1_000_000;
  const at = fakeAtlassian(() => ({}), () => now);
  const state = async () => new URL(await at.client.connectUrl(BACK)).searchParams.get("state")!;
  assert.equal(await at.client.finish("foreign", "code"), false);
  const used = await state();
  assert.equal(await at.client.finish(used, "code"), true);
  assert.equal(await at.client.finish(used, "code"), false);
  const late = await state();
  now += 10 * 60_000 + 1;
  assert.equal(await at.client.finish(late, "code"), false);
  const before = await state();
  at.client.disconnect();
  assert.equal(await at.client.finish(before, "code"), false);
  assert.equal(at.client.state(), "connect");
});

test("it goes nowhere but Atlassian to sign in", async () => {
  for (const bad of ["https://evil.example/token", "http://mcp.atlassian.com/v1/token", "https://mcp.atlassian.com.evil.example/", "https://atlassian.com@evil.example/", undefined]) {
    const at = fakeAtlassian(() => ({}));
    at.metadata.token_endpoint = bad;
    await assert.rejects(at.client.connectUrl(BACK), /didn't say where to sign in/);
    assert.equal(at.requests.length, 1);
  }
  const refused = fakeAtlassian(() => ({}));
  refused.refuse.register = 403;
  await assert.rejects(refused.client.connectUrl(BACK), /didn't register Dovre \(403\)/);
});

test("an old token is renewed once for all; a refusal ends the sign-in, a server that's down doesn't", async () => {
  let now = 1_000_000;
  const at = fakeAtlassian(() => ({}), () => now);
  await at.connect();
  now += 2 * HOUR;
  await at.client.mcp.call([read, { ...read, input: { jql: "y" } }]);
  assert.equal(at.requests.filter((r) => r.body.includes("grant_type=refresh_token")).length, 1);
  now += 2 * HOUR;
  at.refuse.token = 503;
  await assert.rejects(at.client.mcp.call([read]), /\(503\)/);
  assert.equal(at.client.state(), "ok");
  at.refuse.token = 400;
  await assert.rejects(at.client.mcp.call([read]), (e: Error & { setup?: string }) => e.setup === "sign-in" && /ran out/.test(e.message));
  assert.equal(at.client.state(), "reconnect");
  assert.equal(at.open().state(), "reconnect");
});

test("disconnecting while a renewal is on its way stays disconnected", async () => {
  let now = 1_000_000;
  const at = fakeAtlassian(() => ({}), () => now);
  await at.connect();
  now += 2 * HOUR;
  let go = () => {};
  at.hold = new Promise((done) => { go = done; });
  const asked = assert.rejects(at.client.mcp.call([read]));
  at.client.disconnect();
  go();
  await asked;
  assert.equal(at.client.state(), "connect");
  assert.doesNotMatch(readFileSync(at.file, "utf8"), /tok-|ref-/);
});

test("a token turned down early is renewed and the read goes on; turned down again, the sign-in is over", async () => {
  const at = fakeAtlassian(() => ({}));
  await at.connect();
  at.good.clear();
  assert.equal((await at.client.mcp.call([read])).results[0]!.ok, true);
  at.refuse.mcp = 401;
  await assert.rejects(at.client.mcp.call([read]), /ran out/);
  assert.equal(at.client.state(), "reconnect");
});

test("only the tools on the list are ever sent, each through its own door", async () => {
  const at = fakeAtlassian(() => ({}));
  await at.connect();
  const sent = at.requests.length;
  await assert.rejects(at.client.mcp.call([read, { tool: "editJiraIssue", input: {} }]), /isn't one of the tools/);
  await assert.rejects(at.client.mcp.call([create]), /isn't one of the tools/);
  await assert.rejects(at.client.mcp.write(CREATE_KIND, { tool: "transitionJiraIssue", input: {} }), /isn't a write/);
  await assert.rejects(at.client.mcp.write("other", create), /isn't a write/);
  await assert.rejects(at.client.mcp.call(Array(21).fill(read)), /1 to 20/);
  assert.equal(at.requests.length, sent);
});

test("a forgotten session starts again for a read; a create is sent once whatever happens", async () => {
  const at = fakeAtlassian(() => ({}));
  await at.connect();
  await at.client.mcp.call([read]);
  at.sessions.clear();
  assert.equal((await at.client.mcp.call([read])).results[0]!.ok, true);

  const creates = () => at.requests.filter((r) => r.body.includes(`"${CREATE}"`)).length;
  at.sessions.clear();
  await assert.rejects(at.client.mcp.write(CREATE_KIND, create), /404/);
  assert.equal(creates(), 1);
  at.lose = CREATE;
  await assert.rejects(at.client.mcp.write(CREATE_KIND, create), /hang up/);
  assert.equal(creates(), 2);
  at.good.clear();
  await assert.rejects(at.client.mcp.write(CREATE_KIND, create), /turned the sign-in down/);
  assert.equal(at.client.state(), "ok", "the next read finds out whether the sign-in is over");
  assert.equal((await at.client.mcp.call([read])).results[0]!.ok, true);
  assert.equal(creates(), 3);
});

test("a tool's no is that call's answer, a stream is read too, and a blocked organisation is said", async () => {
  const at = fakeAtlassian((tool) => { if (tool === TYPES) throw new Error("No such project\nstack"); return { a: "é" }; });
  at.sse = true;
  await at.connect();
  assert.deepEqual((await at.client.mcp.call([{ tool: TYPES, input: {} }, read])).results, [{ ok: false, why: `${TYPES}: No such project` }, { ok: true, text: '{"a":"é"}' }]);
  at.refuse.mcp = 403;
  await assert.rejects(at.client.mcp.call([read]), /admins may have to allow it/);
});
