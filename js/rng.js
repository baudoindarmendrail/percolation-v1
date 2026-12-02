/*
 * Aléa reproductible : chaque essai reçoit une graine 32 bits enregistrée dans les données,
 * ce qui permet de régénérer exactement le stimulus présenté.
 */
(function (root) {
  'use strict';
  const P = (root.Perco = root.Perco || {});

  /** mulberry32 : générateur 32 bits rapide (période 2^32), suffisant pour des stimuli. Renvoie u ∈ [0, 1). */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Entier 32 bits issu du générateur cryptographique du navigateur (graines, identifiants). */
  function cryptoUint32() {
    const c = root.crypto;
    if (c && c.getRandomValues) {
      const a = new Uint32Array(1);
      c.getRandomValues(a);
      return a[0];
    }
    return (Math.random() * 4294967296) >>> 0;
  }

  function nextSeed(rand) {
    return (rand() * 4294967296) >>> 0;
  }

  /** Mélange de Fisher–Yates en place. */
  function shuffle(arr, rand) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  /** Identifiant anonyme du type USER_8492A (alphabet sans I ni O pour éviter les confusions). */
  function participantId() {
    const alphabet = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    let s = '';
    for (let i = 0; i < 5; i++) s += alphabet[cryptoUint32() % alphabet.length];
    return 'USER_' + s;
  }

  P.RNG = { mulberry32, cryptoUint32, nextSeed, shuffle, participantId };
})(typeof window !== 'undefined' ? window : globalThis);
