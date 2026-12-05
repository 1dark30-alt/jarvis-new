'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { PageHeader } from '../PageHeader';
import { SplitView } from '../scoresheets/SplitView';

/**
 * APA Scoresheets — the league operator's toolkit as a Jarvis screen.
 *
 * 1. FILE      the weekly combined Digital Scoresheets PDF, split per team
 * 2. RED LINE  both teams' copies reconciled against the league rules
 * 3. NEXUS     the match flattened into rows and typed into the APA Nexus
 *              portal with F9 — one press types Player #, IN, DS and Wins
 *              into whatever field has focus, then tabs to the next row.
 *
 * The engine is the user's own apa_toolkit.py (with the nexus-entry.enabled
 * marker), driven headless from scripts/.
 */

interface WeekFolder { name: string; division: string }

interface NexusRow {
  match: number; seat: number; member: string; name: string; SL: string;
  IN: string; DS: string; Wins: string; PTS: string;
  reconciled: boolean; exceptions: string[];
}

interface NexusState {
  running?: boolean; teams?: string; week?: string;
  rows?: NexusRow[]; idx?: number; lastTyped?: { match: number; member: string; name: string } | null;
  message?: string; error?: string;
}

export function ScoresheetsPage({ onNavigateHome }: { onNavigateHome: () => void }) {
  const [league, setLeague] = useState('');
  const [leagueInput, setLeagueInput] = useState('');
  const [dropFolder, setDropFolder] = useState('');
  const [dropInput, setDropInput] = useState('');
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [weeks, setWeeks] = useState<WeekFolder[]>([]);
  const [pdfPath, setPdfPath] = useState('');
  const [processing, setProcessing] = useState(false);
  const [processLog, setProcessLog] = useState('');
  const [pdfList, setPdfList] = useState<{ name: string; path: string; mtime: number }[]>([]);
  const [selectedPdf, setSelectedPdf] = useState('');
  const nowD = new Date();
  const defYear = nowD.getMonth() >= 10 ? String(nowD.getFullYear() + 1) : String(nowD.getFullYear());
  const defSession = nowD.getMonth() === 11 || nowD.getMonth() <= 4 ? 'Spring' : nowD.getMonth() <= 7 ? 'Summer' : 'Fall';
  const [year, setYear] = useState(() => {
    if (typeof window === 'undefined') return defYear;
    return localStorage.getItem('jarvis_apa_year') || defYear;
  });
  const [session, setSession] = useState(() => {
    if (typeof window === 'undefined') return defSession;
    return localStorage.getItem('jarvis_apa_session') || defSession;
  });
  const [legacyDivisions, setLegacyDivisions] = useState<string[]>([]);
  const [weekSel, setWeekSel] = useState('');
  const [matchSel, setMatchSel] = useState(0);
  const [nexus, setNexus] = useState<NexusState | null>(null);
  const [matches, setMatches] = useState<{ index: number; teams: string; matchCount: number }[]>([]);
  const [matchesLoading, setMatchesLoading] = useState(false);
  const [error, setError] = useState('');
  const helperRunningRef = useRef(false);
  // Split view: Nexus browser on one side, scoresheet PDF on the other.
  const [splitOn, setSplitOn] = useState(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('jarvis_apa_split') === '1';
  });
  const toggleSplit = () => {
    setSplitOn((v) => {
      try { localStorage.setItem('jarvis_apa_split', v ? '0' : '1'); } catch { /* ignore */ }
      return !v;
    });
  };

  const loadConfig = useCallback(async () => {
    const d = await fetch('/api/apa').then((r) => r.json()) as {
      configured?: boolean; league?: string; dropFolder?: string; weeks?: WeekFolder[]; message?: string;
      legacyDivisions?: string[]; seasons?: string[];
    };
    setConfigured(Boolean(d.configured));
    setLeague(d.league ?? '');
    setLeagueInput(d.league ?? '');
    setDropFolder(d.dropFolder ?? '');
    if (!d.dropFolder) setDropInput(''); else setDropInput(d.dropFolder);
    setWeeks(d.weeks ?? []);
    setLegacyDivisions(d.legacyDivisions ?? []);
    if (!d.configured && d.message) setError(d.message);
    const p = await fetch('/api/apa?op=list_pdfs').then((r) => r.json()) as { pdfs?: { name: string; path: string; mtime: number }[] };
    setPdfList(p.pdfs ?? []);
    if (!selectedPdf && (p.pdfs ?? []).length) setSelectedPdf(p.pdfs![0].path);
  }, [selectedPdf]);

  useEffect(() => { void loadConfig(); }, [loadConfig]);

  // Live mirror of the helper state while it runs.
  useEffect(() => {
    if (!helperRunningRef.current) return;
    const t = setInterval(async () => {
      const d = await fetch('/api/apa?op=nexus_state').then((r) => r.json()) as NexusState;
      setNexus(d);
      if (d.running === false) helperRunningRef.current = false;
    }, 1000);
    return () => clearInterval(t);
  }, [nexus?.running]);

  const saveLeague = async () => {
    setError('');
    const d = await fetch('/api/apa', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'set_league', leagueFolder: leagueInput }),
    }).then((r) => r.json()) as { ok?: boolean; league?: string; weeks?: WeekFolder[]; error?: string };
    if (d.error) { setError(d.error); return; }
    setLeague(d.league ?? '');
    setWeeks(d.weeks ?? []);
    setConfigured(true);
  };

  const saveDropFolder = async () => {
    setError('');
    const d = await fetch('/api/apa', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'set_drop_folder', dropFolder: dropInput }),
    }).then((r) => r.json()) as { ok?: boolean; dropFolder?: string; pdfs?: { name: string; path: string; mtime: number }[]; error?: string };
    if (d.error) { setError(d.error); return; }
    setDropFolder(d.dropFolder ?? '');
    setPdfList(d.pdfs ?? []);
    if (!selectedPdf && (d.pdfs ?? []).length) setSelectedPdf(d.pdfs![0].path);
  };

  const process = async () => {
    if (!pdfPath.trim()) { setError('Give the path to the combined scoresheets PDF.'); return; }
    setProcessing(true);
    setProcessLog('');
    setError('');
    try {
      const d = await fetch('/api/apa', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'process', pdfPath, year, session }),
      }).then((r) => r.json()) as { ok?: boolean; output?: string; error?: string };
      if (d.error) setError(d.error);
      setProcessLog(d.output ?? d.error ?? '');
      void loadConfig();
    } finally {
      setProcessing(false);
    }
  };

  const migrate = async () => {
    setError('');
    const d = await fetch('/api/apa', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'migrate', year, session }),
    }).then((r) => r.json()) as { moved?: string[]; error?: string };
    if (d.error) { setError(d.error); return; }
    void loadConfig();
  };

  // Red-line the selected week and list its team matches.
  useEffect(() => {
    if (!weekSel) { setMatches([]); return; }
    let cancelled = false;
    setMatchesLoading(true);
    fetch('/api/apa', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'nexus_matches', weekFolder: weekSel }),
    }).then((r) => r.json()).then((d: { matches?: { index: number; teams: string; matchCount: number }[]; error?: string }) => {
      if (cancelled) return;
      setMatches(d.matches ?? []);
      if (d.error) setError(d.error);
      setMatchSel(d.matches?.length ? d.matches[0].index : 0);
    }).catch(() => { if (!cancelled) setMatches([]); }).finally(() => { if (!cancelled) setMatchesLoading(false); });
    return () => { cancelled = true; };
  }, [weekSel]);

  const openToolkit = async () => {
    await fetch('/api/apa', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'open_toolkit' }),
    });
  };

  const startHelper = async () => {
    setError('');
    const d = await fetch('/api/apa', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'nexus_start', weekFolder: weekSel, matchIndex: matchSel }),
    }).then((r) => r.json()) as { ok?: boolean; error?: string; state?: NexusState };
    if (d.error) { setError(d.error); return; }
    helperRunningRef.current = true;
    setNexus(d.state ?? { running: true });
  };

  const rows = nexus?.rows ?? [];
  const idx = nexus?.idx ?? 0;

  return (
    <motion.div
      key="scoresheets-page"
      className="fixed inset-0 bg-black text-white flex flex-col z-[50]"
      initial={{ x: '100%', filter: 'blur(24px)', opacity: 0 }}
      animate={{ x: 0, filter: 'blur(0px)', opacity: 1 }}
      exit={{ x: '-100%', filter: 'blur(24px)', opacity: 0 }}
      transition={{ duration: 0.65, ease: [0.4, 0, 0.2, 1] }}
    >
      <PageHeader
        title="APA Scoresheets"
        onNavigateHome={onNavigateHome}
        accent="cyan"
        right={
          <>
            <button
              onClick={toggleSplit}
              className={`flex items-center gap-1.5 px-3 h-7 rounded-lg border text-[9px] font-mono uppercase tracking-wider transition-all shrink-0
                ${splitOn
                  ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/25'
                  : 'bg-white/[0.04] border-white/[0.08] text-white/40 hover:text-white/70 hover:border-white/20'}`}
              title="Toggle split view: Nexus browser + scoresheet PDF"
            >
              <div className={`w-1 h-1 rounded-full ${splitOn ? 'bg-cyan-300' : 'bg-white/25'}`} />
              {splitOn ? 'Setup' : 'Split view'}
            </button>
            <span className="font-mono text-[9px] uppercase tracking-widest text-white/30 max-w-[280px] truncate">{league || 'no league folder'}</span>
          </>
        }
      />

      {splitOn ? (
        <SplitView pdfList={pdfList} initialPdf={selectedPdf || pdfPath} nexus={nexus} />
      ) : (
      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
        {error && <p className="text-[11px] text-red-300 font-mono">{error}</p>}

        {/* league folder */}
        <div className="rounded-lg p-4 space-y-2" style={{ background: 'rgba(10,15,20,0.7)', border: '1px solid rgba(34,211,238,0.12)' }}>
          <div className="font-mono text-[9px] uppercase tracking-[0.3em] text-cyan-400/70">League folder</div>
          <div className="flex gap-2">
            <input
              value={leagueInput}
              onChange={(e) => setLeagueInput(e.target.value)}
              placeholder="C:\APA\My League"
              className="flex-1 bg-black/40 border border-cyan-500/30 rounded px-3 py-2 text-cyan-100 font-mono text-xs"
            />
            <button onClick={() => void saveLeague()}
              className="px-3 py-2 rounded font-mono text-[10px] uppercase tracking-widest bg-cyan-500/10 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/20">
              Save
            </button>
          </div>
        </div>

        {/* legacy layout migration */}
        {legacyDivisions.length > 0 && (
          <div className="rounded-lg p-4 flex items-center justify-between gap-4" style={{ background: 'rgba(251,191,36,0.08)', border: '1px solid rgba(251,191,36,0.35)' }}>
            <div>
              <div className="font-mono text-[10px] uppercase tracking-widest text-amber-300 mb-1">Season layout</div>
              <p className="text-xs text-white/60">
                {legacyDivisions.join(', ')} sit at the league root. Move them into <span className="font-mono text-amber-300">{year} / {session}</span>?
              </p>
            </div>
            <button
              onClick={() => void migrate()}
              className="px-3 py-2 rounded font-mono text-[10px] uppercase tracking-widest bg-amber-500/15 border border-amber-500/40 text-amber-300 hover:bg-amber-500/25 shrink-0"
            >
              Move into {year} / {session}
            </button>
          </div>
        )}

        {/* process PDF */}
        <div className="rounded-lg p-4 space-y-2" style={{ background: 'rgba(10,15,20,0.7)', border: '1px solid rgba(34,211,238,0.12)' }}>
          <div className="font-mono text-[9px] uppercase tracking-[0.3em] text-cyan-400/70">1 · Pick &amp; process the weekly scoresheets PDF</div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[9px] uppercase tracking-widest text-white/30">Drop</span>
            <input
              value={dropInput}
              onChange={(e) => setDropInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void saveDropFolder(); }}
              placeholder="C:\Vaults\Olares\combine score sheet"
              className="flex-1 bg-black/40 border border-cyan-500/30 rounded px-3 py-2 text-cyan-100 font-mono text-xs"
            />
            <button onClick={() => void saveDropFolder()}
              className="px-3 py-2 rounded font-mono text-[10px] uppercase tracking-widest bg-cyan-500/10 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/20 shrink-0">
              Save
            </button>
          </div>
          {dropFolder && (
            <p className="font-mono text-[9px] text-white/25 truncate">PDFs scan: {dropFolder} → Downloads → league folder</p>
          )}
          <div className="flex items-center gap-2">
            <span className="font-mono text-[9px] uppercase tracking-widest text-white/30">Season layout</span>
            <span className="font-mono text-[10px] text-cyan-200">{year} / {session}</span>
            <span className="text-[10px] text-white/25 font-mono">{'files go to <league>\\<year>\\<session>\\<division>\\Week N'}</span>
          </div>
          <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
            {pdfList.length === 0 && <p className="text-xs text-white/35">No PDFs found in Downloads or the league folder.</p>}
            {pdfList.map((p) => (
              <button key={p.path}
                onClick={() => { setSelectedPdf(p.path); setPdfPath(p.path); }}
                className={`w-full flex items-center gap-3 text-left px-3 py-2 rounded border transition-all ${
                  selectedPdf === p.path
                    ? 'bg-cyan-500/15 border-cyan-500/40'
                    : 'bg-white/[0.03] border-white/[0.06] hover:border-cyan-500/30'
                }`}>
                <span className="text-cyan-400/70 text-xs">📄</span>
                <span className="flex-1 min-w-0 truncate font-mono text-[11px] text-white/75">{p.name}</span>
                <span className="font-mono text-[9px] text-white/25 shrink-0">{new Date(p.mtime).toLocaleDateString()}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              value={pdfPath}
              onChange={(e) => setPdfPath(e.target.value)}
              placeholder="…or paste a full path"
              className="flex-1 bg-black/40 border border-cyan-500/30 rounded px-3 py-2 text-cyan-100 font-mono text-xs"
            />
            <button onClick={() => void process()} disabled={processing || !configured || !(selectedPdf || pdfPath).trim()}
              className="px-3 py-2 rounded font-mono text-[10px] uppercase tracking-widest bg-cyan-500/10 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-40 shrink-0">
              {processing ? 'Working…' : 'Process'}
            </button>
          </div>
          {processLog && (
            <pre className="font-mono text-[11px] text-white/60 whitespace-pre-wrap max-h-40 overflow-y-auto">{processLog}</pre>
          )}
        </div>

        {/* nexus helper */}
        <div className="rounded-lg p-4 space-y-3" style={{ background: 'rgba(10,15,20,0.7)', border: '1px solid rgba(250,204,21,0.15)' }}>
          <div className="font-mono text-[9px] uppercase tracking-[0.3em] text-amber-400/70">2 · Type into Nexus (v1.7.1 · Opera companion)</div>

          {weeks.length > 0 && (
            <div className="grid grid-cols-2 gap-2">
              <select value={weekSel} onChange={(e) => { setWeekSel(e.target.value); setMatchSel(0); setMatches([]); }}
                className="bg-black/40 border border-amber-500/30 rounded px-2 py-1.5 text-amber-100 text-xs">
                <option value="">Choose week…</option>
                {weeks.map((w) => <option key={w.name} value={w.name}>{w.division} — {w.name}</option>)}
              </select>
              <select value={matchSel} disabled={!weekSel || matchesLoading}
                onChange={(e) => setMatchSel(Number(e.target.value))}
                className="bg-black/40 border border-amber-500/30 rounded px-2 py-1.5 text-amber-100 text-xs">
                <option value="">{matchesLoading ? 'Red-lining week…' : 'Choose team match…'}</option>
                {matches.map((m) => <option key={m.index} value={m.index}>{m.teams} ({m.matchCount} players)</option>)}
              </select>
            </div>
          )}
          {weeks.length === 0 && configured && (
            <p className="text-xs text-white/35">No Week folders in the league folder yet — process a PDF first.</p>
          )}

          {weekSel && (
            <div className="flex flex-wrap gap-1.5">
              {rows.map((r, i) => (
                <button key={i}
                  onClick={() => setMatchSel(nexus?.week === weekSel ? i : i)}
                  className={`px-2 py-1 rounded font-mono text-[10px] border transition-all ${
                    nexus && nexus.week === weekSel && i === nexus.idx
                      ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                      : 'bg-white/[0.04] border-white/[0.08] text-white/50 hover:text-amber-200'
                  } ${r.exceptions.length ? 'border-red-500/40' : ''}`}
                  title={r.exceptions.length ? r.exceptions.join(', ') : `${r.name} — S/L ${r.SL}`}
                >
                  M{r.match} · {r.name.slice(0, 12)}{r.reconciled ? ' *' : ''}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={() => void openToolkit()}
              className="px-4 py-2 rounded font-mono text-[10px] uppercase tracking-widest bg-amber-500/10 border border-amber-500/40 text-amber-300 hover:bg-amber-500/20"
            >
              ▶ Open toolkit (Type into Nexus)
            </button>
            {nexus?.running && <span className="font-mono text-[10px] text-amber-300 animate-pulse">{nexus.message}</span>}
            {!nexus?.running && nexus?.message && <span className="font-mono text-[10px] text-white/40">{nexus.message}</span>}
          </div>
          <p className="text-[10px] text-white/30 leading-relaxed">
            v1.7.1 flow: in the toolkit pick the season league folder, open <span className="text-amber-300">Type into Nexus</span>,
            choose the week + team matchup, click <span className="text-amber-300">Copy pairing code</span>, then in Opera GX paste it
            into the <span className="text-amber-300">APA Toolkit Nexus Companion</span> popup and connect. In Nexus select the matching
            session/division/week/matchup, then press <span className="font-mono">F9</span> once — the companion fills all five matches
            through the page itself (wrong-week guard, Escape pauses, no auto-submit). One-time setup: load the
            <span className="font-mono"> nexus_companion</span> folder as an unpacked extension in Opera GX (opera://extensions → Developer mode).
          </p>

          {nexus?.running && rows.length > 0 && (
            <div className="rounded-lg p-3 font-mono text-[11px] space-y-0.5" style={{ background: 'rgba(0,0,0,0.4)' }}>
              {rows.map((r, i) => (
                <div key={i} className={i === idx ? 'text-amber-300' : i < idx ? 'text-white/25' : 'text-white/60'}>
                  {i === idx ? '▶' : i < idx ? '✓' : ' '} M{r.match} seat {r.seat} · {r.name.slice(0, 18).padEnd(18)} · IN {String(r.IN).padStart(3)} · DS {String(r.DS).padStart(3)} · W {String(r.Wins).padStart(2)}
                  {r.exceptions.length ? <span className="text-red-400"> ⚠ {r.exceptions.join(', ')}</span> : r.reconciled ? <span className="text-amber-500/70"> *reconciled</span> : ''}
                </div>
              ))}
            </div>
          )}

          <p className="text-[10px] text-white/30 leading-relaxed">
            Click into the <span className="text-amber-300">Player #</span> box for the highlighted row in Nexus,
            then press <span className="font-mono text-amber-300">F9</span> — each press types Player #, IN, DS and Wins
            and tabs to the next row. <span className="font-mono">Ctrl+F9</span> skips a row,{' '}
            <span className="font-mono">Ctrl+F12</span> quits. Red ⚠ rows need something typed by hand
            (8-on-break, break-and-run, missing skill level).
          </p>
        </div>
      </div>
      )}
    </motion.div>
  );
}