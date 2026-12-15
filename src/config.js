// All settings come from Railway Variables (environment variables).
// Nothing secret is written in the code.

const crypto = require("crypto");

function required(name) {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    missing.push(name);
    return "";
  }
  return value.trim();
}

function optional(name, fallback) {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    return fallback;
  }
  return value.trim();
}

const missing = [];

const config = {
  port: Number(optional("PORT", "3000")),

  // Login
  adminPassword: required("ADMIN_PASSWORD"),
  // If not set, a random one is made at start-up (you just log in again after a restart).
  sessionSecret: optional("SESSION_SECRET", crypto.randomBytes(32).toString("hex")),

  // Cloudflare R2
  r2AccountId: required("R2_ACCOUNT_ID"),
  r2AccessKeyId: required("R2_ACCESS_KEY_ID"),
  r2SecretAccessKey: required("R2_SECRET_ACCESS_KEY"),
  r2Bucket: required("R2_BUCKET"),
  // Public address of the bucket, e.g. https://media.viralvideos.cloud (no slash at the end)
  publicMediaUrl: required("PUBLIC_MEDIA_URL").replace(/\/+$/, ""),

  // GitHub (the repo the app reads videos.json from)
  githubToken: required("GITHUB_TOKEN"),
  githubRepo: optional("GITHUB_REPO", "k45664253-byte/cpvideos-data"),
  githubBranch: optional("GITHUB_BRANCH", "main"),
  githubFile: optional("GITHUB_FILE", "videos.json"),

  // Secret that makes and checks "Unlock all" codes. Only the server knows it.
  unlockSecret: required("UNLOCK_SECRET"),

  // Largest video you can upload, in MB
  maxUploadMb: Number(optional("MAX_UPLOAD_MB", "2048"))
};

if (missing.length > 0) {
  console.error("Missing Railway Variables: " + missing.join(", "));
  console.error("Add them in Railway > your service > Variables, then redeploy.");
  process.exit(1);
}

module.exports = config;
