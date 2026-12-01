import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_KEY; // clave secreta: solo en el backend

// Si falta una variable, el servidor avisa al arrancar y no al subir una foto
if (!url || !key) {
  throw new Error(
    "Faltan SUPABASE_URL o SUPABASE_KEY en las variables de entorno",
  );
}

export const supabase = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
