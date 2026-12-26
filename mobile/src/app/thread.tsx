import {FlashList, type FlashListRef} from '@shopify/flash-list';
import {useFocusEffect, useRouter} from 'expo-router';
import {useCallback, useEffect, useRef, useState} from 'react';
import {PermissionsAndroid, Platform, ScrollView, View} from 'react-native';
import {KeyboardAvoidingView} from 'react-native-keyboard-controller';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {AccountSheet} from '../components/account-sheet';
import {Activity, Composer} from '../components/composer';
import {ModelSheet} from '../components/model-sheet';
import {ApprovalSheet, Ideas, OptionsSheet, transcriptColumn, WorkspacesSheet} from '../components/thread-sheets';
import {OperationsSheet, TranscriptItem} from '../components/transcript-item';
import {baseName, currentThread, newThread, openThread, setDraft, setViewing, useStore} from '../state/store';
import type {Item} from '../state/transcript';
import {Badge, Button, IconButton, Text} from '../ui/kit';
import {useColors} from '../ui/theme';

const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export default function ThreadScreen() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const s = useStore();
  const thread = currentThread(s);
  const list = useRef<FlashListRef<Item>>(null);
  const [sheet, setSheet] = useState<'' | 'model' | 'accounts' | 'approval' | 'options' | 'workspaces'>('');
  const [tools, setTools] = useState('');
  const [away, setAway] = useState(false);
  const run = thread && s.runs[thread.session];

  const leave = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const closing = (name: typeof sheet) => () => setSheet(open => (open === name ? '' : open));
  useFocusEffect(useCallback(() => {
    setViewing(true);
    return () => setViewing(false);
  }, []));
  useEffect(() => {
    // The runtime restarted or a reload lost the selection. The inbox explains why.
    if (!thread) leave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread]);
  useEffect(() => {
    setTools('');
    setSheet(s.phase === 'choose' ? 'model' : '');
  }, [s.phase, thread?.session]);
  useEffect(() => {
    // Replayed history arrives before `ready`. Start at its end, like the original.
    if (s.phase !== 'ready') return;
    const frame = requestAnimationFrame(() => list.current?.scrollToEnd({animated: false}));
    return () => cancelAnimationFrame(frame);
  }, [s.phase, thread?.session]);
  useEffect(() => {
    if (s.approval) setSheet('approval');
    else setSheet(open => (open === 'approval' ? '' : open));
  }, [s.approval]);
  useEffect(() => {
    // Ask when the first task starts, so background results make sense.
    if (run && !s.demo && Platform.OS === 'android' && Number(Platform.Version) >= 33) void PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS');
  }, [run, s.demo]);
  if (!thread) return null;

  const status = s.phase === 'failed' ? 'Unavailable' : s.phase === 'choose' ? 'Choose a harness' : s.phase === 'starting' ? 'Starting' : run ?? s.outcome;
  const selected = s.items.find(item => item.key === tools);
  const waiting = Object.entries(s.runs).some(([id, state]) => id !== thread.session && state === 'Review');
  const newHere = () => {
    setSheet('');
    newThread(thread.cwd);
  };
  return (
    <KeyboardAvoidingView behavior="padding" style={{flex: 1, backgroundColor: c.bg, paddingTop: insets.top}}>
      <View style={{minHeight: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4}}>
        <View style={{transform: [{rotate: '180deg'}]}}>
          <IconButton name="right" iconSize={26} label={`Workspaces and threads${waiting ? ', approval needed' : ''}`} onPress={() => setSheet('workspaces')} />
        </View>
        {waiting && <View pointerEvents="none" style={{position: 'absolute', left: 36, top: 11, width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent}} />}
        <View style={{flex: 1, paddingHorizontal: 8, alignItems: 'center'}}>
          <Text v="title" accessibilityRole="header" numberOfLines={1} style={{fontSize: 16, lineHeight: 21}}>{thread.title || baseName(thread.cwd)}</Text>
          <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
            <View style={{width: 6, height: 6, borderRadius: 3, backgroundColor: status === 'Failed' || status === 'Unavailable' ? c.bad : c.accent}} />
            <Text v="small" c="dim" style={{fontSize: 12, lineHeight: 18}}>{status}</Text>
            {s.tokens > 0 && <Text v="path" c="soft" style={{fontSize: 11}} accessibilityLabel={`${s.tokens.toLocaleString()} tokens in this thread`}>·  {short(s.tokens)} tok</Text>}
          </View>
        </View>
        <IconButton name="moreIcon" label="Thread options" onPress={() => setSheet('options')} />
      </View>

      <View style={{flex: 1}}>
        {s.items.length ? (
          <FlashList ref={list} data={s.items} extraData={c} keyExtractor={item => item.key} getItemType={item => item.kind}
            renderItem={({item, index}) => <View style={transcriptColumn}><TranscriptItem item={item} first={index === 0} onTools={setTools} /></View>}
            contentContainerStyle={{paddingTop: 4, paddingBottom: 16}} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" scrollEventThrottle={64}
            maintainVisibleContentPosition={{autoscrollToBottomThreshold: 0.2}}
            onScroll={({nativeEvent: {contentOffset, contentSize, layoutMeasurement}}) => setAway(contentSize.height - contentOffset.y - layoutMeasurement.height > 65)} />
        ) : (s.phase === 'ready' || s.phase === 'choose') && !run && (
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{padding: 20, paddingTop: 24, maxWidth: 440}}>
            <Badge />
            <Text v="h1" accessibilityRole="header" style={{marginTop: 16}}>What should we build?</Text>
            <Text c="dim" style={{marginTop: 8, marginBottom: 24, maxWidth: 320}}>Agents can edit files directly. You’ll review commands before they run.</Text>
            <Ideas onPick={text => setDraft(thread.session, text)} />
          </ScrollView>
        )}
        {away && s.items.length > 0 && <View style={{position: 'absolute', bottom: 8, alignSelf: 'center'}}><IconButton name="down" fill={c.raised} label="Jump to latest message" onPress={() => list.current?.scrollToEnd({animated: true})} /></View>}
      </View>

      <View style={[transcriptColumn, {paddingHorizontal: 12, paddingTop: 4, paddingBottom: Math.max(insets.bottom, 12)}]}>
        {s.phase === 'failed' && <Button label="Try again" style={{marginBottom: 8}} onPress={() => openThread(thread.session)} />}
        <Activity onReview={() => setSheet('approval')} />
        <Composer onModel={() => setSheet('model')} onAccounts={() => setSheet('accounts')} />
      </View>

      <ApprovalSheet open={sheet === 'approval'} onClose={closing('approval')} />
      <ModelSheet open={sheet === 'model'} onClose={closing('model')} onAccounts={() => setSheet('accounts')} />
      <AccountSheet open={sheet === 'accounts'} onClose={closing('accounts')} />
      <OptionsSheet open={sheet === 'options'} onClose={closing('options')} onNew={newHere} onModel={() => setSheet('model')} />
      <WorkspacesSheet open={sheet === 'workspaces'} onClose={closing('workspaces')} onSwitch={() => setSheet('')} onInbox={() => {
        setSheet('');
        leave();
      }} />
      <OperationsSheet calls={selected?.kind === 'tools' ? selected.calls : []} onClose={() => setTools('')} />
    </KeyboardAvoidingView>
  );
}
