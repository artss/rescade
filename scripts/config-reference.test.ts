import { expect, it } from "vitest";
import { configReference } from "./config-reference.js";
import { DE } from "./config-reference.de.js";
import { UK } from "./config-reference.uk.js";

it("matches docs/reference/config.md", async () => {
  await expect(configReference()).toMatchFileSnapshot("../docs/reference/config.md");
});

it("matches docs/uk/reference/config.md", async () => {
  await expect(configReference(UK)).toMatchFileSnapshot("../docs/uk/reference/config.md");
});

it("matches docs/de/reference/config.md", async () => {
  await expect(configReference(DE)).toMatchFileSnapshot("../docs/de/reference/config.md");
});

it("names descriptions a translation lacks or no longer needs", () => {
  const descriptions = { ...UK.descriptions };
  delete descriptions["Working directory"];
  descriptions["Gone"] = "Немає";
  expect(() => configReference({ ...UK, descriptions })).toThrow(/"Working directory"/);
  delete descriptions["Gone"];
  descriptions["Working directory"] = "Робочий каталог";
  descriptions["Gone"] = "Немає";
  expect(() => configReference({ ...UK, descriptions })).toThrow(/"Gone"/);
});
