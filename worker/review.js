/* Peer review of taxi lines: riders vote whether taxis really go a line's way, or offer a way they rode (a
   suggestion) for others to vote on. The rules (weights, when riders have decided) are in
   web/js/shared/community-rules.js; this file keeps the votes and recounts a line after every change.

   Reputation, like a referee's record: once riders decide about a line, each vote that agreed earns its rider one
   "agreed", each vote that did not one "disagreed" (creditFor). The credit a vote earned is kept on the vote itself,
   so a recount applies only the difference (recounting twice changes nothing), and taking a vote away (deleted,
   reset, its suggestion hidden, its rider blocked) gives back exactly what it earned.

   Records:
     vote:<line>:<account>  Vote (one per rider per line)
     sug:<line>:<id>        Suggestion
     sugid:<id>             the line of a suggestion (to find it by id)
     sum:<line>             Summary: the last count, for GET /api/lines and the owner page */
import {
  checkTrack,
  creditFor,
  isChoice,
  LIMITS,
  NO_REASONS,
  scrubText,
  SUGGESTION_CHOICE,
  tally,
  weightOf,
} from '../web/js/shared/community-rules.js';
import { accountKey } from './accounts.js';
import { countUse, deleteMany, getMany, putMany, randomId, usedUp } from './kv.js';
import { ok, refuse } from './reply.js';

/** @typedef {import('./kv.js').Storage} Storage */
/** @typedef {import('./reply.js').Reply} Reply */
/** @typedef {import('./accounts.js').Account} Account */
/** @typedef {import('../web/js/shared/community-rules.js').Review} Review */
/** @typedef {import('../web/js/shared/community-rules.js').LngLat} LngLat */

/**
 * One rider's vote on one line.
 * @typedef {object} Vote
 * @property {string} choice 'yes', 'no' or 's:<suggestion id>'
 * @property {string | null} reason why not this way (one of NO_REASONS), only with a choice that is not 'yes'
 * @property {boolean} rode the rider says they rode this taxi
 * @property {number} [gps] the share (0..1) of the ride's GPS fixes on the line's path, as the phone worked it out
 *   (only when the phone sent it)
 * @property {number} at ms
 * @property {-1 | 0 | 1} credit the reputation this vote has given its rider so far
 */

/**
 * A way a rider rode and offered for a line.
 * @typedef {object} Suggestion
 * @property {string} id
 * @property {string} line
 * @property {string} acct who sent it
 * @property {LngLat[]} pts
 * @property {number} length_m
 * @property {string} board the road where they got on ('' when not given)
 * @property {number} at ms
 * @property {boolean} hidden the owner took it down: not shown, and votes for it do not count
 */

/**
 * The last count of a line.
 * @typedef {Review & { at: number, suggestions: number, per: Record<string, number> }} Summary
 *   at: when a rider last voted or suggested here; suggestions: how many are shown; per: votes for each shown one
 */

const BLOCKED = 'This account may not vote or suggest ways any more.';

/** @param {string} line @param {string} acct */
const voteKey = (line, acct) => `vote:${line}:${acct}`;
/** @param {string} line */
const votesOf = line => `vote:${line}:`;
/** @param {string} line @param {string} id */
const suggestionKey = (line, id) => `sug:${line}:${id}`;
/** @param {string} line */
const suggestionsOf = line => `sug:${line}:`;
/** @param {string} id */
const suggestionIndex = id => `sugid:${id}`;
/** @param {string} line */
const summaryKey = line => `sum:${line}`;
const SUMMARY = 'sum:';

/** @param {Summary} summary @returns {Review} (a count from before v0.17 has no g: no guests then) */
const reviewOf = ({ s, y, n, top, wy, wn, g }) => ({ s, y, n, top, wy, wn, g: g || 0 });

/**
 * The share of GPS fixes on the line's path the phone sent, clamped to 0..1 and rounded; null when it is not a
 * number (then it is ignored).
 * @param {unknown} gps
 * @returns {number | null}
 */
const readGps = gps =>
  typeof gps === 'number' && Number.isFinite(gps) ? Math.round(Math.min(1, Math.max(0, gps)) * 100) / 100 : null;

/**
 * The line's review as last counted, or null when nobody voted or suggested a way there.
 * @param {Storage} storage
 * @param {string} line
 * @returns {Promise<Review | null>}
 */
async function currentReview(storage, line) {
  /** @type {Summary | undefined} */
  const summary = await storage.get(summaryKey(line));
  return summary ? reviewOf(summary) : null;
}

/**
 * Move an account's reputation from what a vote earned before to what it earns now.
 * @param {Account} account changed in place
 * @param {number} before -1, 0 or 1
 * @param {number} after
 */
function moveCredit(account, before, after) {
  account.agreed += Number(after === 1) - Number(before === 1);
  account.disagreed += Number(after === -1) - Number(before === -1);
}

/**
 * Count a line's votes again, apply the reputation that changed, and keep the result.
 * @param {Storage} storage
 * @param {string} line
 * @param {number} now
 * @param {boolean} [activity] a rider just voted or suggested here (the owner's list shows the newest first)
 * @returns {Promise<Review>}
 */
export async function recount(storage, line, now, activity = false) {
  const prefix = votesOf(line);
  /** @type {Map<string, Vote>} */
  const votes = await storage.list({ prefix });
  /** @type {Map<string, Suggestion>} */
  const suggestions = await storage.list({ prefix: suggestionsOf(line) });
  /** @type {Summary | undefined} */
  const before = await storage.get(summaryKey(line));
  const shown = new Set([...suggestions.values()].filter(s => !s.hidden).map(s => s.id));
  /** @type {Map<string, Account>} */
  const voters = await getMany(
    storage,
    [...votes.keys()].map(key => accountKey(key.slice(prefix.length))),
  );

  const counted = [...votes].map(([key, vote]) => {
    const voter = voters.get(accountKey(key.slice(prefix.length)));
    const forSuggestion = SUGGESTION_CHOICE.exec(vote.choice);
    // a vote for a way the owner took down does not count
    const weight = forSuggestion && !shown.has(forSuggestion[1]) ? 0 : weightOf(voter, now);
    return { key, vote, voter, weight, suggestion: forSuggestion ? forSuggestion[1] : null };
  });
  const review = tally(
    counted.map(({ vote, voter, weight }) => ({
      choice: vote.choice,
      rode: vote.rode,
      weight,
      guest: !!voter && voter.role === 'guest',
      gps: vote.gps,
    })),
  );

  /** @type {Record<string, number>} */
  const per = {};
  /** @type {Map<string, unknown>} */
  const changed = new Map();
  for (const { key, vote, voter, weight, suggestion } of counted) {
    if (suggestion && weight > 0) per[suggestion] = (per[suggestion] || 0) + 1;
    const credit = weight > 0 ? creditFor(review.s, vote.choice) : 0;
    if (credit === (vote.credit || 0)) continue;
    if (voter) {
      moveCredit(voter, vote.credit || 0, credit);
      changed.set(accountKey(voter.id), voter);
    }
    changed.set(key, { ...vote, credit });
  }
  await putMany(storage, changed);

  if (votes.size === 0 && suggestions.size === 0) {
    await storage.delete(summaryKey(line));
  } else {
    /** @type {Summary} */
    const summary = { ...review, at: activity || !before ? now : before.at, suggestions: shown.size, per };
    await storage.put(summaryKey(line), summary);
  }
  return review;
}

/**
 * Take votes away: the reputation they earned is given back, their riders' lists forget the line, the votes go.
 * The caller recounts the line afterwards.
 * @param {Storage} storage
 * @param {string} line
 * @param {Map<string, Vote>} votes by key, all of this line
 */
async function removeVotes(storage, line, votes) {
  const prefix = votesOf(line);
  /** @type {Map<string, Account>} */
  const voters = await getMany(
    storage,
    [...votes.keys()].map(key => accountKey(key.slice(prefix.length))),
  );
  for (const [key, vote] of votes) {
    const voter = voters.get(accountKey(key.slice(prefix.length)));
    if (!voter) continue;
    moveCredit(voter, vote.credit || 0, 0);
    voter.voted = voter.voted.filter(l => l !== line);
  }
  await putMany(storage, voters);
  await deleteMany(storage, votes.keys());
}

/**
 * Keep a rider's vote (a new one replaces theirs) and recount the line.
 * @param {Storage} storage
 * @param {Account} account as just read; it must not be written again by the caller after this
 * @param {string} line
 * @param {{ choice: string, reason: string | null, rode: boolean, gps?: number | null }} vote
 * @param {number} now
 */
async function keepVote(storage, account, line, { choice, reason, rode, gps = null }, now) {
  const key = voteKey(line, account.id);
  /** @type {Vote | undefined} */
  const before = await storage.get(key);
  // the credit the old vote earned stays with the new one until the recount moves it
  /** @type {Vote} */
  const vote = { choice, reason, rode, at: now, credit: before ? before.credit : 0 };
  if (gps !== null) vote.gps = gps;
  await storage.put(key, vote);
  if (!account.voted.includes(line)) {
    account.voted = [...account.voted, line];
    await storage.put(accountKey(account.id), account);
  }
  return recount(storage, line, now, true);
}

/* ---------- what riders can do ---------- */

/**
 * POST /api/votes (the line is known: community.js checked it), from a rider or a guest pass.
 * @param {Storage} storage
 * @param {Account} account
 * @param {{ line: string, choice?: unknown, reason?: unknown, rode?: unknown, gps?: unknown }} body gps: the share
 *   (0..1) of the ride's GPS fixes on the line's path (clamped; anything but a number is ignored)
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function castVote(storage, account, { line, choice, reason, rode, gps }, now) {
  if (account.blocked) return refuse(403, BLOCKED);
  if (!isChoice(choice)) return refuse(400, 'Choose yes, no, or one of the ways riders suggested.');
  let why = null;
  if (reason != null && reason !== '') {
    if (choice === 'yes') return refuse(400, 'A reason only goes with "not this way".');
    if (!NO_REASONS.includes(/** @type {string} */ (reason))) return refuse(400, 'Choose one of the reasons.');
    why = /** @type {string} */ (reason);
  }
  const suggestion = SUGGESTION_CHOICE.exec(choice);
  if (suggestion) {
    /** @type {Suggestion | undefined} */
    const way = await storage.get(suggestionKey(line, suggestion[1]));
    if (!way || way.hidden) return refuse(409, 'That way is not shown for this line any more.');
  }
  if (await usedUp(storage, 'vote', account.id, now)) return refuse(429, 'You voted a lot today. Try again tomorrow.');
  await countUse(storage, 'vote', account.id, now);
  const review = await keepVote(
    storage,
    account,
    line,
    { choice, reason: why, rode: rode === true, gps: readGps(gps) },
    now,
  );
  return ok({ review });
}

/**
 * DELETE /api/votes/<line>: take my vote back.
 * @param {Storage} storage
 * @param {Account} account
 * @param {string} line
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function dropVote(storage, account, line, now) {
  const key = voteKey(line, account.id);
  /** @type {Vote | undefined} */
  const vote = await storage.get(key);
  if (vote) {
    await removeVotes(storage, line, new Map([[key, vote]]));
    await recount(storage, line, now);
  }
  return ok({ review: await currentReview(storage, line) });
}

/**
 * POST /api/suggestions (the line is known): a way the rider rode. Their vote becomes a vote for it.
 * @param {Storage} storage
 * @param {Account} account
 * @param {{ line: string, pts?: unknown, board?: unknown }} body
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function suggest(storage, account, { line, pts, board }, now) {
  if (account.blocked) return refuse(403, BLOCKED);
  const track = checkTrack(pts);
  if ('error' in track) return refuse(400, track.error);
  if (await usedUp(storage, 'suggest', account.id, now)) {
    return refuse(429, 'You sent many ways today. Try again tomorrow.');
  }
  /** @type {Map<string, Suggestion>} */
  const existing = await storage.list({ prefix: suggestionsOf(line) });
  const shown = [...existing.values()].filter(s => !s.hidden).length;
  if (shown >= LIMITS.suggestionsPerLine) {
    return refuse(409, `This line already has ${shown} ways riders suggested. Vote for one of them instead.`);
  }

  const id = randomId(12);
  /** @type {Suggestion} */
  const suggestion = {
    id,
    line,
    acct: account.id,
    pts: track.pts,
    length_m: track.length_m,
    board: scrubText(board, LIMITS.placeName),
    at: now,
    hidden: false,
  };
  account.sugs = [...account.sugs, id];
  await storage.put({
    [suggestionKey(line, id)]: suggestion,
    [suggestionIndex(id)]: line,
    [accountKey(account.id)]: account,
  });
  await countUse(storage, 'suggest', account.id, now);
  const review = await keepVote(storage, account, line, { choice: `s:${id}`, reason: null, rode: true }, now);
  return ok({ id, review });
}

/**
 * GET /api/review/<line>: what riders decided, the ways they suggested (shown ones only) and my own vote.
 * @param {Storage} storage
 * @param {string} line
 * @param {Account | null} account null for a guest
 * @returns {Promise<Reply>}
 */
export async function readReview(storage, line, account) {
  /** @type {Summary | undefined} */
  const summary = await storage.get(summaryKey(line));
  /** @type {Map<string, Suggestion>} */
  const all = await storage.list({ prefix: suggestionsOf(line) });
  const per = (summary && summary.per) || {};
  const suggestions = [...all.values()]
    .filter(s => !s.hidden)
    .sort((a, b) => (per[b.id] || 0) - (per[a.id] || 0) || a.at - b.at)
    .map(s => ({ id: s.id, pts: s.pts, votes: per[s.id] || 0, board: s.board }));
  /** @type {Vote | undefined} */
  const vote = account ? await storage.get(voteKey(line, account.id)) : undefined;
  return ok({
    review: summary ? reviewOf(summary) : null,
    suggestions,
    mine: vote ? { choice: vote.choice, reason: vote.reason, rode: vote.rode } : null,
  });
}

/**
 * What riders decided about every line with votes, for GET /api/lines: { [line]: { s, y, n } }.
 * @param {Storage} storage
 * @returns {Promise<Record<string, { s: string, y: number, n: number }>>}
 */
export async function appReviews(storage) {
  /** @type {Map<string, Summary>} */
  const summaries = await storage.list({ prefix: SUMMARY });
  /** @type {Record<string, { s: string, y: number, n: number }>} */
  const reviews = {};
  for (const [key, { s, y, n }] of summaries) {
    if (s !== 'none') reviews[key.slice(SUMMARY.length)] = { s, y, n };
  }
  return reviews;
}

/* ---------- the owner's tools ---------- */

/**
 * GET /api/owner/reviews: every line riders voted on or suggested a way for, newest activity first. g: how many of
 * the riders counted voted with a guest pass (also in review.g).
 * @param {Storage} storage
 * @returns {Promise<Reply>}
 */
export async function reviewList(storage) {
  /** @type {Map<string, Summary>} */
  const summaries = await storage.list({ prefix: SUMMARY });
  const lines = [...summaries]
    .map(([key, summary]) => ({
      line: key.slice(SUMMARY.length),
      review: reviewOf(summary),
      suggestions: summary.suggestions,
      at: summary.at,
      g: summary.g || 0,
    }))
    .sort((a, b) => b.at - a.at);
  return ok({ lines });
}

/**
 * GET /api/owner/review/<line>: everything about one line's review, hidden ways and blocked riders included.
 * @param {Storage} storage
 * @param {string} line
 * @returns {Promise<Reply>}
 */
export async function reviewDetail(storage, line) {
  /** @type {Summary | undefined} */
  const summary = await storage.get(summaryKey(line));
  /** @type {Map<string, Suggestion>} */
  const all = await storage.list({ prefix: suggestionsOf(line) });
  const prefix = votesOf(line);
  /** @type {Map<string, Vote>} */
  const votes = await storage.list({ prefix });
  /** @type {Map<string, Account>} */
  const voters = await getMany(
    storage,
    [...votes.keys()].map(key => accountKey(key.slice(prefix.length))),
  );
  const per = (summary && summary.per) || {};
  return ok({
    review: summary ? reviewOf(summary) : null,
    suggestions: [...all.values()]
      .sort((a, b) => b.at - a.at)
      .map(s => ({ id: s.id, pts: s.pts, votes: per[s.id] || 0, at: s.at, hidden: s.hidden, board: s.board })),
    votes: [...votes]
      .map(([key, vote]) => {
        const acct = key.slice(prefix.length);
        const voter = voters.get(accountKey(acct));
        return {
          acct,
          name: voter ? voter.name : '',
          choice: vote.choice,
          reason: vote.reason,
          rode: vote.rode,
          at: vote.at,
          blocked: !!(voter && voter.blocked),
          guest: !!(voter && voter.role === 'guest'),
        };
      })
      .sort((a, b) => b.at - a.at),
  });
}

/**
 * DELETE /api/owner/suggestions/<id>: hide a way. It is no longer shown, and votes for it stop counting (they are
 * kept, so the owner can still see them).
 * @param {Storage} storage
 * @param {string} id
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function hideSuggestion(storage, id, now) {
  /** @type {string | undefined} */
  const line = await storage.get(suggestionIndex(id));
  /** @type {Suggestion | undefined} */
  const suggestion = line && (await storage.get(suggestionKey(line, id)));
  if (!line || !suggestion) return refuse(404, 'That way is not here any more.');
  if (!suggestion.hidden) {
    await storage.put(suggestionKey(line, id), { ...suggestion, hidden: true });
    await recount(storage, line, now);
  }
  return ok({ ok: true });
}

/**
 * Delete suggestions of one line and the votes riders gave them; their authors' lists forget them.
 * @param {Storage} storage
 * @param {string} line
 * @param {Suggestion[]} suggestions
 */
async function removeSuggestions(storage, line, suggestions) {
  const ids = new Set(suggestions.map(s => s.id));
  const choices = new Set(suggestions.map(s => `s:${s.id}`));
  /** @type {Map<string, Vote>} */
  const votes = await storage.list({ prefix: votesOf(line) });
  await removeVotes(storage, line, new Map([...votes].filter(([, vote]) => choices.has(vote.choice))));
  /** @type {Map<string, Account>} */
  const authors = await getMany(
    storage,
    suggestions.map(s => accountKey(s.acct)),
  );
  for (const author of authors.values()) author.sugs = author.sugs.filter(id => !ids.has(id));
  await putMany(storage, authors);
  await deleteMany(storage, [
    ...suggestions.map(s => suggestionKey(line, s.id)),
    ...suggestions.map(s => suggestionIndex(s.id)),
  ]);
}

/**
 * POST /api/owner/review/<line>/reset: start the line's review again. Its votes and suggestions go, and the
 * reputation they earned is given back.
 * @param {Storage} storage
 * @param {string} line
 * @returns {Promise<Reply>}
 */
export async function resetLine(storage, line) {
  await removeVotes(storage, line, await storage.list({ prefix: votesOf(line) }));
  /** @type {Map<string, Suggestion>} */
  const suggestions = await storage.list({ prefix: suggestionsOf(line) });
  await removeSuggestions(storage, line, [...suggestions.values()]);
  await storage.delete(summaryKey(line));
  return ok({ ok: true });
}

/**
 * POST /api/owner/accounts/<id>/block: a blocked account's votes weigh nothing (weightOf), and it may not vote or
 * suggest. Every line it voted on is recounted, which also moves the reputation of the other riders there.
 * @param {Storage} storage
 * @param {string} id
 * @param {boolean} blocked
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function setBlocked(storage, id, blocked, now) {
  /** @type {Account | undefined} */
  const account = await storage.get(accountKey(id));
  if (!account) return refuse(404, 'That account is not here any more.');
  if (blocked && account.role === 'owner') return refuse(400, 'The owner account cannot be blocked.');
  if (account.blocked !== blocked) {
    await storage.put(accountKey(id), { ...account, blocked });
    for (const line of account.voted) await recount(storage, line, now);
  }
  return ok({ ok: true });
}

/**
 * Before an account is deleted: its votes go, and its suggestions with the votes other riders gave them. Every line
 * touched is recounted.
 * @param {Storage} storage
 * @param {Account} account
 * @param {number} now
 */
export async function forgetReviews(storage, account, now) {
  const lines = new Set(account.voted);
  /** @type {Map<string, string>} sugid:<id> -> line */
  const where = await getMany(storage, account.sugs.map(suggestionIndex));
  /** @type {Map<string, string[]>} line -> the account's suggestion ids there */
  const byLine = new Map();
  for (const [key, line] of where) byLine.set(line, [...(byLine.get(line) || []), key.slice('sugid:'.length)]);
  for (const [line, ids] of byLine) {
    const suggestions = await getMany(
      storage,
      ids.map(id => suggestionKey(line, id)),
    );
    await removeSuggestions(storage, line, [...suggestions.values()]);
    lines.add(line);
  }
  // the account's own votes: no reputation to give back, the account goes
  await deleteMany(
    storage,
    account.voted.map(line => voteKey(line, account.id)),
  );
  for (const line of lines) await recount(storage, line, now);
}

/**
 * A guest pass signed in to an existing account on the same phone: its votes move to that account for the lines the
 * account has no vote on (the rest are dropped), and its suggested ways become the account's. The guest pass is
 * deleted afterwards by the caller, so the reputation its votes earned goes with it: every line touched is recounted
 * and the moved votes earn for their new account. The guest's lists are emptied (changed in place).
 * @param {Storage} storage
 * @param {Account} guest
 * @param {string} to the account's id
 * @param {number} now
 */
export async function moveReviews(storage, guest, to, now) {
  /** @type {Account | undefined} */
  const target = await storage.get(accountKey(to));
  if (!target) return;
  /** @type {Map<string, unknown>} */
  const changed = new Map();

  /** @type {Map<string, string>} sugid:<id> -> line */
  const where = await getMany(storage, guest.sugs.map(suggestionIndex));
  for (const [key, line] of where) {
    const id = key.slice('sugid:'.length);
    /** @type {Suggestion | undefined} */
    const suggestion = await storage.get(suggestionKey(line, id));
    if (!suggestion) continue;
    changed.set(suggestionKey(line, id), { ...suggestion, acct: to });
    if (!target.sugs.includes(id)) target.sugs = [...target.sugs, id];
  }

  /** @type {Map<string, Vote>} */
  const theirs = await getMany(
    storage,
    guest.voted.map(line => voteKey(line, guest.id)),
  );
  /** @type {Map<string, Vote>} */
  const mine = await getMany(
    storage,
    guest.voted.map(line => voteKey(line, to)),
  );
  for (const line of guest.voted) {
    const vote = theirs.get(voteKey(line, guest.id));
    if (!vote || mine.has(voteKey(line, to))) continue;
    changed.set(voteKey(line, to), { ...vote, credit: 0 });
    if (!target.voted.includes(line)) target.voted = [...target.voted, line];
  }
  changed.set(accountKey(to), target);
  await putMany(storage, changed);
  await deleteMany(storage, theirs.keys());

  const lines = guest.voted;
  guest.voted = [];
  guest.sugs = [];
  for (const line of lines) await recount(storage, line, now);
}
