export function wikiLabel(text: string) {
  return text.replace(/\[\[([^\[\]|\r\n]+)(?:\|([^\[\]\r\n]*))?\]\]/g,
    (_, target: string, alias?: string) => alias?.trim() || target.trim());
}
