import path from "node:path";
import type { ProjectSpec } from "./types.js";

/** Keep saved routing keys where unambiguous; qualify collisions only on explicit link save. */
export function nameSelectedProjects(
  selected: ProjectSpec[],
  existing: ProjectSpec[],
): ProjectSpec[] {
  const saved = new Map(existing.map((p) => [p.cwd, p.name]));
  const assigned = new Map<string, string>();
  const used = new Set<string>();
  function reserveUnique(candidates: ProjectSpec[]) {
    const counts = new Map<string, number>();
    for (const { name } of candidates) counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const { cwd, name } of candidates) {
      if (name && counts.get(name) === 1 && !used.has(name)) {
        assigned.set(cwd, name);
        used.add(name);
      }
    }
  }
  reserveUnique(
    selected.filter((p) => saved.has(p.cwd)).map((p) => ({ ...p, name: saved.get(p.cwd)! })),
  );
  reserveUnique(selected.filter((p) => !assigned.has(p.cwd)));

  const pending = selected
    .map((p) => p.cwd)
    .filter((cwd) => !assigned.has(cwd))
    .sort();
  const parts = pending.map((cwd) => cwd.split(path.sep).filter(Boolean));
  pending.forEach((cwd, i) => {
    const segments = parts[i]!;
    let name = segments.join("/") || "root";
    for (let depth = 2; depth <= segments.length; depth++) {
      const suffix = segments.slice(-depth).join("/");
      if (
        !used.has(suffix) &&
        !parts.some((s, j) => j !== i && s.slice(-depth).join("/") === suffix)
      ) {
        name = suffix;
        break;
      }
    }
    const base = name;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
    assigned.set(cwd, name);
    used.add(name);
  });
  return selected.map(({ cwd }) => ({ cwd, name: assigned.get(cwd)! }));
}

export function assertUniqueProjectNames(projects: ProjectSpec[]): void {
  const seen = new Map<string, string>();
  for (const { name, cwd } of projects) {
    if (seen.has(name)) {
      throw new Error(
        `Duplicate project name "${name}": ${seen.get(name)} and ${cwd}. Run ezboss link and save, or use distinct --project name=cwd arguments.`,
      );
    }
    seen.set(name, cwd);
  }
}
