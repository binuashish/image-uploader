require("dotenv").config();
const express = require("express");
const multer = require("multer");
const { S3Client, PutObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const sharp = require("sharp");
const { v4: uuidv4 } = require("uuid");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3001;
const INSTANCE_ID = process.env.INSTANCE_ID || `instance-${PORT}`;

// ─── AWS S3 Client ────────────────────────────────────────────────────────────
const s3 = new S3Client({
  region: process.env.AWS_REGION || "us-east-1",
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

const BUCKET_NAME = process.env.S3_BUCKET_NAME;
const USE_SIGNED_URLS = process.env.USE_SIGNED_URLS === "true";

// ─── Multer – in-memory storage, 2 MB limit ───────────────────────────────────
const ALLOWED_MIME = ["image/jpeg", "image/png", "image/jpg"];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB
  fileFilter(req, file, cb) {
    if (ALLOWED_MIME.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only JPG and PNG images are allowed."));
    }
  },
});

// ─── Health check ─────────────────────────────────────────────────────────────
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    instance: INSTANCE_ID,
    port: PORT,
    timestamp: new Date().toISOString(),
  });
});

// ─── Upload endpoint ──────────────────────────────────────────────────────────
app.post("/upload", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No image file provided." });
    }

    const ext = path.extname(req.file.originalname).toLowerCase() || ".jpg";
    const uniqueName = `${Date.now()}-${uuidv4()}${ext}`;

    // ── Optional: resize to max 1920×1080 before upload (bonus) ──────────────
    let imageBuffer = req.file.buffer;
    let contentType = req.file.mimetype;

    try {
      imageBuffer = await sharp(req.file.buffer)
        .resize({ width: 1920, height: 1080, fit: "inside", withoutEnlargement: true })
        .toBuffer();
    } catch (sharpErr) {
      console.warn(`[${INSTANCE_ID}] sharp resize skipped:`, sharpErr.message);
    }

    // ── Upload to S3 ──────────────────────────────────────────────────────────
    const putCommand = new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: uniqueName,
      Body: imageBuffer,
      ContentType: contentType,
    });

    await s3.send(putCommand);

    console.log(`[${INSTANCE_ID}] Uploaded: ${uniqueName}  (client: ${req.ip})`);

    // ── Build response URL ────────────────────────────────────────────────────
    let url;
    if (USE_SIGNED_URLS) {
      const getCommand = new GetObjectCommand({ Bucket: BUCKET_NAME, Key: uniqueName });
      url = await getSignedUrl(s3, getCommand, { expiresIn: 3600 }); // 1 hour
    } else {
      url = `https://${BUCKET_NAME}.s3.amazonaws.com/${uniqueName}`;
    }

    return res.status(200).json({
      url,
      key: uniqueName,
      size: imageBuffer.length,
      instance: INSTANCE_ID,
    });
  } catch (err) {
    console.error(`[${INSTANCE_ID}] Upload error:`, err.message);

    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: "File exceeds 2 MB limit." });
    }
    if (err.message.includes("Only JPG")) {
      return res.status(415).json({ error: err.message });
    }

    return res.status(500).json({ error: "Upload failed. Please try again." });
  }
});

// ─── Multer error handler ─────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: "File exceeds 2 MB limit." });
    }
    return res.status(400).json({ error: err.message });
  }
  if (err) {
    return res.status(415).json({ error: err.message });
  }
  next();
});

// ─── Start ────────────────────────────────────────────────────────────────────
const server = app.listen(PORT, () => {
  console.log(`[${INSTANCE_ID}] Server running on port ${PORT}`);
});

module.exports = server;