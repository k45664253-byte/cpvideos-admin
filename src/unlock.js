// "Unlock all" codes, made and checked only on the server.
// Each code only works for the Device ID it was made for.

const crypto = require("crypto");
const config = require("./config");

// Limits for the app's check, to stop people guessing codes.
// The IP limit is higher because many mobile users share one IP address.
const MAX_CHECKS_PER_DEVICE = 10;
const MAX_CHECKS_PER_IP = 60;
const CHECK_WINDOW_MS = 60 * 60 * 1000;
const checks = new Map();

function normalizeDeviceId(raw) {
  const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean.padStart(16, "0").slice(0, 16);
}

function isValidDeviceId(raw) {
  const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean.length === 16;
}

function codeFor(deviceId) {
  const id = normalizeDeviceId(deviceId);
  const hash = crypto.createHmac("sha256", config.unlockSecret).update(id).digest();
  return hash.subarray(0, 4).toString("hex").toUpperCase();
}

function codeMatches(deviceId, code) {
  const typed = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const expected = codeFor(deviceId);
  if (typed.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(typed), Buffer.from(expected));
}

function tooManyChecks(key, max) {
  const now = Date.now();
  const entry = checks.get(key);
  if (!entry || now - entry.first > CHECK_WINDOW_MS) {
    checks.set(key, { count: 1, first: now });
    return false;
  }
  entry.count++;
  return entry.count > max;
}

// Public: called by the app. No login, but limited per IP address and per device.
function verifyHandler(req, res) {
  const body = req.body || {};
  const deviceId = body.deviceId;
  const code = body.code;

  if (!isValidDeviceId(deviceId) || !code) {
    return res.status(400).json({ ok: false, error: "Enter your unlock code." });
  }

  const ip = req.ip || "unknown";
  const deviceKey = "device:" + normalizeDeviceId(deviceId);
  if (tooManyChecks("ip:" + ip, MAX_CHECKS_PER_IP) || tooManyChecks(deviceKey, MAX_CHECKS_PER_DEVICE)) {
    return res.status(429).json({ ok: false, error: "Too many tries. Wait an hour and try again." });
  }

  if (!codeMatches(deviceId, code)) {
    return res.status(400).json({ ok: false, error: "That code doesn't match this device. Check it and try again." });
  }

  return res.json({ ok: true });
}

// Admin: makes a code for a buyer's Device ID.
function makeCodeHandler(req, res) {
  const deviceId = req.body && req.body.deviceId;
  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({ error: "A Device ID has 16 letters and numbers. Check it and try again." });
  }
  return res.json({ deviceId: normalizeDeviceId(deviceId), code: codeFor(deviceId) });
}

module.exports = {
  verifyHandler,
  makeCodeHandler
};
