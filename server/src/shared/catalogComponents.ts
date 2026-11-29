// Pure helper shared by the server and the web UI: catches up a draft with
// components created since it was proposed.
import type { Draft, DraftComponent, FieldDef } from "./types.ts";

type DefLike = { key: string; name: string; fields: Array<Pick<FieldDef, "key" | "label" | "type">> };

/**
 * Documents analysed in one batch each propose the same new component. Once
 * one of them is filed, the component exists: the others should use it instead
 * of proposing it again. Values for fields the existing definition doesn't have,
 * or has with another type, are dropped and listed in the notes.
 */
export function adoptExistingComponents(input: Draft, catalog: Iterable<DefLike>): { draft: Draft; notes: string[] } {
  const byKey = new Map([...catalog].map((c) => [c.key, c]));
  const stale = (input.newComponents ?? []).filter((nc) => byKey.has(nc.key));
  if (!stale.length) return { draft: input, notes: [] };

  const notes: string[] = [];
  const dropped = new Map<string, Set<string>>();
  const fit = (cs: DraftComponent[]) =>
    cs.map((c) => {
      const proposed = stale.find((nc) => nc.key === c.component);
      if (!proposed) return c;
      const def = byKey.get(c.component)!;
      const values: DraftComponent["values"] = {};
      for (const [k, v] of Object.entries(c.values)) {
        const mine = proposed.fields.find((f) => f.key === k);
        const theirs = def.fields.find((f) => f.key === k);
        if (theirs && (!mine || mine.type === theirs.type)) values[k] = v;
        else if (v !== null && v !== "") {
          const set = dropped.get(c.component) ?? new Set();
          set.add(mine?.label ?? k);
          dropped.set(c.component, set);
        }
      }
      return { ...c, values };
    });

  const draft: Draft = {
    ...input,
    newComponents: (input.newComponents ?? []).filter((nc) => !byKey.has(nc.key)),
    components: fit(input.components),
    newObjects: input.newObjects.map((o) => ({ ...o, components: fit(o.components) })),
    objectUpdates: input.objectUpdates?.map((u) => ({ ...u, components: fit(u.components) })),
  };
  for (const nc of stale) {
    const lost = dropped.get(nc.key);
    notes.push(
      `Uses the existing component "${byKey.get(nc.key)!.name}", created since this was proposed` +
        (lost?.size ? `; it has no ${[...lost].join(", ")}, so ${lost.size === 1 ? "that value was" : "those values were"} left out.` : "."),
    );
  }
  return { draft, notes };
}
