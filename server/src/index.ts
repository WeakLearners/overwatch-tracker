import dotenv from 'dotenv';
import path from 'path';
// Load server/.env explicitly (relative to this file) so the key is found no
// matter the launch cwd — `dotenv/config` only reads from process.cwd().
dotenv.config({ path: path.resolve(__dirname, '../.env') });
import fs from 'fs';
import express from 'express';
import cors from 'cors';
import matchesRouter from './routes/matches';
import statsRouter from './routes/stats';
import advisorRouter, { setAdvisorCacheStore, setFocusPickProvider } from './routes/advisor';
import { sqliteAdvisorCache } from './db/advisorCache';
import { trackerWriteNotifier } from './lib/trackerEvents';
import { configureReplicaCache } from './lab/replicaCache';
import aimRouter from './routes/aim';
import blindRouter from './routes/blind';
import controlArmRouter from './routes/controlArm';
import heroFocusRouter from './routes/heroFocus';
import { advisorFocusPicks } from './lib/heroFocus';
import customPhasesRouter from './routes/customPhases';
import ranksRouter from './routes/ranks';
import configRouter from './routes/config';
import dfRouter from './routes/df';
import roleTimerRouter from './routes/roleTimer';
import v1Router from './routes/v1';
import scoreboardsRouter from './routes/scoreboards';
import { startScoreboardWatcher } from './lib/scoreboardWatcher';
import { getDb } from './db/schema';
import rosterRouter from './routes/roster';
import { startSeasonWatch } from './lib/seasonWatch';
import { imagesEnabled, heroesAssetDir } from './lib/assets';
import { installExperiments } from './experiments';

// Sensitivity-study controller behind the tracker's ExperimentHooks. Skipped
// (no-op hooks) when EXPERIMENTS_DISABLED=1.
installExperiments();

// Advisor LLM cache lives in the tracker database for now (Stage 2 moves it).
setAdvisorCacheStore(sqliteAdvisorCache);
setFocusPickProvider(() => advisorFocusPicks(getDb()));

const app = express();
// 3001 = production, updated on push (launchd com.overwatch.prod, from ~/Code/overwatch-prod).
// The dev tree's server runs on 3002 (server "dev" script sets PORT) so editing
// never touches the port Sean uses day to day.
const PORT = Number(process.env.PORT) || 3001;
// The lab's replica reads this same server's /api/v1 over HTTP (lab/replicaCache.ts).
// Built lazily on the first lab request, so the listen below has happened by then.
// LAB_TRACKER_URL overrides it (default: this process's own port).
configureReplicaCache({ baseUrl: process.env.LAB_TRACKER_URL || `http://127.0.0.1:${PORT}` });

// Allowed origins come from ALLOWED_ORIGINS (comma-separated) so a tailnet IP
// doesn't have to live in source. Defaults to localhost only if unset.
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use(cors({ origin: allowedOrigins }));
app.use(express.json());

// Any write under /api tells the lab its replica is stale (lib/trackerEvents.ts).
app.use('/api', trackerWriteNotifier);

app.use('/api/matches', matchesRouter);
app.use('/api/ranks', ranksRouter);
app.use('/api/stats', statsRouter);
app.use('/api/advisor', advisorRouter);
app.use('/api/aim', aimRouter);
app.use('/api/blind', blindRouter);
app.use('/api/control-arm', controlArmRouter);
app.use('/api/hero-focus', heroFocusRouter);
app.use('/api/custom-phases', customPhasesRouter);
app.use('/api/config', configRouter);
app.use('/api/df', dfRouter);
app.use('/api/role-timer', roleTimerRouter);
app.use('/api/v1', v1Router);
app.use('/api/roster', rosterRouter);
app.use('/api/scoreboards', scoreboardsRouter);
// Cached Blizzard hero portraits (gitignored). A miss or the off switch is a
// real 404, not the SPA fallback, so the client's <img> onError fires and the
// text name shows.
app.use('/assets/heroes', (req, res, next) => (imagesEnabled() ? next() : res.status(404).end()),
  (req, res, next) => express.static(heroesAssetDir(), { fallthrough: true, index: false, maxAge: '7d' })(req, res, next),
  (_req, res) => { res.status(404).end(); });

// Serve the production client build (2026-09-26). `client/current` is a
// symlink, not a real directory — it points at whichever of client/dist-a or
// client/dist-b holds the latest successful build, and scripts/build-
// client.sh repoints it atomically after every commit (see that script's own
// comments for why a symlink swap rather than an in-place rewrite). Express
// resolves `clientDist` to an absolute path once, here, but `express.static`
// re-stats/re-reads through that path on every request, so a rebuild takes
// effect immediately with no restart of this process.
//
// This turns port 3001 into both the API and the "just use the app" address
// — no separate static file server, one less always-on process. Port 5173
// (the Vite dev server) is unaffected and stays the editing surface.
//
// Registered unconditionally, not gated on `fs.existsSync` at startup: this
// process can boot before the very first build has finished (or before one
// has ever run), and nothing here restarts it once a build lands later —
// tsx watch only reacts to server/src changes, not to client/current
// appearing. express.static already no-ops (calls next()) when its root is
// missing, so the only place that needs a per-request existence check is the
// SPA fallback below, which runs on every request anyway.
const clientDist = path.resolve(__dirname, '../../client/current');
app.use(express.static(clientDist));
// SPA fallback: any GET that isn't a static asset and isn't under /api
// (those are already handled above, so this never intercepts them) gets
// index.html, so React Router's client-side routes (/prematch, /log,
// /trends, /sens, /sens/analysis, /settings) work on a hard refresh or a
// bookmarked deep link, not just via in-app navigation.
app.get('*', (req, res) => {
  // A bad /api/* path reaching here (the real routers above didn't match
  // it) should 404 like an API, not silently serve the app shell.
  if (req.path.startsWith('/api')) { res.status(404).json({ error: 'Not found' }); return; }
  if (!fs.existsSync(path.join(clientDist, 'index.html'))) {
    res.status(503).send('No production build yet — run scripts/build-client.sh, or use the dev server on :5173.');
    return;
  }
  res.sendFile(path.join(clientDist, 'index.html'));
});

// Loopback by default: remote devices reach the app through `tailscale serve`.
const HOST = process.env.HOST ?? '127.0.0.1';
app.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}`);
  // Scoreboard watcher: prod (3001) only by default, so the 3002 dev server
  // does not make a second vision call for the same file. SCOREBOARD_WATCHER=1/0 overrides.
  const watch = process.env.SCOREBOARD_WATCHER ?? (PORT === 3001 ? '1' : '0');
  if (watch === '1') startScoreboardWatcher(getDb());
  // Daily new-season check (records only; Sean confirms in the header). SEASON_WATCH=0 turns it off.
  if (process.env.SEASON_WATCH !== '0') startSeasonWatch();
});
