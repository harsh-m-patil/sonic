import * as WebBrowser from 'expo-web-browser';
import {useEffect, useState} from 'react';
import {ActivityIndicator, Pressable, View} from 'react-native';
import {HARNESSES, type Harness} from '../bridge/protocol';
import {cancelCursor, chooseModel, currentThread, loadCatalog, loadLevels, setLevel, signInToCursor, useStore} from '../state/store';
import {Button, HARNESS_NAMES, HarnessMark, Icon, Row, Segments, Text} from '../ui/kit';
import {Sheet, SheetInput} from '../ui/sheet';
import {useColors} from '../ui/theme';

const NOTES: Record<Harness, string> = {
  pi: 'Uses the account you connect in Sonic. Supports subagents and reasoning levels.',
  cursor: 'Uses your Cursor account and its models.',
  opencode: 'Uses the providers set up in OpenCode.',
};

export function ModelSheet({open, onClose, onAccounts}: {open: boolean; onClose: () => void; onAccounts: () => void}) {
  const c = useColors();
  const s = useStore();
  const thread = currentThread(s);
  const [tab, setTab] = useState<Harness>('pi');
  const [query, setQuery] = useState('');
  const locked = !!thread?.title && !!thread.harness;
  const needsAccount = tab === 'pi' && !s.demo && !s.provider;
  const signingIn = ['starting', 'waiting', 'verifying'].includes(s.cursor.phase ?? '');

  useEffect(() => {
    if (!open) return;
    setTab(thread?.harness ?? 'pi');
    setQuery('');
    if (s.phase === 'ready') loadLevels();
    // Only when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (open && !needsAccount) loadCatalog(tab);
  }, [open, tab, needsAccount]);

  const catalog = s.catalog[tab];
  const models = (catalog?.models ?? []).filter(m => `${m.name} ${m.id} ${m.provider}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Sheet open={open} onClose={onClose} title="Harness and model">
      <View style={{flexDirection: 'row', gap: 8}}>
        {HARNESSES.map(id => (
          <Pressable key={id} accessibilityRole="tab" accessibilityState={{selected: tab === id}} onPress={() => setTab(id)}
            style={{flex: 1, alignItems: 'center', gap: 8, paddingVertical: 14, borderRadius: 16, borderWidth: 1.5, borderColor: tab === id ? c.accent : c.line, backgroundColor: tab === id ? c.tint : 'transparent'}}>
            <HarnessMark id={id} size={24} />
            <Text v="small" c={tab === id ? 'ink' : 'dim'}>{HARNESS_NAMES[id]}</Text>
          </Pressable>
        ))}
      </View>
      <Text v="small" c="soft">
        {locked && tab !== thread.harness ? `This thread stays on ${HARNESS_NAMES[thread.harness!]}. Picking a model here starts a new thread in the same folder.` : NOTES[tab]}
      </Text>

      {tab === thread?.harness && s.phase === 'ready' && s.levels.length > 1 && (
        <View style={{gap: 8}}>
          <Text v="small" c="dim">Reasoning</Text>
          <Segments options={s.levels.map(value => ({value, label: value[0].toUpperCase() + value.slice(1)}))} value={s.level} onChange={setLevel} />
        </View>
      )}

      {needsAccount ? <Button tone="primary" label="Connect an account" onPress={onAccounts} />
        : catalog?.loading ? <ActivityIndicator color={c.accent} style={{paddingVertical: 24}} />
        : catalog?.error ? (
          <View style={{gap: 12}}>
            <Text v="small" c="bad">{catalog.error}</Text>
            {tab === 'cursor' && s.cursor.sdkReady && !s.cursor.signedIn && !signingIn && <Button tone="primary" label="Sign in to Cursor" onPress={signInToCursor} />}
            {tab === 'cursor' && signingIn && <>
              {!!s.cursor.authorizationUrl && <Button tone="primary" label="Open sign-in page" onPress={() => WebBrowser.openBrowserAsync(s.cursor.authorizationUrl!)} />}
              <Button label="Cancel sign-in" onPress={cancelCursor} />
            </>}
            <Button label="Try again" onPress={() => loadCatalog(tab, true)} />
          </View>
        ) : (
          <View>
            {(catalog?.models?.length ?? 0) > 7 && <SheetInput value={query} onChangeText={setQuery} placeholder="Search models" accessibilityLabel="Search models" autoCapitalize="none" autoCorrect={false} style={{marginBottom: 8}} />}
            {models.map(model => {
              const selected = thread?.harness === tab && s.model?.id === model.id && s.model.provider === model.provider;
              return (
                <Row key={`${model.provider}/${model.id}`} title={model.name || model.id} note={[model.provider, model.vision && 'Images'].filter(Boolean).join(' · ')} selected={selected}
                  trailing={selected && <Icon name="check" size={18} color={c.accent} />} onPress={() => {
                    chooseModel(tab, model);
                    onClose();
                  }} />
              );
            })}
            {catalog?.models && !models.length && <Text v="small" c="soft">{query ? 'No matching models.' : 'No models available.'}</Text>}
          </View>
        )}
    </Sheet>
  );
}
