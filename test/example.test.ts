// The end-to-end example in examples/end-to-end, run on the same cases its script prints, so the example fails the
// build if it goes stale.
import { describe, expect, it } from "vitest";
import { beforeSend, forAgent, prepare, type Prepared, type Surface } from "../examples/end-to-end/server.ts";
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

  describe("before sending a data model", () => {
    const good = { contact: { displayName: "Ada Lovelace", id: "c-1" } };
    const missing = { at: "/contact", message: "must have required property 'displayName'" };

    it("sends a data model that populates the surface", () => {
      expect(beforeSend(prepared(), {}, { value: good })).toEqual({ ok: true, value: good });
    });

    it("refuses one missing what the surface shows", () => {
      expect(beforeSend(prepared(), {}, { value: { contact: { id: "c-1" } } })).toEqual({ ok: false, issues: [missing] });
    });

    it("applies an update at a path, building the way", () => {
      expect(beforeSend(prepared(), {}, { path: "/contact/topics", value: ["news"] })).toEqual({
        ok: false,
        issues: [missing, { at: "/contact", message: "must have required property 'id'" }],
      });
      const model = structuredClone(good);
      expect(beforeSend(prepared(), model, { path: "/contact/topics", value: ["news"] })).toEqual({
        ok: true,
        value: { contact: { ...good.contact, topics: ["news"] } },
      });
      expect(model).toEqual(good);
    });

    it("refuses a value the surface can't show", () => {
      expect(beforeSend(prepared(), good, { path: "/contact/topics", value: ["news", "spam"] })).toEqual({
        ok: false,
        issues: [{ at: "/contact/topics/1", message: "must be equal to one of the allowed values" }],
      });
    });

    it("removes a path an update gives no value", () => {
      expect(beforeSend(prepared(), good, { path: "/contact/displayName" })).toEqual({ ok: false, issues: [missing] });
    });
  });

  it("tells the agent what to fix", () => {
    expect(
      forAgent([
        { at: "/contact", message: "a" },
        { at: "/x", message: "b" },
      ]),
    ).toBe("Your output was refused. Fix these and send it again:\n- /contact: a\n- /x: b");
  });
});
