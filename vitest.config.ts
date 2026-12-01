import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

// Resolve the "@/..." path alias (from tsconfig.json) so tests can import the route handlers directly.
// Throwaway red-team files under tests/_rt*/ are never part of the suite.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  test: { exclude: [...configDefaults.exclude, "tests/_rt*/**"] },
});
