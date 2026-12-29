import { useEffect, useRef, useState, type ReactNode } from 'react';
import { forgetSignIn, forgetTabSignIn, isClockError, loadConfig, onLogout, restoreSession, savedSignIn, signOut, type Config, type SavedSignIn, type Session } from '@sparcd/bucket';
import { BrandSwitcher } from '../BrandSwitcher';
import { ConnectionChip } from '../ConnectionChip';
import { clearSharedConnection, joinKeptConnection, loadSessionConnection, subscribeSharedConnection } from '../session';
import { loadSharedTheme, saveSharedTheme, type Theme } from '../theme';
import { GateSignIn } from './GateSignIn';
import { bigSecondary } from './look';
import { PawTrail } from './Paw';
import { SettingChoice, Settings } from './Settings';

loadSessionConnection();

export const START_URL = '/';
export const UPLOAD_URL = '/upload/';
export const TAG_URL = '/tag/';
export const EXPLORE_URL = '/explore/';
export const ADMIN_URL = '/admin/';
const TOOLS = [
  { name: 'Start', href: START_URL },
  { name: 'Uploader', href: UPLOAD_URL },
  { name: 'Tagger', href: TAG_URL },
  { name: 'Explorer', href: EXPLORE_URL },
];
const ADMIN_TOOLS = [...TOOLS, { name: 'Admin', href: ADMIN_URL }];

const THEMES = [
  ['light', 'Light'],
  ['dark', 'Dark'],
] as const;

function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => loadSharedTheme() ?? 'light');
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);
  const choose = (next: Theme) => {
    saveSharedTheme(next);
    setTheme(next);
  };
  return [theme, choose];
}

type Start = { config: Config; session: Session | null } | { failed: 'clock' | 'server'; tried: SavedSignIn | null };

/**
 * Sign-in, then the header and the app. The sign-in lives in this tab's
 * sessionStorage, so it carries between the apps, and with Keep me signed in
 * in localStorage too, so it outlasts closing the browser until Logout.
 * `beforeSignOut` lets an app finish its work first; `busy` blocks signing out.
 * `settings` adds the app's own choices to the header's Settings, after Appearance.
 * `signInNote` tells someone signing in what opens after.
 * `children` gets the way to sign out, for an app that finds its sign-in has run out.
 */
export function Shell({
  toolName,
  busy,
  beforeSignOut = (go) => go(),
  settings,
  signInNote,
  children,
}: {
  toolName: string;
  signInNote?: string;
  busy?: boolean;
  beforeSignOut?: (go: () => void) => void;
  settings?: ReactNode;
  children: (session: Session, signOut: () => void) => ReactNode;
}) {
  const [start, setStart] = useState<Start | null>(null);
  const shown = useRef(start);
  shown.current = start;
  const [theme, setTheme] = useTheme();

  useEffect(() => {
    loadConfig()
      .then(async (config) => {
        const restored = await restoreSession(config);
        if (restored?.kept) joinKeptConnection(restored.password);
        setStart({ config, session: restored?.session ?? null });
      })
      .catch((err) => setStart({ failed: isClockError(err) ? 'clock' : 'server', tried: savedSignIn() }));
    // One account per browser, and a Logout anywhere logs out every tab: a signed-in tab that sees another
    // account or a Logout reloads, and follows whatever sign-in is saved then.
    const signedIn = () => {
      const s = shown.current;
      return s && 'session' in s ? s.session : null;
    };
    const stopShared = subscribeSharedConnection((cfg) => {
      const session = signedIn();
      if (!session || session.code === cfg?.accessKey.trim().toLowerCase()) return;
      forgetTabSignIn();
      location.reload();
    }, () => null);
    const stopLogout = onLogout(() => {
      if (!signedIn()) return;
      // A duplicated tab's copy of the old password must not outlive the Logout.
      forgetTabSignIn();
      location.reload();
    });
    return () => {
      stopShared();
      stopLogout();
    };
  }, []);

  if (!start) return <Message>Loading…</Message>;
  if ('failed' in start)
    return (
      <Message
        warn
        action={
          start.tried && (
            <button
              onClick={() => {
                // Only the sign-in that failed: someone may have signed in since, in another tab.
                if (forgetSignIn(start.tried!)) clearSharedConnection();
                location.reload();
              }}
              className={bigSecondary}
            >
              Sign out
            </button>
          )
        }
      >
        {start.failed === 'clock'
          ? "Your computer's clock is wrong, so the server can't sign you in. Set the right date and time, then reload the page."
          : "We couldn't reach the server. Check your internet connection, then reload the page."}
      </Message>
    );
  const { config, session } = start;
  if (!session) return <GateSignIn config={config} toolName={toolName} note={signInNote} onSignedIn={(s) => setStart({ config, session: s })} />;

  const signOutNow = () =>
    beforeSignOut(() => {
      signOut();
      clearSharedConnection();
      location.hash = '';
      setStart({ config, session: null });
    });

  return (
    <div className="h-[100dvh] flex flex-col bg-paper">
      {/* An app that puts the whole page full screen wants its room. */}
      <header className="h-14 shrink-0 bg-panel border-b border-rule flex items-center gap-3 px-4 sm:gap-4 sm:px-5 [:root:fullscreen_&]:hidden">
        <BrandSwitcher toolName={toolName} tools={session.admin ? ADMIN_TOOLS : TOOLS} />
        <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
          <ConnectionChip
            identity={session.name}
            onDisconnect={signOutNow}
            disconnectDisabled={busy}
            disconnectExplanation="Wait until your photos are uploaded."
          />
          <Settings>
            <SettingChoice label="Appearance" value={theme} options={THEMES} onChange={setTheme} />
            {settings}
          </Settings>
        </div>
      </header>
      <div className="flex-1 min-h-0">{children(session, signOutNow)}</div>
    </div>
  );
}

export function Message({ children, warn, action }: { children: ReactNode; warn?: boolean; action?: ReactNode }) {
  return (
    <div className="h-full grid place-content-center justify-items-center gap-5 p-8 bg-paper">
      {!warn && <PawTrail />}
      <p role={warn ? 'alert' : 'status'} className={`text-body max-w-[36rem] text-center ${warn ? 'text-warn' : 'text-inkSoft'}`}>
        {children}
      </p>
      {action}
    </div>
  );
}
