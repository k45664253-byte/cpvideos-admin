const express = require("express");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const Busboy = require("busboy");

const config = require("./config");
const auth = require("./auth");
const catalog = require("./catalog");
const r2 = require("./r2");
const media = require("./media");
const unlock = require("./unlock");

const PUBLIC_DIR = path.join(__dirname, "..", "public");
const VIDEO_TYPES = [".mp4", ".mov", ".m4v"];
const IMAGE_TYPES = [".jpg", ".jpeg", ".png", ".webp"];
const MAX_TITLE = 120;

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "100kb" }));

app.use((req, res, next) => {
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

// ---------- Pages ----------

app.get("/health", (req, res) => {
  res.json({ ok: true });
});

app.get("/login", (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "login.html"));
});

app.get("/", auth.requirePage, (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "admin.html"));
});

// ---------- App (public) ----------

// The app checks an "Unlock all" code here. The secret never leaves the server.
app.post("/public/unlock/verify", unlock.verifyHandler);

// ---------- Login ----------

app.post("/api/login", auth.loginHandler);
app.post("/api/logout", auth.logoutHandler);

// Everything below needs a login.
app.use("/api", auth.requireApi);

// ---------- Unlock codes (admin) ----------

app.post("/api/unlock/code", unlock.makeCodeHandler);

// ---------- Video list ----------

app.get("/api/videos", async (req, res) => {
  try {
    const data = await catalog.read();
    res.json({ videos: data, maxUploadMb: config.maxUploadMb });
  } catch (error) {
    sendError(res, error);
  }
});

// How many blurred "Coming soon" cards the app shows at the end of the list.
app.patch("/api/settings", async (req, res) => {
  const body = req.body || {};
  const value = Number(body.comingSoon);
  if (!Number.isInteger(value) || value < 0 || value > catalog.MAX_COMING_SOON) {
    return res.status(400).json({ error: "Enter a number from 0 to " + catalog.MAX_COMING_SOON + "." });
  }

  try {
    const { data } = await catalog.modify((list) => {
      list.comingSoon = catalog.comingSoonCount(value);
    }, "Set Coming soon cards: " + value);
    res.json({ videos: data });
  } catch (error) {
    sendError(res, error);
  }
});

// Rename, or move between Free and Locked.
app.patch("/api/videos/:id", async (req, res) => {
  const id = req.params.id;
  const body = req.body || {};

  let title = null;
  if (body.title !== undefined) {
    title = String(body.title).trim();
    if (title.length === 0) {
      return res.status(400).json({ error: "Enter a title." });
    }
    if (title.length > MAX_TITLE) {
      return res.status(400).json({ error: "Keep the title under " + MAX_TITLE + " characters." });
    }
  }

  try {
    const { data, result } = await catalog.modify((list) => {
      const found = catalog.find(list, id);
      if (!found) {
        return { notFound: true };
      }

      if (title !== null) {
        found.entry.title = title;
      }

      if (body.locked !== undefined) {
        const target = body.locked ? "locked" : "free";
        if (target !== found.section) {
          list[found.section].splice(found.index, 1);
          list[target].unshift(found.entry);
        }
      }
      return { notFound: false };
    }, "Update video: " + id);

    if (result.notFound) {
      return res.status(404).json({ error: "That video is no longer in the list." });
    }
    res.json({ videos: data });
  } catch (error) {
    sendError(res, error);
  }
});

// Move up or down inside its section.
app.post("/api/videos/:id/move", async (req, res) => {
  const id = req.params.id;
  const direction = req.body && req.body.direction;
  if (direction !== "up" && direction !== "down") {
    return res.status(400).json({ error: "Unknown direction." });
  }

  try {
    const { data } = await catalog.modify((list) => {
      const found = catalog.find(list, id);
      if (!found) {
        return;
      }
      const items = list[found.section];
      const target = direction === "up" ? found.index - 1 : found.index + 1;
      if (target < 0 || target >= items.length) {
        return;
      }
      const moving = items[found.index];
      items[found.index] = items[target];
      items[target] = moving;
    }, "Reorder videos");

    res.json({ videos: data });
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/videos/:id", async (req, res) => {
  const id = req.params.id;

  try {
    const { data, result } = await catalog.modify((list) => {
      const found = catalog.find(list, id);
      if (!found) {
        return null;
      }
      list[found.section].splice(found.index, 1);
      return found.entry;
    }, "Delete video: " + id);

    // Remove the files from R2 too, when they were uploaded through this admin.
    if (result) {
      for (const url of [result.url, result.thumb]) {
        const key = r2.keyFromUrl(url);
        if (key) {
          try {
            await r2.deleteKey(key);
          } catch (error) {
            console.error("Could not delete " + key + " from R2:", error.message);
          }
        }
      }
    }

    res.json({ videos: data });
  } catch (error) {
    sendError(res, error);
  }
});

// ---------- Upload ----------

app.post("/api/videos/upload", (req, res) => {
  const id = crypto.randomBytes(6).toString("hex");
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpv-"));
  const maxBytes = config.maxUploadMb * 1024 * 1024;

  const fields = {};
  const writes = [];
  let videoPath = null;
  let imagePath = null;
  let problem = null;

  let busboy;
  try {
    busboy = Busboy({ headers: req.headers, limits: { files: 2, fileSize: maxBytes, fields: 10 } });
  } catch (error) {
    cleanup(workDir);
    return res.status(400).json({ error: "Upload a file using the form." });
  }

  busboy.on("field", (name, value) => {
    fields[name] = value;
  });

  busboy.on("file", (name, file, info) => {
    const ext = path.extname(info.filename || "").toLowerCase();
    let target = null;

    if (name === "video") {
      if (!VIDEO_TYPES.includes(ext)) {
        problem = "Upload an MP4 or MOV video.";
      } else {
        videoPath = path.join(workDir, "original" + ext);
        target = videoPath;
      }
    } else if (name === "thumb" && info.filename) {
      if (!IMAGE_TYPES.includes(ext)) {
        problem = "The thumbnail must be a JPG, PNG or WEBP image.";
      } else {
        imagePath = path.join(workDir, "cover" + ext);
        target = imagePath;
      }
    }

    if (!target) {
      file.resume();
      return;
    }

    const out = fs.createWriteStream(target);
    file.on("limit", () => {
      problem = "The video is bigger than " + config.maxUploadMb + " MB.";
    });
    file.pipe(out);
    writes.push(new Promise((resolve, reject) => {
      out.on("finish", resolve);
      out.on("error", reject);
    }));
  });

  busboy.on("error", (error) => {
    cleanup(workDir);
    if (!res.headersSent) {
      res.status(400).json({ error: "The upload was interrupted. Try again." });
    }
  });

  busboy.on("close", async () => {
    try {
      await Promise.all(writes);

      const title = String(fields.title || "").trim();
      const locked = fields.locked === "true";

      if (problem) {
        return res.status(400).json({ error: problem });
      }
      if (!videoPath) {
        return res.status(400).json({ error: "Choose a video to upload." });
      }
      if (title.length === 0) {
        return res.status(400).json({ error: "Enter a title." });
      }
      if (title.length > MAX_TITLE) {
        return res.status(400).json({ error: "Keep the title under " + MAX_TITLE + " characters." });
      }

      const entry = await processAndStore(id, workDir, videoPath, imagePath, title);

      let saved;
      try {
        saved = await catalog.modify((list) => {
          list[locked ? "locked" : "free"].unshift(entry);
        }, "Add video: " + title);
      } catch (error) {
        // The list could not be saved, so remove the files we just stored.
        await removeQuietly(r2.keyFromUrl(entry.url));
        await removeQuietly(r2.keyFromUrl(entry.thumb));
        throw error;
      }

      res.json({ video: entry, videos: saved.data });
    } catch (error) {
      sendError(res, error);
    } finally {
      cleanup(workDir);
    }
  });

  req.pipe(busboy);
});

async function processAndStore(id, workDir, videoPath, imagePath, title) {
  // 1. Faststart copy, so playback starts quickly. Fall back to the original MP4 if it fails.
  const readyVideo = path.join(workDir, "video.mp4");
  try {
    await media.makeFaststart(videoPath, readyVideo);
  } catch (error) {
    if (path.extname(videoPath) === ".mp4") {
      fs.copyFileSync(videoPath, readyVideo);
    } else {
      throw userError("This video could not be converted to MP4. Export it as MP4 and try again.");
    }
  }

  // 2. Thumbnail: the uploaded image, or a frame from the video.
  const thumbFile = path.join(workDir, "thumb.jpg");
  if (imagePath) {
    try {
      await media.thumbnailFromImage(imagePath, thumbFile);
    } catch (error) {
      throw userError("The thumbnail image could not be read. Try another image, or leave it empty.");
    }
  } else {
    try {
      await media.thumbnailFromVideo(readyVideo, thumbFile);
    } catch (error) {
      throw userError("A thumbnail could not be made from this video. Add a thumbnail image and try again.");
    }
  }

  // 3. Store both in R2.
  const videoKey = "videos/" + id + ".mp4";
  const thumbKey = "thumbs/" + id + ".jpg";
  await r2.uploadFile(readyVideo, videoKey, "video/mp4");
  try {
    await r2.uploadFile(thumbFile, thumbKey, "image/jpeg");
  } catch (error) {
    await removeQuietly(videoKey);
    throw error;
  }

  return {
    id,
    title,
    thumb: r2.publicUrl(thumbKey),
    url: r2.publicUrl(videoKey)
  };
}

async function removeQuietly(key) {
  if (!key) {
    return;
  }
  try {
    await r2.deleteKey(key);
  } catch (error) {
    console.error("Cleanup failed for " + key + ":", error.message);
  }
}

function userError(message) {
  const error = new Error(message);
  error.forUser = true;
  return error;
}

function sendError(res, error) {
  console.error(error);
  if (res.headersSent) {
    return;
  }
  const message = error.forUser || /GitHub|videos\.json/.test(error.message || "")
    ? error.message
    : "Something went wrong on the server. Check the Railway logs.";
  res.status(500).json({ error: message });
}

function cleanup(dir) {
  fs.rm(dir, { recursive: true, force: true }, () => {});
}

const server = app.listen(config.port, () => {
  console.log("CP Videos admin running on port " + config.port);
});

// Long uploads from phones need more than the default time limits.
server.requestTimeout = 0;
server.headersTimeout = 120 * 1000;
server.keepAliveTimeout = 65 * 1000;
