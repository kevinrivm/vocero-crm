import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const config = [
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "dist/**",
      "drizzle/**",
      "scripts/**",
      "next-env.d.ts",
      ".tmp-seed-demo.mjs",
      ".tmp-*.mjs",
    ],
  },
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // shortcut: React Hooks v7 (eslint-config-next 16) flags 45 existing
      // setState-in-effect sites. Kept as a warning until spec 084 phase 2
      // (PR B) fixes them; then drop this line.
      "react-hooks/set-state-in-effect": "warn",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
];

export default config;
