import { useConfigUI } from '../../configStore';
import { AppSettings } from './AppSettings';
import { BotSettingsModal } from './BotSettingsModal';
import { ShareModal } from './ShareModal';

/** Overlays owned by the settings feature: bot settings dialog, the sharing dialog and the app settings page. */
export function ConfigLayer() {
  const botSettings = useConfigUI((s) => !!s.botSettings);
  const appSettings = useConfigUI((s) => !!s.appSettings);
  const share = useConfigUI((s) => !!s.shareBotId);
  return (
    <>
      {appSettings && <AppSettings />}
      {botSettings && <BotSettingsModal />}
      {share && <ShareModal />}
    </>
  );
}
