import {useEffect, useState} from 'react';
import {ActivityIndicator, View} from 'react-native';
import {baseName, browse, createProject, pathLabel, setPinned, useStore, workspaces} from '../state/store';
import {Button, Caption, Row, Text} from '../ui/kit';
import {Sheet, SheetInput} from '../ui/sheet';
import {useColors} from '../ui/theme';
import {FolderRow, SearchField, ThreadList} from './thread-list';

type Props = {open: boolean; onClose: () => void};

/** "New thread in…": choose where the inbox draft goes. */
export function ChooseWorkspaceSheet({open, onClose, onPick, onNew, onBrowse}: Props & {onPick: (cwd: string) => void; onNew: () => void; onBrowse: () => void}) {
  const paths = workspaces(useStore());
  const [query, setQuery] = useState('');
  return (
    <Sheet open={open} onClose={onClose} title="New thread in…">
      <View>
        <Row icon="plus" title="New Project" onPress={onNew} />
        <Row icon="addFolder" title="Open another folder" onPress={onBrowse} />
        {paths.length > 5 && <SearchField value={query} onChange={setQuery} placeholder="Search folders" />}
        {paths.filter(cwd => pathLabel(cwd).toLowerCase().includes(query.trim().toLowerCase())).map(cwd => <FolderRow key={cwd} cwd={cwd} onPress={() => onPick(cwd)} />)}
      </View>
    </Sheet>
  );
}

export function BrowseSheet({open, onClose, verb, onPick, onNew}: Props & {verb: 'Add' | 'Open'; onPick: (cwd: string) => void; onNew: () => void}) {
  const c = useColors();
  const {folders, folderError, home} = useStore();
  useEffect(() => {
    if (open) browse();
  }, [open]);
  const atHome = folders?.cwd === home;
  return (
    <Sheet open={open} onClose={onClose} title={verb === 'Add' ? 'Add project folder' : 'Open folder'}>
      {!!folderError && <Text c="bad">{folderError}</Text>}
      {!folders ? <ActivityIndicator color={c.accent} style={{padding: 20}} /> : <>
        <Text v="path" c="dim">{pathLabel(folders.cwd)}</Text>
        <View>
          {!atHome && <Row icon="up" height={48} title="Parent folder" onPress={() => browse(folders.parent)} />}
          {folders.names.map(name => <Row key={name} icon="folder" height={48} title={name} chevron onPress={() => browse(`${folders.cwd}/${name}`)} />)}
        </View>
        {!folders.names.length && <Text v="small" c="dim">{atHome ? 'No projects yet. Create one to get started.' : 'No visible subfolders. You can open this folder.'}</Text>}
        {folders.more && <Text v="small" c="dim">Showing the first 500 folders.</Text>}
        {atHome ? <Button tone="primary" label="New Project" onPress={onNew} />
          : <Button tone="primary" icon="folder" label={`${verb} ${baseName(folders.cwd)}`} onPress={() => onPick(folders.cwd)} />}
      </>}
    </Sheet>
  );
}

export function NewProjectSheet({open, onClose, onCreated}: Props & {onCreated: (cwd: string) => void}) {
  const {creating, createError, createdCwd} = useStore();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (open) useStore.setState({createError: '', createdCwd: null});
  }, [open]);
  useEffect(() => {
    if (!open || !createdCwd) return;
    useStore.setState({createdCwd: null});
    setName('');
    setUrl('');
    onCreated(createdCwd);
  }, [open, createdCwd, onCreated]);
  const clone = !!url.trim();
  return (
    <Sheet open={open} onClose={onClose} title="New Project">
      <Caption>Project name</Caption>
      <SheetInput value={name} onChangeText={setName} editable={!creating} maxLength={80} placeholder="My project" accessibilityLabel="Project name" autoCapitalize="none" autoCorrect={false} />
      <Caption>Public GitHub URL (optional)</Caption>
      <SheetInput value={url} onChangeText={setUrl} editable={!creating} placeholder="https://github.com/owner/repo" accessibilityLabel="Public GitHub URL, optional" autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      <Text v="small" c="dim">Projects are private to Sonic and removed when you uninstall the app.</Text>
      {!!createError && <Text v="small" c="bad" accessibilityLiveRegion="assertive">{createError}</Text>}
      <Button tone="primary" disabled={creating || !name.trim()} onPress={() => createProject(name.trim(), url.trim())}
        label={creating ? (clone ? 'Cloning repository…' : 'Creating project…') : clone ? 'Clone repository' : 'Create project'} />
    </Sheet>
  );
}

export function WorkspaceSheet({cwd, onClose, onNewThread, onOpen}: {cwd: string; onClose: () => void; onNewThread: (cwd: string) => void; onOpen: () => void}) {
  const {threads, pinned} = useStore();
  const own = threads.filter(t => t.cwd === cwd && t.title);
  const isPinned = pinned.includes(cwd);
  return (
    <Sheet open={!!cwd} onClose={onClose} title={cwd ? baseName(cwd) : ''}>
      <Text v="path" c="dim">{pathLabel(cwd)}</Text>
      <Button tone="primary" label="New thread" onPress={() => onNewThread(cwd)} />
      <Row icon="projectIcon" title={isPinned ? 'Unpin project' : 'Pin as project'} onPress={() => setPinned(cwd, !isPinned)} />
      {!!own.length && <ThreadList threads={own} onOpen={onOpen} />}
    </Sheet>
  );
}
