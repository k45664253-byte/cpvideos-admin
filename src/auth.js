// Password login with a signed session cookie, plus a simple limit on wrong passwords.

const crypto = require("crypto");
const config = require("./config");

const COOKIE_NAME = "cpv_session";
const SESSION_DAYS = 7;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;

// Wrong-password limit: 5 tries per 15 minutes for each IP address.
const MAX_TRIES = 5;
const TRY_WINDOW_MS = 15 * 60 * 1000;
const tries = new Map();

function sign(payload) {
  return crypto.createHmac("sha256", config.sessionSecret).update(payload).digest("hex");
}

function makeToken() {
  const expires = Date.now() + SESSION_MS;
  const payload = "v1." + expires;
  return payload + "." + sign(payload);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function isValidToken(token) {
  if (!token) {
    return false;
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    return false;
  }
  const payload = parts[0] + "." + parts[1];
  if (!safeEqual(sign(payload), parts[2])) {
    return false;
  }
  const expires = Number(parts[1]);
  return Number.isFinite(expires) && expires > Date.now();
}

function readCookie(req, name) {
  const header = req.headers.cookie || "";
  const pieces = header.split(";");
  for (const piece of pieces) {
    const index = piece.indexOf("=");
    if (index === -1) {
      continue;
    }
    const key = piece.slice(0, index).trim();
    if (key === name) {
      return decodeURIComponent(piece.slice(index + 1).trim());
    }
  }
  return null;
}

function isLoggedIn(req) {
  return isValidToken(readCookie(req, COOKIE_NAME));
}

function passwordMatches(input) {
  // Compare hashes so the check takes the same time whatever is typed.
  const a = crypto.createHash("sha256").update(String(input)).digest();
  const b = crypto.createHash("sha256").update(config.adminPassword).digest();
  return crypto.timingSafeEqual(a, b);
}

function tooManyTries(ip) {
  const entry = tries.get(ip);
  if (!entry) {
    return false;
  }
  if (Date.now() - entry.first > TRY_WINDOW_MS) {
    tries.delete(ip);
    return false;
  }
  return entry.count >= MAX_TRIES;
}

function recordWrongTry(ip) {
  const entry = tries.get(ip);
  if (!entry || Date.now() - entry.first > TRY_WINDOW_MS) {
    tries.set(ip, { count: 1, first: Date.now() });
  } else {
    entry.count++;
  }
}

function setSessionCookie(res, value, maxAgeSeconds) {
  res.setHeader(
    "Set-Cookie",
    COOKIE_NAME + "=" + encodeURIComponent(value) +
      "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + maxAgeSeconds
  );
}

function loginHandler(req, res) {
  const ip = req.ip || "unknown";

  if (tooManyTries(ip)) {
    return res.status(429).json({ error: "Too many wrong passwords. Try again in 15 minutes." });
  }

  const password = req.body && req.body.password;
  if (!password || !passwordMatches(password)) {
    recordWrongTry(ip);
    return res.status(401).json({ error: "Wrong password." });
  }

  tries.delete(ip);
  setSessionCookie(res, makeToken(), SESSION_MS / 1000);
  return res.json({ ok: true });
}

function logoutHandler(req, res) {
  setSessionCookie(res, "", 0);
  return res.json({ ok: true });
}

// For the admin page: send to the login page when not logged in.
function requirePage(req, res, next) {
  if (!isLoggedIn(req)) {
    return res.redirect("/login");
  }
  return next();
}

// For the API: logged in, and every change must come from the admin page itself.
function requireApi(req, res, next) {
  if (!isLoggedIn(req)) {
    return res.status(401).json({ error: "Your session ended. Log in again." });
  }
  if (req.method !== "GET" && req.get("X-Requested-With") !== "cpv-admin") {
    return res.status(403).json({ error: "Request blocked." });
  }
  return next();
}

module.exports = {
  loginHandler,
  logoutHandler,
  requirePage,
  requireApi
};
