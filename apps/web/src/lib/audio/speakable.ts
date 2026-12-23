/**
 * Text preparation for speech (A5), pure. Strips markdown and code formatting, and expands units and abbreviations so
 * they are pronounced intelligibly without changing meaning. Numbers, evidence labels and caveats are kept.
 */
const UNITS: [RegExp, string][] = [
  [/m³\/s/g, ' cubic metres per second'], [/m³\/h/g, ' cubic metres per hour'], [/m³/g, ' cubic metres'],
  [/\bMCM\b/g, 'million cubic metres'], [/\bMWh\b/g, 'megawatt hours'], [/\bkWh\b/g, 'kilowatt hours'], [/\bGWh\b/g, 'gigawatt hours'],
  [/\bMW\b/g, 'megawatts'], [/\bkW\b/g, 'kilowatts'], [/\bMVA\b/g, 'megavolt amperes'], [/\bkV\b/g, 'kilovolts'],
  [/W\/m²/g, ' watts per square metre'], [/°C/g, ' degrees Celsius'], [/\bmm\/h\b/g, 'millimetres per hour'], [/\bmm\b/g, 'millimetres'],
  [/(\d)\s*%/g, '$1 percent'], [/\bPCC\b/g, 'P C C'], [/\bFPV\b/g, 'floating P V'], [/\bPOA\b/g, 'plane of array'],
  [/\bSCN-(\d+)/g, 'scenario $1'], [/\bDR-00(\d)/g, 'D R $1'], [/\bIST\b/g, 'India time'], [/\bAI\b/g, 'A I'],
  [/→/g, ' to '], [/≥/g, ' at least '], [/≤/g, ' at most '], [/±/g, ' plus or minus '], [/×/g, ' times '], [/·/g, ', '],
];

export function speakable(text: string, maxChars = 4000): string {
  let t = text
    .replace(/```[\s\S]*?```/g, ' (code omitted) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\|.*\|\s*$/gm, '')
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1')
    .replace(/HG00(\d)-P(\d)-([A-Z]{3})(\d{3})/g, (_m, c, p, k, n) => `phase ${p} ${k.split('').join(' ')} ${Number(n)}`);
  for (const [re, rep] of UNITS) t = t.replace(re, rep);
  t = t.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '. ').replace(/\.{2,}/g, '.').replace(/\s+([.,;:])/g, '$1').trim();
  return t.length > maxChars ? `${t.slice(0, maxChars).replace(/\s+\S*$/, '')}. The rest is shown on screen.` : t;
}

/** Split into sentence-sized chunks (some engines stop long utterances after ~15 s). */
export function chunks(text: string, max = 220): string[] {
  const out: string[] = [];
  for (const sentence of text.match(/[^.!?]+[.!?]*/g) ?? [text]) {
    let s = sentence.trim();
    while (s.length > max) { const cut = s.lastIndexOf(' ', max); out.push(s.slice(0, cut > 40 ? cut : max)); s = s.slice(cut > 40 ? cut + 1 : max); }
    if (s) out.push(s);
  }
  return out;
}
