// The preview on a phone: turning it on, the address with its QR code, and turning it off.
import {useEffect, useState} from 'react';
import {api, failure} from './api';
import {Dialog} from './dialogs';
import type {PhoneAddress, PhoneView, QrCode} from './types';

/** How often Studio looks how many phones there are. */
const LOOK = 1000;

/** The preview on a phone, if it is on. It follows the project in view. */
export function usePhone(current: string | null) {
  const [phone, setPhone] = useState<PhoneView | null>(null);
  const on = !!phone;
  useEffect(() => {
    // After a reload it may still be on.
    void api.phone().then(setPhone);
  }, []);
  useEffect(() => {
    if (!on) return;
    // It may have been started anew meanwhile, and stopping is shown at once.
    const timer = setInterval(() => void api.phone().then(p => setPhone(old => old && p && old.url === p.url ? (old.phones === p.phones ? old : p) : old)), LOOK);
    return () => clearInterval(timer);
  }, [on]);
  useEffect(() => {
    if (on) void api.followPhone(current);
  }, [on, current]);
  return [phone, setPhone] as const;
}

export const connected = (n: number) => (n === 0 ? 'no phone connected' : n === 1 ? '1 connected' : `${n} connected`);

const MARGIN = 4;
const Qr = ({code}: {code: QrCode}) => (
  <svg className="qr" viewBox={`${-MARGIN} ${-MARGIN} ${code.size + 2 * MARGIN} ${code.size + 2 * MARGIN}`} role="img" aria-label="QR code of the address" shapeRendering="crispEdges">
    <rect x={-MARGIN} y={-MARGIN} width="100%" height="100%" fill="#fff" />
    <path d={code.path} fill="#000" />
  </svg>
);

function Copy({text}: {text: string}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [text]);
  return (
    <span className="copy">
      <code>{text}</code>
      <button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>
    </span>
  );
}

export function PhoneDialog({phone, current, onChange, onClose}: {phone: PhoneView | null; current: string | null; onChange: (p: PhoneView | null) => void; onClose: () => void}) {
  const [addresses, setAddresses] = useState<PhoneAddress[] | null>(null);
  const [cable, setCable] = useState(phone ? phone.ip === null : false);
  const [chosen, setChosen] = useState<string | null>(phone?.ip ?? null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => void api.phoneAddresses().then(setAddresses), []);
  const ip = addresses?.find(a => a.ip === chosen)?.ip ?? addresses?.[0]?.ip ?? null;

  const act = async (f: () => Promise<PhoneView | null>) => {
    setBusy(true);
    setProblem(null);
    try {
      onChange(await f());
    } catch (e) {
      // Whatever was on before is off now.
      onChange(await api.phone().catch(() => null));
      setProblem(failure(e).message);
    } finally {
      setBusy(false);
    }
  };
  const start = () => act(() => api.startPhone(cable ? null : ip, false, current));
  const stop = () => act(async () => {
    await api.stopPhone();
    return null;
  });
  const dark = (dark: boolean) => act(async () => {
    await api.setPhoneDark(dark);
    return api.phone();
  });

  const error = problem && <p className="bad" role="alert">{problem}</p>;
  if (phone) {
    return (
      <Dialog title="Preview on a phone" onClose={onClose}>
        {phone.ip === null && (
          <>
            <p>First connect the phone and run this command on this computer:</p>
            <Copy text={`adb reverse tcp:${phone.port} tcp:${phone.port}`} />
          </>
        )}
        <p>Point the phone’s camera at this code, or open the address in its browser.</p>
        <Qr code={phone.qr} />
        <Copy text={phone.url} />
        <p role="status">{phone.phones ? <b>{phone.phones === 1 ? '1 phone is connected.' : `${phone.phones} phones are connected.`}</b> : 'No phone has connected yet.'}</p>
        {!phone.phones && (
          <p className="hint">{phone.ip === null
            ? 'If nothing arrives: the command has to be run again whenever the phone was unplugged.'
            : 'If nothing arrives: Windows may keep the phone out until ODIX Studio is allowed in its firewall, for this kind of network too. The phone may be in another network, or in a guest network that keeps its devices apart. With a cable none of this matters.'}</p>
        )}
        <label className="check"><input type="checkbox" checked={phone.dark} disabled={busy} onChange={e => void dark(e.target.checked)} />Dark mode, as DictTango shows it at first</label>
        {error}
        <p className="hint">The phone shows what the preview here shows, also while you type. It isn’t DictTango: for the exact look, open the built files there. The preview stays on when you close this window.</p>
        <button type="button" onClick={() => void stop()} disabled={busy}>Stop the preview on the phone</button>
      </Dialog>
    );
  }
  return (
    <Dialog title="Preview on a phone" action="Start" ready={!busy && (cable || !!ip)} onSubmit={() => void start()} onClose={onClose}>
      <label className="check"><input type="radio" name="reach" checked={!cable} onChange={() => setCable(false)} />Over Wi-Fi: the phone is in the same network as this computer</label>
      <label className="check"><input type="radio" name="reach" checked={cable} onChange={() => setCable(true)} />Over a USB cable: Android with USB debugging, and <code>adb</code> on this computer</label>
      {cable ? (
        <p className="hint">Only this computer and the phone on the cable can reach the preview.</p>
      ) : (
        <>
          {addresses && addresses.length > 1 && (
            <label>
              This computer’s connection
              <select value={ip ?? ''} onChange={e => setChosen(e.target.value)}>
                {addresses.map(a => <option key={a.ip} value={a.ip}>{a.name} ({a.ip})</option>)}
              </select>
            </label>
          )}
          {addresses?.length === 0 && <p className="bad">This computer isn’t in a network.</p>}
          <p className="hint">Windows may ask whether ODIX Studio may be reached from this network. Without that the phone can’t connect.</p>
          <p className="hint">Only who has the address can open the preview. But the connection isn’t encrypted: someone who can listen in on the network could read the entries you look at.</p>
        </>
      )}
      {error}
    </Dialog>
  );
}
