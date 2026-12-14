/**
 * The data of the guided tour. Everything here is made up, nothing is fetched and nothing is saved:
 * a reload of the page starts the tour again from the beginning, with the same clean state.
 */

export interface TourBot { id: string; name: string; label: string; color: string; shape: string; last: string; model: string }
export interface TourMessage { from: 'user' | 'agent'; text: string; time: string }
export interface TourApp { slug: string; name: string; connected: boolean }
export interface TourAgent { id: string; name: string; label: string; category: string }

export interface TourData {
  bots: TourBot[];
  messages: Record<string, TourMessage[]>;
  apps: TourApp[];
  files: { id: string; name: string; size: string }[];
  agents: TourAgent[];
  routines: { id: string; name: string; when: string }[];
}

export function createTourData(): TourData {
  const bots: TourBot[] = [
    { id: 'camille', name: 'Camille', label: 'Assistante', color: 'teal', shape: 'disc', last: 'Tri de boîte de réception', model: 'un modèle rapide' },
    { id: 'lucas', name: 'Lucas', label: 'Développeur', color: 'blue', shape: 'pebble', last: 'Revue de code', model: 'un modèle de code' },
    { id: 'nora', name: 'Nora', label: 'Comptable', color: 'orange', shape: 'disc', last: 'Factures du mois', model: 'un modèle précis' },
  ];
  return {
    bots,
    messages: {
      camille: [
        { from: 'user', text: 'Range ma boîte de réception et réponds aux messages urgents.', time: '3:02' },
        { from: 'agent', text: 'J’ai trié 41 messages, répondu à 3 et classé le reste. Deux messages demandent ton accord.', time: '3:05' },
        { from: 'user', text: 'Montre-moi l’écran pendant que tu travailles.', time: '3:06' },
        { from: 'agent', text: 'C’est fait : je garde la fenêtre au premier plan.', time: '3:06' },
      ],
      lucas: [
        { from: 'user', text: 'Relis la dernière modification et dis-moi si elle est sûre.', time: '10:12' },
        { from: 'agent', text: 'Deux points à corriger avant de merger. Je te les détaille dans la Bibliothèque.', time: '10:14' },
      ],
      nora: [
        { from: 'user', text: 'Prépare les factures du mois.', time: '14:20' },
        { from: 'agent', text: '12 factures sont prêtes, 2 attendent une confirmation de ta part.', time: '14:31' },
      ],
    },
    apps: [
      { slug: 'gmail', name: 'Gmail', connected: false },
      { slug: 'calendar', name: 'Calendar', connected: false },
      { slug: 'slack', name: 'Slack', connected: false },
      { slug: 'notion', name: 'Notion', connected: false },
    ],
    files: [
      { id: 'f1', name: 'Compte-rendu.md', size: '6 KB' },
      { id: 'f2', name: 'Devis-site.pdf', size: '184 KB' },
      { id: 'f3', name: 'Tableau-des-factures.xlsx', size: '42 KB' },
    ],
    agents: [
      { id: 'a1', name: 'Rédacteur de rapports', label: 'Écrit', category: 'Documents' },
      { id: 'a2', name: 'Analyste de données', label: 'Chiffres', category: 'Données' },
      { id: 'a3', name: 'Chef de projet', label: 'Coordonne', category: 'Gestion' },
      { id: 'a4', name: 'Support client', label: 'Répond', category: 'Support' },
      { id: 'a5', name: 'Développeur front-end', label: 'Code', category: 'Technique' },
      { id: 'a6', name: 'Traducteur', label: 'Langues', category: 'Documents' },
    ],
    routines: [
      { id: 'r1', name: 'Résumé du matin', when: 'Tous les jours à 8 h' },
      { id: 'r2', name: 'Rapport de la semaine', when: 'Vendredi à 17 h' },
    ],
  };
}
