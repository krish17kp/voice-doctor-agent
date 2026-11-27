import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// /api goes to the Pipecat bot: dashboard data, and the WebRTC offer for calls. Same origin, no CORS.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": "http://localhost:7860" } },
});
