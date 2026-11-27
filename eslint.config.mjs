import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

export default tseslint.config(
  {
    // Spikes are throwaway experiments — hardcoded values and console.log are
    // expected there. See CONTRIBUTING.md §4.
    ignores: ["**/dist/**", "**/node_modules/**", "**/.next/**", "spikes/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      // Money must never be a float. This catches the accidental `parseFloat`
      // on an amount — see CONTEXT.md "Conventions".
      "no-restricted-globals": [
        "error",
        {
          name: "parseFloat",
          message: "Amounts are integers in base units. Do not use parseFloat on money.",
        },
      ],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-console": "off",
    },
  },
);
