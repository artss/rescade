import { expect, it } from "vitest";
import { configReference } from "./config-reference.js";

it("matches docs/reference/config.md", async () => {
  await expect(configReference()).toMatchFileSnapshot("../docs/reference/config.md");
});
