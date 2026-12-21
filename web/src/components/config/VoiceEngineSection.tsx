import { useCallback, useEffect, useState } from 'react';
import { locale, useT } from '../../i18n';
import { voiceApi, type VoiceEngines } from '../../voice/api';
import { Icon } from '../Icon';
import { Select } from '../Select';

function sizeLabel(bytes: number): string {
  const mo = bytes / 1048576;
  return `${new Intl.NumberFormat(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(mo)} Mo`;
}

/**
 * "Voice" settings of the account: which engine listens (speech recognition) and which one speaks
 * the answers. xAI works in the cloud; Parakeet (recognition) and Supertonic (answer voice) run on
 * this computer after a one-time download. Chat calls stay on xAI in real time.
 */
export function VoiceEngineSection() {
  const t = useT();
  const [eng, setEng] = useState<VoiceEngines | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<'stt' | 'tts' | null>(null);

  const load = useCallback(() => voiceApi.engines().then((e) => { setEng(e); setError(null); }).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);

  const downloading = !!eng && (eng.models.stt.downloading || eng.models.tts.downloading);
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(() => { void load(); }, 1200);
    return () => clearInterval(timer);
  }, [downloading, load]);

  const pick = async (patch: Partial<VoiceEngines['settings']>) => {
    setError(null);
    try { setEng(await voiceApi.setEngines(patch)); }
    catch (e) { setError((e as Error).message); }
  };
  const download = async (kind: 'stt' | 'tts') => {
    setError(null);
    try { setEng(await voiceApi.downloadModel(kind)); }
    catch (e) { setError((e as Error).message); }
  };

  const card = (kind: 'stt' | 'tts') => {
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
                {kind === 'tts' && (
                  <div className="voice-card__row">
                    <span>{t('Voice')}</span>
                    <Select
                      label={t('Voice')}
                      value={eng.settings.localVoice}
                      options={eng.localVoices.map((v) => ({ value: v, label: v }))}
                      onChange={(localVoice) => void pick({ localVoice: String(localVoice) })}
                    />
                  </div>
                )}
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

  return (
    <>
      <div className="app-settings__head">
        <h1>{t('Voice')}</h1>
        <p>{t('Where dictation is recognised and how answers sound. The local models run on this computer; xAI works in the cloud. Voice calls still use xAI in real time.')}</p>
      </div>
      {error && <div className="card__error" role="alert">{error}</div>}
      {!eng && !error && <div className="cfg-empty">{t('Loading…')}</div>}
      {eng && <div className="voice-cards">{card('stt')}{card('tts')}</div>}
    </>
  );
}
