import { useEffect, useRef, useState } from 'react';
import { Share2 } from 'lucide-react';
import { copyText } from '../lib/clipboard';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';

type State = { room?: string; link?: string; name?: string; code?: string; approved?: boolean; restricted: boolean; expires?: number };

export function SessionShare({ instanceId, id }: { instanceId: string; id: string }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const created = useRef('');
  const path = `/session-shares/${encodeURIComponent(id)}`;
  const room = state?.room;

  useEffect(() => {
    if (busy) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const version = revision.current;
      const result = await window.ember.piRequest?.<State>(instanceId, path).catch(() => null);
      if (!current || version !== revision.current) return;
      if (result?.ok) {
        setState(result.data);
        if (created.current && !result.data.room) {
          created.current = '';
          setError('Kiln lost the share server connection. Check the server and create a new link.');
        }
      } else {
        setError(result?.status === 404 ? 'Update Kiln on this computer to share chats.' : 'Kiln did not answer. Check the connection and reopen Share.');
        return;
      }
      if (open || result.data.room) timer = setTimeout(read, 2000);
    };
    void read();
    return () => { current = false; clearTimeout(timer); };
  }, [open, busy, path, instanceId]);

  async function change(action: string) {
    revision.current++;
    setBusy(true);
    setError('');
    setCopied(false);
    const result = await window.ember.piRequest?.<State>(instanceId, path, { method: 'POST', body: { action, room, code: state?.code } }).catch(() => null);
    if (!result?.ok) setError(result?.status === 409
      ? 'Wait for this chat and its queue to finish, then check the guest and try again.'
      : 'Kiln did not confirm the change. Check the connection and reopen Share.');
    else {
      created.current = action === 'create' ? result.data.room ?? '' : '';
      setState(undefined);
    }
    setBusy(false);
  }

  return <>
    <Button variant="outline" size="sm" aria-label="Share session" onClick={() => { setError(''); setOpen(true); }}>
      <Share2 />{room ? state?.approved ? `Sharing with ${state.name}` : state?.name ? 'Guest waiting' : 'Invited' : state?.restricted ? 'Restricted' : 'Share'}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share session</DialogTitle>
          <DialogDescription>Invite one trusted guest for an hour. They see new messages and can send 30 prompts using your account. The bot can reveal earlier conversation details in replies.</DialogDescription>
        </DialogHeader>
        <p className="text-sm">Joining turns off YOLO. File and shell actions need Allow once. Other tools and saved rules stay paused until you lift restrictions after sharing.</p>
        {state?.expires && <p className="text-sm">Ends at {new Date(state.expires).toLocaleTimeString()}. Closing the guest tab ends the link. Accepted work can still run.</p>}
        {state?.link && <>
          <Input readOnly value={state.link} aria-label="Guest link" onFocus={e => e.target.select()} />
          <Button onClick={async () => { if (await copyText(state.link!)) setCopied(true); else setError('Select the guest link and copy it manually.'); }}>{copied ? 'Copied' : 'Copy link'}</Button>
        </>}
        {room && !state?.name && !state?.link && <p role="status">Connecting to the share server...</p>}
        {state?.name && (state.approved ? <p>{state.name} joined this chat.</p> :
          <>
            <p>Ask your guest for their code. Only let them in if it matches <strong>{state.code}</strong>.</p>
            <Button disabled={busy} onClick={() => change('approve')}>Let {state.name} join</Button>
          </>)}
        {room && <Button variant="outline" disabled={busy} onClick={() => change('stop')}>Stop sharing</Button>}
        {state && !room && <Button disabled={busy} onClick={() => change('create')}>Create link</Button>}
        {!room && state?.restricted && <Button variant="outline" disabled={busy} onClick={() => change('release')}>Lift restrictions and resume saved rules</Button>}
        {error && <p className="text-sm" role="alert">{error}</p>}
      </DialogContent>
    </Dialog>
  </>;
}
