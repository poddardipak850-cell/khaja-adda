// services/upload.js - secure file upload configuration & magic-byte image validation
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");

const PROOF_DIR = path.join(__dirname, "..", "uploads", "proofs");
const QR_DIR = path.join(__dirname, "..", "uploads", "qr");

fs.mkdirSync(PROOF_DIR, { recursive: true });
fs.mkdirSync(QR_DIR, { recursive: true });

const ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const EXT_BY_MIME = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

function makeStorage(destDir, prefix) {
  return multer.diskStorage({
    destination(req, file, cb) {
      cb(null, destDir);
    },
    filename(req, file, cb) {
      const ext = EXT_BY_MIME[file.mimetype] || ".bin";
      const rand = crypto.randomBytes(8).toString("hex");
      cb(null, `${prefix}-${Date.now()}-${rand}${ext}`);
    },
  });
}

function imageFileFilter(req, file, cb) {
  if (!ALLOWED_MIMES.has(file.mimetype)) {
    const err = new Error("Only JPG, PNG, or WEBP image files are allowed.");
    err.statusCode = 400;
    return cb(err);
  }
  cb(null, true);
}

const uploadProof = multer({
  storage: makeStorage(PROOF_DIR, "proof"),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: imageFileFilter,
});

const uploadQr = multer({
  storage: makeStorage(QR_DIR, "qr"),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: imageFileFilter,
});

function hasValidImageMagicBytes(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    if (bytesRead < 12) return false;
    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return true;
    }
    // WEBP: RIFF....WEBP
    if (
      buf.toString("ascii", 0, 4) === "RIFF" &&
      buf.toString("ascii", 8, 12) === "WEBP"
    ) {
      return true;
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

function safeRemoveFile(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
}

module.exports = {
  PROOF_DIR,
  QR_DIR,
  uploadProof,
  uploadQr,
  hasValidImageMagicBytes,
  safeRemoveFile,
};
