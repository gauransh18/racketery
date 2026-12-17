// One place that knows the sports. Everything that creates a match goes through here.
import { Match } from './sim.js';
import { TTMatch } from './tt/sim.js';
import { TennisMatch, PickleMatch } from './ball/court.js';
import { SquashMatch } from './ball/squash.js';
import { CricketMatch } from './cricket/sim.js';

// Bump when screen <-> server messages change. The server sends it on connect; a mismatch
// means one side is mid-deploy (old page or old server) and must not be trusted to agree.
export const PROTOCOL = 4; // 4: online:rtc webcam signalling

export const SPORTS = {
  badminton: { cls: Match, label: 'Badminton' },
  tabletennis: { cls: TTMatch, label: 'Table tennis' },
  tennis: { cls: TennisMatch, label: 'Tennis' },
  pickleball: { cls: PickleMatch, label: 'Pickleball' },
  squash: { cls: SquashMatch, label: 'Squash' },
  cricket: { cls: CricketMatch, label: 'Cricket', online: false }, // batting vs a CPU bowler; local only
};
export const onlineOk = (s) => SPORTS[sportOf(s)].online !== false;
export const sportOf = (s) => (SPORTS[s] ? s : 'badminton');
export function createMatch(sport, opts = {}) { return new SPORTS[sportOf(sport)].cls(opts); }
export function tuneDefaults(sport) { return SPORTS[sportOf(sport)].cls.TUNE; }
// "Game to" choices per sport (tennis counts games in the set). The server validates against these.
export function targetsOf(sport) { return SPORTS[sportOf(sport)].cls.TARGETS || [7, 11, 21]; }
export function defaultTarget(sport) { return SPORTS[sportOf(sport)].cls.DEFAULT_TARGET || 11; }
