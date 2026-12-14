import { tx } from '../../i18n';

/**
 * The data of the guided tour. Everything here is made up, nothing is fetched and nothing is saved:
 * a reload of the page starts the tour again from the beginning, with the same clean state.
 *
 * The sentences are kept in English and marked with tx(), so the tour can show them in the
 * language of the app and the translation check still sees them.
 */

export interface TourBot { id: string; name: string; label: string; color: string; shape: string; last: string; model: string; fromCatalog?: boolean }
export interface TourMessage { from: 'user' | 'agent'; text: string; time: string }
export interface TourApp { slug: string; name: string; connected: boolean }
export interface TourAgent { id: string; name: string; label: string; category: string }
export interface TourRoutine { id: string; name: string; when: string }

export interface TourData {
  bots: TourBot[];
  messages: Record<string, TourMessage[]>;
  apps: TourApp[];
  files: { id: string; name: string; size: string }[];
  agents: TourAgent[];
  routines: TourRoutine[];
  tasks: string[];
  threads: string[];
  mails: string[];
}

export function createTourData(): TourData {
  const bots: TourBot[] = [
    { id: 'camille', name: 'Camille', label: tx('Assistant'), color: 'teal', shape: 'disc', last: tx('Inbox triage'), model: tx('a fast model') },
    { id: 'lucas', name: 'Lucas', label: tx('Developer'), color: 'blue', shape: 'pebble', last: tx('Code review'), model: tx('a code model') },
    { id: 'nora', name: 'Nora', label: tx('Accountant'), color: 'orange', shape: 'disc', last: tx('This month’s invoices'), model: tx('a precise model') },
  ];
  return {
    bots,
    messages: {
      camille: [
        { from: 'user', text: tx('Sort my inbox and answer the urgent messages.'), time: '3:02' },
        { from: 'agent', text: tx('I sorted 41 messages, answered 3 and filed the rest. Two messages need your approval.'), time: '3:05' },
        { from: 'user', text: tx('Show me the screen while you work.'), time: '3:06' },
        { from: 'agent', text: tx('Done: I keep the window in front.'), time: '3:06' },
      ],
      lucas: [
        { from: 'user', text: tx('Review the last change and tell me if it is safe.'), time: '10:12' },
        { from: 'agent', text: tx('Two things to fix before merging. I detail them in the Library.'), time: '10:14' },
      ],
      nora: [
        { from: 'user', text: tx('Prepare this month’s invoices.'), time: '14:20' },
        { from: 'agent', text: tx('12 invoices are ready, 2 are waiting for your confirmation.'), time: '14:31' },
      ],
    },
    apps: [
      { slug: 'gmail', name: 'Gmail', connected: false },
      { slug: 'calendar', name: tx('Calendar'), connected: false },
      { slug: 'slack', name: 'Slack', connected: false },
      { slug: 'notion', name: 'Notion', connected: false },
    ],
    files: [
      { id: 'f1', name: 'Compte-rendu.md', size: '6 KB' },
      { id: 'f2', name: 'Devis-site.pdf', size: '184 KB' },
      { id: 'f3', name: 'Tableau-des-factures.xlsx', size: '42 KB' },
    ],
    agents: [
      { id: 'a1', name: tx('Report writer'), label: tx('Writes'), category: tx('Documents') },
      { id: 'a2', name: tx('Data analyst'), label: tx('Numbers'), category: tx('Data') },
      { id: 'a3', name: tx('Project manager'), label: tx('Coordinates'), category: tx('Management') },
      { id: 'a4', name: tx('Customer support'), label: tx('Answers'), category: tx('Support') },
      { id: 'a5', name: tx('Front-end developer'), label: tx('Code'), category: tx('Technical') },
      { id: 'a6', name: tx('Translator'), label: tx('Languages'), category: tx('Documents') },
    ],
    routines: [
      { id: 'r1', name: tx('Morning summary'), when: tx('Every day at 8 am') },
      { id: 'r2', name: tx('Weekly report'), when: tx('Friday at 5 pm') },
    ],
    tasks: [tx('Sort the inbox'), tx('Answer the urgent messages'), tx('Prepare this month’s invoices')],
    threads: [tx('Team thread'), tx('Site project thread')],
    mails: [tx('Camille Roux — Quote for the site'), tx('Marc Lefèvre — Kick-off meeting'), tx('Newsletter — This month’s news')],
  };
}
