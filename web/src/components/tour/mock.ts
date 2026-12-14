/**
 * The data of the guided tour. Everything here is made up, nothing is fetched and nothing is saved:
 * a reload of the page starts the tour again from the beginning, with the same clean state.
 */

export interface TourMail { id: string; from: string; subject: string; snippet: string; handled: boolean }
export interface TourEvent { id: string; when: string; title: string; where: string }
export interface TourApp { slug: string; name: string; connected: boolean }
export interface TourFile { id: string; name: string; size: string }

export interface TourData {
  mails: TourMail[];
  events: TourEvent[];
  apps: TourApp[];
  files: TourFile[];
}

export function createTourData(): TourData {
  return {
    mails: [
      { id: 'm1', from: 'Camille Roux', subject: 'Devis pour le site', snippet: 'Peux-tu me confirmer le budget avant vendredi ?', handled: false },
      { id: 'm2', from: 'Newsletter', subject: 'Les nouvelles du mois', snippet: 'Dix articles sur la productivité.', handled: false },
      { id: 'm3', from: 'Marc Lefèvre', subject: 'Réunion de lancement', snippet: 'On se voit mardi ou jeudi ?', handled: false },
    ],
    events: [
      { id: 'e1', when: 'Tue 10:00', title: 'Point équipe', where: 'Visio' },
      { id: 'e2', when: 'Wed 14:30', title: 'Revue du projet', where: 'Bureau' },
    ],
    apps: [
      { slug: 'gmail', name: 'Gmail', connected: false },
      { slug: 'calendar', name: 'Calendar', connected: false },
      { slug: 'slack', name: 'Slack', connected: false },
      { slug: 'notion', name: 'Notion', connected: false },
    ],
    files: [
      { id: 'f1', name: 'Devis-site.pdf', size: '184 KB' },
      { id: 'f2', name: 'Compte-rendu.md', size: '6 KB' },
    ],
  };
}
