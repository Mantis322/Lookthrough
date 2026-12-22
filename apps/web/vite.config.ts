import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // relative base: the build works on any static host or subpath
  base: "./",
  plugins: [react()],
  server: { port: 5188 },
  build: {
    rolldownOptions: {
      // core is pure: without this its barrel drags the whole Stellar SDK onto the landing page
      treeshake: { moduleSideEffects: (id) => !/packages[\\/]core[\\/]/.test(id) },
    },
  },
});
