import {ScrollView, View} from 'react-native';
import {currentThread, decide, pathLabel, useStore} from '../state/store';
import {Button, Row, Text} from '../ui/kit';
import {Sheet} from '../ui/sheet';
import {column, useColors} from '../ui/theme';
import {ThreadList} from './thread-list';

export function ApprovalSheet({open, onClose}: {open: boolean; onClose: () => void}) {
  const c = useColors();
  const approval = useStore(s => s.approval);
  const thread = useStore(currentThread);
  return (
    <Sheet open={open && !!approval} onClose={onClose} title="Run this command?">
      {!!thread?.title && <Text c="dim">{thread.title}</Text>}
      {thread && <Text v="path" c="dim" style={{fontSize: 13}}>{pathLabel(thread.cwd)}</Text>}
      <ScrollView style={{maxHeight: 260, backgroundColor: c.code, borderRadius: 8, marginTop: 8}} contentContainerStyle={{padding: 12}}><Text v="mono" selectable>{approval?.body}</Text></ScrollView>
      <Text c="dim" style={{marginBottom: 8}}>Shell commands and file edits have the same access as Sonic. Only work with code you trust.</Text>
      <Button tone="primary" label="Allow once" onPress={() => decide('Allow once')} />
      <Button label="Allow for task" onPress={() => decide('Allow for task')} />
      <Button tone="danger" label="Deny" onPress={() => decide('Deny')} />
    </Sheet>
  );
}

export function OptionsSheet({open, onClose, onNew, onModel}: {open: boolean; onClose: () => void; onNew: () => void; onModel: () => void}) {
  const thread = useStore(currentThread);
  const busy = useStore(s => !!s.current && !!s.runs[s.current]);
  return (
    <Sheet open={open} onClose={onClose} title={thread ? pathLabel(thread.cwd) : ''}>
      <View>
        <Row icon="edit" title="New thread" onPress={onNew} />
        <Row icon="down" title="Harness and model" disabled={busy} onPress={onModel} />
      </View>
    </Sheet>
  );
}

export function WorkspacesSheet({open, onClose, onInbox, onSwitch}: {open: boolean; onClose: () => void; onInbox: () => void; onSwitch: () => void}) {
  const c = useColors();
  const {threads, runs} = useStore();
  const shown = threads.filter(t => t.title || runs[t.session]).sort((a, b) => b.time - a.time);
  return (
    <Sheet open={open} onClose={onClose} title="Workspaces">
      <Row icon="panel" iconSize={22} iconColor={c.soft} height={48} inset={8} title="Inbox" chevron onPress={onInbox} />
      <View style={{borderTopWidth: 1, borderColor: c.line, paddingTop: 12}}><Text c="soft">Recent threads</Text></View>
      <ThreadList threads={shown} inset={8} onOpen={onSwitch} />
    </Sheet>
  );
}

const IDEAS = [
  ['plus', 'Implement a feature', 'Implement the following feature: '],
  ['edit', 'Fix a bug', 'Find and fix the cause of this issue: '],
  ['check', 'Run project checks', 'Find the project’s test commands and run the checks. Report any failures.'],
] as const;
export function Ideas({onPick}: {onPick: (text: string) => void}) {
  return <View>{IDEAS.map(([icon, title, text]) => <Row key={title} icon={icon} title={title} height={48} onPress={() => onPick(text)} />)}</View>;
}
export const transcriptColumn = column(740);
