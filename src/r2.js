// Cloudflare R2 storage (S3-compatible) for video files and thumbnails.

const fs = require("fs");
const { S3Client, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const { Upload } = require("@aws-sdk/lib-storage");
const config = require("./config");

const client = new S3Client({
  region: "auto",
  endpoint: "https://" + config.r2AccountId + ".r2.cloudflarestorage.com",
  credentials: {
    accessKeyId: config.r2AccessKeyId,
    secretAccessKey: config.r2SecretAccessKey
  }
});

// Uploads a local file in parts, so large videos are fine.
async function uploadFile(localPath, key, contentType) {
  const upload = new Upload({
    client,
    params: {
      Bucket: config.r2Bucket,
      Key: key,
      Body: fs.createReadStream(localPath),
      ContentType: contentType,
      // Each file name is unique, so phones and Cloudflare can cache it for a long time.
      CacheControl: "public, max-age=31536000, immutable"
    },
    queueSize: 4,
    partSize: 10 * 1024 * 1024
  });
  await upload.done();
}

async function deleteKey(key) {
  await client.send(new DeleteObjectCommand({ Bucket: config.r2Bucket, Key: key }));
}

function publicUrl(key) {
  return config.publicMediaUrl + "/" + key;
}

// Turns a public URL back into its file name in the bucket, or null if it is not ours.
function keyFromUrl(url) {
  const prefix = config.publicMediaUrl + "/";
  if (typeof url !== "string" || !url.startsWith(prefix)) {
    return null;
  }
  return url.slice(prefix.length);
}

module.exports = {
  uploadFile,
  deleteKey,
  publicUrl,
  keyFromUrl
};
