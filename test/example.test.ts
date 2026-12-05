// The end-to-end example in examples/end-to-end, run on the same cases its script prints, so the example fails the
// build if it goes stale.
import { describe, expect, it } from "vitest";
import { prepare, type Prepared, type Surface } from "../examples/end-to-end/server.ts";
import contact from "../examples/end-to-end/surface.json";

/** The prepared contact surface; the test fails here if it doesn't prepare. */
function prepared(): Prepared {
  const outcome = prepare(contact as Surface);
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.issues));
  return outcome.value;
}

describe("the end-to-end example", () => {
  it("prepares the contact surface", () => {
    const value = prepared();
    expect(value.surfaceId).toBe("contact");
    expect(Object.keys(value.events)).toEqual(["saveContact"]);
  });

  it("refuses a surface with problems", () => {
    expect(prepare({ surfaceId: "x", components: [{ id: "root", component: "Chart" }] })).toEqual({
      ok: false,
      issues: [{ at: "root", message: `root is a "Chart", which the catalog doesn't define.` }],
    });
  });
});
