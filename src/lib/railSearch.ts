import { projectIdentityKey } from '../blob/seed';
import type { Project, Session } from '../types';
import { buildRailEntries, type ProjectEntry, type RailEntry } from './projectGroups';

export const matchesQuery = (haystack: Array<string | undefined>, query: string): boolean =>
  haystack.some((value) => value?.toLowerCase().includes(query));

/** Show matching projects without a chat after the ordinary, grouped search results. */
export function railSearchEntries(
  matches: Session[],
  projectsByInstance: Record<string, Project[]>,
  needle: string
): RailEntry[] {
  const entries = buildRailEntries(matches, projectsByInstance);
  const represented = new Set(entries.filter(entry => entry.kind === 'project').map(entry => entry.id));
  const empty: ProjectEntry[] = [];
  for (const [instanceId, projects] of Object.entries(projectsByInstance)) {
    for (const project of projects) {
      const id = projectIdentityKey(instanceId, project.id);
      if (represented.has(id) || !matchesQuery([project.name, project.path], needle)) continue;
      empty.push({ kind: 'project', id, instanceId, project, sessions: [], updated: 0 });
    }
  }
  empty.sort((a, b) => a.project.name.localeCompare(b.project.name) || a.id.localeCompare(b.id));
  return [...entries, ...empty];
}
