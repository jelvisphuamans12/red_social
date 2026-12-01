// src/lib/storage.ts
import { PrismaClient } from "@prisma/client";
import crypto from "crypto";
import path from "path";
import { supabase } from "./supabase";

const prisma = new PrismaClient();
const BUCKET = "red-social";

// Devuelve la ruta dentro del bucket, o null si la URL no es de este bucket
function getStoragePath(url: string): string | null {
  const marker = `/storage/v1/object/public/${BUCKET}/`;
  const index = url.indexOf(marker);
  if (index === -1) return null;
  return decodeURIComponent(url.slice(index + marker.length).split("?")[0]);
}

// Sube un archivo recibido en memoria y devuelve su URL pública
export async function uploadFile(
  file: Express.Multer.File,
  folder: string,
): Promise<string> {
  const extension = path
    .extname(file.originalname)
    .toLowerCase()
    .replace(/[^a-z0-9.]/g, "");
  const objectPath = `${folder}/${crypto.randomUUID()}${extension}`;

  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(objectPath, file.buffer, { contentType: file.mimetype });

  if (error) throw new Error(`Supabase: ${error.message}`);

  return supabase.storage.from(BUCKET).getPublicUrl(objectPath).data.publicUrl;
}

// Borra solo los archivos que ningún registro utiliza.
// Ante un error, conserva el archivo. Nunca lanza excepciones.
export async function removeUnusedFiles(urls: string[]): Promise<void> {
  for (const url of new Set(urls)) {
    try {
      const objectPath = getStoragePath(url);
      if (!objectPath) continue;

      const uses = await Promise.all([
        prisma.postMedia.count({ where: { url } }),
        prisma.post.count({ where: { imageUrl: url } }),
        prisma.messageMedia.count({ where: { url } }),
        prisma.story.count({ where: { OR: [{ url }, { musicUrl: url }] } }),
        prisma.user.count({
          where: { OR: [{ avatarUrl: url }, { coverUrl: url }] },
        }),
      ]);
      if (uses.some((count) => count > 0)) continue;

      const { error } = await supabase.storage
        .from(BUCKET)
        .remove([objectPath]);
      if (error) console.error("No se pudo borrar de Supabase:", url, error);
    } catch (error) {
      console.error("No se pudo limpiar el archivo; se conserva:", url, error);
    }
  }
}
