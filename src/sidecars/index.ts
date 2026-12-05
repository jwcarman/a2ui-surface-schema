// Sidecars this package ships, for catalogs whose authors don't annotate them.
import type { Sidecar } from "../types.js";
import basicV1_0 from "./basic-v1_0.json" with { type: "json" };

/**
 * The A2UI v1.0 basic catalog's sidecar (`https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json`): it types
 * what the catalog's own schema leaves loose, so every example A2UI publishes with the catalog derives cleanly.
 */
// A JSON import widens its literals ("readWrite" to string), so it's cast; the tests validate the file against the
// extension's own schema instead.
export const BASIC_CATALOG_SIDECAR = basicV1_0 as Sidecar;
