(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.Lottery = api;
  }
})(globalThis, function (root) {
  'use strict';

  const randomRange = 2 ** 32;

  function parseParticipants(value) {
    if (typeof value !== 'string') return [];
    const names = value.split(/[\r\n,，;；、]+/).map(name => name.trim()).filter(Boolean);
    return [...new Set(names)];
  }

  function getEligibleParticipants(participants, previousWinners = []) {
    const excluded = new Set(previousWinners);
    return participants.filter(name => !excluded.has(name));
  }

  function pickWinner(eligibleParticipants) {
    const count = eligibleParticipants.length;
    if (count === 0) return null;
    if (count === 1) return eligibleParticipants[0];

    const sample = new Uint32Array(1);
    // Discard the remainder so each index has the same number of possible samples.
    const limit = randomRange - randomRange % count;
    do {
      if (typeof root.crypto?.getRandomValues === 'function') {
        root.crypto.getRandomValues(sample);
      } else {
        sample[0] = Math.floor(Math.random() * randomRange);
      }
    } while (sample[0] >= limit);
    return eligibleParticipants[sample[0] % count];
  }

  return Object.freeze({ parseParticipants, getEligibleParticipants, pickWinner });
});
