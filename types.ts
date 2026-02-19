
export interface TranscriptEntry {
  id: string;
  original: string;
  translated: string;
  timestamp: number;
}

export enum Language {
  ENGLISH = 'English',
  SPANISH = 'Spanish',
  FRENCH = 'French',
  GERMAN = 'German',
  CHINESE = 'Chinese',
  JAPANESE = 'Japanese',
  KOREAN = 'Korean',
  PORTUGUESE = 'Portuguese',
  RUSSIAN = 'Russian',
  ITALIAN = 'Italian'
}

export interface AppState {
  isRecording: boolean;
  targetLanguage: Language;
  history: TranscriptEntry[];
  error: string | null;
}
