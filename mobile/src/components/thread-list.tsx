import {useState} from 'react';
import {View} from 'react-native';
import {baseName, openThread, pathLabel, useStore, workspaces, type Thread} from '../state/store';
import {Icon, Row, Text} from '../ui/kit';
import {SheetInput} from '../ui/sheet';
import {fonts, TILE, useColors} from '../ui/theme';

function when(time: number) {
  const date = new Date(time);
  return date.toDateString() === new Date().toDateString() ? 'Today' : date.toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
}

export function ThreadRow({thread, onOpen, inset}: {thread: Thread; onOpen: () => void; inset?: number}) {
  const {runs, current, threads} = useStore();
  const state: string | undefined = runs[thread.session] ?? thread.result;
  const active = current === thread.session;
  const parent = thread.parent && (threads.find(t => t.session === thread.parent)?.title ?? 'parent thread');
  return (
    <Row large icon={thread.parent ? 'branch' : 'bubble'} title={thread.title || 'New thread'} selected={active && !!inset} inset={inset}
      onPress={() => {
        // The open thread is already live. Reopening it would replay its history.
        if (!active) openThread(thread.session);
        onOpen();
      }}
      note={
        <View style={{flexDirection: 'row', alignItems: 'baseline', gap: 8}}>
          <Text v="path" c="soft" numberOfLines={1} style={{flex: 1}}>{parent ? `Subagent of ${parent}` : pathLabel(thread.cwd)}</Text>
          {state ? <Text v="small" c={state === 'Failed' ? 'bad' : 'accent'} style={{fontSize: 12, fontFamily: fonts.medium}}>{state}</Text>
            : <Text v="small" c="soft" style={{fontSize: 12}}>{when(thread.time)}</Text>}
        </View>
      } />
  );
}

export function FolderRow({cwd, onPress, divider}: {cwd: string; onPress: () => void; divider?: boolean}) {
  const c = useColors();
  const s = useStore();
  const count = s.threads.filter(t => t.cwd === cwd && (t.title || s.runs[t.session])).length;
  const pinned = s.pinned.includes(cwd);
  const ambiguous = workspaces(s).some(p => p !== cwd && baseName(p) === baseName(cwd));
  return <Row icon={pinned ? 'projectIcon' : 'folder'} iconColor={pinned ? TILE.project : c.soft} iconSize={22} title={ambiguous ? pathLabel(cwd) : baseName(cwd)} divider={divider} large chevron onPress={onPress}
    trailing={count > 1 && <Text c="soft">{count}</Text>} />;
}

export function SearchField({value, onChange, placeholder}: {value: string; onChange: (text: string) => void; placeholder: string}) {
  const c = useColors();
  return (
    <View style={{justifyContent: 'center'}}>
      <SheetInput value={value} onChangeText={onChange} placeholder={placeholder} accessibilityLabel={placeholder} autoCapitalize="none" autoCorrect={false} style={{paddingLeft: 40}} />
      <View pointerEvents="none" style={{position: 'absolute', left: 12}}><Icon name="search" size={18} color={c.dim} /></View>
    </View>
  );
}

/** Threads, optionally with folders, filtered by a search field once there are enough to need it. */
export function ThreadList({threads, folders = [], search, empty, inset, onOpen, onFolder}: {
  threads: Thread[]; folders?: string[]; search?: boolean; empty?: string; inset?: number; onOpen: () => void; onFolder?: (cwd: string) => void;
}) {
  const c = useColors();
  const [query, setQuery] = useState('');
  const match = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  const rows = threads.filter(t => match(`${t.title ?? ''} ${pathLabel(t.cwd)}`));
  const places = folders.filter(cwd => match(pathLabel(cwd)));
  return (
    <View>
      {(search || threads.length > 5) && <SearchField value={query} onChange={setQuery} placeholder="Search threads or folders" />}
      {places.map(cwd => <FolderRow key={cwd} cwd={cwd} onPress={() => onFolder?.(cwd)} />)}
      {rows.map(thread => <ThreadRow key={thread.session} thread={thread} inset={inset} onOpen={onOpen} />)}
      {!rows.length && !places.length && (query || empty
        ? <Text v="small" c="dim" style={{paddingVertical: 12}}>{query ? 'No matches. Try another search.' : empty}</Text>
        : <View style={{alignItems: 'center', paddingVertical: 44, gap: 6}}>
            <Icon name="bubble" size={28} color={c.soft} /><Text v="label" style={{marginTop: 6}}>No threads yet</Text>
            <Text v="small" c="dim" style={{textAlign: 'center', maxWidth: 240}}>Open a folder and send a message to start your first thread.</Text>
          </View>)}
    </View>
  );
}
