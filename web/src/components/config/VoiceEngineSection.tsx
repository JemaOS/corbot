import { useEffect, useRef, useState } from 'react';
import { locale, useT } from '../../i18n';
import { loadVoiceEngines, useVoiceEngines, voiceApi, type VoiceAccountSettings, type VoiceOptions } from '../../voice/api';
import { comboFromEvent, prettyKeys } from '../../voice/keys';
import { Icon } from '../Icon';
import { Select } from '../Select';
import { Segmented, Switch } from './ui';

function sizeLabel(bytes: number): string {
  const mo = bytes / 1048576;
  return `${new Intl.NumberFormat(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(mo)} Mo`;
}

/** "Female voice 1" / "Male voice 3" for the local Supertonic voices (F1..F5, M1..M5). */
function localVoiceLabel(id: string, t: (s: string, v?: Record<string, string | number>) => string): string {
  const m = /^([FM])(\d)$/.exec(id);
  if (!m) return id;
  if (m[1] === 'F') return t('Female voice {n}', { n: Number(m[2]) });
  return t('Male voice {n}', { n: Number(m[2]) });
}

/**
 * "Voice" settings of the account:
 * - Dictation: the engine that listens, the preferred language (Parakeet auto-detects; a chosen
 *   language uses the local Whisper large-v3 turbo once downloaded).
 * - Spoken replies: read a reply aloud after you dictated, with the voice and speed you pick.
 * - Voice conversation: how long a silence sends your words, and an optional push-to-talk shortcut.
 * - Live voice: xAI realtime, or an OpenAI-compatible voice server (proxied so its key stays here).
 */
export function VoiceEngineSection() {
  const t = useT();
  const eng = useVoiceEngines();
  const [opts, setOpts] = useState<VoiceOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<'stt' | 'tts' | null>(null);
  const [capturing, setCapturing] = useState(false);
  const keyButton = useRef<HTMLButtonElement>(null);
  const [serverUrl, setServerUrl] = useState('');
  const [serverModel, setServerModel] = useState('');
  const [serverKey, setServerKey] = useState('');
  const [xaiKey, setXaiKey] = useState('');

  useEffect(() => { void loadVoiceEngines(); }, []);
  useEffect(() => { voiceApi.options().then(setOpts).catch(() => undefined); }, []);
  useEffect(() => {
    if (!eng) return;
    setServerUrl(eng.settings.liveServerUrl);
    setServerModel(eng.settings.liveServerModel);
  }, [eng?.settings.liveServerUrl, eng?.settings.liveServerModel]);

  const downloading = !!eng && (eng.models.stt.downloading || eng.models.tts.downloading || eng.models.whisper.downloading);
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(() => { void loadVoiceEngines(true); }, 1200);
    return () => clearInterval(timer);
  }, [downloading]);

  const pick = async (patch: Partial<VoiceAccountSettings> & { liveServerKey?: string; xaiKey?: string }) => {
    setError(null);
    try { await voiceApi.setEngines(patch); }
    catch (e) { setError((e as Error).message); }
  };
  const download = async (kind: 'stt' | 'tts' | 'whisper') => {
    setError(null);
    try { await voiceApi.downloadModel(kind); }
    catch (e) { setError((e as Error).message); }
  };

  useEffect(() => { if (capturing) keyButton.current?.focus(); }, [capturing]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!capturing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { setCapturing(false); return; }
    const combo = comboFromEvent(e);
    if (combo) { setCapturing(false); void pick({ pushToTalkKey: combo }); }
  };

  const engineCard = (kind: 'stt' | 'tts') => {
    if (!eng) return null;
    const model = eng.models[kind];
    const value = eng.settings[kind];
    const title = kind === 'stt' ? t('Speech recognition') : t('Answer voice');
    return (
      <section key={kind} className={`voice-card${value === 'local' ? ' is-local' : ''}`}>
        <div className="voice-card__head">
          <span className="voice-card__icon" aria-hidden><Icon name={kind === 'stt' ? 'mic' : 'voice_a'} size={18} opacity={0.72} /></span>
          <span className="voice-card__title">{title}</span>
          <button type="button" className="link-btn link-btn--small voice-card__edit" onClick={() => setOpen(open === kind ? null : kind)} aria-expanded={open === kind}>
            {open === kind ? t('Done') : t('Change')}
          </button>
        </div>
        {open === kind && (
          <div className="voice-card__pick" role="radiogroup" aria-label={title}>
            <button
              type="button" role="radio" aria-checked={value === 'xai'}
              className={`voice-pick${value === 'xai' ? ' is-active' : ''}`}
              disabled={!eng.xaiAvailable}
              onClick={() => void pick({ [kind]: 'xai' })}
            >
              <span className="voice-pick__name">{t('xAI (cloud)')}</span>
              <span className="voice-pick__note">{t('In the cloud, nothing to download')}</span>
            </button>
            <button
              type="button" role="radio" aria-checked={value === 'local'}
              className={`voice-pick${value === 'local' ? ' is-active' : ''}`}
              disabled={!eng.localAvailable}
              onClick={() => void pick({ [kind]: 'local' })}
            >
              <span className="voice-pick__name">
                {model.name}
                {kind === 'tts' && <span className="voice-card__badge">{t('Recommended')}</span>}
              </span>
              <span className="voice-pick__note">{t('On this computer')}</span>
            </button>
            {!eng.xaiAvailable && <div className="cfg-field__hint">{t('xAI is not configured on this server.')}</div>}
          </div>
        )}
        {value === 'local' ? (
          <div className="voice-card__body">
            <div className="voice-card__name">{model.name}</div>
            {!eng.localAvailable ? (
              <div className="cfg-field__hint">{t('The local voice engine is not installed on this computer.')}</div>
            ) : model.installed ? (
              <>
                <div className="voice-card__meta"><Icon name="monitor" size={14} opacity={0.56} /> {t('On this computer · {size}', { size: sizeLabel(model.installedBytes) })}</div>
                <div className="cfg-field__hint">{kind === 'stt' ? t('25 European languages, French included') : t('31 languages, 10 voices')}</div>
              </>
            ) : model.downloading ? (
              <>
                <div className="voice-card__meta">{t('Downloading… {pct} %', { pct: Math.round((model.progress ?? 0) * 100) })}</div>
                <div className="voice-card__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((model.progress ?? 0) * 100)}>
                  <span style={{ width: `${Math.round((model.progress ?? 0) * 100)}%` }} />
                </div>
              </>
            ) : (
              <>
                <div className="voice-card__meta">{t('Download size: {size}', { size: sizeLabel(model.sizeBytes) })}</div>
                {model.error && <div className="voice-error" role="alert">{model.error}</div>}
                <button type="button" className="btn btn--primary btn--sm voice-card__download" onClick={() => void download(kind)}>
                  <Icon name="download" size={14} /> {t('Download')}
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="voice-card__body">
            <div className="voice-card__name">{kind === 'stt' ? `xAI · ${eng.xaiSttModel}` : `xAI · ${eng.xaiVoiceModel}`}</div>
            <div className="voice-card__meta">{t('In the cloud')}</div>
          </div>
        )}
      </section>
    );
  };

  const whisperCard = () => {
    if (!eng || eng.settings.stt !== 'local' || eng.settings.dictationLanguage === 'auto') return null;
    const model = eng.models.whisper;
    if (!eng.localAvailable) return null;
    return (
      <div className="voice-whisper">
        <div className="voice-whisper__row">
          <span className="voice-whisper__name">{model.name}</span>
          {model.installed ? (
            <span className="voice-card__meta"><Icon name="check" size={12} opacity={0.7} /> {t('On this computer · {size}', { size: sizeLabel(model.installedBytes) })}</span>
          ) : model.downloading ? (
            <span className="voice-card__meta">{t('Downloading… {pct} %', { pct: Math.round((model.progress ?? 0) * 100) })}</span>
          ) : (
            <span className="voice-card__meta">{t('Download size: {size}', { size: sizeLabel(model.sizeBytes) })}</span>
          )}
          {!model.installed && !model.downloading && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => void download('whisper')}>
              <Icon name="download" size={13} /> {t('Download')}
            </button>
          )}
        </div>
        {model.downloading && (
          <div className="voice-card__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((model.progress ?? 0) * 100)}>
            <span style={{ width: `${Math.round((model.progress ?? 0) * 100)}%` }} />
          </div>
        )}
        {model.error && <div className="voice-error" role="alert">{model.error}</div>}
        <div className="voice-whisper__row">
          <span className="voice-whisper__name">{t('Use Whisper for the chosen language')}</span>
          <Switch
            on={eng.settings.useWhisper && model.installed}
            disabled={!model.installed}
            label={t('Use Whisper for the chosen language')}
            onChange={(v) => void pick({ useWhisper: v })}
          />
        </div>
        <div className="cfg-field__hint">{t('Parakeet stays fast. Whisper listens only in the chosen language and takes about two seconds for a sentence.')}</div>
      </div>
    );
  };

  const languageOptions = [
    { value: 'auto', label: t('Automatic') },
    ...(opts?.languages ?? []).filter((l) => l.code !== 'auto').map((l) => ({ value: l.code, label: t(l.name) })),
  ];

  const localReplyVoice = eng && eng.settings.replyVoice && eng.localVoices.includes(eng.settings.replyVoice) ? eng.settings.replyVoice : (eng?.settings.localVoice ?? 'F1');
  const replyVoiceOptions = !eng ? [] : eng.settings.tts === 'local'
    ? eng.localVoices.map((id) => ({ value: id, label: localVoiceLabel(id, t) }))
    : [{ value: '', label: t('Automatic') }, ...(opts?.voices ?? []).map((v) => ({ value: v.id, label: v.name }))];
  const replyVoiceValue = !eng ? ''
    : eng.settings.tts === 'local' ? localReplyVoice
    : (eng.settings.replyVoice && replyVoiceOptions.some((o) => o.value === eng.settings.replyVoice)) ? eng.settings.replyVoice : '';
  const liveVoiceOptions = [
    { value: 'auto', label: t('Automatic') },
    ...(opts?.voices ?? []).map((v) => ({ value: v.id, label: v.name })),
    ...(eng?.settings.liveVoice && eng.settings.liveVoice !== 'auto' && !(opts?.voices ?? []).some((v) => v.id === eng.settings.liveVoice)
      ? [{ value: eng.settings.liveVoice, label: eng.settings.liveVoice }] : []),
  ];

  return (
    <>
      <div className="app-settings__head">
        <h1>{t('Voice')}</h1>
        <p>{t('How dictation listens, how replies sound, and which live voice your calls use. The local models run on this computer; cloud voices send your voice to their provider.')}</p>
      </div>
      {error && <div className="card__error" role="alert">{error}</div>}
      {!eng && !error && <div className="cfg-empty">{t('Loading…')}</div>}
      {eng && (
        <>
          <section className="cfg-section">
            <div className="cfg-section__label voice-heading">{t('Dictation')}</div>
            {engineCard('stt')}
            <div className="cfg-card">
              <div className="voice-block">
                <div className="mem-row__title">{t('Preferred languages')}</div>
                <div className="mem-row__sub">{t('Models that know these languages well show first, as suggested.')}</div>
                <Select<string>
                  label={t('Language')}
                  value={eng.settings.dictationLanguage}
                  className="mem-select"
                  options={languageOptions}
                  onChange={(v) => { if (v !== eng.settings.dictationLanguage) void pick({ dictationLanguage: v }); }}
                />
                <div className="cfg-field__hint">
                  {t('Parakeet finds the spoken language itself and dictates fast. If it writes the wrong language, select your language here; you can then turn on Whisper large-v3 turbo ({size}) below to hear only that language. Its text shows only after you stop.', { size: sizeLabel(eng.models.whisper.sizeBytes) })}
                </div>
                {whisperCard()}
              </div>
            </div>
          </section>

          <section className="cfg-section">
            <div className="cfg-section__label voice-heading">{t('Spoken replies')}</div>
            {engineCard('tts')}
            <div className="cfg-card">
              <div className="cfg-row mem-row">
                <div className="cfg-row__text">
                  <div className="cfg-row__title mem-row__title">{t('Read replies aloud')}</div>
                  <div className="cfg-row__sub mem-row__sub">{t('When you dictate a message, the reply is read aloud. Dictate again to stop it.')}</div>
                </div>
                <Switch on={eng.settings.readAloud} label={t('Read replies aloud')} onChange={(v) => void pick({ readAloud: v })} />
              </div>
              <div className="cfg-row mem-row">
                <div className="cfg-row__text">
                  <div className="cfg-row__title mem-row__title">{t('Voice')}</div>
                </div>
                <Select<string>
                  label={t('Voice')}
                  value={replyVoiceValue}
                  className="mem-select"
                  options={replyVoiceOptions}
                  onChange={(v) => {
                    if (v === replyVoiceValue) return;
                    if (eng.settings.tts === 'local') void pick({ replyVoice: v });
                    else void pick({ replyVoice: v });
                  }}
                />
              </div>
              <div className="cfg-row mem-row">
                <div className="cfg-row__text">
                  <div className="cfg-row__title mem-row__title">{t('Speed')}</div>
                </div>
                <Segmented
                  label={t('Speed')}
                  value={String(eng.settings.replySpeed)}
                  options={eng.replySpeeds.map((s) => ({ value: String(s), label: `${s}×` }))}
                  onChange={(v) => void pick({ replySpeed: Number(v) })}
                />
              </div>
            </div>
          </section>

          <section className="cfg-section">
            <div className="cfg-section__label voice-heading">{t('Voice conversation')}</div>
            <div className="cfg-card">
              <div className="voice-block">
                <div className="mem-row__title">{t('Pause before sending')}</div>
                <div className="mem-row__sub">{t('In a voice conversation, Corbot sends your words when you stop speaking for this long. Choose a longer pause if you speak slowly or stop to think.')}</div>
                <Segmented
                  label={t('Pause before sending')}
                  value={String(eng.settings.pauseMs)}
                  options={eng.pauseChoices.map((ms) => ({ value: String(ms), label: `${ms / 1000} s` }))}
                  onChange={(v) => void pick({ pauseMs: Number(v) })}
                />
              </div>
              <div className="cfg-row mem-row">
                <div className="cfg-row__text">
                  <div className="cfg-row__title mem-row__title">{t('Push to talk key')}</div>
                  <div className="cfg-row__sub mem-row__sub">{t('Hold these keys to talk in a voice conversation.')}</div>
                </div>
                <span className="voice-key__box">
                  <button
                    ref={keyButton} type="button"
                    className={`mem-select voice-key${capturing ? ' is-capturing' : ''}`}
                    onClick={() => setCapturing(true)}
                    onKeyDown={onKeyDown}
                    onBlur={() => setCapturing(false)}
                    aria-label={t('Push to talk key')}
                  >
                    <span className="select__value">{capturing ? t('Press keys…') : eng.settings.pushToTalkKey ? prettyKeys(eng.settings.pushToTalkKey) : t('Not set')}</span>
                  </button>
                  {eng.settings.pushToTalkKey && !capturing && (
                    <button type="button" className="link-btn link-btn--small" onClick={() => void pick({ pushToTalkKey: '' })}>{t('Remove')}</button>
                  )}
                </span>
              </div>
            </div>
          </section>

          <section className="cfg-section">
            <div className="cfg-section__label voice-heading">{t('Live voice')}</div>
            <div className="voice-cards">
              <section className={`voice-card${eng.settings.liveProvider === 'xai' ? ' is-local' : ''}`}>
                <div className="voice-card__head">
                  <span className="voice-card__icon" aria-hidden><Icon name="voice_a" size={18} opacity={0.72} /></span>
                  <span className="voice-card__title">{t('xAI live voice')}</span>
                  <span className="voice-card__badge">{eng.xaiAvailable ? (eng.settings.liveProvider === 'xai' ? t('In use') : t('Ready')) : t('Not set up')}</span>
                </div>
                <div className="voice-card__body">
                  <div className="cfg-field__hint">{t('Voice conversations with any Bot use xAI live voice. Your voice, your requests and the Bot’s replies go to xAI.')}</div>
                  <div className="voice-card__row">
                    <span>{t('Voice')}</span>
                    <Select<string> label={t('Voice')} value={eng.settings.liveVoice} options={liveVoiceOptions} onChange={(v) => void pick({ liveVoice: v })} />
                  </div>
                  <div className="cfg-field__hint">{t('Applies to your next voice conversation. A Bot with its own voice keeps it.')}</div>
                  {!eng.xaiAvailable ? (
                    <>
                      <div className="cfg-field__hint">{t('Add your xAI API key to turn on xAI live voice, cloud dictation and spoken replies.')}</div>
                      <input className="text-input" type="password" value={xaiKey} onChange={(e) => setXaiKey(e.target.value)} placeholder="xai-…" aria-label="xAI API key" autoComplete="off" spellCheck={false} />
                      <div className="voice-card__actions">
                        <button type="button" className="btn btn--primary btn--sm" disabled={!xaiKey.trim()} onClick={() => void pick({ xaiKey: xaiKey.trim() }).then(() => setXaiKey(''))}>{t('Save')}</button>
                      </div>
                    </>
                  ) : (
                    <>
                      {eng.settings.xaiKeySet && <div className="cfg-field__hint">{t('xAI API key saved on this server.')}</div>}
                      <button type="button" className={`btn btn--sm ${eng.settings.liveProvider === 'xai' ? 'btn--secondary' : 'btn--primary'}`} disabled={eng.settings.liveProvider === 'xai'} onClick={() => void pick({ liveProvider: 'xai' })}>
                        {eng.settings.liveProvider === 'xai' ? t('In use') : t('Use this voice')}
                      </button>
                    </>
                  )}
                </div>
              </section>

              <section className={`voice-card${eng.settings.liveProvider === 'server' ? ' is-local' : ''}`}>
                <div className="voice-card__head">
                  <span className="voice-card__icon" aria-hidden><Icon name="monitor" size={18} opacity={0.72} /></span>
                  <span className="voice-card__title">{t('Voice server')}</span>
                  <span className="voice-card__badge">{eng.settings.liveServerUrl ? (eng.settings.liveProvider === 'server' ? t('In use') : t('Ready')) : t('Not set up')}</span>
                </div>
                <div className="voice-card__body">
                  <div className="cfg-field__hint">{t('Voice conversations with any Bot use an OpenAI-compatible realtime voice server. Your voice, your requests and the Bot’s replies go to that server.')}</div>
                  <input className="text-input" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder="wss://voice.example.com/v1/realtime" aria-label={t('Voice server URL')} spellCheck={false} />
                  <input className="text-input" value={serverModel} onChange={(e) => setServerModel(e.target.value)} placeholder={t('Model')} aria-label={t('Model')} spellCheck={false} />
                  <input className="text-input" type="password" value={serverKey} onChange={(e) => setServerKey(e.target.value)} placeholder={eng.settings.liveServerKeySet ? t('Leave empty to keep the saved key') : t('API key')} aria-label={t('API key')} autoComplete="off" />
                  <div className="voice-card__actions">
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => void pick({ liveServerUrl: serverUrl, liveServerModel: serverModel, ...(serverKey.trim() ? { liveServerKey: serverKey.trim() } : {}) }).then(() => setServerKey(''))}>{t('Save')}</button>
                    <button type="button" className="btn btn--primary btn--sm" disabled={!eng.settings.liveServerUrl || eng.settings.liveProvider === 'server'} onClick={() => void pick({ liveProvider: 'server' })}>
                      {eng.settings.liveProvider === 'server' ? t('In use') : t('Use this voice')}
                    </button>
                  </div>
                </div>
              </section>
            </div>
          </section>
        </>
      )}
    </>
  );
}
