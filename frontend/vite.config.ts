import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true, // Escucha en toda la red
    allowedHosts: [
      "app.redsocial.home.arpa", // Autoriza el nuevo subdominio
      "redsocial.home.arpa", // Mantén el anterior por si acaso
    ],
    // Opcional: Proxy para que las llamadas a /api vayan al backend
    proxy: {
      "/api": {
        target: "http://api.redsocial.home.arpa:4000", // El subdominio del backend
        changeOrigin: true,
        secure: false,
      },
    },
  },
});
