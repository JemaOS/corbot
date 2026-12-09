import { useStore } from '../../store';
import { Icon } from '../Icon';
import { Modal } from './Modal';
import { AppsBrowser } from '../config/marketplace/AppsBrowser';
import { useT } from '../../i18n';

/** The connected apps, in a window of their own (sidebar footer, settings). */
export function ConnectAppsModal() {
  const t = useT();
  const setModal = useStore((s) => s.setModal);
  const close = () => setModal(null);
  return (
    <Modal onClose={close} className="apps-modal" label={t('Connect Apps')}>
      <button type="button" className="modal__close apps-modal__close" onClick={close} aria-label={t('Close')}><Icon name="close" size={16} opacity={0.68} /></button>
      <AppsBrowser inModal />
    </Modal>
  );
}
