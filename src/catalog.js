// The video list (videos.json) and every change made to it.
// Changes run one at a time, and are retried if GitHub says the file changed in between.

const crypto = require("crypto");
const github = require("./github");

const SECTIONS = ["free", "locked"];
const MAX_COMING_SOON = 20;

let queue = Promise.resolve();

function oneAtATime(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

// Older entries (like the samples) have no id, so give them one from their video link.
function idFor(entry) {
  if (entry.id) {
    return String(entry.id);
  }
  return crypto.createHash("sha1").update(String(entry.url || "")).digest("hex").slice(0, 12);
}

function comingSoonCount(value) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number < 0) {
    return 0;
  }
  return Math.min(number, MAX_COMING_SOON);
}

function normalize(doc) {
  const data = { free: [], locked: [], comingSoon: comingSoonCount(doc && doc.comingSoon) };
  for (const section of SECTIONS) {
    const list = doc && Array.isArray(doc[section]) ? doc[section] : [];
    for (const entry of list) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      data[section].push({
        id: idFor(entry),
        title: String(entry.title || ""),
        thumb: String(entry.thumb || ""),
        url: String(entry.url || "")
      });
    }
  }
  return data;
}

function find(data, id) {
  for (const section of SECTIONS) {
    const index = data[section].findIndex((entry) => entry.id === id);
    if (index !== -1) {
      return { section, index, entry: data[section][index] };
    }
  }
  return null;
}

async function read() {
  const { doc } = await github.getJson();
  return normalize(doc);
}

// Reads the latest list, applies the change, saves it to GitHub.
function modify(change, message) {
  return oneAtATime(async () => {
    let lastError = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      const { doc, sha } = await github.getJson();
      const data = normalize(doc);
      const result = change(data);

      try {
        await github.putJson(data, sha, message);
        return { data, result };
      } catch (error) {
        if (error instanceof github.ConflictError) {
          lastError = error;
          continue;
        }
        throw error;
      }
    }

    throw lastError || new Error("Could not save to GitHub. Try again.");
  });
}

module.exports = {
  SECTIONS,
  MAX_COMING_SOON,
  comingSoonCount,
  read,
  modify,
  find
};
