import { Router, Request, Response, NextFunction } from "express";
import multer from "multer";
import { requireAuth, AuthRequest } from "../middlewares/auth.middleware";
import { uploadFile } from "../lib/storage";

// Avatar y portada: solo imágenes, en memoria, máximo 8 MB
const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (IMAGE_TYPES.has(file.mimetype)) cb(null, true);
    else cb(new Error("Solo se permiten imágenes JPG, PNG, GIF o WEBP"));
  },
});

function singleImage(field: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    imageUpload.single(field)(req, res, (error: any) => {
      if (!error) return next();
      res.status(400).json({
        error:
          error.code === "LIMIT_FILE_SIZE"
            ? "La imagen no puede superar los 8 MB"
            : error.message || "No se pudo cargar la imagen",
      });
    });
  };
}

import { PrismaClient } from "@prisma/client";

const router = Router();
const prisma = new PrismaClient();

// GET /api/users/me
router.get(
  "/me",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: "No autorizado" });
        return;
      }

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          bio: true,
          avatarUrl: true,
          coverUrl: true,
        },
      });

      if (!user) {
        res.status(404).json({ error: "Usuario no encontrado" });
        return;
      }

      res.status(200).json(user);
    } catch (error) {
      console.error("Error en GET /users/me:", error);
      res.status(500).json({ error: "Error interno del servidor" });
    }
  },
);

// PUT /api/users/me
router.put(
  "/me",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: "No autorizado" });
        return;
      }

      const { name, bio } = req.body as { name?: string; bio?: string };

      if (typeof name === "string" && name.trim().length < 2) {
        res
          .status(400)
          .json({ error: "El nombre debe tener al menos 2 caracteres" });
        return;
      }

      const updated = await prisma.user.update({
        where: { id: userId },
        data: {
          ...(typeof name === "string" ? { name: name.trim() } : {}),
          ...(typeof bio === "string" ? { bio: bio.trim() } : {}),
        },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          bio: true,
          avatarUrl: true,
          coverUrl: true,
        },
      });

      res.status(200).json(updated);
    } catch (error) {
      console.error("Error en PUT /users/me:", error);
      res.status(500).json({ error: "Error interno del servidor" });
    }
  },
);

// POST /api/users/avatar
router.post(
  "/avatar",
  requireAuth,
  singleImage("avatar"),
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: "No autorizado" });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: "No se envió ninguna imagen de perfil" });
        return;
      }

      const avatarUrl = await uploadFile(req.file, `avatars/${userId}`);

      await prisma.user.update({
        where: { id: userId },
        data: { avatarUrl },
      });

      res.status(200).json({ avatarUrl });
    } catch (error) {
      console.error("Error en POST /users/avatar:", error);
      res.status(500).json({ error: "Error al subir el avatar" });
    }
  },
);

// POST /api/users/cover
router.post(
  "/cover",
  requireAuth,
  singleImage("cover"),
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: "No autorizado" });
        return;
      }

      if (!req.file) {
        res
          .status(400)
          .json({ error: "No se envió ninguna imagen de portada" });
        return;
      }

      const coverUrl = await uploadFile(req.file, `covers/${userId}`);

      await prisma.user.update({
        where: { id: userId },
        data: { coverUrl },
      });

      res.status(200).json({ coverUrl });
    } catch (error) {
      console.error("Error en POST /users/cover:", error);
      res.status(500).json({ error: "Error al subir la portada" });
    }
  },
);

export default router;
