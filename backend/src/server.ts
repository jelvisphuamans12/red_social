import "dotenv/config"; // debe ser la primera línea
import express, { Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import http from "http";
import jwt from "jsonwebtoken";
import { Server } from "socket.io";

import authRoutes from "./routes/auth.routes";
import adminRoutes from "./routes/admin.routes";
import userRoutes from "./routes/user.routes";
import postRoutes from "./routes/post.routes";
import messageRoutes from "./routes/messages.routes";
import notificationRoutes from "./routes/notifications.routes";
import storyRoutes from "./routes/stories.routes";
import friendshipRoutes, { areFriends } from "./routes/friendship.routes";
import cron from "node-cron";
import { cleanupExpiredStories } from "./jobs/storyCleanup";
// Si creaste password.routes.ts aparte, descomenta la siguiente línea y la de app.use("/api/auth", passwordRoutes):
// import passwordRoutes from "./routes/password.routes";

const app = express();
const PORT = process.env.PORT || 4000;

const httpServer = http.createServer(app);
const allowedOrigins = [
  "http://localhost:5173",
  "http://192.168.109.13:5173",
  "http://redsocial.home.arpa:5173",
  "http://app.redsocial.home.arpa:5173",
  "http://api.redsocial.home.arpa:4000",
  // AÑADE AQUÍ TU URL DE VERCEL
  "https://red-social-sand.vercel.app",
];

const isOriginAllowed = (origin?: string) => {
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  // Permite cualquier IP de tu red actual (así no tienes que cambiar esto cada vez)
  if (/^http:\/\/192\.168\.109\.\d+:5173$/i.test(origin)) return true;
  return false;
};

const io = new Server(httpServer, {
  cors: {
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Origen no permitido por CORS"));
      }
    },
    methods: ["GET", "POST"],
    credentials: true,
  },
});

// Middleware general
app.use(
  helmet({
    crossOriginResourcePolicy: false,
  }),
);

app.use(
  cors({
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Origen no permitido por CORS"));
      }
    },
    credentials: true,
  }),
);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ limit: "10mb", extended: true }));

// Compartir Socket.IO con las rutas Express
app.set("io", io);

// Verificar que el backend funciona
app.get("/api/health", (req: Request, res: Response) => {
  res.status(200).json({
    status: "ok",
    message: "Backend funcionando correctamente",
  });
});

// Rutas
app.use("/api/auth", authRoutes);
// app.use("/api/auth", passwordRoutes);
app.use("/api/stories", storyRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/users", userRoutes);
app.use("/api/friends", friendshipRoutes);
app.use("/api/posts", postRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/notifications", notificationRoutes);

// Autenticación de conexiones Socket.IO
io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error("No autorizado: falta el token"));
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET as string) as {
      id: number;
      role: string;
    };

    if (!decoded.id) {
      return next(new Error("Token inválido"));
    }

    socket.data.user = decoded;
    next();
  } catch (error) {
    next(new Error("Token inválido o expirado"));
  }
});

// Seguimiento de presencia en memoria (online y última vez)
const onlineUsers = new Set<number>();
const lastSeenMap = new Map<number, string>();

// Conexión de usuarios
io.on("connection", (socket) => {
  const userId: number = socket.data.user.id;

  // Cada usuario entra a su propia sala privada
  socket.join(`user:${userId}`);
  onlineUsers.add(userId);

  console.log(`Usuario ${userId} conectado al chat`);

  // Enviar al usuario recién conectado la lista actual de conectados y últimas conexiones
  socket.emit("presence:sync", {
    onlineUserIds: Array.from(onlineUsers),
    lastSeen: Object.fromEntries(lastSeenMap),
  });

  // Avisar a los demás usuarios que este usuario ahora está en línea
  socket.broadcast.emit("presence:update", {
    userId,
    isOnline: true,
    lastSeen: null,
  });

  // Ejecuta la acción solo entre amigos. Un dato erróneo o un fallo
  // de la base de datos no debe tumbar el servidor.
  // Los eventos se procesan en orden de llegada (importante para WebRTC)
  let eventQueue: Promise<void> = Promise.resolve();

  const onFriendEvent = <T extends { toUserId: number }>(
    event: string,
    action: (data: T, toUserId: number) => void,
    onDenied?: (toUserId: number) => void,
  ) => {
    const handle = async (data: T) => {
      try {
        const toUserId = Number(data?.toUserId);
        if (!Number.isInteger(toUserId) || toUserId <= 0) return;

        if (!(await areFriends(userId, toUserId))) {
          onDenied?.(toUserId);
          return;
        }
        action(data, toUserId);
      } catch (error) {
        console.error(`Error en el evento ${event}:`, error);
      }
    };

    socket.on(event, (data: T) => {
      eventQueue = eventQueue.then(() => handle(data));
    });
  };

  // ---------- Indicador "escribiendo..." ----------
  for (const event of ["chat:typing", "chat:stop_typing"]) {
    onFriendEvent(event, (_data, toUserId) => {
      io.to(`user:${toUserId}`).emit(event, { fromUserId: userId });
    });
  }

  // ---------- Señalización WebRTC ----------
  onFriendEvent<{
    toUserId: number;
    offer: unknown;
    callType: "audio" | "video";
    callerName: string;
    callerAvatar: string | null;
  }>(
    "call:initiate",
    (data, toUserId) => {
      const targetRoom = `user:${toUserId}`;

      // Si el destinatario no está conectado, avisar inmediatamente
      if (!io.sockets.adapter.rooms.get(targetRoom)?.size) {
        socket.emit("call:unavailable", {
          toUserId,
          reason: "El usuario no está conectado en este momento",
        });
        return;
      }

      io.to(targetRoom).emit("call:incoming", {
        fromUserId: userId,
        callerName: data.callerName,
        callerAvatar: data.callerAvatar,
        offer: data.offer,
        callType: data.callType,
      });
    },
    (toUserId) => {
      socket.emit("call:unavailable", {
        toUserId,
        reason: "Solo puedes llamar a amigos que hayan aceptado tu solicitud",
      });
    },
  );

  onFriendEvent<{ toUserId: number; answer: unknown }>(
    "call:accept",
    (data, toUserId) => {
      io.to(`user:${toUserId}`).emit("call:accepted", {
        fromUserId: userId,
        answer: data.answer,
      });
    },
  );

  onFriendEvent<{ toUserId: number; candidate: unknown }>(
    "call:ice-candidate",
    (data, toUserId) => {
      io.to(`user:${toUserId}`).emit("call:ice-candidate", {
        fromUserId: userId,
        candidate: data.candidate,
      });
    },
  );

  onFriendEvent<{ toUserId: number; reason?: string }>(
    "call:reject",
    (data, toUserId) => {
      io.to(`user:${toUserId}`).emit("call:rejected", {
        fromUserId: userId,
        reason: data.reason || "Llamada rechazada",
      });
    },
  );

  onFriendEvent("call:hangup", (_data, toUserId) => {
    io.to(`user:${toUserId}`).emit("call:ended", { fromUserId: userId });
  });

  socket.on("disconnect", () => {
    console.log(`Usuario ${userId} desconectado del chat`);

    // Verificar si el usuario no tiene otra pestaña abierta antes de marcarlo desconectado
    const remainingSockets = io.sockets.adapter.rooms.get(`user:${userId}`);
    if (!remainingSockets || remainingSockets.size === 0) {
      const now = new Date().toISOString();
      onlineUsers.delete(userId);
      lastSeenMap.set(userId, now);

      io.emit("presence:update", {
        userId,
        isOnline: false,
        lastSeen: now,
      });
    }
  });
});

// Iniciar servidor HTTP y Socket.IO
httpServer.listen(PORT, () => {
  console.log(`Servidor funcionando en http://localhost:${PORT}`);
  console.log("Chat en tiempo real y llamadas WebRTC habilitados");

  // ⏰ CONFIGURACIÓN DEL CRON JOB (Limpieza de historias)
  // '0 * * * *' significa que se ejecutará en el minuto 0 de cada hora.
  cron.schedule("0 * * * *", () => {
    cleanupExpiredStories();
  });

  // Ejecutar una vez al arrancar el servidor, por si hubo historias expiradas mientras dormía
  cleanupExpiredStories();
});
