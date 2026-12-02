// One place that knows the sports. Everything that creates a match goes through here.
import { Match } from './sim.js';
import { TTMatch } from './tt/sim.js';

// Bump when screen <-> server messages change. The server sends it on connect; a mismatch
// means one side is mid-deploy (old page or old server) and must not be trusted to agree.
export const PROTOCOL = 2;

export const SPORTS = {
  badminton: { cls: Match, label: 'Badminton' },
  tabletennis: { cls: TTMatch, label: 'Table tennis' },
};
export const sportOf = (s) => (SPORTS[s] ? s : 'badminton');
export function createMatch(sport, opts = {}) { return new SPORTS[sportOf(sport)].cls(opts); }
export function tuneDefaults(sport) { return SPORTS[sportOf(sport)].cls.TUNE; }
