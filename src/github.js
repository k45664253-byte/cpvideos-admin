// Reads and writes videos.json in the GitHub repo through the GitHub API.

const config = require("./config");

const API = "https://api.github.com";

class ConflictError extends Error {}

function fileUrl() {
  return API + "/repos/" + config.githubRepo + "/contents/" + encodeURIComponent(config.githubFile);
}

async function request(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: {
      "Authorization": "Bearer " + config.githubToken,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "cpvideos-admin",
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  });

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (e) {
    data = null;
  }

  return { status: response.status, data };
}

// Returns { doc, sha }. If the file does not exist yet, returns an empty list.
async function getJson() {
  const url = fileUrl() + "?ref=" + encodeURIComponent(config.githubBranch);
  const { status, data } = await request("GET", url);

  if (status === 404) {
    return { doc: { free: [], locked: [] }, sha: null };
  }
  if (status !== 200 || !data || typeof data.content !== "string") {
    throw new Error("GitHub read failed (" + status + "). Check GITHUB_TOKEN and GITHUB_REPO.");
  }

  const raw = Buffer.from(data.content, "base64").toString("utf8");
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (e) {
    throw new Error("videos.json on GitHub is not valid JSON. Fix it on GitHub, then try again.");
  }

  return { doc, sha: data.sha };
}

async function putJson(doc, sha, message) {
  const body = {
    message,
    content: Buffer.from(JSON.stringify(doc, null, 2) + "\n", "utf8").toString("base64"),
    branch: config.githubBranch
  };
  if (sha) {
    body.sha = sha;
  }

  const { status, data } = await request("PUT", fileUrl(), body);

  if (status === 409 || status === 422) {
    // The file changed on GitHub since we read it.
    throw new ConflictError((data && data.message) || "File changed on GitHub");
  }
  if (status !== 200 && status !== 201) {
    throw new Error("GitHub save failed (" + status + "). Check that GITHUB_TOKEN can write to the repo.");
  }
}

module.exports = {
  getJson,
  putJson,
  ConflictError
};
