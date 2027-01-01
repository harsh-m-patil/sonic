import {Linking, Platform} from 'react-native';
import {setAppearance, useStore} from '../state/store';
import {Caption, Row, Segments, Text} from '../ui/kit';
import {Sheet} from '../ui/sheet';

export function SettingsSheet({open, onClose, onAccounts}: {open: boolean; onClose: () => void; onAccounts: () => void}) {
  const {appearance, provider, demo} = useStore();
  return (
    <Sheet open={open} onClose={onClose} title="Settings">
      <Caption>Model provider</Caption>
      <Row icon="layers" chevron title={demo ? 'Demo mode' : provider || 'Sign in or add API key'} note={provider ? 'Switch provider, add an account or sign out' : 'Connect a model provider to send tasks'} onPress={onAccounts} />
      <Caption>Appearance</Caption>
      <Segments options={[{value: 'system', label: 'System'}, {value: 'light', label: 'Light'}, {value: 'dark', label: 'Dark'}]} value={appearance} onChange={setAppearance} />
      {Platform.OS === 'android' && <Row icon="shield" title="Notification permissions" chevron onPress={() => Linking.openSettings()} />}
      <Caption>Project access</Caption>
      <Text v="small" c="dim">Shell commands and file edits have the same access as Sonic. Only work with code you trust.</Text>
      <Text v="small" c="soft">Sonic Next 0.1.0 · Prototype</Text>
    </Sheet>
  );
}
