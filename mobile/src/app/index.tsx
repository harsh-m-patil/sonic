import {useRouter} from 'expo-router';
import {useState} from 'react';
import {ActivityIndicator, Pressable, ScrollView, TextInput, View} from 'react-native';
import {KeyboardAvoidingView} from 'react-native-keyboard-controller';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {AccountSheet} from '../components/account-sheet';
import {BrowseSheet, ChooseWorkspaceSheet, NewProjectSheet, WorkspaceSheet} from '../components/folder-sheets';
import {SettingsSheet} from '../components/settings-sheet';
import {FolderRow, ThreadList} from '../components/thread-list';
import {connect, newThread, restart, setInboxDraft, setPinned, useStore, workspaces, type Thread} from '../state/store';
import {Badge, Button, Icon, IconButton, Row, Text, type IconName} from '../ui/kit';
import {Sheet} from '../ui/sheet';
import {column, fonts, TILE, useColors} from '../ui/theme';

type Filter = {title: string; icon: IconName; color: string; empty?: string; match: (thread: Thread) => boolean};
type SheetName = '' | 'settings' | 'accounts' | 'search' | 'agents' | 'choose' | 'browse' | 'add' | 'project' | 'quickProject';

function Tile({filter, count, note, onPress}: {filter: Filter; count: number; note?: {failed: number; finished: number}; onPress: () => void}) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${filter.title}, ${count}`} onPress={onPress}
      style={({pressed}) => ({flex: 1, minHeight: 109, justifyContent: 'flex-end', gap: 4, padding: 12, borderRadius: 17, borderWidth: 1, borderColor: c.line, backgroundColor: pressed ? c.raised : c.elevated})}>
      <View style={{marginBottom: 6}}><Icon name={filter.icon} size={22} color={filter.color} /></View>
      <Text style={{fontFamily: fonts.medium, lineHeight: 20, letterSpacing: -0.4}} numberOfLines={1}>{filter.title} <Text c="soft" style={{lineHeight: 20}}>{count}</Text></Text>
      {note && note.failed + note.finished > 0 && (
        <Text v="small" c="soft" style={{fontSize: 12, lineHeight: 15}} numberOfLines={1}>
          {note.failed > 0 && <Text v="small" c="bad" style={{fontSize: 12, lineHeight: 15}}>{note.failed} failed</Text>}
          {note.failed > 0 && note.finished > 0 && ' · +'}{note.finished > 0 && `${note.finished} finished`}
        </Text>
      )}
    </Pressable>
  );
}

function Group({title, onAdd}: {title: string; onAdd?: () => void}) {
  const c = useColors();
  return (
    <View style={{minHeight: 44, marginTop: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
      <Text c="soft" accessibilityRole="header">{title}</Text>
      {onAdd && <View style={{marginRight: -10}}><IconButton name="addFolder" iconSize={17} color={c.soft} label="Add a project folder" onPress={onAdd} /></View>}
    </View>
  );
}

export default function Inbox() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const s = useStore();
  const {runs, connection, inboxDraft} = s;
  const [sheet, setSheet] = useState<SheetName>('');
  const [filter, setFilter] = useState<Filter | null>(null);
  const [folder, setFolder] = useState('');

  const threads = s.threads.filter(t => t.title || runs[t.session] || s.drafts[t.session]).sort((a, b) => b.time - a.time);
  const filters: Filter[] = [
    {title: 'All Agents', icon: 'agentsIcon', color: TILE.agents, match: () => true},
    {title: 'Needs Attention', icon: 'alert', color: TILE.attention, empty: 'No new results or failures.', match: t => !!t.result},
    {title: 'Working', icon: 'workingIcon', color: TILE.working, empty: 'No agents are working.', match: t => ['Running', 'Stopping'].includes(runs[t.session])},
    {title: 'In Review', icon: 'reviewIcon', color: TILE.review, empty: 'No commands need approval.', match: t => runs[t.session] === 'Review'},
  ];
  const failed = threads.filter(t => t.result === 'Failed').length;
  const finished = threads.filter(t => t.result === 'Finished').length;
  const others = workspaces(s).filter(cwd => !s.pinned.includes(cwd));

  const closing = (name: SheetName) => () => setSheet(open => (open === name ? '' : open));
  const enter = () => {
    setSheet('');
    setFolder('');
    router.push('/thread');
  };
  const start = (cwd: string, quick = false) => {
    newThread(cwd, quick ? inboxDraft.trim() : '');
    if (quick) setInboxDraft('');
    enter();
  };
  const tile = (i: number, note?: {failed: number; finished: number}) => (
    <Tile filter={filters[i]} count={threads.filter(filters[i].match).length} note={note} onPress={() => {
      setFilter(filters[i]);
      setSheet('agents');
    }} />
  );

  if (connection !== 'connected') return (
    <View style={{flex: 1, backgroundColor: c.bg, paddingTop: insets.top, paddingBottom: insets.bottom + 24}}>
      <View style={[column(480), {flex: 1, justifyContent: 'center', gap: 12}]}>
        <Badge size={56} />
        <Text v="h1" style={{marginTop: 12}}>{connection === 'offline' ? 'Couldn’t start Sonic' : 'Code from your phone'}</Text>
        {connection === 'offline' ? <>
          <View style={{backgroundColor: c.error, borderRadius: 8, padding: 12}}><Text v="small" c="bad" selectable>{s.problem}</Text></View>
          <Button tone="primary" label="Try again" onPress={restart} />
          <Button label="Explore the demo" onPress={() => connect(true)} />
        </> : <View style={{flexDirection: 'row', gap: 10, alignItems: 'center'}}><ActivityIndicator color={c.accent} /><Text c="dim">Preparing tools…</Text></View>}
      </View>
    </View>
  );
  return (
    <KeyboardAvoidingView behavior="padding" style={{flex: 1, backgroundColor: c.bg, paddingTop: insets.top}}>
      <ScrollView contentContainerStyle={[column(560), {paddingBottom: 24}]} keyboardShouldPersistTaps="handled">
        <View style={{minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 4, marginRight: -10}}>
          <Pressable accessibilityRole="button" accessibilityLabel="Sonic settings and providers" onPress={() => setSheet('settings')} style={{minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 12}}>
            <Badge /><Text v="label" c="dim" style={{fontSize: 14}}>Settings</Text>
          </Pressable>
          {s.demo && <View style={{borderRadius: 999, backgroundColor: c.tint, paddingHorizontal: 10, paddingVertical: 2}}><Text v="small" c="accent">Demo</Text></View>}
          <View style={{flex: 1}} />
          <IconButton name="search" iconSize={24} label="Search agents and folders" onPress={() => setSheet('search')} />
          <IconButton name="addFolder" iconSize={24} label="Open folder to start a new thread" onPress={() => setSheet('browse')} />
        </View>
        <Text v="h1" accessibilityRole="header" style={{fontSize: 23, lineHeight: 28, letterSpacing: -0.8, marginTop: 18, marginBottom: 28}}>Inbox</Text>
        {!s.demo && !s.provider && (
          <View style={{marginHorizontal: -4, marginTop: -8, marginBottom: 16, padding: 16, borderRadius: 17, backgroundColor: c.tint, gap: 8}}>
            <Text v="title">Connect a model provider</Text>
            <Text v="small" c="dim" style={{fontSize: 14}}>Sign in with an account or use an API key. You can create and browse projects without signing in.</Text>
            <Button tone="primary" label="Sign in or add API key" onPress={() => setSheet('accounts')} />
          </View>
        )}
        <View style={{gap: 12, marginHorizontal: -4}}>
          <View style={{flexDirection: 'row', gap: 12}}>{tile(0)}{tile(1, {failed, finished})}</View>
          <View style={{flexDirection: 'row', gap: 12}}>{tile(2)}{tile(3)}</View>
        </View>
        <Group title="Projects" onAdd={() => setSheet('add')} />
        {s.pinned.map(cwd => <FolderRow key={cwd} cwd={cwd} divider onPress={() => setFolder(cwd)} />)}
        <Row icon="plus" iconSize={22} iconColor={c.soft} large muted title="New Project" onPress={() => setSheet('project')} />
        <Group title="Workspaces" />
        {others.map(cwd => <FolderRow key={cwd} cwd={cwd} divider onPress={() => setFolder(cwd)} />)}
        {!others.length && <Row icon="folder" large title="Open folder" onPress={() => setSheet('browse')} />}
        <Group title="Recent threads" />
        <ThreadList threads={threads} onOpen={enter} />
      </ScrollView>
      <View style={[column(576), {paddingHorizontal: 12, paddingTop: 4, paddingBottom: Math.max(insets.bottom, 12)}]}>
        <View style={{flexDirection: 'row', alignItems: 'flex-end', gap: 4, padding: 6, borderRadius: 28, backgroundColor: c.compact, borderWidth: 1, borderColor: c.line}}>
          <IconButton name="plus" iconSize={17} disc={c.compactButton} color={c.compactInk} label="Choose a workspace for a new thread" onPress={() => setSheet('choose')} />
          <TextInput multiline value={inboxDraft} onChangeText={setInboxDraft} maxLength={64000} placeholder="Plan, ask, build…" accessibilityLabel="New task" placeholderTextColor={c.dim} selectionColor={c.accent} rows={1}
            style={[{flex: 1, minHeight: 44, maxHeight: 120, paddingVertical: 10, paddingHorizontal: 0, color: c.ink, fontFamily: fonts.regular, fontSize: 16, lineHeight: 24}, {outlineStyle: 'none'} as object]} />
          {!!inboxDraft.trim() && <IconButton name="arrow" disc={c.ink} color={c.bg} label="Continue in a new thread" onPress={() => setSheet('choose')} />}
        </View>
      </View>

      <SettingsSheet open={sheet === 'settings'} onClose={closing('settings')} onAccounts={() => setSheet('accounts')} />
      <AccountSheet open={sheet === 'accounts'} onClose={closing('accounts')} />
      <Sheet open={sheet === 'agents'} onClose={closing('agents')} title={filter?.title ?? ''}>
        {filter && <ThreadList threads={threads.filter(filter.match)} empty={filter.empty} onOpen={enter} />}
      </Sheet>
      <Sheet open={sheet === 'search'} onClose={closing('search')} title="Search">
        <ThreadList search threads={threads} folders={workspaces(s)} onOpen={enter} onFolder={cwd => {
          setSheet('');
          setFolder(cwd);
        }} />
      </Sheet>
      <ChooseWorkspaceSheet open={sheet === 'choose'} onClose={closing('choose')} onPick={cwd => start(cwd, true)} onNew={() => setSheet('quickProject')} onBrowse={() => setSheet('browse')} />
      <BrowseSheet open={sheet === 'browse'} verb="Open" onClose={closing('browse')} onNew={() => setSheet('quickProject')} onPick={cwd => start(cwd, true)} />
      <BrowseSheet open={sheet === 'add'} verb="Add" onClose={closing('add')} onNew={() => setSheet('project')} onPick={cwd => {
        setPinned(cwd, true);
        setSheet('');
      }} />
      <NewProjectSheet open={sheet === 'project'} onClose={closing('project')} onCreated={cwd => start(cwd)} />
      <NewProjectSheet open={sheet === 'quickProject'} onClose={closing('quickProject')} onCreated={cwd => start(cwd, true)} />
      <WorkspaceSheet cwd={folder} onClose={() => setFolder('')} onNewThread={cwd => start(cwd)} onOpen={enter} />
    </KeyboardAvoidingView>
  );
}
