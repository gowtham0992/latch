// Did the user's own message bring in something other people may have written: a photo of a letter,
// a screenshot of a text, a PDF? OpenClaw hands these straight to the model, so OpenShell never sees
// them. OpenClaw's docs say an attached file's text "carries no trust label"; this is where Latch gives it one.
//
//   images        OpenClaw's list of the pictures in this message (before_agent_run)
//   [media attached: photo.jpg (image/jpeg)]   its note for a file it saved
//   <file name="letter.pdf" …>                 the text it took out of a document
//
// A voice note is the user talking, so audio alone doesn't count.
export const PICTURE = 'the message has a picture or file';
export const PICTURE_LABEL = 'the picture or file you sent';

export function hasPicture(e) {
  if (Array.isArray(e?.images) && e.images.length) return true;
  const text = String(e?.prompt ?? '');
  if (/<file\s+name=/i.test(text)) return true;
  return (text.match(/\[media attached[^\]]*\]?/gi) ?? []).some((note) => !/\baudio\//i.test(note));
}
