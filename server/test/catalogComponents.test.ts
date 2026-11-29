import assert from "node:assert/strict";
import { test } from "node:test";
import { adoptExistingComponents } from "../src/shared/catalogComponents.ts";
import type { ComponentInput, Draft, FieldType } from "../src/shared/types.ts";

const field = (key: string, type: FieldType) => ({ key, label: key[0].toUpperCase() + key.slice(1), type, description: "", required: false, options: {} });
const proposed: ComponentInput = { key: "utility_bill", name: "Utility bill", description: "", aiHint: "", fields: [field("usage", "number"), field("unit", "text"), field("period", "date")] };
const draft = (): Draft => ({
  title: "Power bill",
  documentDate: "2025-09-28",
  components: [{ component: "utility_bill", values: { usage: 1010, unit: "kWh", period: "2025-09-01" } }, { component: "invoice", values: { total: 131.4 } }],
  newComponents: [proposed, { key: "lease", name: "Lease", description: "", aiHint: "", fields: [] }],
  newObjects: [],
});

test("a component created since the proposal is used instead of proposed again", () => {
  // Filed from another document, with "usage" but no "unit", and "period" as text.
  const catalog = [{ key: "utility_bill", name: "Utility bill", fields: [field("usage", "number"), field("period", "text")] }, { key: "invoice", name: "Invoice", fields: [field("total", "money")] }];
  const { draft: d, notes } = adoptExistingComponents(draft(), catalog);
  assert.deepEqual(d.newComponents.map((c) => c.key), ["lease"]);
  assert.deepEqual(d.components[0].values, { usage: 1010 });
  assert.deepEqual(d.components[1].values, { total: 131.4 });
  assert.equal(notes.length, 1);
  assert.match(notes[0], /existing component "Utility bill".*Unit, Period/);
});

test("nothing changes when no proposed component exists yet", () => {
  const input = draft();
  const { draft: d, notes } = adoptExistingComponents(input, [{ key: "invoice", name: "Invoice", fields: [field("total", "money")] }]);
  assert.equal(d, input);
  assert.deepEqual(notes, []);
});
