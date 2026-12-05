import { defineEvoPackage, z } from "../../packages/core/src/index.js";

export default defineEvoPackage({
  name: "typed-example",
  version: "0.1.0",
  description: "Compile-time SDK example",
  tools: [
    {
      name: "echo_value",
      description: "Echo a string value",
      tier: 0,
      parameters: z.object({ value: z.string() }),
      execute: async ({ value }) => ({ echoed: value })
    }
  ]
});
