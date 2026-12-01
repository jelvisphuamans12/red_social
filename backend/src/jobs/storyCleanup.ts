import { prisma } from "../lib/prisma";
import { removeUnusedFiles } from "../lib/storage";

export const cleanupExpiredStories = async () => {
  try {
    console.log("[CRON] Iniciando limpieza de historias expiradas...");
    const now = new Date();

    // 1. Buscar todas las historias cuyo expiresAt sea menor a la fecha actual
    const expiredStories = await prisma.story.findMany({
      where: {
        expiresAt: { lt: now },
      },
      select: {
        id: true,
        url: true,
        musicUrl: true,
      },
    });

    if (expiredStories.length === 0) {
      console.log("[CRON] No hay historias expiradas para limpiar.");
      return;
    }

    // 2. Recopilar las URLs de los archivos para borrarlos de Supabase
    const urlsToDelete: string[] = [];
    expiredStories.forEach((story) => {
      if (story.url) urlsToDelete.push(story.url);
      if (story.musicUrl) urlsToDelete.push(story.musicUrl);
    });

    // 3. Eliminar los registros de la base de datos (Prisma borrará las vistas en cascada)
    await prisma.story.deleteMany({
      where: {
        id: { in: expiredStories.map((s) => s.id) },
      },
    });

    // 4. Eliminar los archivos de Supabase Storage (solo si no se usan en otro lado)
    if (urlsToDelete.length > 0) {
      await removeUnusedFiles(urlsToDelete);
    }

    console.log(
      `[CRON] Se eliminaron ${expiredStories.length} historias expiradas con éxito.`,
    );
  } catch (error) {
    console.error("[CRON] Error al limpiar historias expiradas:", error);
  }
};
