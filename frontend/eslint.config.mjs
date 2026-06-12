import { createRequire } from "module";

const require = createRequire(import.meta.url);
const baseConfig = require("eslint-config-next");
const coreWebVitalsConfig = require("eslint-config-next/core-web-vitals");

const eslintConfig = [
  ...baseConfig,
  ...coreWebVitalsConfig,
  {
    rules: {
      // These React 19 strict-mode rules flag common, safe patterns
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/no-impure-during-render": "off",
    },
  },
];

export default eslintConfig;
