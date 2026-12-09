import { CalendarDays, ChartNoAxesColumnIncreasing, GitBranch, Library, ListChecks, MessagesSquare, Store, Vault } from 'lucide-react';

/**
 * The icons of the sidebar entries, in one place so they share the same weight and size.
 * Lucide (ISC) draws them; Corbot keeps its own names for the entries.
 */
export type SideIconName = 'tasks' | 'marketplace' | 'library' | 'schedule' | 'threads' | 'usage' | 'vault' | 'workflows';

const ICONS = {
  tasks: ListChecks,
  marketplace: Store,
  library: Library,
  schedule: CalendarDays,
  threads: MessagesSquare,
  usage: ChartNoAxesColumnIncreasing,
  vault: Vault,
  workflows: GitBranch,
} as const;

export function SideIcon({ name, size = 18 }: { name: SideIconName; size?: number }) {
  const Icon = ICONS[name];
  return <Icon size={size} strokeWidth={1.7} aria-hidden />;
}
