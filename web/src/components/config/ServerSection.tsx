import { useEffect, useState } from 'react';
import { api, type ServerResources } from '../../lib/api';
import { locale, useT } from '../../i18n';
import { Icon } from '../Icon';

/** A size as people read it, in the app's language: 192 Go, 512 Mo, 1,3 To. */
function size(bytes: number): string {
  const n = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  const unit = n >= 1024 ** 4 ? 'terabyte' : n >= 1024 ** 3 ? 'gigabyte' : n >= 1024 ** 2 ? 'megabyte' : n >= 1024 ? 'kilobyte' : 'byte';
  const value = n / (unit === 'terabyte' ? 1024 ** 4 : unit === 'gigabyte' ? 1024 ** 3 : unit === 'megabyte' ? 1024 ** 2 : unit === 'kilobyte' ? 1024 : 1);
  try {
    return new Intl.NumberFormat(locale(), { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: value < 10 ? 1 : 0 }).format(value);
  } catch { return `${Math.round(value)} ${unit === 'terabyte' ? 'TB' : unit === 'gigabyte' ? 'GB' : unit === 'megabyte' ? 'MB' : 'kB'}`; }
}

function pct(used: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
}

function level(percent: number): string {
  return percent >= 90 ? ' is-high' : percent >= 70 ? ' is-warn' : '';
}

function Meter({ percent }: { percent: number }) {
  return (
    <div className="res-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <span className={`res-bar__fill${level(percent)}`} style={{ width: `${percent}%` }} />
    </div>
  );
}

/** What the machine running Corbot has and uses: processor, memory, disks and graphics card. */
export function ServerSection() {
  const t = useT();
  const [res, setRes] = useState<ServerResources | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = (manual = false) => {
    if (manual) setBusy(true);
    api.resources()
      .then((r) => { setRes(r); setError(null); })
      .catch((e) => setError((e as Error).message))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    load();
    const timer = setInterval(() => load(), 3000);
    return () => clearInterval(timer);
  }, []);

  const N = new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 });
  const time = res ? new Date(res.at).toLocaleTimeString() : '';
  const up = res?.host.uptimeSeconds ?? 0;
  const upDays = Math.floor(up / 86400);
  const upHours = Math.floor((up % 86400) / 3600);
  const upText = upDays > 0 ? t('{days} d {hours} h', { days: upDays, hours: upHours }) : t('{hours} h {minutes} min', { hours: upHours, minutes: Math.floor((up % 3600) / 60) });

  const memPct = res ? pct(res.memory.used, res.memory.total) : 0;
  const gpu = res?.gpu;
  const gpuPct = gpu?.vramTotal && gpu.vramUsed != null ? pct(gpu.vramUsed, gpu.vramTotal) : 0;
  const swapUsed = res ? Math.max(0, res.memory.swapTotal - res.memory.swapFree) : 0;

  return (
    <>
      <div className="app-settings__head">
        <h1>{t('Server')}</h1>
        <p>{t('The machine running Corbot and what it uses right now: processor, memory, disk and graphics card.')}</p>
      </div>
      {error && <div className="card__error" role="alert">{error}</div>}
      {!res && !error && <div className="cfg-empty">{t('Loading…')}</div>}
      {res && (
        <>
          <div className="res-updated">
            <span>{t('Updated at {time}', { time })}</span>
            <button type="button" className="link-btn link-btn--small" disabled={busy} onClick={() => load(true)}>
              <Icon name="refresh" size={12} opacity={0.7} /> {t('Refresh')}
            </button>
          </div>
          <div className="res-grid">
            <section className="cfg-card res-card">
              <div className="res-card__head">
                <span className="res-card__label">{t('Processor')}</span>
                <span className={`res-card__value${res.cpu.percent != null && res.cpu.percent >= 90 ? ' is-high' : ''}`}>{res.cpu.percent != null ? `${res.cpu.percent} %` : '—'}</span>
              </div>
              {res.cpu.percent != null && <Meter percent={res.cpu.percent} />}
              <div className="res-card__main">{res.cpu.model}</div>
              <div className="res-card__meta">
                {t('Logical processors: {n}', { n: res.cpu.cores })} · {t('Load average')} {N.format(res.cpu.load.one)} · {N.format(res.cpu.load.five)} · {N.format(res.cpu.load.fifteen)}
              </div>
            </section>

            <section className="cfg-card res-card">
              <div className="res-card__head">
                <span className="res-card__label">{t('Memory')}</span>
                <span className={`res-card__value${memPct >= 90 ? ' is-high' : ''}`}>{memPct} %</span>
              </div>
              <Meter percent={memPct} />
              <div className="res-card__main">{t('{used} used of {total}', { used: size(res.memory.used), total: size(res.memory.total) })}</div>
              <div className="res-card__meta">
                {t('{free} free', { free: size(res.memory.free) })}
                {res.memory.swapTotal > 0 && <> · {t('Swap: {used} used of {total}', { used: size(swapUsed), total: size(res.memory.swapTotal) })}</>}
              </div>
            </section>

            <section className="cfg-card res-card">
              <div className="res-card__head">
                <span className="res-card__label">{t('Graphics card')}</span>
                {gpu?.live && gpu && <span className="res-card__value">{gpu.utilization ?? 0} %</span>}
              </div>
              {gpu?.live && gpu.vramTotal ? (
                <>
                  <Meter percent={gpuPct} />
                  <div className="res-card__main">{gpu.model ?? t('Graphics card')}</div>
                  <div className="res-card__meta">
                    {t('{used} used of {total} VRAM', { used: size(gpu.vramUsed ?? 0), total: size(gpu.vramTotal) })}
                    {gpu.temperature != null && <> · {t('Temperature {t} °C', { t: gpu.temperature })}</>}
                    {gpu.driver && <> · {t('Driver {version}', { version: gpu.driver })}</>}
                  </div>
                </>
              ) : gpu?.model ? (
                <>
                  <div className="res-card__main">{gpu.model}</div>
                  <div className="res-card__meta">{gpu.driver && <>{t('Driver {version}', { version: gpu.driver })} · </>}{t('Live usage unavailable from this container')}</div>
                </>
              ) : (
                <div className="res-card__meta">{t('No graphics card detected')}</div>
              )}
            </section>

            <section className="cfg-card res-card">
              <div className="res-card__head">
                <span className="res-card__label">{t('Storage')}</span>
              </div>
              <div className="res-disks">
                {res.disks.map((d) => {
                  const p = pct(d.used, d.total);
                  return (
                    <div key={d.key} className="res-disk">
                      <div className="res-disk__row">
                        <span className="res-disk__name">{d.key === 'root' ? t('System') : d.key === 'corbot' ? 'Corbot' : t('Temporary')}</span>
                        <span className="res-disk__size">{t('{used} used of {total}', { used: size(d.used), total: size(d.total) })}</span>
                      </div>
                      <Meter percent={p} />
                      <div className="res-disk__row res-disk__row--sub">
                        <span>{d.dir}</span>
                        <span>{t('{free} free', { free: size(d.free) })}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          <section className="cfg-card res-machine">
            <div className="res-machine__col">
              <div className="res-card__label">{t('Machine')}</div>
              <div className="res-machine__row"><span>{t('Host name')}</span><b>{res.host.name}</b></div>
              <div className="res-machine__row"><span>{t('Operating system')}</span><b>{res.host.platform} ({res.host.arch})</b></div>
              <div className="res-machine__row"><span>{t('Uptime')}</span><b>{upText}</b></div>
            </div>
            <div className="res-machine__col">
              <div className="res-card__label">Corbot</div>
              <div className="res-machine__row"><span>{t('Node version')}</span><b>{res.node.version}</b></div>
              <div className="res-machine__row"><span>{t('Corbot uses {size}', { size: size(res.node.memory) })}</span><b>{res.node.uptimeSeconds >= 3600 ? t('{hours} h {minutes} min', { hours: Math.floor(res.node.uptimeSeconds / 3600), minutes: Math.floor((res.node.uptimeSeconds % 3600) / 60) }) : t('{hours} h {minutes} min', { hours: 0, minutes: Math.max(1, Math.floor(res.node.uptimeSeconds / 60)) })}</b></div>
            </div>
          </section>
        </>
      )}
    </>
  );
}
