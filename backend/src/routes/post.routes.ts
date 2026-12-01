import { Router, Response, NextFunction } from "express";
import { prisma } from "../lib/prisma";
import { Prisma } from "@prisma/client"; // 👈 AGREGADO: Necesario para los tipos de Prisma
import crypto from "crypto";
import path from "path";
import { requireAuth, AuthRequest } from "../middlewares/auth.middleware";
import {
  postUpload,
  MAX_FILES,
  MAX_FILE_MB,
  MAX_TOTAL_MB,
} from "../config/upload";
import { supabase } from "../lib/supabase";
import { getAcceptedFriendIds } from "./friendship.routes";

const router = Router();

const BUCKET = "red-social";
const MAX_TEXT = 5000;

const REACTION_TYPES = ["LIKE", "LOVE", "HAHA", "WOW", "SAD", "ANGRY"] as const;
type ReactionType = (typeof REACTION_TYPES)[number];

const authorSelect = { id: true, name: true, avatarUrl: true } as const;
const reactionSelect = { userId: true, type: true } as const;

// ---------------- Utilidades ----------------

function isReactionType(value: unknown): value is ReactionType {
  return REACTION_TYPES.includes(value as ReactionType);
}

function countReactions(reactions: { type: string }[]) {
  const counts: Record<ReactionType, number> = {
    LIKE: 0,
    LOVE: 0,
    HAHA: 0,
    WOW: 0,
    SAD: 0,
    ANGRY: 0,
  };
  for (const { type } of reactions) {
    if (isReactionType(type)) counts[type]++;
  }
  return counts;
}

function summarizeReactions(
  reactions: { userId: unknown; type: string }[],
  userId: unknown,
) {
  return {
    myReaction: reactions.find((r) => r.userId === userId)?.type ?? null,
    reactionCounts: countReactions(reactions),
    reactionsCount: reactions.length,
  };
}

function parseId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function getMediaType(mimeType: string): string {
  if (mimeType.startsWith("image/")) return "IMAGE";
  if (mimeType.startsWith("video/")) return "VIDEO";
  if (mimeType.startsWith("audio/")) return "AUDIO";
  return "DOCUMENT";
}

function isUniqueConflict(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

// Regla única de visibilidad: propias, de amigos o globales.
async function visiblePostsWhere(
  userId: Parameters<typeof getAcceptedFriendIds>[0],
) {
  const friendIds = await getAcceptedFriendIds(userId);

  return {
    author: { isBanned: false },
    OR: [{ authorId: { in: [userId, ...friendIds] } }, { privacy: "GLOBAL" }],
  } satisfies Prisma.PostWhereInput;
}

async function isAdminUser(userId: NonNullable<AuthRequest["user"]>["id"]) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  return user?.role === "ADMIN" || user?.role === "ADMINISTRADOR";
}

// Envía una notificación ya guardada por Socket.IO
function emitNotification(
  req: AuthRequest,
  notification: { userId: unknown } | null,
) {
  if (!notification) return;
  req.app
    .get("io")
    ?.to(`user:${notification.userId}`)
    .emit("new_notification", notification);
}

// ---------------- Supabase Storage ----------------

// Obtiene la ruta del objeto dentro del bucket.
// Devuelve null para URLs ajenas (por ejemplo, las antiguas /uploads/...).
function getStoragePath(url: string): string | null {
  const marker = `/storage/v1/object/public/${BUCKET}/`;
  const index = url.indexOf(marker);
  if (index === -1) return null;
  return decodeURIComponent(url.slice(index + marker.length).split("?")[0]);
}

// Nunca lanza errores: un fallo de limpieza no debe romper la respuesta.
async function removeFromStorage(paths: string[]) {
  if (paths.length === 0) return;

  try {
    const { error } = await supabase.storage.from(BUCKET).remove(paths);
    if (error) console.error("Error al eliminar de Supabase:", error, paths);
  } catch (error) {
    console.error("Error al eliminar de Supabase:", error, paths);
  }
}

// Borra solo los archivos que ya no usa ningún otro registro.
// Ante cualquier duda o error, el archivo se conserva.
async function removeUnusedFiles(urls: string[]) {
  const paths: string[] = [];

  for (const url of new Set(urls)) {
    const objectPath = getStoragePath(url);
    if (!objectPath) continue;

    try {
      const uses = await Promise.all([
        prisma.postMedia.count({ where: { url } }),
        prisma.post.count({ where: { imageUrl: url } }),
        prisma.messageMedia.count({ where: { url } }),
        prisma.story.count({ where: { OR: [{ url }, { musicUrl: url }] } }),
        prisma.user.count({
          where: { OR: [{ avatarUrl: url }, { coverUrl: url }] },
        }),
      ]);
      if (uses.every((count) => count === 0)) paths.push(objectPath);
    } catch (error) {
      console.error(
        "No se pudo comprobar el archivo; se conserva:",
        url,
        error,
      );
    }
  }

  await removeFromStorage(paths);
}

// Sube en grupos de 3. Anota cada ruta subida para poder limpiar si algo falla.
async function uploadToStorage(
  files: Express.Multer.File[],
  userId: NonNullable<AuthRequest["user"]>["id"],
  uploadedPaths: string[],
) {
  const urls: string[] = new Array(files.length);

  for (let start = 0; start < files.length; start += 3) {
    // allSettled espera a todas, así no queda ninguna subida sin registrar
    const results = await Promise.allSettled(
      files.slice(start, start + 3).map(async (file, offset) => {
        const extension = path
          .extname(file.originalname)
          .toLowerCase()
          .replace(/[^a-z0-9.]/g, "");
        const objectPath = `posts/${userId}/${crypto.randomUUID()}${extension}`;

        const { error } = await supabase.storage
          .from(BUCKET)
          .upload(objectPath, file.buffer, { contentType: file.mimetype });

        if (error) throw new Error(`Supabase: ${error.message}`);

        uploadedPaths.push(objectPath);
        urls[start + offset] = supabase.storage
          .from(BUCKET)
          .getPublicUrl(objectPath).data.publicUrl;
      }),
    );

    const failed = results.find((r) => r.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }

  return urls;
}

// ---------------- Middleware de subida ----------------

function uploadPostFiles(req: AuthRequest, res: Response, next: NextFunction) {
  postUpload.array("files", MAX_FILES)(req, res, (error: unknown) => {
    if (!error) {
      next();
      return;
    }

    const { code, message } = error as { code?: string; message?: string };

    if (code === "LIMIT_FILE_SIZE") {
      res.status(413).json({
        error: `Cada archivo puede pesar como máximo ${MAX_FILE_MB} MB.`,
      });
      return;
    }

    if (code === "LIMIT_FILE_COUNT" || code === "LIMIT_UNEXPECTED_FILE") {
      res.status(400).json({
        error: `Solo puedes subir hasta ${MAX_FILES} archivos. El campo debe llamarse files.`,
      });
      return;
    }

    console.error("Error al subir archivos:", error);
    res
      .status(400)
      .json({ error: message || "No se pudieron subir los archivos." });
  });
}

// ---------------- Publicaciones ----------------

// GET /api/posts
// Paginación opcional: ?limit=20&cursor=<id del último post recibido>
router.get(
  "/",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const requestedLimit = parseId(req.query.limit);
      const limit = requestedLimit ? Math.min(requestedLimit, 50) : null;
      const cursor = parseId(req.query.cursor);

      const commentInclude = {
        author: { select: authorSelect },
        reactions: { select: reactionSelect },
      };

      const friendIds = await getAcceptedFriendIds(userId);
      const allowedAuthorIds = new Set([userId, ...friendIds]);

      const posts = await prisma.post.findMany({
        where: await visiblePostsWhere(userId),
        include: {
          _count: { select: { shares: true } },
          sharedPost: {
            include: {
              author: { select: { ...authorSelect, isBanned: true } },
              media: { orderBy: { position: "asc" } },
            },
          },
          author: { select: authorSelect },
          media: { orderBy: { position: "asc" } },
          reactions: { select: reactionSelect },
          comments: {
            where: { parentCommentId: null },
            orderBy: { createdAt: "asc" },
            include: {
              ...commentInclude,
              replies: {
                orderBy: { createdAt: "asc" },
                include: commentInclude,
              },
            },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...(limit ? { take: limit } : {}),
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });

      res.json(
        posts.map(({ reactions, comments, sharedPost, _count, ...post }) => {
          const summary = summarizeReactions(reactions, userId);

          // El original solo se muestra si ESTE usuario tiene permiso de verlo
          let visibleShared = null;
          if (
            sharedPost &&
            !sharedPost.author.isBanned &&
            (sharedPost.privacy === "GLOBAL" ||
              allowedAuthorIds.has(sharedPost.authorId))
          ) {
            const { isBanned, ...author } = sharedPost.author;
            visibleShared = { ...sharedPost, author };
          }

          return {
            ...post,
            sharedPost: visibleShared,
            sharesCount: _count.shares,
            myReaction: summary.myReaction,
            reactionCounts: summary.reactionCounts,
            likesCount: summary.reactionsCount,
            comments: comments.map((comment) => ({
              ...comment,
              ...summarizeReactions(comment.reactions, userId),
              replies: comment.replies.map((reply) => ({
                ...reply,
                ...summarizeReactions(reply.reactions, userId),
                replies: [],
              })),
            })),
          };
        }),
      );
    } catch (error) {
      console.error("Error al obtener publicaciones:", error);
      res.status(500).json({ error: "Error al obtener los posts" });
    }
  },
);

// POST /api/posts
router.post(
  "/",
  requireAuth,
  uploadPostFiles,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const files = Array.isArray(req.files) ? req.files : [];
    const uploadedPaths: string[] = [];

    try {
      const userId = req.user!.id;
      const content =
        typeof req.body?.content === "string" ? req.body.content.trim() : "";
      const rawPrivacy =
        typeof req.body?.privacy === "string"
          ? req.body.privacy.trim().toUpperCase()
          : "";
      const privacy =
        rawPrivacy === "GLOBAL" || rawPrivacy === "PUBLIC"
          ? "GLOBAL"
          : "FRIENDS";

      if (!content && files.length === 0) {
        res.status(400).json({
          error: "La publicación debe tener texto o al menos un archivo.",
        });
        return;
      }

      if (content.length > MAX_TEXT) {
        res.status(400).json({
          error: `El texto no puede superar los ${MAX_TEXT} caracteres.`,
        });
        return;
      }

      const totalSize = files.reduce((sum, file) => sum + file.size, 0);
      if (totalSize > MAX_TOTAL_MB * 1024 * 1024) {
        res.status(413).json({
          error: `Los archivos no pueden superar ${MAX_TOTAL_MB} MB en total.`,
        });
        return;
      }

      const urls = await uploadToStorage(files, userId, uploadedPaths);

      const media = files.map((file, index) => ({
        url: urls[index],
        originalName: file.originalname,
        mimeType: file.mimetype,
        fileSize: file.size,
        mediaType: getMediaType(file.mimetype),
        position: index,
        uploadedById: userId,
      }));

      const post = await prisma.post.create({
        data: {
          content,
          privacy,
          authorId: userId,
          // Se mantiene por compatibilidad con publicaciones antiguas
          imageUrl: media.find((m) => m.mediaType === "IMAGE")?.url ?? null,
          media: { create: media },
        },
        include: {
          author: { select: authorSelect },
          media: { orderBy: { position: "asc" } },
        },
      });

      res
        .status(201)
        .json({ message: "Publicación creada correctamente", post });
    } catch (error) {
      console.error("Error al crear publicación:", error);
      await removeFromStorage(uploadedPaths);
      res
        .status(500)
        .json({ error: "Error al guardar la publicación y sus archivos." });
    }
  },
);

// ---------------- Compartir en el muro ----------------

// POST /api/posts/:id/share
// Body: { content?: string, privacy?: "FRIENDS" | "GLOBAL" }
router.post(
  "/:id/share",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const postId = parseId(req.params.id);
    const content =
      typeof req.body?.content === "string" ? req.body.content.trim() : "";
    const privacy = req.body?.privacy === "GLOBAL" ? "GLOBAL" : "FRIENDS";

    if (!postId) {
      res.status(400).json({ error: "ID de publicación inválido" });
      return;
    }
    if (content.length > MAX_TEXT) {
      res.status(400).json({
        error: `El texto no puede superar los ${MAX_TEXT} caracteres.`,
      });
      return;
    }

    try {
      const userId = req.user!.id;
      const visible = await visiblePostsWhere(userId);

      const target = await prisma.post.findFirst({
        where: { id: postId, ...visible },
        select: { id: true, sharedPostId: true },
      });

      // Si ya es un compartido, se comparte el original (con su permiso)
      const original = target
        ? await prisma.post.findFirst({
            where: { id: target.sharedPostId ?? target.id, ...visible },
            select: { id: true },
          })
        : null;

      if (!original) {
        res.status(404).json({ error: "Publicación no disponible" });
        return;
      }

      const post = await prisma.post.create({
        data: {
          content,
          privacy,
          authorId: userId,
          sharedPostId: original.id,
        },
      });

      res
        .status(201)
        .json({ message: "Publicación compartida correctamente", post });
    } catch (error) {
      console.error("Error al compartir publicación:", error);
      res.status(500).json({ error: "No se pudo compartir la publicación" });
    }
  },
);

// ---------------- Reacciones a publicaciones ----------------

// POST /api/posts/:id/reaction
router.post(
  "/:id/reaction",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const postId = parseId(req.params.id);
    const type: unknown = req.body?.type;

    if (!postId) {
      res.status(400).json({ error: "ID de publicación inválido" });
      return;
    }
    if (!isReactionType(type)) {
      res.status(400).json({ error: "Tipo de reacción inválido" });
      return;
    }

    try {
      const userId = req.user!.id;
      const visible = await visiblePostsWhere(userId);

      const { notification, ...result } = await prisma.$transaction(
        async (tx) => {
          const post = await tx.post.findFirst({
            where: { id: postId, ...visible },
            select: { authorId: true },
          });
          if (!post) throw new Error("NOT_FOUND");

          const existing = await tx.reaction.findUnique({
            where: { postId_userId: { postId, userId } },
          });

          let myReaction: ReactionType | null = type;
          let notification = null;

          if (existing?.type === type) {
            await tx.reaction.delete({ where: { id: existing.id } });
            myReaction = null;
          } else if (existing) {
            await tx.reaction.update({
              where: { id: existing.id },
              data: { type },
            });
          } else {
            await tx.reaction.create({ data: { postId, userId, type } });

            if (post.authorId !== userId) {
              const actor = await tx.user.findUnique({
                where: { id: userId },
                select: { name: true },
              });
              notification = await tx.notification.create({
                data: {
                  type: "LIKE",
                  content: `${actor?.name || "Un usuario"} reaccionó a tu publicación (${type}).`,
                  userId: post.authorId,
                },
              });
            }
          }

          const reactions = await tx.reaction.findMany({
            where: { postId },
            select: { type: true },
          });

          return {
            myReaction,
            likesCount: reactions.length,
            reactionCounts: countReactions(reactions),
            notification,
          };
        },
      );

      emitNotification(req, notification);

      res.json({
        message: result.myReaction
          ? "Reacción guardada correctamente"
          : "Reacción eliminada correctamente",
        ...result,
      });
    } catch (error) {
      if (error instanceof Error && error.message === "NOT_FOUND") {
        res.status(404).json({ error: "Publicación no encontrada" });
        return;
      }
      if (isUniqueConflict(error)) {
        res.status(409).json({
          error: "La reacción ya se estaba procesando. Inténtalo de nuevo.",
        });
        return;
      }
      console.error("Error al procesar reacción:", error);
      res.status(500).json({ error: "Error al procesar la reacción" });
    }
  },
);

// ---------------- Comentarios ----------------

// POST /api/posts/:id/comments
// Body: { content: string, parentCommentId?: number }
router.post(
  "/:id/comments",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const postId = parseId(req.params.id);
    const content =
      typeof req.body?.content === "string" ? req.body.content.trim() : "";
    const rawParent: unknown = req.body?.parentCommentId;
    const hasParent =
      rawParent !== undefined && rawParent !== null && rawParent !== "";
    const parentCommentId = hasParent ? parseId(rawParent) : null;

    if (!postId) {
      res.status(400).json({ error: "ID de publicación inválido" });
      return;
    }
    if (!content) {
      res.status(400).json({ error: "El comentario no puede estar vacío" });
      return;
    }
    if (content.length > MAX_TEXT) {
      res.status(400).json({
        error: `El comentario no puede superar los ${MAX_TEXT} caracteres`,
      });
      return;
    }
    if (hasParent && !parentCommentId) {
      res
        .status(400)
        .json({ error: "ID del comentario al que respondes inválido" });
      return;
    }

    try {
      const userId = req.user!.id;

      const post = await prisma.post.findFirst({
        where: { id: postId, ...(await visiblePostsWhere(userId)) },
        select: { authorId: true },
      });
      if (!post) {
        res.status(404).json({ error: "Publicación no encontrada" });
        return;
      }

      const parent = parentCommentId
        ? await prisma.comment.findFirst({
            where: { id: parentCommentId, postId, parentCommentId: null },
            select: { authorId: true },
          })
        : null;

      if (parentCommentId && !parent) {
        res.status(404).json({
          error: "El comentario al que respondes no existe en esta publicación",
        });
        return;
      }

      // Comentario y notificación se guardan juntos o no se guarda ninguno
      const { comment, notification } = await prisma.$transaction(
        async (tx) => {
          const comment = await tx.comment.create({
            data: { content, postId, authorId: userId, parentCommentId },
            include: {
              author: { select: authorSelect },
              reactions: { select: reactionSelect },
            },
          });

          const recipientId = parent ? parent.authorId : post.authorId;
          const notification =
            recipientId === userId
              ? null
              : await tx.notification.create({
                  data: {
                    type: parent ? "COMMENT_REPLY" : "COMMENT",
                    content: `${comment.author.name} ${
                      parent
                        ? "respondió tu comentario"
                        : "comentó tu publicación"
                    }: "${content.substring(0, 100)}"`,
                    userId: recipientId,
                  },
                });

          return { comment, notification };
        },
      );

      emitNotification(req, notification);

      res.status(201).json({
        message: parent
          ? "Respuesta añadida correctamente"
          : "Comentario añadido correctamente",
        comment: { ...comment, ...summarizeReactions([], userId), replies: [] },
      });
    } catch (error) {
      console.error("Error al crear comentario:", error);
      res.status(500).json({ error: "Error al comentar" });
    }
  },
);

// DELETE /api/posts/:postId/comments/:commentId (autor o administrador)
router.delete(
  "/:postId/comments/:commentId",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const postId = parseId(req.params.postId);
    const commentId = parseId(req.params.commentId);

    if (!postId || !commentId) {
      res
        .status(400)
        .json({ error: "ID de publicación o comentario inválido" });
      return;
    }

    try {
      const userId = req.user!.id;
      const comment = await prisma.comment.findFirst({
        where: { id: commentId, postId },
        select: { authorId: true },
      });

      if (!comment) {
        res.status(404).json({ error: "Comentario no encontrado" });
        return;
      }
      if (comment.authorId !== userId && !(await isAdminUser(userId))) {
        res
          .status(403)
          .json({ error: "No tienes permiso para eliminar este comentario" });
        return;
      }

      // Respuestas y reacciones se eliminan con onDelete: Cascade
      await prisma.comment.delete({ where: { id: commentId } });

      res.json({
        message: "Comentario eliminado correctamente",
        commentId,
        postId,
      });
    } catch (error) {
      console.error("Error al eliminar comentario:", error);
      res.status(500).json({ error: "No se pudo eliminar el comentario" });
    }
  },
);

// POST /api/posts/:postId/comments/:commentId/reaction
router.post(
  "/:postId/comments/:commentId/reaction",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const postId = parseId(req.params.postId);
    const commentId = parseId(req.params.commentId);
    const type: unknown = req.body?.type;

    if (!postId || !commentId) {
      res
        .status(400)
        .json({ error: "ID de publicación o comentario inválido" });
      return;
    }
    if (!isReactionType(type)) {
      res.status(400).json({ error: "Tipo de reacción inválido" });
      return;
    }

    try {
      const userId = req.user!.id;
      const visible = await visiblePostsWhere(userId);

      const { notification, ...result } = await prisma.$transaction(
        async (tx) => {
          const post = await tx.post.findFirst({
            where: { id: postId, ...visible },
            select: { id: true },
          });
          const comment = post
            ? await tx.comment.findFirst({
                where: { id: commentId, postId },
                select: { authorId: true },
              })
            : null;
          if (!comment) throw new Error("NOT_FOUND");

          const existing = await tx.commentReaction.findUnique({
            where: { commentId_userId: { commentId, userId } },
          });

          let myReaction: ReactionType | null = type;
          let notification = null;

          if (existing?.type === type) {
            await tx.commentReaction.delete({ where: { id: existing.id } });
            myReaction = null;
          } else if (existing) {
            await tx.commentReaction.update({
              where: { id: existing.id },
              data: { type },
            });
          } else {
            await tx.commentReaction.create({
              data: { commentId, userId, type },
            });

            if (comment.authorId !== userId) {
              const actor = await tx.user.findUnique({
                where: { id: userId },
                select: { name: true },
              });
              notification = await tx.notification.create({
                data: {
                  type: "COMMENT_REACTION",
                  content: `${actor?.name || "Un usuario"} reaccionó a tu comentario (${type}).`,
                  userId: comment.authorId,
                },
              });
            }
          }

          const reactions = await tx.commentReaction.findMany({
            where: { commentId },
            select: { type: true },
          });

          return {
            myReaction,
            reactionsCount: reactions.length,
            reactionCounts: countReactions(reactions),
            notification,
          };
        },
      );

      emitNotification(req, notification);

      res.json({
        message: result.myReaction
          ? "Reacción guardada correctamente"
          : "Reacción eliminada correctamente",
        ...result,
      });
    } catch (error) {
      if (error instanceof Error && error.message === "NOT_FOUND") {
        res.status(404).json({ error: "Comentario no encontrado" });
        return;
      }
      if (isUniqueConflict(error)) {
        res.status(409).json({
          error: "La reacción ya se estaba procesando. Inténtalo de nuevo.",
        });
        return;
      }
      console.error("Error al reaccionar al comentario:", error);
      res.status(500).json({ error: "No se pudo procesar la reacción" });
    }
  },
);

// ---------------- Eliminar publicación ----------------

// DELETE /api/posts/:id (autor o administrador)
router.delete(
  "/:id",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const postId = parseId(req.params.id);

    if (!postId) {
      res.status(400).json({ error: "ID de publicación inválido" });
      return;
    }

    try {
      const userId = req.user!.id;
      const post = await prisma.post.findUnique({
        where: { id: postId },
        include: { media: { select: { url: true } } },
      });

      if (!post) {
        res.status(404).json({ error: "Publicación no encontrada" });
        return;
      }
      if (post.authorId !== userId && !(await isAdminUser(userId))) {
        res
          .status(403)
          .json({ error: "No tienes permiso para eliminar esta publicación" });
        return;
      }

      const urls = [post.imageUrl, ...post.media.map((m) => m.url)].filter(
        (url): url is string => Boolean(url),
      );

      // Primero la base de datos (cascada) y después los archivos sin uso
      await prisma.post.delete({ where: { id: postId } });
      await removeUnusedFiles(urls);

      res.json({ message: "Publicación eliminada correctamente", postId });
    } catch (error) {
      console.error("Error al eliminar publicación:", error);
      res.status(500).json({ error: "No se pudo eliminar la publicación" });
    }
  },
);

export default router;
