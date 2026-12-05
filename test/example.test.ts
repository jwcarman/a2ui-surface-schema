// The end-to-end example in examples/end-to-end, run on the same cases its script prints, so the example fails the
// build if it goes stale.
import { describe, expect, it } from "vitest";
import {
  beforeSend,
  forAgent,
  onAction,
  prepare,
  type ActionMessage,
  type DataModelMessage,
  type Prepared,
} from "../examples/end-to-end/server.ts";
import contact from "../examples/end-to-end/surface.json";

/** The prepared contact surface; the test fails here if it doesn't prepare. */
function prepared(): Prepared {
  const outcome = prepare(contact);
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
      expect(beforeSend(prepared(), {}, { value: { contact: { id: "c-1" } } })).toEqual({
        ok: false,
        issues: [missing],
      });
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

    it("removes a path an update sets to null, as v1.0 says", () => {
      expect(beforeSend(prepared(), good, { path: "/contact/displayName", value: null })).toEqual({
        ok: false,
        issues: [missing],
      });
    });

    it("builds a list for an index, as the renderer does", () => {
      expect(beforeSend(prepared(), good, { path: "/contact/topics/0", value: "news" })).toEqual({
        ok: true,
        value: { contact: { ...good.contact, topics: ["news"] } },
      });
    });

    it("refuses a path the renderer would refuse", () => {
      expect(beforeSend(prepared(), good, { path: "/contact/id/x", value: 1 })).toEqual({
        ok: false,
        issues: [{ at: "/", message: "Cannot set path '/contact/id/x': segment 'id' is a primitive value." }],
      });
    });

    it("refuses a path through an object's prototype, leaving every object as it was", () => {
      expect(beforeSend(prepared(), good, { path: "/__proto__/polluted", value: "yes" })).toEqual({
        ok: false,
        issues: [{ at: "/", message: "Forbidden path segment '__proto__' in path '/__proto__/polluted'." }],
      });
      expect(beforeSend(prepared(), { contact: {} }, { path: "/contact/__proto__", value: good.contact })).toEqual({
        ok: false,
        issues: [{ at: "/", message: "Forbidden path segment '__proto__' in path '/contact/__proto__'." }],
      });
      expect(Object.prototype).not.toHaveProperty("polluted");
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

  describe("on an action", () => {
    const action = (changes: Partial<ActionMessage["action"]> = {}): ActionMessage => ({
      version: "1.0",
      action: {
        name: "saveContact",
        surfaceId: "contact",
        sourceComponentId: "save",
        timestamp: "2026-12-05T10:00:00Z",
        context: { id: "c-1", name: "Ada" },
        ...changes,
      },
    });
    const form = { name: "Ada", email: "ada@example.com", topics: ["news"], callback: "2026-12-06T09:30:00" };
    const dataModel = (contact: object = form): DataModelMessage => ({
      version: "1.0",
      surfaces: { contact: { contact } },
    });
    const refused = (message: string, at = "/") => ({ ok: false, issues: [{ at, message }] });

    it("takes an action the surface sends", () => {
      expect(onAction(prepared(), action())).toEqual({ ok: true, value: action().action });
      expect(onAction(prepared(), action(), dataModel())).toEqual({ ok: true, value: action().action });
    });

    it("refuses an event the surface never sends", () => {
      expect(onAction(prepared(), action({ name: "deleteContact" }))).toEqual(
        refused('The surface sends no "deleteContact" event.'),
      );
      expect(onAction(prepared(), action({ name: "toString" }))).toEqual(
        refused('The surface sends no "toString" event.'),
      );
    });

    it("refuses a context missing what the event carries", () => {
      expect(onAction(prepared(), action({ context: { name: "Ada" } }))).toEqual(
        refused("must have required property 'id'"),
      );
    });

    it("refuses a context that fails the form's checks", () => {
      expect(onAction(prepared(), action({ context: { id: "c-1", name: "A".repeat(81) } }))).toEqual(
        refused("must NOT have more than 80 characters", "/name"),
      );
    });

    it("refuses a submitted form that fails its checks", () => {
      expect(onAction(prepared(), action(), dataModel({ ...form, email: "not-an-email" }))).toEqual(
        refused('must match pattern "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$"', "/contact/email"),
      );
    });

    it("refuses an action for another surface", () => {
      expect(onAction(prepared(), action({ surfaceId: "billing" }))).toEqual(
        refused('The action is for surface "billing", not "contact".'),
      );
    });

    it("refuses a data model that doesn't hold the surface", () => {
      expect(onAction(prepared(), action(), { version: "1.0", surfaces: {} })).toEqual(
        refused('The data model sent has no surface "contact".'),
      );
      expect(onAction(prepared(), action({ context: { name: "Ada" } }), { version: "1.0", surfaces: {} })).toEqual({
        ok: false,
        issues: [
          { at: "/", message: "must have required property 'id'" },
          { at: "/", message: 'The data model sent has no surface "contact".' },
        ],
      });
    });
  });
});
