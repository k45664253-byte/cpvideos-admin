// Video processing with ffmpeg:
// - "faststart" so videos begin playing in the app before they finish downloading
// - thumbnails taken from the video itself (or from an image you upload)

const fs = require("fs");
const { execFile } = require("child_process");
const ffmpegPath = require("ffmpeg-static");

const THUMB_FILTER = "scale=640:360:force_original_aspect_ratio=increase,crop=640:360";

function run(args) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath, args, { timeout: 20 * 60 * 1000, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr;
        return reject(error);
      }
      return resolve();
    });
  });
}

function isUsableFile(filePath) {
  try {
    return fs.statSync(filePath).size > 0;
  } catch (e) {
    return false;
  }
}

// Copies the video into an MP4 with the index at the start. No re-encoding, so it is fast.
async function makeFaststart(input, output) {
  await run([
    "-y",
    "-i", input,
    "-map", "0:v:0",
    "-map", "0:a:0?",
    "-c", "copy",
    "-movflags", "+faststart",
    output
  ]);
  if (!isUsableFile(output)) {
    throw new Error("Faststart produced an empty file");
  }
}

// Takes one frame from the video. Tries 3 seconds in, then the first frame for very short videos.
async function thumbnailFromVideo(input, output) {
  const times = ["3", "1", "0"];
  for (const time of times) {
    try {
      await run(["-y", "-ss", time, "-i", input, "-frames:v", "1", "-vf", THUMB_FILTER, "-q:v", "4", output]);
      if (isUsableFile(output)) {
        return;
      }
    } catch (e) {
      // try the next time
    }
  }
  throw new Error("Could not make a thumbnail from this video");
}

// Resizes an uploaded image to the same thumbnail size.
async function thumbnailFromImage(input, output) {
  await run(["-y", "-i", input, "-frames:v", "1", "-vf", THUMB_FILTER, "-q:v", "4", output]);
  if (!isUsableFile(output)) {
    throw new Error("Could not read the thumbnail image");
  }
}

module.exports = {
  makeFaststart,
  thumbnailFromVideo,
  thumbnailFromImage
};
