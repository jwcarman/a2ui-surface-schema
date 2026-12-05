// The A2UI v1.0 basic catalog's own examples, as @a2ui/web_core ships them, run through the library with the basic
// catalog's sidecar. Each must derive with no problems and nothing unresolved, and the data each example populates
// its surface with must pass the populate schema. Examples are read from the directory, so a web_core bump that adds
// one is covered too.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import { BASIC_CATALOG_SIDECAR, surfaceSchema, type CatalogDocument, type SurfaceComponent } from "../src";
import extension from "../schema/value-schema.schema.json";

const basic = fileURLToPath(
  new URL("../node_modules/@a2ui/web_core/src/v1_0/schemas/catalogs/basic/", import.meta.url),
);
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

const catalog = readJson(`${basic}catalog.json`) as CatalogDocument;
const sidecar = BASIC_CATALOG_SIDECAR;

interface Message {
  updateComponents?: { components: SurfaceComponent[] };
  updateDataModel?: { path?: string; value?: unknown };
}
interface Example {
  messages: Message[];
}

/** The data model the example's `updateDataModel` messages build, in order; undefined when it sends none. */
function dataModel(messages: Message[]): unknown {
  const updates = messages.flatMap((message) => (message.updateDataModel ? [message.updateDataModel] : []));
  if (updates.length === 0) return undefined;
  let root: unknown = {};
  for (const { path, value } of updates) {
    const keys = (path ?? "/").split("/").filter((key) => key !== "");
    if (keys.length === 0) {
      root = value;
      continue;
    }
    let node = root as Record<string, unknown>;
    const last = keys.pop();
    if (last === undefined) throw new Error("A path names a key.");
    for (const key of keys) {
      const next = node[key];
      node = (typeof next === "object" && next !== null ? next : (node[key] = {})) as Record<string, unknown>;
    }
    node[last] = value;
  }
  return root;
}

const examples = readdirSync(`${basic}examples`)
  .filter((file) => file.endsWith(".json"))
  .sort((a, b) => a.localeCompare(b))
  .map((file) => {
    const { messages } = readJson(`${basic}examples/${file}`) as Example;
    // A later updateComponents replaces a component by id, as the renderer applies it.
    const byId = new Map<string, SurfaceComponent>();
    for (const message of messages) {
      for (const component of message.updateComponents?.components ?? []) byId.set(component.id, component);
    }
    const components = [...byId.values()];
    return { file, components, data: dataModel(messages) };
  });

// Paths shown only inside a formatString template: the renderer shows any value there as text, so nothing types them.
const INTERPOLATED: Record<string, string[]> = {
  "financial-data-grid.json": ["/assets/*/change"],
  "flight-status.json": ["/origin", "/destination"],
  "stats-card.json": ["/trendPercent"],
  "step-counter.json": ["/progress", "/distance"],
  "weather-current.json": ["/tempHigh", "/tempLow", "/location", "/forecast/*/temp"],
  "workout-summary.json": ["/distance"],
};

describe("the basic catalog's examples", () => {
  it("are all found", () => {
    expect(examples.length).toBeGreaterThanOrEqual(43);
  });

  describe.each(examples)("$file", ({ file, components, data }) => {
    const derived = surfaceSchema(catalog, components, { sidecar, problems: "collect" });

    it("has no problems", () => {
      expect(derived.problems).toEqual([]);
    });

    it("leaves nothing unresolved but what a template shows as text", () => {
      expect(derived.unresolved).toEqual(INTERPOLATED[file] ?? []);
    });

    it.runIf(data !== undefined)("populates with data that passes the populate schema", () => {
      const ajv = new Ajv2020({ strict: false, allErrors: true });
      addFormats(ajv);
      const validate = ajv.compile(derived.populate);
      expect(validate(data), ajv.errorsText(validate.errors)).toBe(true);
    });
  });
});

describe("the basic catalog's sidecar", () => {
  it("is for the basic catalog", () => {
    expect(sidecar.catalogId).toBe(catalog.catalogId);
  });

  it("is a valid sidecar", () => {
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema(extension);
    const valid = ajv.validate(`${extension.$id}#/$defs/Sidecar`, sidecar);
    expect(valid, ajv.errorsText(ajv.errors)).toBe(true);
  });

  it("names the catalog's icons, so upstream drift fails the build", () => {
    const name = (catalog.components.Icon?.properties as Record<string, { oneOf: { enum?: string[] }[] }>).name;
    const icons = name?.oneOf.find((option) => option.enum !== undefined)?.enum;
    expect(icons).toBeDefined();
    const named = (sidecar.types?.icon?.anyOf as { enum?: string[] }[] | undefined)?.find((option) => option.enum);
    expect(named?.enum).toEqual(icons);
  });
});
