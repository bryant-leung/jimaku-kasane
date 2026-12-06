/**
 * The Japanese voice for the card's Speak button. Only voices on this computer: Chrome's
 * "Google 日本語" is a remote voice that would send the word over the network.
 */
export function japaneseVoice<V extends { lang: string; localService: boolean; default?: boolean }>(
  voices: readonly V[],
): V | undefined {
  const local = voices.filter((v) => v.localService && /^ja([-_]|$)/i.test(v.lang));
  return local.find((v) => v.default) ?? local[0];
}
