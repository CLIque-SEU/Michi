import { useState } from 'react';
import { piLoginProvider } from 'michi-shared';
import { isLocalConnectionId } from '../../../../config/backendConnections';
import { useBackendScope } from '../../../../hooks/useBackendScope';
import { getPiLogins, setPiLoginAccess, type AgentProviderInfo, type PiLoginProvider } from '../../../../services/api';
import { useCachedRead } from '../../../../state/cachedRead';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { Button } from '../../../ui/controls';
import { SettingsRow } from './SettingsSection';
import { SettingsErrorRow } from './SettingsStatus';
import { useSettingsResourceKey } from './useSettingsResourceKey';

export function PiLoginRows({ providers, onChanged }: { providers: AgentProviderInfo[]; onChanged: () => void }) {
  const scope = useBackendScope();
  const key = useSettingsResourceKey('pi-logins', scope.key);
  const { data, error, refresh } = useCachedRead(isLocalConnectionId(scope.connectionId) ? key : null, getPiLogins);
  const [pending, setPending] = useState<PiLoginProvider>();
  const [failure, setFailure] = useState('');
  if (error) return <SettingsErrorRow message="Couldn’t check Pi logins." onRetry={() => void refresh()} />;
  if (!data) return null;

  const change = async (id: PiLoginProvider, label: string, enable: boolean) => {
    if (enable && !await confirmDialog({ title: `Connect ${label}?`, danger: false, confirmLabel: 'Connect',
      message: 'Allow this Michi profile to use your Pi login for model requests. Disconnect here to stop access without signing out of Pi.' })) return;
    setPending(id);
    setFailure('');
    try {
      await setPiLoginAccess(id, enable);
      await refresh();
      onChanged();
    } catch (err) { setFailure(err instanceof Error ? err.message : 'Could not save Pi login access.'); }
    finally { setPending(undefined); }
  };

  return <>
    {providers.map(({ id, label }) => {
      if (id !== 'openai-chatgpt' && id !== 'openai-codex') return null;
      const login = data[id];
      if (!login) return null;
      const command = `/login ${piLoginProvider(id)}`;
      return <SettingsRow key={id} label={label}
        description={login.signedIn ? (login.enabled ? 'Connected through Pi.' : 'Signed in to Pi. Connect to use this subscription.')
          : `Run ${command} in Pi on this computer, then check again.`}
        control={<>
          {!login.signedIn && <Button disabled={!!pending} onClick={async () => { await refresh(); onChanged(); }}>Check again</Button>}
          {(login.signedIn || login.enabled) && <Button disabled={!!pending} busy={pending === id}
            onClick={() => void change(id, label, !login.enabled)}>{login.enabled ? 'Disconnect' : 'Connect'}</Button>}
        </>} />;
    })}
    {failure && <p role="alert" className="settings-row__note">{failure}</p>}
  </>;
}
