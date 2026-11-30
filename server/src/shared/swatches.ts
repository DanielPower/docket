/**
 * Component colours to pick from. Mid tones, chosen to read as small dots on
 * both the light panel (#fff) and the dark one (#181a1f), and to stay apart
 * from each other. Any other hex colour still works; these are the presets.
 */
export const SWATCHES = [
  { color: "#3b6fe0", name: "Blue" },
  { color: "#1f8fc2", name: "Sky" },
  { color: "#12968f", name: "Teal" },
  { color: "#2f9e5a", name: "Green" },
  { color: "#8a9a1c", name: "Olive" },
  { color: "#c99512", name: "Gold" },
  { color: "#e0791a", name: "Orange" },
  { color: "#d64532", name: "Red" },
  { color: "#d94a8c", name: "Pink" },
  { color: "#9b5de5", name: "Purple" },
  { color: "#6366f1", name: "Indigo" },
  { color: "#9a6b4b", name: "Brown" },
] as const;

/** For components made without a chosen colour (by the AI, say): a preset the catalog uses least. */
export function pickSwatch(used: string[] = []): string {
  const count = (c: string) => used.filter((u) => u.toLowerCase() === c).length;
  const least = Math.min(...SWATCHES.map((s) => count(s.color)));
  const options = SWATCHES.filter((s) => count(s.color) === least);
  return options[Math.floor(Math.random() * options.length)].color;
}
