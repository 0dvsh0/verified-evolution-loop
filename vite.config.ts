import react from "@vitejs/plugin-react";
import { eveVite } from "eve/vite";
import { defineConfig } from "vite";

// Control Room UI: eveVite() starts/proxies the eve agent (agent/ at this
// root) so the browser talks only to the Vite origin at /eve/v1/*.
export default defineConfig({
  plugins: [react(), eveVite()],
  server: { port: 5173, host: "127.0.0.1" },
});
