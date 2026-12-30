import { useEffect, useRef, useState } from 'react';
import { Shell } from '@sparcd/auth-ui';
import type { Session } from '@sparcd/bucket';
import { LabSettings } from './LabSettings';
import { Overview } from './Overview';
import { People } from './People';
import { Sites } from './Sites';
import { SpeciesList } from './SpeciesList';
import { Uploads } from './Uploads';
import { mayLeave } from './unsaved';

const TABS = [
  ['overview', 'Overview'],
  ['uploads', 'Uploads'],
  ['people', 'People'],
  ['species', 'Species'],
  ['sites', 'Sites'],
  ['lab', 'Lab settings'],
] as const;
type Tab = (typeof TABS)[number][0];

const tabOf = (hash: string): Tab => TABS.find(([tab]) => `#${tab}` === hash)?.[0] ?? 'overview';

export function App() {
  return (
    <Shell toolName="Admin" signInNote="This page is for the lab's admins." beforeSignOut={(go) => mayLeave() && go()}>
      {(session, signOut) =>
        session.admin ? (
          <Tabs session={session} signOut={signOut} />
        ) : (
          <main className="h-full grid place-content-center p-8">
            <p className="text-body max-w-[36rem] text-center text-ink">This page is for the lab's admins. If you should be one, ask the person who set up your lab's server.</p>
          </main>
        )
      }
    </Shell>
  );
}

function Tabs({ session, signOut }: { session: Session; signOut: () => void }) {
  const [tab, setTab] = useState<Tab>(() => tabOf(location.hash));
  const current = useRef(tab);
  current.current = tab;
  // Every package is read for the overview, so it stays loaded once someone has looked at it.
  const [seen, setSeen] = useState(tab === 'overview');
  useEffect(() => {
    const onHash = () => {
      const next = tabOf(location.hash);
      if (next === current.current) return;
      if (!mayLeave()) return history.pushState(null, '', `#${current.current}`);
      setTab(next);
      if (next === 'overview') setSeen(true);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return (
    <div className="h-full flex flex-col">
      <nav aria-label="Admin" className="shrink-0 overflow-x-auto border-b border-rule bg-panel">
        <div className="max-w-[1040px] mx-auto px-2 sm:px-3 flex">
          {TABS.map(([id, label]) => (
            <a
              key={id}
              href={`#${id}`}
              aria-current={id === tab ? 'page' : undefined}
              className={`h-11 px-2 sm:px-3 inline-flex items-center whitespace-nowrap border-b-2 text-detail font-[600] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${id === tab ? 'border-ink text-ink' : 'border-transparent text-inkSoft hover:text-ink'}`}
            >
              {label}
            </a>
          ))}
        </div>
      </nav>
      {seen && (
        <main hidden={tab !== 'overview'} className="relative flex-1 min-h-0 overflow-y-auto">
          <Overview session={session} />
        </main>
      )}
      {tab !== 'overview' && (
        <main key={tab} className="relative flex-1 min-h-0 overflow-y-auto">
          {/* The Overview's totals count what was removed or brought back, and it lists who there is: it reads everything again when next shown. */}
          {tab === 'uploads' && <Uploads session={session} onChange={() => setSeen(false)} />}
          {tab === 'people' && <People session={session} signOut={signOut} onChange={() => setSeen(false)} />}
          {tab === 'species' && <SpeciesList session={session} />}
          {tab === 'sites' && <Sites session={session} />}
          {tab === 'lab' && <LabSettings session={session} />}
        </main>
      )}
    </div>
  );
}
