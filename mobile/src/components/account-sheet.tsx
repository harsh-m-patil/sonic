import * as Clipboard from 'expo-clipboard';
import * as Linking from 'expo-linking';
import {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, View} from 'react-native';
import type {Provider, ProviderEvent, ProviderRequest} from '../bridge/protocol';
import {accounts, restart, toast, useStore} from '../state/store';
import {Button, Row, Segments, Text} from '../ui/kit';
import {Sheet, SheetInput} from '../ui/sheet';
import {useColors} from '../ui/theme';

const ERRORS: Record<string, string> = {
  demo: 'This is a demo, so sign-in is turned off.',
  startup: 'The local runtime is unavailable. Close this sheet and reconnect.',
  busy: 'Wait for all tasks to finish before changing accounts.',
  storage: 'Android couldn’t save the encrypted connection. Unlock your phone, check free storage and try again.',
  callback: 'Sonic couldn’t verify the browser redirect. Start again and use only the newest tab.',
  scope: 'ChatGPT didn’t grant access to OpenAI models. Check your plan or try Codex.',
  exchange: 'The provider didn’t complete the token exchange. Start a fresh sign-in.',
  tls: 'Sonic couldn’t verify the provider’s certificate. Check the date and time or try another network.',
  network: 'Sonic couldn’t reach the provider. Check your connection and try again.',
  port: 'Another login is using port 1455. Close any pending Pi or Codex logins and try again.',
};
type Ask = Extract<ProviderEvent, {action: 'prompt'}>;
type Step =
  | {name: 'loading'; message: string}
  | {name: 'list'}
  | {name: 'account'; provider: Provider}
  | {name: 'browser'; url: string; code?: string}
  | {name: 'ask'; ask: Ask}
  | {name: 'error'; message: string; locked?: boolean};
// Omit over a union would merge its members, so distribute it.
type Action = ProviderRequest extends infer R ? (R extends {flow: string} ? Omit<R, 'flow'> : never) : never;

export function AccountSheet({open, onClose}: {open: boolean; onClose: () => void}) {
  const c = useColors();
  const running = useStore(s => Object.keys(s.runs).length > 0);
  const [step, setStep] = useState<Step>({name: 'loading', message: 'Loading accounts…'});
  const [manual, setManual] = useState<Ask | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [active, setActive] = useState('');
  const [method, setMethod] = useState<'oauth' | 'api_key'>('oauth');
  const [value, setValue] = useState('');
  const flow = useRef('');

  function request(action: Action, fresh = false) {
    if (fresh) flow.current = accounts.newFlow();
    accounts.request({...action, flow: flow.current} as ProviderRequest);
  }
  function load() {
    setManual(null);
    setStep({name: 'loading', message: 'Loading accounts…'});
    request({action: 'catalog'}, true);
  }
  function begin(action: Action) {
    if (running) return setStep({name: 'error', message: ERRORS.busy});
    setManual(null);
    setStep({name: 'loading', message: action.action === 'login' ? 'Connecting…' : 'Updating…'});
    request(action, true);
  }
  function answer(ask: Ask, text: string) {
    setValue('');
    setManual(null);
    setStep({name: 'loading', message: 'Finishing sign-in…'});
    request({action: 'answer', id: ask.id, value: text});
  }

  useEffect(() => {
    if (!open) return;
    const unsubscribe = accounts.subscribe(event => {
      if (event.flow && event.flow !== flow.current) return;
      switch (event.action) {
        case 'catalog':
          setProviders(event.providers);
          setActive(event.active);
          return setStep({name: 'list'});
        case 'prompt':
          // Browser sign-in also offers a manual fallback. Keep the browser step in front.
          if (event.prompt.type === 'manual_code') return setManual(event);
          return setStep({name: 'ask', ask: event});
        case 'notify': {
          const notice = event.event;
          if (notice.type !== 'auth_url' && notice.type !== 'device_code') return setStep({name: 'loading', message: notice.message || 'Finishing sign-in…'});
          const url = notice.type === 'auth_url' ? notice.url : notice.verificationUri;
          if (!url.startsWith('https://')) return setStep({name: 'error', message: 'The provider returned an unsafe sign-in address.'});
          // Keep the callback listener alive while the browser is in front.
          accounts.signingIn(true);
          setStep({name: 'browser', url, code: notice.type === 'device_code' ? notice.userCode : undefined});
          if (notice.type === 'auth_url') void Linking.openURL(url);
          return;
        }
        case 'done':
          accounts.signingIn(false);
          onClose();
          toast('Accounts updated');
          return restart();
        case 'error':
          accounts.signingIn(false);
          return setStep({name: 'error', message: ERRORS[event.reason] ?? 'The provider didn’t complete sign-in. Try again or choose another method.'});
      }
    });
    load();
    return () => {
      unsubscribe();
      request({action: 'cancel'});
      accounts.signingIn(false);
      setValue('');
    };
    // The subscription lives as long as the sheet is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const field = (ask: Ask) => (
    <View style={{gap: 12}}>
      <Text v="small" c="dim">{ask.prompt.message}</Text>
      <SheetInput value={value} onChangeText={setValue} secureTextEntry={ask.prompt.type !== 'text'} maxLength={16384} autoCapitalize="none" autoCorrect={false}
        autoComplete="off" placeholder={ask.prompt.placeholder} accessibilityLabel={ask.prompt.message} />
      {ask.prompt.type === 'secret' && <Text v="small" c="soft">API usage may be billed separately from your subscription.</Text>}
      <Button tone="primary" label="Continue" disabled={ask.prompt.type !== 'text' && !value.trim()} onPress={() => answer(ask, value.trim())} />
    </View>
  );
  const connected = providers.filter(p => p.connected);
  const available = providers.filter(p => (method === 'oauth' ? p.oauth : p.apiKey));
  return (
    <Sheet open={open} onClose={onClose} title={step.name === 'account' ? step.provider.name : 'Accounts'}>
      {step.name === 'loading' && (
        <View style={{flexDirection: 'row', gap: 12, paddingVertical: 20, alignItems: 'center'}}>
          <ActivityIndicator color={c.accent} /><Text c="dim">{step.message}</Text>
        </View>
      )}
      {step.name === 'list' && <>
        {!!connected.length && <View>
          <Text v="small" c="dim">Connected</Text>
          {connected.map(p => <Row key={p.id} title={p.name} note={`${p.id === active ? 'Active · ' : ''}${p.connected === 'oauth' ? 'Account' : 'API key'}`} selected={p.id === active}
            chevron onPress={() => setStep({name: 'account', provider: p})} />)}
        </View>}
        <Segments options={[{value: 'oauth', label: 'Sign in'}, {value: 'api_key', label: 'API key'}]} value={method} onChange={setMethod} />
        <View>
          {available.map(p => <Row key={p.id} title={method === 'oauth' ? p.oauth! : p.name} note={p.connected ? 'Replaces your saved connection' : method === 'oauth' ? p.name : p.apiKey}
            chevron onPress={() => begin({action: 'login', provider: p.id, method})} />)}
        </View>
      </>}
      {step.name === 'account' && <>
        <Text v="small" c="dim">Switching sends future tasks and relevant chat history to this provider. Signing out removes the connection from Sonic only.</Text>
        {step.provider.id !== active && <Button tone="primary" label={`Use ${step.provider.name}`} onPress={() => begin({action: 'use', provider: step.provider.id})} />}
        <Button tone="danger" label="Sign out" onPress={() => begin({action: 'logout', provider: step.provider.id})} />
        <Button label="Back" onPress={() => setStep({name: 'list'})} />
      </>}
      {step.name === 'browser' && <>
        <Text c="dim">{step.code ? 'Enter this code in your browser. Only approve a request you started.' : 'Finish signing in in your browser, then come back here.'}</Text>
        {step.code && <Text v="h1" selectable style={{textAlign: 'center', letterSpacing: 4}}>{step.code}</Text>}
        <Button tone="primary" label="Open browser" onPress={() => Linking.openURL(step.url)} />
        {step.code && <Button label="Copy code" onPress={() => Clipboard.setStringAsync(step.code!).then(() => toast('Code copied'))} />}
        {manual && field(manual)}
      </>}
      {step.name === 'ask' && (step.ask.prompt.type === 'select'
        ? <View><Text v="small" c="dim">{step.ask.prompt.message}</Text>{step.ask.prompt.options?.map(o => <Row key={o.id} title={o.label} onPress={() => answer(step.ask, o.id)} />)}</View>
        : field(step.ask))}
      {step.name === 'loading' && manual && field(manual)}
      {step.name === 'error' && <><Text c="bad">{step.message}</Text><Button label="Back to accounts" onPress={load} /></>}
    </Sheet>
  );
}
