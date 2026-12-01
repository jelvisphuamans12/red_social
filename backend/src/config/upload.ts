import multer from "multer";
import path from "path";
import fs from "fs";
import crypto from "crypto";

// Límites de las publicaciones
export const MAX_FILES = 10;
export const MAX_FILE_MB = 20;
export const MAX_TOTAL_MB = 50;

// Tipos de archivos permitidos
const allowedMimeTypes = new Set([
  // Imágenes
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  // Videos
  "video/mp4",
  "video/webm",
  "video/quicktime",
  // Documentos
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  // Archivos de texto
  "text/plain",
]);

const fileFilter: multer.Options["fileFilter"] = (_req, file, cb) => {
  if (allowedMimeTypes.has(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Tipo de archivo no permitido"));
  }
};

// Las publicaciones también admiten audio
const audioMimeTypes = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/ogg",
  "audio/webm",
  "audio/aac",
  "audio/mp4",
  "audio/x-m4a",
]);

const postFileFilter: multer.Options["fileFilter"] = (req, file, cb) => {
  if (audioMimeTypes.has(file.mimetype)) {
    cb(null, true);
  } else {
    fileFilter!(req, file, cb);
  }
};

// ---------- Publicaciones: en memoria, para enviarlas a Supabase ----------
export const postUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: MAX_FILES },
  fileFilter: postFileFilter,
});

// ---------- Otras rutas: en disco, igual que antes ----------
const uploadDir = path.resolve(process.cwd(), "uploads");

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    // Se crea al subir, no al iniciar el servidor
    fs.mkdir(uploadDir, { recursive: true }, (error) => cb(error, uploadDir));
  },
  filename: (_req, file, cb) => {
    const extension = path.extname(file.originalname).toLowerCase();
    cb(null, `${Date.now()}-${crypto.randomUUID()}${extension}`);
  },
});

export const upload = multer({
  storage: diskStorage,
  limits: { fileSize: 50 * 1024 * 1024, files: 10 },
  fileFilter,
});
