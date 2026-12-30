import assert from "node:assert/strict";
import test from "node:test";
import {
  clearSessionCookie,
  hashPassword,
  hashSessionToken,
  readCookie,
  sessionCookie,
  verifyPassword,
} from "@/lib/devapi/accounts";

test("passwords round-trip through scrypt and reject the wrong secret", () => {
  const stored = hashPassword("eyueltemesgen82");
  assert.match(stored, /^scrypt\$16384\$8\$1\$/);
  assert.equal(verifyPassword("eyueltemesgen82", stored), true);
  assert.equal(verifyPassword("eyueltemesgen83", stored), false);
  assert.equal(verifyPassword("", stored), false);
});

test("each hash carries its own salt", () => {
  assert.notEqual(hashPassword("same-password"), hashPassword("same-password"));
});

test("a malformed stored hash is a failed login, not a crash", () => {
  assert.equal(verifyPassword("anything", "plaintext"), false);
  assert.equal(verifyPassword("anything", "scrypt$bad"), false);
  assert.equal(verifyPassword("anything", null), false);
});

test("session tokens are hashed, never stored raw", () => {
  const raw = "abc123";
  assert.match(hashSessionToken(raw), /^[0-9a-f]{64}$/);
  assert.notEqual(hashSessionToken(raw), raw);
});

test("the session cookie is httpOnly, lax and scoped to the site", () => {
  const cookie = sessionCookie("token-value", new Date(Date.now() + 60_000));
  assert.match(cookie, /^minch_dev_session=token-value; Path=\//);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Max-Age=60/);
});

test("clearing the cookie expires it", () => {
  assert.match(clearSessionCookie(), /Max-Age=0/);
});

test("cookie parsing survives extra cookies and encoded values", () => {
  const headers = new Headers({ cookie: "theme=dark; minch_dev_session=a%20b; other=1" });
  assert.equal(readCookie(headers, "minch_dev_session"), "a b");
  assert.equal(readCookie(headers, "missing"), "");
});
