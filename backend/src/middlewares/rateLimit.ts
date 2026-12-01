// src/middlewares/rateLimit.ts
import { Request, Response, NextFunction } from "express";

// Límite sencillo en memoria, por ruta y correo.
// Se reinicia con el servidor y no se comparte entre varias instancias.
export function limitByEmail(max: number, windowMinutes = 15) {
  const attempts = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const email =
      typeof req.body?.email === "string"
        ? req.body.email.trim().toLowerCase()
        : "";
    if (!email) {
      next();
      return;
    }

    const now = Date.now();
    if (attempts.size > 5000) {
      for (const [key, value] of attempts) {
        if (value.resetAt <= now) attempts.delete(key);
      }
    }

    let entry = attempts.get(email);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMinutes * 60 * 1000 };
      attempts.set(email, entry);
    }

    if (++entry.count > max) {
      res.status(429).json({
        error: "Demasiados intentos. Espera unos minutos y vuelve a probar.",
      });
      return;
    }
    next();
  };
}
