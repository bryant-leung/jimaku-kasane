/** A line (and maybe a word from it) saved for review; stored in the notebook now, this is the message and the old storage shape. */
export interface SavedCard {
  id: string;
  line: string;
  /** Set when saved from the dictionary card. */
  word?: string;
  reading?: string;
  meaning?: string;
  /** Page title (show + episode) or subtitle file name. */
  source: string;
  /** Video time of the line, seconds. */
  time: number;
  savedAt: string;
}

export const SAVED_CARDS_KEY = 'savedCards';
