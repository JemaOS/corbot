import type { Bot } from '@shared/types';
import { useConfigUI } from '../../configStore';
import { useT } from '../../i18n';
import { useStore } from '../../store';
import { Modal } from '../modals/Modal';
import { SharePanel } from './SharePanel';

/** The Share button of a conversation: who has access to this Bot, and a link to give it to someone. */
export function ShareModal() {
  const t = useT();
  const botId = useConfigUI((s) => s.shareBotId);
  const close = useConfigUI((s) => s.closeShare);
  const bot = useStore((s) => s.bots.find((b) => b.id === botId) ?? null);
  if (!botId || !bot) return null;
  return (
    <Modal onClose={close} className="share-modal" label={t('Share {name}', { name: bot.name })}>
      <div className="modal__header">
        <span className="modal__title">{t('Share {name}', { name: bot.name })}</span>
        <button type="button" className="modal__close" onClick={close} aria-label={t('Close')}><span aria-hidden>×</span></button>
      </div>
      <div className="share-modal__body">
        <SharePanel bot={bot as Bot} />
      </div>
    </Modal>
  );
}
