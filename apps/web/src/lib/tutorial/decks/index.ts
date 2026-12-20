import type { DeckProfile } from "../deck-profile.js";
import { RANE_ONE } from "./rane-one.js";

/**
 * Every deck tutorial mode can draw and listen to.
 *
 * Adding a deck is adding a profile here: its control map from the MIDI
 * probe, its picture, and which controls play the roles the lessons name.
 * No lesson changes.
 */
export const DECK_PROFILES: readonly DeckProfile[] = [RANE_ONE];

export const DEFAULT_DECK_PROFILE: DeckProfile = RANE_ONE;

export const profileById = (id: string): DeckProfile | null =>
  DECK_PROFILES.find((profile) => profile.id === id) ?? null;
