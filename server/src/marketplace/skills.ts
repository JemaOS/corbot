/**
 * The skills the app ships with: short instructions that teach a Bot one task well. They are the
 * "verified" ones in the marketplace; adding one copies it into the account's own library.
 */

export interface VerifiedSkill { id: string; name: string; description: string; body: string }

export const VERIFIED_SKILLS: VerifiedSkill[] = [
  {
    id: 'meeting-notes',
    name: 'Compte rendu de réunion',
    description: 'Transformer des notes en désordre en un compte rendu court, avec les décisions et qui fait quoi.',
    body: '1. Lis les notes brutes (texte collé, transcription, lien).\n2. Rédige un compte rendu en trois parties : décisions prises, actions (avec la personne responsable et la date si elles sont connues), points restés ouverts.\n3. Reste sous 250 mots. N’invente rien : si une information manque, écris « à confirmer ».\n4. Termine par la liste des actions, une par ligne.',
  },
  {
    id: 'email-triage',
    name: 'Trier une boîte mail',
    description: 'Classer les messages par priorité et préparer une réponse courte pour ceux qui en attendent une.',
    body: '1. Parcours les messages non lus des dernières 24 heures.\n2. Classe-les : « à répondre », « à lire », « à ignorer ».\n3. Pour chaque message « à répondre », rédige une réponse de trois phrases au plus, dans la langue du message, sans l’envoyer.\n4. Signale tout message qui semble urgent ou qui attend une réponse depuis plus de deux jours.',
  },
  {
    id: 'weekly-report',
    name: 'Rapport de la semaine',
    description: 'Un résumé de la semaine en cinq lignes, prêt à être envoyé.',
    body: '1. Relis ce qui a été fait cette semaine (tâches terminées, conversations, routines).\n2. Écris cinq lignes au plus : ce qui est fait, ce qui est en cours, ce qui est bloqué.\n3. Une ligne = une idée. Pas de jargon, pas de superlatifs.\n4. Si quelque chose est bloqué, dis ce qui débloque et qui doit le faire.',
  },
  {
    id: 'source-check',
    name: 'Vérifier une source',
    description: 'Avant de citer un chiffre ou une affirmation, en retrouver l’origine et dire si elle tient.',
    body: '1. Prends l’affirmation ou le chiffre à vérifier.\n2. Cherche la source d’origine (pas un article qui cite un autre article).\n3. Dis si la source est primaire, datée, et si le chiffre correspond.\n4. Réponds en trois lignes : ce que dit la source, ce que dit l’affirmation, ce qui est sûr ou non.',
  },
  {
    id: 'release-notes',
    name: 'Notes de version',
    description: 'Écrire les notes d’une mise à jour à partir d’une liste de changements techniques.',
    body: '1. Lis la liste des changements (commits, tickets).\n2. Regroupe-les par ce que l’utilisateur voit : nouveauté, amélioration, correction.\n3. Écris une phrase par changement, du point de vue de l’utilisateur, sans nom de fonction interne.\n4. Commence par ce qui change le plus la vie de l’utilisateur.',
  },
  {
    id: 'file-naming',
    name: 'Ranger des fichiers',
    description: 'Donner des noms clairs et une arborescence simple à un dossier en désordre.',
    body: '1. Liste les fichiers du dossier.\n2. Propose une arborescence de trois niveaux au plus et des noms « année-mois-sujet ».\n3. Montre le plan avant de déplacer quoi que ce soit.\n4. Ne supprime rien : signale seulement les doublons.',
  },
];
