// The "transcripciones" subfolder (no imports: used by the folder walkers too).
// In some series (ברכות שר לשמחה, ליקוטי מוהר"ן) each class's transcript (.md/.txt) lives in a "transcripciones" subfolder next to the audio.
export const TRANSCRIPTS_FOLDER = "transcripciones";
export const LIKUTE_FOLDER_ID = "10709YNv0awPpftxQEU8H6GEACH-ICUM0";
export const isTranscriptsFolder = (f: { name: string; mimeType: string }) =>
  f.mimeType === "application/vnd.google-apps.folder" && f.name.normalize("NFC").trim().toLowerCase() === TRANSCRIPTS_FOLDER;
/** A class transcript file (.md or .txt), not a Zona IA data file. */
export const isTranscriptFile = (name: string) => /\.(md|txt)$/i.test(name) && !/\.ai(\.|$)/i.test(name);
/** The site's timed transcript data file (<name>.json), not a Zona IA data file. */
export const isTranscriptJson = (name: string) => /\.json$/i.test(name) && !/\.ai(\.|$)/i.test(name);
