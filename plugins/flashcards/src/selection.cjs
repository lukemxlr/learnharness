'use strict';
const scheduler = require('./scheduler.cjs');
const fail = message => { throw new Error(message); };
const isLocal = p => p.origin === 'file' || p.origin === 'manual';

function liveIds(s, graphIds) {
  return new Set(Object.values(s.propositions)
    .filter(p => !p.archived && (isLocal(p) || graphIds.has(p.id))).map(p => p.id));
}

function scopeIds(s, scope) {
  if (scope.deckIds !== undefined && (!Array.isArray(scope.deckIds) || scope.deckIds.some(id => !s.decks.some(d => d.id === id)))) fail('Selected deck no longer exists.');
  if (scope.propositionIds !== undefined && !Array.isArray(scope.propositionIds)) fail('Invalid review selection.');
  if (scope.cueIds !== undefined && (!Array.isArray(scope.cueIds) || scope.cueIds.some(id => typeof id !== 'string'))) fail('Invalid cue selection: use an array of cue IDs.');
  const ds = scope.deckIds ? s.decks.filter(d => scope.deckIds.includes(d.id)) : s.decks;
  let ids = [...new Set(ds.flatMap(d => d.propositionIds))];
  if (scope.propositionIds) ids = ids.filter(id => scope.propositionIds.includes(id));
  return { decks: ds, ids };
}
function reviewCues(p, scope) {
  const active = p.cues.filter(c => !c.deleted);
  const pinned = [1, 3].includes(p.schedule.state) && active.find(c => c.id === p.learningCueId);
  // Do not switch away from an active learning cue just because it is unselected.
  if (pinned) return !scope.cueIds || scope.cueIds.includes(pinned.id) ? [pinned] : [];
  if (!scope.cueIds) return active;
  return active.filter(c => scope.cueIds.includes(c.id));
}

function reviewSelection(s, live, now, scope = {}) {
  const { decks, ids } = scopeIds(s, scope);
  const candidates = ids.map(id => s.propositions[id]).filter(p => p && live.has(p.id) && reviewCues(p, scope).length);
  const ready = candidates.filter(p => p.schedule && p.schedule.state !== 0 && scheduler.isDue(p.schedule, now, s.settings?.dayStart));
  return { decks, candidates, ready };
}

module.exports = { isLocal, liveIds, scopeIds, reviewCues, reviewSelection };
