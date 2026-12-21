import type { ActivityKind, LiveState, Row } from '@shared/types';
import { t, tx } from '../i18n';

/** textKind → phrase table from docs/research/03-ui-design.md §2.4. Arrays rotate. */
const PHRASES: Record<string, string[]> = {
  thinking: [tx('Thinking it through'), tx('Mulling it over'), tx('Putting it together')],
  working: [tx('Getting it done'), tx('Making progress'), tx('Working on it'), tx('Handling it'), tx('Chipping away')],
  searching_web: [tx('Digging around')],
  reading_web: [tx('Doing some reading')],
  browsing_web: [tx('Clicking through pages')],
  reading_file: [tx('Reading the file')],
  drafting_file: [tx('Jotting it down')],
  organizing_files: [tx('Moving files over')],
  on_your_computer: [tx('Working on your computer')],
  on_its_computer: [tx('Clicking around')],
  running_commands: [tx('Running a few commands')],
  waiting_on_command: [tx('Waiting on results')],
  coding: [tx('Writing some code')],
  generating_photo: [tx('Sketching something up')],
  generating_video: [tx('Filming a clip')],
  messaging_assistant: [tx('Checking with another Bot')],
  messaging: [tx('Sending a message')],
  connecting_app: [tx('Working in a connected app')],
  waiting_for_you: [tx('Needs your input')],
  checking_usage: [tx('Checking your usage')],
  remembering: [tx('Making a note of it')],
  piloting: [tx('Piloting the screen')],
};

const nice = (s?: string) => !!s && !/[_]/.test(s) && !/^[a-z0-9-]+$/.test(s);

/** Name of the bot being messaged: the running call's `bot_name` argument, else a readable `detail`. */
function messagedName(live: LiveState, rows: Row[]): string | null {
  const running = [...rows].reverse().find((r) => r.body.type === 'tool-call' && r.body.status === 'running');
  const args = running?.body.type === 'tool-call' ? (running.body.args as Record<string, unknown> | undefined) : undefined;
  if (typeof args?.bot_name === 'string') return args.bot_name;
  return nice(live.activity?.detail) ? live.activity!.detail! : null;
}

/** Phrase for the live caption when the server sent none. `tick` rotates multi-phrase kinds. */
export function activityPhrase(live: LiveState, rows: Row[], tick: number): string {
  const a = live.activity;
  if (!a) return live.awaiting ? t('Needs your input') : t('Working on it');
  const kind = a.kind as ActivityKind;
  if (kind === 'messaging_named') {
    const name = messagedName(live, rows);
    return name ? t('Checking with {name}', { name }) : t('Checking with another Bot');
  }
  if (kind === 'connecting_service') return nice(a.detail) ? t('Working in {app}', { app: a.detail! }) : t('Working in a connected app');
  if (kind === 'piloting') return nice(a.detail) ? t('Piloting: {what}', { what: a.detail! }) : t('Piloting the screen');
  const list = PHRASES[kind] ?? PHRASES.working;
  return t(list[tick % list.length]);
}

/** One or two words for the status pill under the bot's name. */
const STATUS: Record<ActivityKind, string> = {
  thinking: tx('Thinking'),
  working: tx('Working'),
  searching_web: tx('Searching'),
  reading_web: tx('Reading'),
  browsing_web: tx('Browsing'),
  on_its_computer: tx('On its computer'),
  running_commands: tx('Running commands'),
  waiting_on_command: tx('Waiting on results'),
  messaging_named: tx('Checking in'),
  connecting_service: tx('Using an app'),
  waiting_for_you: tx('Needs you'),
  drafting_file: tx('Writing'),
  remembering: tx('Remembering'),
  piloting: tx('Piloting'),
};

/** True when the bot has stopped to wait for the person (approval, question, connect). */
export function isWaitingForYou(live: LiveState | undefined): boolean {
  return !!live && (!!live.awaiting || live.activity?.kind === 'waiting_for_you');
}

/** Short status word for the pill: "Thinking", "Browsing", "Working in Gmail", "Needs you". */
export function activityStatus(live: LiveState, rows: Row[]): string {
  if (isWaitingForYou(live)) return t('Needs you');
  const a = live.activity;
  if (!a) return t('Thinking');
  if (a.kind === 'messaging_named') {
    const name = messagedName(live, rows);
    return name ? t('Checking with {name}', { name }) : t(STATUS.messaging_named);
  }
  if (a.kind === 'connecting_service') return nice(a.detail) ? t('Working in {app}', { app: a.detail! }) : t(STATUS.connecting_service);
  return t(STATUS[a.kind] ?? tx('Working'));
}

/**
 * The fixed step labels the server sends (server/src/agent/tools.ts, loop.ts). Marked here so they
 * are translated; a label not in this list (an app's own name for an action) is shown as received.
 */
export const SERVER_LABELS = [
  tx('Browsing a site'),
  tx('Checking routines'),
  tx('Finishing up'),
  tx('Handing off work'),
  tx('Looking at an image'),
  tx('Making a task'),
  tx('Messaging a Bot'),
  tx('Planning'),
  tx('Posting to the group'),
  tx('Reading a page'),
  tx('Reading files'),
  tx('Removing a routine'),
  tx('Running commands'),
  tx('Saving a file'),
  tx('Saving notes'),
  tx('Scheduling'),
  tx('Searching X'),
  tx('Searching memory'),
  tx('Searching the web'),
  tx('Sending a message'),
  tx('Setting up a group'),
  tx('Setting up a routine'),
  tx('Updating a routine'),
  tx('Updating a task'),
  tx('Updating check-ins'),
  tx('Using a connected app'),
  tx('Using a skill'),
  tx('Using its computer'),
  tx('Waiting on you'),
  tx('Writing a file'),
  tx('Adding a task'),
  tx('Checking if it needs help'),
  tx('Creating a Bot'),
  tx('Filling in a saved secret'),
  tx('Handing over a task'),
  tx('Putting a secret in the Vault'),
  tx('Reading a Bot'),
  tx('Reading the project'),
  tx('Saving a skill'),
  tx('Showing its work'),
  tx('Starting a project'),
  tx('Updating a Bot'),
  tx('Checking the Vault'),
];

/** A server label in the current language. */
export const serverLabel = (label: string | undefined | null): string => (label ? t(label) : '');

/** English schedule words the server wrote into an old line, in the current language. */
function scheduleWords(s: string): string {
  let m: RegExpExecArray | null;
  if (s === 'Paused') return t('Paused');
  if (s === 'Every hour') return t('Every hour');
  if ((m = /^Every day at (.+)$/.exec(s))) return t('Every day at {time}', { time: m[1] });
  if ((m = /^Weekdays at (.+)$/.exec(s))) return t('Weekdays at {time}', { time: m[1] });
  if ((m = /^Every (\d+) minutes$/.exec(s))) return t('Every {n} minutes', { n: m[1] });
  if ((m = /^Every (\d+) hours$/.exec(s))) return t('Every {n} hours', { n: m[1] });
  if ((m = /^When ([^:]+): (.+)$/.exec(s))) return t('When {app}: {event}', { app: m[1], event: m[2] });
  return s;
}

/** A pilot error or reason the app itself wrote, in the current language; anything else as received. */
function pilotReason(s: string): string {
  if (s === 'the client stopped' || s === 'le client s’est arrêté') return t('the client stopped');
  if (s === 'This Bot has no model with a key the pilot can use.') return t('This Bot has no model with a key the pilot can use.');
  if (s === 'This Bot has no screen yet.') return t('This Bot has no screen yet.');
  if (s === 'Freefall is not installed on this computer yet.') return t('Freefall is not installed on this computer yet.');
  if (s === 'The pilot brain did not start.') return t('The pilot brain did not start.');
  if (s === 'No free port for the pilot.') return t('No free port for the pilot.');
  if (s === "Live needs a realtime model key: add a Gemini, OpenAI or Qwen (Alibaba Cloud) key to this Bot's engine. The Qwen model chosen under Kilo Code is a chat model, not the realtime API.") return t("Live needs a realtime model key: add a Gemini, OpenAI or Qwen (Alibaba Cloud) key to this Bot's engine. The Qwen model chosen under Kilo Code is a chat model, not the realtime API.");
  let m: RegExpExecArray | null;
  if ((m = /^The model (.+) does not read images: the pilot needs to see the screen\. Start Strata with its vision encoder, or pick a model that reads images\.$/.exec(s))) {
    return t('The model {model} does not read images: the pilot needs to see the screen. Start Strata with its vision encoder, or pick a model that reads images.', { model: m[1] });
  }
  return s;
}

/**
 * A line the pilot wrote ("Pilot: running.", "Pilot · click 10 10"), in the current language.
 * New lines are stored in English; older rows still carry the French wording, mapped to the same keys.
 */
function pilotLine(text: string): string | null {
  let m: RegExpExecArray | null;
  if (text === 'Pilot: running.' || text === 'Pilote : en cours.') return t('Pilot: running.');
  if (text === 'Pilot: live session running.') return t('Pilot: live session running.');
  if (text === 'Pilot: live session ended.') return t('Pilot: live session ended.');
  if (text === 'Pilot: stopped, the time limit is reached.') return t('Pilot: stopped, the time limit is reached.');
  if (text === 'Pilot: waiting, it takes it right after.' || text === 'Pilote : en attente, il s’en occupe juste après.') return t('Pilot: waiting, it takes it right after.');
  if (text === 'Pilot: turned off, the running task is stopped.' || text === 'Pilote : désactivé, la tâche en cours est arrêtée.') return t('Pilot: turned off, the running task is stopped.');
  if ((m = /^Pilot: stopped after (\d+) turn\(s\), (\d+) command\(s\) without finishing\.$/.exec(text)) || (m = /^Pilote : arrêté après (\d+) tour\(s\), (\d+) commande\(s\) sans avoir fini\.$/.exec(text))) {
    return t('Pilot: stopped after {turns} turn(s), {commands} command(s) without finishing.', { turns: m[1], commands: m[2] });
  }
  if ((m = /^Pilot: stopped, the same actions kept repeating \((\d+) turn\(s\), (\d+) command\(s\)\)\.$/.exec(text)) || (m = /^Pilote : arrêté, les mêmes actions se répétaient \((\d+) tour\(s\), (\d+) commande\(s\)\)\.$/.exec(text))) {
    return t('Pilot: stopped, the same actions kept repeating ({turns} turn(s), {commands} command(s)).', { turns: m[1], commands: m[2] });
  }
  if ((m = /^Pilot: stopped, the time limit is reached \((\d+) turn\(s\), (\d+) command\(s\)\)\.$/.exec(text)) || (m = /^Pilote : arrêté, le temps limite est atteint \((\d+) tour\(s\), (\d+) commande\(s\)\)\.$/.exec(text))) {
    return t('Pilot: stopped, the time limit is reached ({turns} turn(s), {commands} command(s)).', { turns: m[1], commands: m[2] });
  }
  if ((m = /^Pilot: failed \((.+)\)$/.exec(text)) || (m = /^Pilote : échec \((.+)\)$/.exec(text))) {
    return t('Pilot: failed ({reason})', { reason: pilotReason(m[1]) });
  }
  if ((m = /^Pilot: (.+)$/.exec(text)) || (m = /^Pilote : (.+)$/.exec(text))) {
    return t('Pilot: {text}', { text: pilotReason(m[1]) });
  }
  if ((m = /^Pilot · (.+?) \(failed\)(.*)$/.exec(text)) || (m = /^Pilote · (.+?) \(échec\)(.*)$/.exec(text))) {
    return t('Pilot · {tool} (failed){rest}', { tool: m[1], rest: m[2] });
  }
  if ((m = /^Pilot · (.*)$/.exec(text)) || (m = /^Pilote · (.*)$/.exec(text))) {
    return t('Pilot · {line}', { line: m[1] });
  }
  return null;
}

/**
 * A line the server wrote into the conversation ("Running routine: Morning brief"), in the current
 * language. These lines are stored in English, so they are recognised by their shape; anything
 * else (an error from a service, a bot's own words) is shown as received.
 */
export function serverText(text: string): string {
  let m: RegExpExecArray | null;
  if (text === 'Stopped.') return t('Stopped.');
  if (text === 'This group has no Bots yet.') return t('This group has no Bots yet.');
  if ((m = /^Running routine: (.+)$/s.exec(text))) return t('Running routine: {name}', { name: m[1] });
  if ((m = /^Routine triggered: (.+)$/s.exec(text))) return t('Routine triggered: {name}', { name: m[1] });
  if ((m = /^Routine created: (.+) · ([^·]+)$/s.exec(text))) return t('Routine created: {name} · {when}', { name: m[1], when: scheduleWords(m[2]) });
  if ((m = /^Routine updated: (.+) · ([^·]+)$/s.exec(text))) return t('Routine updated: {name} · {when}', { name: m[1], when: scheduleWords(m[2]) });
  if ((m = /^Group created with (.+)$/s.exec(text))) return t('Group created with {names}', { names: m[1] });
  if ((m = /^Something went wrong: (.+)$/s.exec(text))) return t('Something went wrong: {reason}', { reason: m[1] });
  if ((m = /^(.+) joined · (.+) left$/s.exec(text))) return t('{joined} joined · {left} left', { joined: m[1], left: m[2] });
  if ((m = /^(.+) joined$/s.exec(text))) return t('{names} joined', { names: m[1] });
  if ((m = /^(.+) left$/s.exec(text))) return t('{names} left', { names: m[1] });
  if ((m = /^Allow (.+?) to (.+)\?$/s.exec(text))) return t('Allow {name} to {action}?', { name: m[1], action: m[2] === 'Run code that uses your connected apps' ? t('run code that uses your connected apps') : m[2] });
  if ((m = /^Waiting for you: (.+)$/.exec(text))) return t('Waiting for you: {what}', { what: m[1] });
  if ((m = /^Connect (.+)$/.exec(text))) return t('Connect {app}', { app: m[1] });
  if (text === 'Draft') return t('Draft');
  if (text === 'Persistent mode: the Bot judges the work finished.') return t('Persistent mode: the Bot judges the work finished.');
  if (text === 'Persistent mode: the Bot checks its work before closing.') return t('Persistent mode: the Bot checks its work before closing.');
  if (text === 'Persistent mode: a reviewer pass looks for defects before closing.') return t('Persistent mode: a reviewer pass looks for defects before closing.');
  if (text === 'Persistent mode stopped after two hours. Ask again if it should go on.') return t('Persistent mode stopped after two hours. Ask again if it should go on.');
  if ((m = /^Needs (.+?): (.*)$/.exec(text))) return t('Needs {name}: {why}', { name: m[1], why: m[2] });
  if ((m = /^Can do it alone: (.*)$/.exec(text))) return t('Can do it alone: {why}', { why: m[1] });
  if ((m = /^Voice call with (.+) started$/.exec(text))) return t('Voice call with {name} started', { name: m[1] });
  if (text === 'Voice call ended') return t('Voice call ended');
  if ((m = /^Voice call ended · (.+)$/s.exec(text))) return t('Voice call ended · {details}', { details: m[1] });
  const pilot = pilotLine(text);
  if (pilot !== null) return pilot;
  return text;
}
